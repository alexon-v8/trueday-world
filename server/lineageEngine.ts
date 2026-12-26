/**
 * Lineage Engine:
 *  - Seeds 12 autonomous Botmen on first boot around Founders' Town, Forest, and Spring.
 *  - Dynamically targets max(4, 12 - humanCount) Botmen as humans join.
 *  - Manages AI Childhood skill/temperament absorption -> READY_YOUNG_ADULT claimable cards.
 *  - Creates persistent EstateDrops & forensic DeathRecords on permanent death.
 */
import { CHILD_MATURATION_SECONDS, INITIAL_BOTMEN_COUNT, MIN_BOTMEN_COUNT } from "../shared/config";
import { serializeVec3i64, Vec3i64 } from "../shared/coords";
import {
  BiologyState,
  createInitialBiology,
  createInitialPsychology,
  createInitialSkills,
  DeathRecord,
  EstateDrop,
  InventoryItem,
  LineageCard,
  PsychologyState,
  SkillProfile
} from "../shared/lineage";
import { townLocalToSurfacePos } from "../shared/terrain";

const BOTMAN_NAMES = [
  ["Alden", "Voss"],
  ["Mara", "Keene"],
  ["Torin", "Hale"],
  ["Sera", "Lind"],
  ["Caleb", "Rowe"],
  ["Nadia", "Frost"],
  ["Bram", "Olsen"],
  ["Elena", "Shaw"],
  ["Gideon", "Marsh"],
  ["Linnea", "Kerr"],
  ["Owen", "Thorn"],
  ["Clara", "Bell"]
] as const;

const CHILD_NAMES = ["Pip", "Wren", "Juno", "Milo", "Tamsin", "Rowan", "Lark", "Soren", "Vera", "Callum"];

export interface SeededBotmanSpec {
  id: string;
  name: string;
  familyName: string;
  pos: Vec3i64;
  bio: BiologyState;
  psych: PsychologyState;
  skills: SkillProfile;
  inventory: InventoryItem[];
  coins: number;
}

export class LineageEngine {
  public lineageCards: LineageCard[] = [];
  public deathRecords: DeathRecord[] = [];
  public estates: EstateDrop[] = [];
  public pendingAutopsies = new Map<string, DeathRecord>();
  private idCounter = 1;

  constructor(initial?: {
    lineageCards?: LineageCard[];
    deathRecords?: DeathRecord[];
    estates?: EstateDrop[];
    pendingAutopsies?: Record<string, DeathRecord>;
  }) {
    if (initial?.lineageCards) this.lineageCards = initial.lineageCards;
    if (initial?.deathRecords) this.deathRecords = initial.deathRecords;
    if (initial?.estates) this.estates = initial.estates;
    if (initial?.pendingAutopsies) {
      for (const [k, v] of Object.entries(initial.pendingAutopsies)) {
        this.pendingAutopsies.set(k, v);
      }
    }
  }

  public getTargetBotmenCount(humanCount: number): number {
    return Math.max(MIN_BOTMEN_COUNT, INITIAL_BOTMEN_COUNT - humanCount);
  }

  public createInitialBotmen(): SeededBotmanSpec[] {
    const out: SeededBotmanSpec[] = [];
    for (let i = 0; i < INITIAL_BOTMEN_COUNT; i++) {
      const [name, familyName] = BOTMAN_NAMES[i % BOTMAN_NAMES.length];
      const angle = (i / INITIAL_BOTMEN_COUNT) * Math.PI * 2;
      // Place 8 in Founders' Town ring and 4 along the Forest/Spring edge
      const radiusM = i < 8 ? 10 + (i % 3) * 8 : 34 + (i % 2) * 14;
      const pos = townLocalToSurfacePos(Math.cos(angle) * radiusM, Math.sin(angle) * radiusM, 0);
      out.push({
        id: `botman_${i + 1}`,
        name,
        familyName,
        pos,
        bio: createInitialBiology(),
        psych: createInitialPsychology(i + 1),
        skills: createInitialSkills(i + 1),
        inventory: [
          { kind: "wood", qty: 3, massKg: 3.6, moisturePct: 16 },
          { kind: "berries", qty: 4, massKg: 1.0 },
          { kind: "water_flask", qty: 2, massKg: 1.0 }
        ],
        coins: 25
      });
    }
    return out;
  }

