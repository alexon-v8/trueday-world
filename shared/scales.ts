/**
 * 4-Tier Scale-Leveling Simulation Engine (pure deterministic laws).
 * Enforces the Boundary-Delta Conservation Contract:
 *  - Higher scales pass environmental boundary conditions down.
 *  - Lower scales commit exact net deltas of mass, fuel, and biomass back up.
 */
import {
  ATMOSPHERE_SCALE_HEIGHT_M,
  CHARRED_PROGRESS_MIN,
  COOKED_PROGRESS_MIN,
  DAY_LENGTH_SECONDS,
  GRAVITY_SURFACE_MS2,
  HYPERTHERMIA_FATAL_K,
  HYPOTHERMIA_FATAL_K,
  NOMINAL_CORE_TEMP_K,
  PLANET_RADIUS_M,
  WATER_BOIL_TEMP_K,
  WOOD_ENERGY_MJ_PER_KG,
  WOOD_IGNITION_TEMP_K
} from "./config";
import { Vec3f, dotF, normalizeF } from "./coords";
import { BiologyState, PsychologyState } from "./lineage";

export type ScaleTier = "S0" | "S1" | "S2" | "S3";

export interface S0PlanetaryState {
  worldTimeS: number;
  dayFraction: number; // 0..1
  solarDir: Vec3f;
  solarAngleRad: number;
  globalMeanTempK: number;
}

export interface S1CellEcology {
  cellId: string;
  soilFertility: number; // 0..1
  treeBiomass: number; // kg
  treeCapacity: number; // kg
  forageDensity: number; // kg
  forageCapacity: number; // kg
  wildlifePop: number; // count (continuous)
  wildlifeCapacity: number;
  jurisdictionId: "FOUNDERS_CHARTER" | "UNCLAIMED_FOREST";
  lastSimulatedAtS: number;
  ambientTempK: number;
  active: boolean;
}

export interface S3HearthState {
  stationId: string;
  fuelMassKg: number; // remaining wood fuel mass
  moisturePct: number; // 0..100 wood moisture content
  temperatureK: number; // ember/chamber temperature
  ignited: boolean;
  burnRateKgPerS: number;
  radiantHeatWatts: number;
  cookingItem: "none" | "raw" | "cooked" | "charred";
  cookProgress: number; // 0..1.5 (0.45 cooked, 1.15 charred)
  ashMassKg: number; // conserved mass converted from burned fuel
}

export interface S3ConservationDelta {
  fuelConsumedKg: number;
  ashCreatedKg: number;
  moistureEvaporatedKg: number;
  energyReleasedMJ: number;
  biomassHarvestedKg: number;
}

/** S0 — Planetary solar terminator, gravity falloff, ambient temp, and atmospheric density. */
export function computeS0Planetary(worldTimeS: number): S0PlanetaryState {
  const dayFraction = ((worldTimeS % DAY_LENGTH_SECONDS) + DAY_LENGTH_SECONDS) % DAY_LENGTH_SECONDS / DAY_LENGTH_SECONDS;
  const solarAngleRad = dayFraction * Math.PI * 2;
  // Sun sweeps over the Founders' Town (+Y pole) so day/night cycles visibly there
  const solarDir = normalizeF({
    x: Math.sin(solarAngleRad),
    y: Math.cos(solarAngleRad) * 0.88 + 0.12,
    z: 0.35 * Math.sin(solarAngleRad * 0.5)
  });
  const globalMeanTempK = 286.15 + Math.cos(solarAngleRad) * 10.5;
  return { worldTimeS, dayFraction, solarDir, solarAngleRad, globalMeanTempK };
}

export function computeLocalAmbientTempK(s0: S0PlanetaryState, dir: Vec3f, altitudeM: number): number {
  const insolation = Math.max(0, dotF(normalizeF(dir), s0.solarDir));
  const diurnalTempK = 271.15 + insolation * 24.5; // -2 C night to +22.5 C peak sun
  const lapseCoolingK = Math.max(0, altitudeM) * 0.0065 * 4.5; // amplified slight lapse for gameplay feel
  return Math.max(245, Math.min(315, diurnalTempK - lapseCoolingK));
}

