/**
 * Jurisdiction zones, legal charter rules, witness evidence, and bounded penalties.
 */
import { TOWN_CHARTER_RADIUS_M } from "./config";
import { Vec3f } from "./coords";
import { angularDistanceMeters, TOWN_CENTER_DIR } from "./terrain";

export type JurisdictionId = "FOUNDERS_CHARTER" | "UNCLAIMED_FOREST";

export type StatuteCode = "THEFT" | "ASSAULT" | "ARSON";

export type PenaltyType = "FINE" | "DETENTION" | "BANISHMENT";

export interface CharterStatute {
  code: StatuteCode;
  title: string;
  description: string;
  fineCoins: number;
  detentionSeconds: number;
  banishmentSeconds: number;
}

export const FOUNDERS_STATUTES: CharterStatute[] = [
  {
    code: "THEFT",
    title: "No Theft of Owned Property",
    description: "Taking items owned by another citizen or household inside the Charter boundary.",
    fineCoins: 15,
    detentionSeconds: 45,
    banishmentSeconds: 0
  },
  {
    code: "ASSAULT",
    title: "No Unprovoked Assault",
    description: "Inflicting deliberate physical harm on another citizen inside the Charter boundary.",
    fineCoins: 25,
    detentionSeconds: 45,
    banishmentSeconds: 90
  },
  {
    code: "ARSON",
    title: "No Reckless Arson inside Town",
    description: "Igniting unauthorized reckless fires endangering Town structures.",
    fineCoins: 30,
    detentionSeconds: 45,
    banishmentSeconds: 90
  }
];

export interface WitnessReport {
  id: string;
  timestampMs: number;
  jurisdictionId: JurisdictionId;
  statute: StatuteCode;
  offenderId: string;
  offenderName: string;
  witnessId: string;
  witnessName: string;
  witnessKind: "human" | "shadow_bot" | "botman";
  distanceM: number;
  summary: string;
  penalty: PenaltyType;
  penaltyAmount: number;
  resolved: boolean;
}

export interface PenaltyState {
  activeType: PenaltyType | null;
  expiresAtMs: number;
  reason: string;
}

export interface LegalReputation {
  entityId: string;
  name: string;
  standing: number; // 0..100, starts at 100
  infractions: number;
  finesPaid: number;
}

export function getJurisdictionAtDir(dir: Vec3f): JurisdictionId {
  const dist = angularDistanceMeters(dir, TOWN_CENTER_DIR);
  return dist <= TOWN_CHARTER_RADIUS_M ? "FOUNDERS_CHARTER" : "UNCLAIMED_FOREST";
}

export function getStatute(code: StatuteCode): CharterStatute {
  return FOUNDERS_STATUTES.find((s) => s.code === code) ?? FOUNDERS_STATUTES[0];
}
