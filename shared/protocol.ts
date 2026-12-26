/**
 * Typed WebSocket client <-> server protocol messages for TrueDay Phase 0.
 */
import { Vec3f, Vec3i64JSON } from "./coords";
import { JurisdictionId, LegalReputation, PenaltyState, StatuteCode, WitnessReport } from "./governance";
import {
  BiologyState,
  DeathRecord,
  EntityKind,
  EstateDrop,
  InventoryItem,
  LineageCard,
  PsychologyState,
  SkillProfile,
  WakeUpSummary
} from "./lineage";
import { S0PlanetaryState, S1CellEcology, S3HearthState, ScaleTier } from "./scales";

export type StationKind = "hearth" | "craft_bench" | "shelter" | "precision_range";

export interface WorldStationSnapshot {
  id: string;
  kind: StationKind;
  name: string;
  pos: Vec3i64JSON;
  ownerId: string;
  ownerName: string;
  jurisdictionId: JurisdictionId;
  hearth?: S3HearthState;
  activeUserId?: string | null;
}

export interface EntitySnapshot {
  id: string;
  name: string;
  familyName: string;
  kind: EntityKind;
  pos: Vec3i64JSON;
  yaw: number;
  pitch: number;
  up: Vec3f;
  isMoving: boolean;
  isSprinting: boolean;
  orbitMode: boolean;
  jurisdictionId: JurisdictionId;
  activeScale: ScaleTier;
  bio: BiologyState;
  psych: PsychologyState;
  skills: SkillProfile;
  inventory: InventoryItem[];
  coins: number;
  penalty: PenaltyState;
  interactingStationId: string | null;
  chatBubble?: { text: string; expiresAtMs: number } | null;
}

export interface LobbyTelemetry {
  worldTimeS: number;
  dayFraction: number;
  ambientTempK: number;
  humansCount: number;
  shadowBotsCount: number;
  botmenCount: number;
  childrenCount: number;
  activeCellsCount: number;
  coldCellsCount: number;
  activeS3Count: number;
  townCharterStatus: string;
  lineageCards: LineageCard[];
  canResume: boolean;
  resumeName?: string;
  recentDeaths: DeathRecord[];
}

export interface WorldSnapshot {
  tick: number;
  serverTimeMs: number;
  s0: S0PlanetaryState;
  youId: string | null;
  entities: EntitySnapshot[];
  stations: WorldStationSnapshot[];
  estates: EstateDrop[];
  activeCell?: S1CellEcology;
  scaleCounts: { s0: number; s1Active: number; s1Cold: number; s2: number; s3: number };
  telemetry: LobbyTelemetry;
}

export type ClientMessage =
  | { type: "HELLO"; sessionToken: string }
  | { type: "ARRIVE_NEWCOMER"; name: string; familyName?: string }
  | { type: "CLAIM_LINEAGE"; cardId: string; customName?: string }
  | { type: "RESUME_CHARACTER" }
  | {
      type: "INPUT";
      forward: number;
      strafe: number;
      yaw: number;
      pitch: number;
      sprint: boolean;
      jump: boolean;
      orbitMode: boolean;
    }
  | { type: "INTERACT_S3"; stationId: string | null }
  | {
      type: "S3_ACTION";
      stationId: string;
      action: "stoke" | "add_wood" | "ignite" | "place_food" | "take_food" | "craft_tool" | "precision_shot";
      timing?: number;
    }
  | { type: "PLACE_STRUCTURE"; kind: "hearth" | "shelter" }
  | { type: "FORAGE" }
  | { type: "CONSUME_ITEM"; kind: "berries" | "cooked_food" | "water_flask" }
  | { type: "TAKE_ESTATE"; estateId: string }
  | { type: "COMMIT_TEST_CRIME"; statute: StatuteCode }
  | { type: "CHAT"; text: string }
  | { type: "OPEN_LEDGER" }
  | { type: "SIGN_OFF" }
  | {
      type: "DEBUG_ACTION";
      action: "FAST_FORWARD_CHILD" | "SPAWN_CHILD" | "FORCE_DEATH_TEST" | "INSPECT_STATE" | "FAST_FORWARD_COLD";
    }
  | { type: "PING"; clientTimeMs: number };

export type ServerMessage =
  | { type: "WELCOME"; sessionToken: string; playerId: string | null; lobby: LobbyTelemetry }
  | { type: "SNAPSHOT"; snapshot: WorldSnapshot }
  | { type: "CHAT_MSG"; senderId: string; senderName: string; text: string; distanceM: number; timestampMs: number }
  | { type: "LEDGER_STATE"; reports: WitnessReport[]; reputations: LegalReputation[] }
  | { type: "WAKE_UP_REEL"; summary: WakeUpSummary }
  | { type: "AUTOPSY_REPORT"; record: DeathRecord }
  | { type: "EVENT_TOAST"; level: "info" | "warn" | "danger" | "good"; message: string }
  | { type: "DEBUG_INSPECT"; payload: Record<string, unknown> }
  | { type: "PONG"; clientTimeMs: number; serverTimeMs: number };
