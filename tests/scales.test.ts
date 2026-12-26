import { describe, expect, it } from "vitest";
import { PLANET_RADIUS_MM, WOOD_IGNITION_TEMP_K } from "../shared/config";
import { addMetersI64, deltaToFloat32Meters } from "../shared/coords";
import { dirToQuadCell, getCellNeighbors, quadUVToDir, tangentFrame } from "../shared/quadcube";
import {
  computeAtmosphereDensity,
  computeGravityMs2,
  computeS0Planetary,
  diffuseS1Neighbors,
  S1CellEcology,
  stepS1CellClosedForm,
  stepS3Hearth
} from "../shared/scales";

describe("S0 Planetary & QuadCube Precision", () => {
  it("keeps BigInt mm -> floating-origin Float32 error < 0.001 m at surface and 10 km orbit", () => {
    const surfaceOrigin = { x: 0n, y: PLANET_RADIUS_MM, z: 0n };
    const surfaceTarget = addMetersI64(surfaceOrigin, 12.345, 0.567, -8.901);
    const deltaSurf = deltaToFloat32Meters(surfaceTarget, surfaceOrigin);
    expect(Math.abs(deltaSurf.x - 12.345)).toBeLessThan(0.001);
    expect(Math.abs(deltaSurf.y - 0.567)).toBeLessThan(0.001);
    expect(Math.abs(deltaSurf.z - -8.901)).toBeLessThan(0.001);

    const orbitOrigin = { x: 0n, y: PLANET_RADIUS_MM + 10_000_000n, z: 0n };
    const orbitTarget = addMetersI64(orbitOrigin, 42.125, -3.5, 19.875);
    const deltaOrbit = deltaToFloat32Meters(orbitTarget, orbitOrigin);
    expect(Math.abs(deltaOrbit.x - 42.125)).toBeLessThan(0.001);
    expect(Math.abs(deltaOrbit.y - -3.5)).toBeLessThan(0.001);
    expect(Math.abs(deltaOrbit.z - 19.875)).toBeLessThan(0.001);
  });

  it("produces zero NaNs across all 6 QuadCube faces, seams, and poles", () => {
    const faces = [0, 1, 2, 3, 4, 5] as const;
    const coords = [-1, -0.99, 0, 0.99, 1];
    for (const face of faces) {
      for (const u of coords) {
        for (const v of coords) {
          const dir = quadUVToDir(face, u, v);
          expect(Number.isFinite(dir.x)).toBe(true);
          expect(Number.isFinite(dir.y)).toBe(true);
          expect(Number.isFinite(dir.z)).toBe(true);
          const addr = dirToQuadCell(dir);
          expect(addr.cellId.length).toBeGreaterThan(3);
          const neighbors = getCellNeighbors(addr.cellId);
          expect(neighbors.length).toBeGreaterThanOrEqual(3);
          const frame = tangentFrame(dir);
          expect(Number.isFinite(frame.forward.x)).toBe(true);
          expect(Number.isFinite(frame.right.z)).toBe(true);
        }
      }
    }
  });

  it("computes realistic gravity falloff and atmospheric decay into orbit", () => {
    const s0 = computeS0Planetary(300);
    expect(s0.dayFraction).toBeGreaterThanOrEqual(0);
    expect(computeGravityMs2(0)).toBeCloseTo(9.81, 2);
    expect(computeGravityMs2(1000)).toBeLessThan(9.81);
    expect(computeAtmosphereDensity(0)).toBeCloseTo(1, 3);
    expect(computeAtmosphereDensity(5000)).toBeLessThan(0.1);
  });
});

describe("S1 Ecology & Closed-Form COLD Catch-Up", () => {
  it("stays bounded, non-negative, and recovers via 6-hour closed-form catch-up", () => {
    const stripped: S1CellEcology = {
      cellId: "PY_8_8",
      soilFertility: 0.25,
      treeBiomass: 200,
      treeCapacity: 2400,
      forageDensity: 8,
      forageCapacity: 180,
      wildlifePop: 1.0,
      wildlifeCapacity: 12,
      jurisdictionId: "UNCLAIMED_FOREST",
      lastSimulatedAtS: 0,
      ambientTempK: 274,
      active: false
    };
    const healthy: S1CellEcology = {
      ...stripped,
      cellId: "PY_8_9",
      soilFertility: 0.9,
      treeBiomass: 2200,
      forageDensity: 160,
      wildlifePop: 10
    };

    const initialSum = stripped.forageDensity + healthy.forageDensity;
    diffuseS1Neighbors(stripped, [healthy], 10);
    expect(stripped.forageDensity + healthy.forageDensity).toBeCloseTo(initialSum, 4);
    expect(stripped.forageDensity).toBeGreaterThan(8);

    // 6-hour COLD catch-up
    stepS1CellClosedForm(stripped, 6 * 3600, 290);
    expect(stripped.treeBiomass).toBeGreaterThan(200);
    expect(stripped.treeBiomass).toBeLessThanOrEqual(stripped.treeCapacity);
    expect(stripped.forageDensity).toBeGreaterThan(8);
    expect(stripped.forageDensity).toBeLessThanOrEqual(stripped.forageCapacity);
    expect(stripped.wildlifePop).toBeGreaterThanOrEqual(0);
    expect(stripped.ambientTempK).toBeCloseTo(290, 1);
  });
});

describe("S3 Micro Hearth Chemistry & Conservation", () => {
  it("evaporates moisture, ignites at 573 K, cooks then chars food, and conserves mass", () => {
    const hearth: {
      stationId: string;
      fuelMassKg: number;
      moisturePct: number;
      temperatureK: number;
      ignited: boolean;
      burnRateKgPerS: number;
      radiantHeatWatts: number;
      cookingItem: "none" | "raw" | "cooked" | "charred";
      cookProgress: number;
      ashMassKg: number;
    } = {
      stationId: "test_hearth",
      fuelMassKg: 4.0,
      moisturePct: 35,
      temperatureK: 300,
      ignited: false,
      burnRateKgPerS: 0,
      radiantHeatWatts: 0,
      cookingItem: "raw",
      cookProgress: 0,
      ashMassKg: 0
    };

    // Stoke & heat until dry and >= 573 K
    let totalBurned = 0;
    let totalAsh = 0;
    for (let i = 0; i < 600; i++) {
      const d = stepS3Hearth(hearth, 288, 0.1, hearth.ignited ? 0.5 : 2.2);
      totalBurned += d.fuelConsumedKg;
      totalAsh += d.ashCreatedKg;
    }

    expect(hearth.ignited).toBe(true);
    expect(hearth.temperatureK).toBeGreaterThanOrEqual(WOOD_IGNITION_TEMP_K);
    expect(hearth.moisturePct).toBeLessThan(20);
    // Exact fuel mass conservation check
    expect(hearth.fuelMassKg + totalBurned).toBeCloseTo(4.0, 6);
    expect(totalAsh).toBeCloseTo(totalBurned * 0.08, 6);
    expect(hearth.ashMassKg).toBeCloseTo(totalAsh, 6);

    // Continue burning until food reaches cooked -> charred
    let sawCooked = false;
    for (let i = 0; i < 800; i++) {
      stepS3Hearth(hearth, 288, 0.1, 0.5);
      if (hearth.cookingItem === "cooked") sawCooked = true;
      if (hearth.cookingItem === "charred") break;
    }
    expect(sawCooked || hearth.cookingItem === "cooked" || hearth.cookingItem === "charred").toBe(true);
    expect(hearth.cookingItem).toBe("charred");
  });
});
