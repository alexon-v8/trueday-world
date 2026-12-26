/**
 * Atomic local disk persistence (data/world-state.json via .tmp rename).
 * Survives restarts without external database servers.
 */
import fs from "node:fs";
import path from "node:path";
import { Vec3i64JSON } from "../shared/coords";
import { LegalReputation, PenaltyState, WitnessReport } from "../shared/governance";
import {
  BiologyState,
  DeathRecord,
  EntityKind,
  EstateDrop,
  InventoryItem,
  LineageCard,
  PsychologyState,
  SkillProfile
} from "../shared/lineage";
import { S1CellEcology, S3HearthState, ScaleTier } from "../shared/scales";
import { StationKind } from "../shared/protocol";

export interface PersistedEntity {
  id: string;
  sessionToken?: string;
  name: string;
  familyName: string;
  kind: EntityKind;
  pos: Vec3i64JSON;
  yaw: number;
  pitch: number;
  bio: BiologyState;
  psych: PsychologyState;
  skills: SkillProfile;
  inventory: InventoryItem[];
  coins: number;
  penalty: PenaltyState;
  activeScale: ScaleTier;
  offlineSinceMs?: number;
  offlineBaselineBio?: BiologyState;
  offlineBaselinePsych?: PsychologyState;
  offlineActions?: string[];
  offlineLegal?: string[];
}

export interface PersistedStation {
  id: string;
  kind: StationKind;
  name: string;
  pos: Vec3i64JSON;
  ownerId: string;
  ownerName: string;
  jurisdictionId: "FOUNDERS_CHARTER" | "UNCLAIMED_FOREST";
  hearth?: S3HearthState;
}

export interface PersistedWorldState {
  version: number;
  savedAtMs: number;
  worldTimeS: number;
  tick: number;
  cells: S1CellEcology[];
  entities: PersistedEntity[];
  stations: PersistedStation[];
  estates: EstateDrop[];
  reports: WitnessReport[];
  reputations: LegalReputation[];
  lineageCards: LineageCard[];
  deathRecords: DeathRecord[];
  pendingAutopsies: Record<string, DeathRecord>;
}

export class PersistenceManager {
  private readonly filePath: string;
  private readonly tmpPath: string;

  constructor(dataDir = process.env.TRUEDAY_DATA_DIR || path.resolve(process.cwd(), "data")) {
    this.filePath = path.join(dataDir, "world-state.json");
    this.tmpPath = `${this.filePath}.tmp`;
  }

  public getFilePath(): string {
    return this.filePath;
  }

  public save(state: PersistedWorldState): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const serialized = JSON.stringify(state);
    fs.writeFileSync(this.tmpPath, serialized, "utf8");
    fs.renameSync(this.tmpPath, this.filePath);
  }

  public load(): PersistedWorldState | null {
    try {
      if (!fs.existsSync(this.filePath)) return null;
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as PersistedWorldState;
      if (!parsed || typeof parsed.worldTimeS !== "number") return null;
      return parsed;
    } catch {
      return null;
    }
  }
}
