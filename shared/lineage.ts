/**
 * Shared biology, psychology, skill telemetry, lineage cards, death records,
 * and wake-up summary types.
 */
import { NOMINAL_CORE_TEMP_K } from "./config";
import { Vec3i64JSON } from "./coords";

export type EntityKind = "human" | "shadow_bot" | "botman" | "ai_child";

export type ItemKind = "wood" | "berries" | "cooked_food" | "charred_food" | "water_flask" | "tool_flint" | "token";

export interface InventoryItem {
  kind: ItemKind;
  qty: number;
  massKg: number; // exact conserved mass per stack
  moisturePct?: number; // for wood
}

export interface BiologyState {
  caloriesKcal: number; // nominal ~2200, max 3000, fatal <= 0
  hydrationPct: number; // 0..100, fatal <= 0
  coreTempK: number; // nominal 310.15 K (37 C)
  bloodIntegrity: number; // 0..100, fatal <= 0
  fatigue: number; // 0..100
  heartRateBpm: number; // derived from activity + stress
}

export interface PsychologyState {
  stress: number; // 0..100
  socialNeed: number; // 0..100 (higher = lonelier)
  sleepDebt: number; // 0..100
  morale: number; // 0..100
}

export interface SkillProfile {
  foragingRhythm: number; // 0..1 moving average
  firecraftPrecision: number; // 0..1
  rangeAccuracy: number; // 0..1
  lawfulness: number; // 0..1
  samples: number;
}

export interface LineageCard {
  id: string;
  name: string;
  familyName: string;
  status: "AI_CHILD" | "READY_YOUNG_ADULT" | "CLAIMED";
  parentIds: string[];
  parentNames: string[];
  createdAtMs: number;
  maturesAtMs: number;
  skills: SkillProfile;
  temperament: PsychologyState;
  homePos: Vec3i64JSON;
}

export interface DeathRecord {
  id: string;
  entityId: string;
  name: string;
  familyName: string;
  kind: EntityKind;
  cause: string;
  timestampMs: number;
  worldTimeS: number;
  pos: Vec3i64JSON;
  finalVitals: BiologyState;
  finalPsych: PsychologyState;
  estateId: string;
  inheritedItems: number;
}

export interface EstateDrop {
  id: string;
  ownerId: string;
  ownerName: string;
  pos: Vec3i64JSON;
  createdAtMs: number;
  items: InventoryItem[];
  coins: number;
}

export interface WakeUpSummary {
  entityId: string;
  name: string;
  offlineDurationS: number;
  actionsTaken: string[];
  legalIncidents: string[];
  vitalDeltas: {
    caloriesKcal: number;
    hydrationPct: number;
    coreTempK: number;
    bloodIntegrity: number;
  };
  psychDeltas: {
    stress: number;
    socialNeed: number;
    sleepDebt: number;
    morale: number;
  };
}

export function createInitialBiology(): BiologyState {
  return {
    caloriesKcal: 2150,
    hydrationPct: 92,
    coreTempK: NOMINAL_CORE_TEMP_K,
    bloodIntegrity: 100,
    fatigue: 8,
    heartRateBpm: 72
  };
}

export function createInitialPsychology(seedOffset = 0): PsychologyState {
  const s = (n: number) => ((Math.sin(seedOffset * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1;
  return {
    stress: Math.round(12 + s(1) * 18),
    socialNeed: Math.round(25 + s(2) * 28),
    sleepDebt: Math.round(8 + s(3) * 15),
    morale: Math.round(62 + s(4) * 24)
  };
}

export function createInitialSkills(seedOffset = 0): SkillProfile {
  const s = (n: number) => ((Math.sin(seedOffset * 9.13 + n * 41.7) * 19531.3) % 1 + 1) % 1;
  return {
    foragingRhythm: Number((0.38 + s(1) * 0.32).toFixed(3)),
    firecraftPrecision: Number((0.35 + s(2) * 0.35).toFixed(3)),
    rangeAccuracy: Number((0.32 + s(3) * 0.38).toFixed(3)),
    lawfulness: Number((0.68 + s(4) * 0.28).toFixed(3)),
    samples: 1
  };
}

export function updateMovingSkill(profile: SkillProfile, key: keyof Omit<SkillProfile, "samples">, sample: number): void {
  const clamped = Math.max(0, Math.min(1, sample));
  const alpha = Math.max(0.08, 1 / Math.min(20, profile.samples + 1));
  profile[key] = Number((profile[key] * (1 - alpha) + clamped * alpha).toFixed(4));
  profile.samples += 1;
}

export function getItemUnitMassKg(kind: ItemKind): number {
  switch (kind) {
    case "wood":
      return 1.2;
    case "berries":
      return 0.25;
    case "cooked_food":
      return 0.22;
    case "charred_food":
      return 0.14;
    case "water_flask":
      return 0.5;
    case "tool_flint":
      return 0.4;
    case "token":
      return 0.02;
  }
}