export function computeGravityMs2(altitudeM: number): number {
  const r = PLANET_RADIUS_M + Math.max(0, altitudeM);
  const ratio = PLANET_RADIUS_M / r;
  return GRAVITY_SURFACE_MS2 * ratio * ratio;
}

export function computeAtmosphereDensity(altitudeM: number): number {
  return Math.exp(-Math.max(0, altitudeM) / ATMOSPHERE_SCALE_HEIGHT_M);
}

/**
 * Closed-form logistic growth analytical solution for S1 COLD cell catch-up:
 * N(t) = K / (1 + ((K - N0) / N0) * exp(-r * dt))
 */
export function closedFormLogistic(n0: number, capacity: number, ratePerS: number, dtS: number): number {
  if (capacity <= 0 || dtS <= 0) return Math.max(0, Math.min(capacity, n0));
  if (n0 <= 0.0001) return Math.min(capacity, 0.0001); // tiny seed prevents permanently dead extinction lock
  const safeN0 = Math.min(capacity * 0.9999, Math.max(0.0001, n0));
  const ratio = (capacity - safeN0) / safeN0;
  const val = capacity / (1 + ratio * Math.exp(-ratePerS * dtS));
  return Math.max(0, Math.min(capacity, val));
}

/** Closed-form Newton exponential cooling/heating: T(t) = Tamb + (T0 - Tamb) * exp(-k * dt) */
export function closedFormNewtonTemp(t0: number, tAmbient: number, kPerS: number, dtS: number): number {
  return tAmbient + (t0 - tAmbient) * Math.exp(-Math.max(0, kPerS) * Math.max(0, dtS));
}

/**
 * S1 — Advance a single cell's damped logistic ecology using closed-form math.
 * Used both for active 0.2 Hz ticks and multi-hour COLD cell catch-up on re-entry.
 */
export function stepS1CellClosedForm(
  cell: S1CellEcology,
  dtS: number,
  targetAmbientTempK: number
): void {
  if (dtS <= 0) return;

  const fertilityFactor = 0.4 + 0.6 * cell.soilFertility;
  const treeRate = 0.000045 * fertilityFactor;
  const forageRate = 0.00022 * fertilityFactor;
  const wildlifeRate = 0.00009 * fertilityFactor;

  cell.treeBiomass = closedFormLogistic(cell.treeBiomass, cell.treeCapacity, treeRate, dtS);
  cell.forageDensity = closedFormLogistic(cell.forageDensity, cell.forageCapacity, forageRate, dtS);

  const habitatRatio = cell.treeCapacity > 0 ? Math.min(1, cell.treeBiomass / (cell.treeCapacity * 0.45)) : 0;
  const effectiveWildlifeCap = Math.max(0.1, cell.wildlifeCapacity * habitatRatio);
  if (cell.wildlifePop > effectiveWildlifeCap) {
    // Wildlife migrates/declines when habitat stripped
    cell.wildlifePop = effectiveWildlifeCap + (cell.wildlifePop - effectiveWildlifeCap) * Math.exp(-0.0006 * dtS);
  } else {
    cell.wildlifePop = closedFormLogistic(cell.wildlifePop, effectiveWildlifeCap, wildlifeRate, dtS);
  }

  // Soil fertility slowly recovers toward equilibrium based on canopy cover
  const targetFertility = Math.min(1, 0.35 + 0.65 * (cell.treeBiomass / Math.max(1, cell.treeCapacity)));
  cell.soilFertility = Math.max(
    0.05,
    Math.min(1, closedFormNewtonTemp(cell.soilFertility, targetFertility, 0.00004, dtS))
  );

  cell.ambientTempK = closedFormNewtonTemp(cell.ambientTempK, targetAmbientTempK, 0.012, dtS);
}