  public spawnChildCard(
    nowMs: number,
    parentId: string,
    parentName: string,
    familyName: string,
    parentSkills: SkillProfile,
    parentPsych: PsychologyState,
    homePos: Vec3i64,
    maturationSeconds = CHILD_MATURATION_SECONDS
  ): LineageCard {
    const childName = CHILD_NAMES[this.idCounter % CHILD_NAMES.length];
    const card: LineageCard = {
      id: `child_${this.idCounter++}_${Math.floor(nowMs % 100000)}`,
      name: childName,
      familyName,
      status: "AI_CHILD",
      parentIds: [parentId],
      parentNames: [parentName],
      createdAtMs: nowMs,
      maturesAtMs: nowMs + maturationSeconds * 1000,
      skills: {
        foragingRhythm: Number(Math.max(0.25, Math.min(0.95, parentSkills.foragingRhythm * 0.92)).toFixed(3)),
        firecraftPrecision: Number(Math.max(0.25, Math.min(0.95, parentSkills.firecraftPrecision * 0.92)).toFixed(3)),
        rangeAccuracy: Number(Math.max(0.25, Math.min(0.95, parentSkills.rangeAccuracy * 0.92)).toFixed(3)),
        lawfulness: Number(Math.max(0.3, Math.min(0.99, parentSkills.lawfulness)).toFixed(3)),
        samples: 2
      },
      temperament: { ...parentPsych },
      homePos: serializeVec3i64(homePos)
    };
    this.lineageCards.push(card);
    if (this.lineageCards.length > 16) {
      const idx = this.lineageCards.findIndex((c) => c.status === "CLAIMED");
      if (idx >= 0) this.lineageCards.splice(idx, 1);
    }
    return card;
  }

  public tickChildren(nowMs: number): LineageCard[] {
    const newlyReady: LineageCard[] = [];
    for (const card of this.lineageCards) {
      if (card.status === "AI_CHILD" && nowMs >= card.maturesAtMs) {
        card.status = "READY_YOUNG_ADULT";
        newlyReady.push(card);
      }
    }
    return newlyReady;
  }

  public absorbSkillIntoChild(cardId: string, mentorSkills: SkillProfile, mentorPsych: PsychologyState): void {
    const card = this.lineageCards.find((c) => c.id === cardId && c.status === "AI_CHILD");
    if (!card) return;
    card.skills.foragingRhythm = Number((card.skills.foragingRhythm * 0.96 + mentorSkills.foragingRhythm * 0.04).toFixed(3));
    card.skills.firecraftPrecision = Number((card.skills.firecraftPrecision * 0.96 + mentorSkills.firecraftPrecision * 0.04).toFixed(3));
    card.skills.rangeAccuracy = Number((card.skills.rangeAccuracy * 0.96 + mentorSkills.rangeAccuracy * 0.04).toFixed(3));
    card.skills.lawfulness = Number((card.skills.lawfulness * 0.96 + mentorSkills.lawfulness * 0.04).toFixed(3));
    card.temperament.stress = Math.round(card.temperament.stress * 0.97 + mentorPsych.stress * 0.03);
    card.temperament.morale = Math.round(card.temperament.morale * 0.97 + mentorPsych.morale * 0.03);
  }

  public fastForwardChild(nowMs: number): LineageCard | null {
    const child = this.lineageCards.find((c) => c.status === "AI_CHILD");
    if (!child) return null;
    child.maturesAtMs = nowMs;
    child.status = "READY_YOUNG_ADULT";
    return child;
  }

  public claimYoungAdult(cardId: string): LineageCard | null {
    const card = this.lineageCards.find((c) => c.id === cardId && c.status === "READY_YOUNG_ADULT");
    if (!card) return null;
    card.status = "CLAIMED";
    return card;
  }

  public recordPermanentDeath(
    nowMs: number,
    worldTimeS: number,
    entity: {
      id: string;
      sessionToken?: string;
      name: string;
      familyName: string;
      kind: DeathRecord["kind"];
      pos: Vec3i64;
      bio: BiologyState;
      psych: PsychologyState;
      inventory: InventoryItem[];
      coins: number;
    },
    cause: string
  ): { record: DeathRecord; estate: EstateDrop } {
    const estateId = `estate_${this.idCounter++}_${Math.floor(nowMs % 100000)}`;
    const estate: EstateDrop = {
      id: estateId,
      ownerId: entity.id,
      ownerName: entity.name,
      pos: serializeVec3i64(entity.pos),
      createdAtMs: nowMs,
      items: entity.inventory.map((it) => ({ ...it })),
      coins: entity.coins
    };
    this.estates.push(estate);
    if (this.estates.length > 30) this.estates.shift();

    const record: DeathRecord = {
      id: `death_${this.idCounter++}`,
      entityId: entity.id,
      name: entity.name,
      familyName: entity.familyName,
      kind: entity.kind,
      cause,
      timestampMs: nowMs,
      worldTimeS,
      pos: serializeVec3i64(entity.pos),
      finalVitals: { ...entity.bio },
      finalPsych: { ...entity.psych },
      estateId,
      inheritedItems: entity.inventory.reduce((s, i) => s + i.qty, 0)
    };
    this.deathRecords.push(record);
    if (this.deathRecords.length > 25) this.deathRecords.shift();

    if (entity.sessionToken) {
      this.pendingAutopsies.set(entity.sessionToken, record);
    }

    return { record, estate };
  }

  public exportPendingAutopsies(): Record<string, DeathRecord> {
    const obj: Record<string, DeathRecord> = {};
    for (const [k, v] of this.pendingAutopsies.entries()) obj[k] = v;
    return obj;
  }
}