/** Spatial diffusion between an active cell and its QuadCube neighbors (conserves total mass). */
export function diffuseS1Neighbors(cell: S1CellEcology, neighbors: S1CellEcology[], dtS: number): void {
  if (neighbors.length === 0 || dtS <= 0) return;
  const diffK = Math.min(0.08, 0.002 * dtS);
  for (const nb of neighbors) {
    const fFlux = (nb.forageDensity - cell.forageDensity) * diffK * 0.5;
    if (cell.forageDensity + fFlux >= 0 && nb.forageDensity - fFlux >= 0) {
      cell.forageDensity = Math.min(cell.forageCapacity, cell.forageDensity + fFlux);
      nb.forageDensity = Math.min(nb.forageCapacity, nb.forageDensity - fFlux);
    }
    const wFlux = (nb.wildlifePop - cell.wildlifePop) * diffK * 0.6;
    if (cell.wildlifePop + wFlux >= 0 && nb.wildlifePop - wFlux >= 0) {
      cell.wildlifePop = Math.min(cell.wildlifeCapacity, cell.wildlifePop + wFlux);
      nb.wildlifePop = Math.min(nb.wildlifeCapacity, nb.wildlifePop - wFlux);
    }
    const sFlux = (nb.soilFertility - cell.soilFertility) * diffK * 0.25;
    cell.soilFertility = Math.max(0.05, Math.min(1, cell.soilFertility + sFlux));
    nb.soilFertility = Math.max(0.05, Math.min(1, nb.soilFertility - sFlux));
  }
}

/**
 * S2 — Step coupled BiologyState & PsychologyState.
 * Returns cause of permanent death if a fatal threshold is crossed, otherwise null.
 */
export function stepS2BioPsych(
  bio: BiologyState,
  psych: PsychologyState,
  params: {
    dtS: number;
    ambientTempK: number;
    radiantHeatTempBonusK: number;
    isMoving: boolean;
    isSprinting: boolean;
    isSheltered: boolean;
    nearCompany: boolean;
    nearFire: boolean;
    inDetention: boolean;
  }
): string | null {
  const { dtS } = params;
  if (dtS <= 0) return null;

  // Stress amplifies metabolic calorie burn and heart rate without locking controls
  const stressFactor = 1 + (psych.stress / 100) * 0.45;
  const activity = params.isSprinting ? 2.6 : params.isMoving ? 1.45 : 1.0;

  // Calories (slow enough for playable realism, noticeable over minutes/hours)
  const kcalPerS = 0.048 * activity * stressFactor;
  bio.caloriesKcal = Math.max(0, bio.caloriesKcal - kcalPerS * dtS);

  // Hydration
  const heatStress = Math.max(0, (params.ambientTempK - 294) * 0.06);
  const hydrPerS = (0.011 * activity + heatStress * 0.02) * stressFactor;
  bio.hydrationPct = Math.max(0, bio.hydrationPct - hydrPerS * dtS);

  // Core temperature via Newton cooling/warming toward effective environment
  const shelterBonus = params.isSheltered ? 8.5 : 0;
  const effectiveEnvK = params.ambientTempK + shelterBonus + params.radiantHeatTempBonusK;
  // Thermoregulation tries to keep core near 310.15 K while calories remain
  const metabolicWarmth = bio.caloriesKcal > 80 ? Math.max(0, (NOMINAL_CORE_TEMP_K - effectiveEnvK) * 0.72) : 0;
  const targetCoreK = Math.max(
    285,
    Math.min(318, NOMINAL_CORE_TEMP_K + (effectiveEnvK + metabolicWarmth - NOMINAL_CORE_TEMP_K) * 0.34)
  );
  bio.coreTempK = closedFormNewtonTemp(bio.coreTempK, targetCoreK, 0.008, dtS);

  // Fatigue & sleep debt
  const fatigueDelta = (params.isSprinting ? 0.35 : params.isMoving ? 0.06 : -0.18) * dtS;
  bio.fatigue = Math.max(0, Math.min(100, bio.fatigue + fatigueDelta));

  const sleepDelta = (params.isSheltered && !params.isMoving ? -0.35 : 0.018) * dtS;
  psych.sleepDebt = Math.max(0, Math.min(100, psych.sleepDebt + sleepDelta));

  // Social need
  const socialDelta = (params.nearCompany ? -0.65 : 0.055) * dtS;
  psych.socialNeed = Math.max(0, Math.min(100, psych.socialNeed + socialDelta));

  // Stress driven by cold, low vitals, loneliness, detention; eased by fire/shelter/company
  let stressTarget = 12;
  if (bio.coreTempK < 308.5) stressTarget += (308.5 - bio.coreTempK) * 18;
  if (bio.caloriesKcal < 600) stressTarget += 25;
  if (bio.hydrationPct < 30) stressTarget += 28;
  if (psych.socialNeed > 65) stressTarget += (psych.socialNeed - 65) * 0.55;
  if (psych.sleepDebt > 60) stressTarget += (psych.sleepDebt - 60) * 0.45;
  if (params.inDetention) stressTarget += 20;
  if (params.nearFire) stressTarget -= 14;
  if (params.nearCompany) stressTarget -= 10;
  if (params.isSheltered) stressTarget -= 8;
  stressTarget = Math.max(2, Math.min(98, stressTarget));
  psych.stress = closedFormNewtonTemp(psych.stress, stressTarget, 0.04, dtS);

  // Morale
  const moraleTarget = Math.max(
    5,
    Math.min(
      100,
      78 - psych.stress * 0.45 - psych.socialNeed * 0.22 - psych.sleepDebt * 0.18 + (params.nearFire ? 10 : 0) + (params.nearCompany ? 8 : 0)
    )
  );
  psych.morale = closedFormNewtonTemp(psych.morale, moraleTarget, 0.03, dtS);

  // Heart rate derived from activity + stress
  const targetHr = 64 + (params.isSprinting ? 55 : params.isMoving ? 18 : 0) + psych.stress * 0.72;
  bio.heartRateBpm = Math.round(closedFormNewtonTemp(bio.heartRateBpm, targetHr, 0.25, dtS));

  // Fatal threshold damage
  if (bio.caloriesKcal <= 0) bio.bloodIntegrity -= 1.8 * dtS;
  if (bio.hydrationPct <= 0) bio.bloodIntegrity -= 2.4 * dtS;
  if (bio.coreTempK < 305.0) bio.bloodIntegrity -= (305.0 - bio.coreTempK) * 0.65 * dtS;
  if (bio.coreTempK > 313.8) bio.bloodIntegrity -= (bio.coreTempK - 313.8) * 0.9 * dtS;
  bio.bloodIntegrity = Math.max(0, Math.min(100, bio.bloodIntegrity));

  if (bio.coreTempK <= HYPOTHERMIA_FATAL_K) return "Fatal Hypothermia";
  if (bio.coreTempK >= HYPERTHERMIA_FATAL_K) return "Fatal Hyperthermia";
  if (bio.bloodIntegrity <= 0) {
    if (bio.hydrationPct <= 0) return "Severe Dehydration";
    if (bio.caloriesKcal <= 0) return "Starvation & Organ Failure";
    if (bio.coreTempK < 306) return "Exposure & Hypothermia";
    return "Critical Blood Loss / Trauma";
  }

  return null;
}

/**
 * S3 — Micro Hearth Thermal & Material Chemistry.
 * Enforces moisture evaporation barrier below 373 K, 573 K wood ignition,
 * inverse-square radiant heat output, food cooking -> charring curve, and
 * exact fuel mass -> ash conservation.
 */
export function stepS3Hearth(
  hearth: S3HearthState,
  ambientTempK: number,
  dtS: number,
  stokingBoost = 0
): S3ConservationDelta {
  const delta: S3ConservationDelta = {
    fuelConsumedKg: 0,
    ashCreatedKg: 0,
    moistureEvaporatedKg: 0,
    energyReleasedMJ: 0,
    biomassHarvestedKg: 0
  };
  if (dtS <= 0) return delta;

  if (hearth.fuelMassKg <= 0.0001) {
    hearth.ignited = false;
    hearth.burnRateKgPerS = 0;
    hearth.radiantHeatWatts = 0;
    hearth.temperatureK = closedFormNewtonTemp(hearth.temperatureK, ambientTempK, 0.08, dtS);
    return delta;
  }

  if (hearth.ignited) {
    // Active combustion + moisture evaporation penalty
    const moisturePenalty = 1 - Math.min(0.6, hearth.moisturePct / 150);
    if (hearth.moisturePct > 0.05) {
      const evapPct = Math.min(hearth.moisturePct, (5.5 + stokingBoost * 4) * dtS);
      delta.moistureEvaporatedKg = hearth.fuelMassKg * (evapPct / 100) * 0.12;
      hearth.moisturePct = Math.max(0, hearth.moisturePct - evapPct);
    }

    const burnRate = Math.max(0.0004, (0.0016 + stokingBoost * 0.0012) * (0.75 + 0.25 * moisturePenalty));
    const burned = Math.min(hearth.fuelMassKg, burnRate * dtS);
    hearth.fuelMassKg = Math.max(0, hearth.fuelMassKg - burned);
    const ash = burned * 0.08; // 8% solid mineral ash mass, 92% exhaust gas
    hearth.ashMassKg += ash;
    hearth.burnRateKgPerS = burned / dtS;

    const targetTemp = (hearth.moisturePct > 12 ? 490 : 860) + stokingBoost * 110;
    hearth.temperatureK = closedFormNewtonTemp(hearth.temperatureK, targetTemp, 0.22, dtS);
    hearth.radiantHeatWatts = Math.max(
      0,
      burned / dtS * WOOD_ENERGY_MJ_PER_KG * 1_000_000 * 0.18 * moisturePenalty
    );

    delta.fuelConsumedKg = burned;
    delta.ashCreatedKg = ash;
    delta.energyReleasedMJ = burned * WOOD_ENERGY_MJ_PER_KG * moisturePenalty;

    if (hearth.fuelMassKg <= 0.0001) {
      hearth.ignited = false;
      hearth.burnRateKgPerS = 0;
      hearth.radiantHeatWatts = 0;
    }
  } else {
    // Non-ignited stoking/heating: moisture evaporates before passing 373 K easily toward 573 K ignition
    if (stokingBoost > 0) {
      if (hearth.temperatureK >= WATER_BOIL_TEMP_K - 20 && hearth.moisturePct > 0.1) {
        const evapPct = Math.min(hearth.moisturePct, 18 * stokingBoost * dtS);
        delta.moistureEvaporatedKg = hearth.fuelMassKg * (evapPct / 100) * 0.12;
        hearth.moisturePct = Math.max(0, hearth.moisturePct - evapPct);
      }
      const heatRate = hearth.moisturePct > 20 ? 28 : 95;
      hearth.temperatureK = Math.min(920, hearth.temperatureK + heatRate * stokingBoost * dtS);
      if (hearth.temperatureK >= WOOD_IGNITION_TEMP_K && hearth.moisturePct <= 22) {
        hearth.ignited = true;
      }
    } else {
      hearth.temperatureK = closedFormNewtonTemp(hearth.temperatureK, ambientTempK, 0.05, dtS);
    }
    hearth.burnRateKgPerS = 0;
    hearth.radiantHeatWatts = 0;
  }

  // Cooking thermal curve: raw -> cooked -> charred
  if (hearth.cookingItem !== "none" && hearth.temperatureK > 350) {
    const cookRate = ((hearth.temperatureK - 340) / 520) * 0.085;
    hearth.cookProgress = Math.min(1.6, hearth.cookProgress + cookRate * dtS);
    if (hearth.cookProgress >= CHARRED_PROGRESS_MIN) {
      hearth.cookingItem = "charred";
    } else if (hearth.cookProgress >= COOKED_PROGRESS_MIN) {
      hearth.cookingItem = "cooked";
    }
  }

  return delta;
}

/** Inverse-square radiant temperature bonus at distance d (meters) from a hearth. */
export function computeRadiantHeatTempBonusK(radiantHeatWatts: number, distanceM: number): number {
  if (radiantHeatWatts <= 1) return 0;
  const clampedDist = Math.max(0.75, distanceM);
  const intensity = radiantHeatWatts / (4 * Math.PI * clampedDist * clampedDist);
  return Math.min(28, intensity * 0.045);
}

/** Compute stress-induced aim tremor magnitude (radians). */
export function computeStressTremor(stress: number, sleepDebt: number): number {
  return ((stress / 100) * 0.012 + (sleepDebt / 100) * 0.008);
}

export function createInitialHearthState(stationId: string, fuelMassKg = 4.8, moisturePct = 14): S3HearthState {
  return {
    stationId,
    fuelMassKg,
    moisturePct,
    temperatureK: 680,
    ignited: true,
    burnRateKgPerS: 0.0016,
    radiantHeatWatts: 4200,
    cookingItem: "none",
    cookProgress: 0,
    ashMassKg: 0.1
  };
}
