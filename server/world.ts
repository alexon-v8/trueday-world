/**
 * Authoritative 20 Hz World Simulation Spine for TrueDay Phase 0.
 * Routes active volumes cleanly across S0 (1 Hz), S1 (0.2 Hz / COLD catch-up),
 * S2 (20 Hz bio/psych/physics), and S3 (20 Hz active micro stations only).
 */
import crypto from "node:crypto";
import {
  CHILD_MATURATION_SECONDS,
  FALL_DAMAGE_THRESHOLD_MS,
  JUMP_VELOCITY_MS,
  ORBIT_ALTITUDE_M,
  PLANET_RADIUS_MM,
  PROXIMITY_CHAT_RANGE_M,
  S3_BREAK_RADIUS_M,
  S3_INTERACT_RADIUS_M,
  SPRINT_SPEED_MS,
  TICK_DT_S,
  WALK_SPEED_MS,
  WOOD_IGNITION_TEMP_K
} from "../shared/config";
import {
  deserializeVec3i64,
  distanceMetersI64,
  lengthMetersI64,
  normalizeI64,
  projectToSphereRadiusI64,
  serializeVec3i64,
  Vec3f,
  Vec3i64
} from "../shared/coords";
import { getJurisdictionAtDir, JurisdictionId, PenaltyState, StatuteCode, WitnessReport } from "../shared/governance";
import {
  BiologyState,
  createInitialBiology,
  createInitialPsychology,
  createInitialSkills,
  DeathRecord,
  EntityKind,
  getItemUnitMassKg,
  InventoryItem,
  LineageCard,
  PsychologyState,
  SkillProfile,
  updateMovingSkill,
  WakeUpSummary
} from "../shared/lineage";
import {
  ClientMessage,
  EntitySnapshot,
  LobbyTelemetry,
  ServerMessage,
  StationKind,
  WorldSnapshot,
  WorldStationSnapshot
} from "../shared/protocol";
import { posToQuadCell, radialNormal, tangentFrame } from "../shared/quadcube";
import {
  computeGravityMs2,
  computeLocalAmbientTempK,
  computeRadiantHeatTempBonusK,
  computeS0Planetary,
  createInitialHearthState,
  S0PlanetaryState,
  S3HearthState,
  ScaleTier,
  stepS2BioPsych,
  stepS3Hearth
} from "../shared/scales";
import { sampleTerrain, SPRING_CENTER_DIR, surfacePosOnDir, townLocalToSurfacePos } from "../shared/terrain";
import { computeBotDecision } from "./botBrain";
import { EcologyEngine } from "./ecologyEngine";
import { LegalEngine } from "./legalEngine";
import { LineageEngine } from "./lineageEngine";
import { PersistedEntity, PersistedStation, PersistedWorldState, PersistenceManager } from "./persistence";

export interface WorldEntity {
  id: string;
  sessionToken?: string;
  name: string;
  familyName: string;
  kind: EntityKind;
  pos: Vec3i64;
  radialVelMs: number;
  yaw: number;
  pitch: number;
  up: Vec3f;
  forward: Vec3f;
  isMoving: boolean;
  isSprinting: boolean;
  orbitMode: boolean;
  orbitDescentGraceS?: number;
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
  // Input buffer (human)
  inputForward: number;
  inputStrafe: number;
  inputSprint: boolean;
  inputJump: boolean;
  // Bot / Shadow tracking
  seedPhase: number;
  blockedSeconds: number;
  lastActionCooldownS: number;
  offlineSinceMs?: number;
  offlineBaselineBio?: BiologyState;
  offlineBaselinePsych?: PsychologyState;
  offlineActions: string[];
  offlineLegal: string[];
}

export interface WorldStation {
  id: string;
  kind: StationKind;
  name: string;
  pos: Vec3i64;
  ownerId: string;
  ownerName: string;
  jurisdictionId: JurisdictionId;
  hearth?: S3HearthState;
  activeUserId: string | null;
  pendingStokeBoost: number;
}

export interface SendCallbacks {
  sendToEntity: (entityId: string, msg: ServerMessage) => void;
  broadcastAll: (msg: ServerMessage) => void;
  broadcastNear: (origin: Vec3i64, rangeM: number, msg: ServerMessage) => void;
}

export class TrueDayWorld {
  public worldTimeS = 360; // Start in crisp late-morning sunlight
  public tickCount = 0;
  public s0: S0PlanetaryState;
  public ecology: EcologyEngine;
  public legal: LegalEngine;
  public lineage: LineageEngine;
  public persistence: PersistenceManager;

  public entities = new Map<string, WorldEntity>();
  public stations = new Map<string, WorldStation>();
  public detentionPos: Vec3i64;

  private s0AccumS = 0;
  private s1AccumS = 0;
  private stationCounter = 1;
  private callbacks: SendCallbacks | null = null;

  constructor(persistence = new PersistenceManager()) {
    this.persistence = persistence;
    this.detentionPos = townLocalToSurfacePos(-24, -18, 0);
    const loaded = this.persistence.load();

    if (loaded) {
      this.worldTimeS = loaded.worldTimeS;
      this.tickCount = loaded.tick;
      this.s0 = computeS0Planetary(this.worldTimeS);
      this.ecology = new EcologyEngine(loaded.cells);
      this.legal = new LegalEngine(loaded.reports, loaded.reputations);
      this.lineage = new LineageEngine({
        lineageCards: loaded.lineageCards,
        deathRecords: loaded.deathRecords,
        estates: loaded.estates,
        pendingAutopsies: loaded.pendingAutopsies
      });

      for (const pe of loaded.entities) {
        const pos = deserializeVec3i64(pe.pos);
        const up = radialNormal(pos);
        const frame = tangentFrame(up);
        this.entities.set(pe.id, {
          ...pe,
          kind: pe.kind === "human" ? "shadow_bot" : pe.kind, // Re-booting puts disconnected humans safely in Shadow Bot mode
          pos,
          radialVelMs: 0,
          up,
          forward: frame.forward,
          isMoving: false,
          isSprinting: false,
          orbitMode: false,
          jurisdictionId: getJurisdictionAtDir(normalizeI64(pos)),
          interactingStationId: null,
          inputForward: 0,
          inputStrafe: 0,
          inputSprint: false,
          inputJump: false,
          seedPhase: Math.random() * Math.PI * 2,
          blockedSeconds: 0,
          lastActionCooldownS: 0,
          offlineActions: pe.offlineActions ?? [],
          offlineLegal: pe.offlineLegal ?? []
        });
      }

      for (const ps of loaded.stations) {
        this.stations.set(ps.id, {
          ...ps,
          pos: deserializeVec3i64(ps.pos),
          activeUserId: null,
          pendingStokeBoost: 0
        });
      }
      this.stationCounter = this.stations.size + 1;
    } else {
      this.s0 = computeS0Planetary(this.worldTimeS);
      this.ecology = new EcologyEngine();
      this.legal = new LegalEngine();
      this.lineage = new LineageEngine();
      this.seedFreshWorld();
    }
  }

  public setCallbacks(cb: SendCallbacks): void {
    this.callbacks = cb;
  }

  private seedFreshWorld(): void {
    // Central Founders' Town Hearth, Craft Bench, Precision Range, and Shelters
    const hearthPos = townLocalToSurfacePos(0, 0, 0);
    this.stations.set("hearth_central", {
      id: "hearth_central",
      kind: "hearth",
      name: "Founders' Central Hearth",
      pos: hearthPos,
      ownerId: "town",
      ownerName: "Founders' Charter",
      jurisdictionId: "FOUNDERS_CHARTER",
      hearth: createInitialHearthState("hearth_central", 7.5, 10),
      activeUserId: null,
      pendingStokeBoost: 0
    });

    const benchPos = townLocalToSurfacePos(8, -5, 0);
    this.stations.set("bench_town", {
      id: "bench_town",
      kind: "craft_bench",
      name: "Town Craft Bench",
      pos: benchPos,
      ownerId: "town",
      ownerName: "Founders' Charter",
      jurisdictionId: "FOUNDERS_CHARTER",
      activeUserId: null,
      pendingStokeBoost: 0
    });

    const rangePos = townLocalToSurfacePos(-12, 10, 0);
    this.stations.set("range_town", {
      id: "range_town",
      kind: "precision_range",
      name: "Precision Archery Range",
      pos: rangePos,
      ownerId: "town",
      ownerName: "Founders' Charter",
      jurisdictionId: "FOUNDERS_CHARTER",
      activeUserId: null,
      pendingStokeBoost: 0
    });

    this.stations.set("shelter_north", {
      id: "shelter_north",
      kind: "shelter",
      name: "North Timber Shelter",
      pos: townLocalToSurfacePos(0, 14, 0),
      ownerId: "town",
      ownerName: "Founders' Charter",
      jurisdictionId: "FOUNDERS_CHARTER",
      activeUserId: null,
      pendingStokeBoost: 0
    });

    // Wild forest campfire outside Town Charter for testing lawless zone & survival
    const wildFirePos = townLocalToSurfacePos(96, -34, 0);
    this.stations.set("hearth_forest", {
      id: "hearth_forest",
      kind: "hearth",
      name: "Forest Campfire",
      pos: wildFirePos,
      ownerId: "wild",
      ownerName: "Unclaimed",
      jurisdictionId: "UNCLAIMED_FOREST",
      hearth: createInitialHearthState("hearth_forest", 5.2, 22),
      activeUserId: null,
      pendingStokeBoost: 0
    });

    // Seed 12 Autonomous Botmen
    const specs = this.lineage.createInitialBotmen();
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      const up = radialNormal(sp.pos);
      const frame = tangentFrame(up);
      this.entities.set(sp.id, {
        id: sp.id,
        name: sp.name,
        familyName: sp.familyName,
        kind: "botman",
        pos: sp.pos,
        radialVelMs: 0,
        yaw: (i / specs.length) * Math.PI * 2,
        pitch: 0,
        up,
        forward: frame.forward,
        isMoving: false,
        isSprinting: false,
        orbitMode: false,
        jurisdictionId: getJurisdictionAtDir(normalizeI64(sp.pos)),
        activeScale: "S2",
        bio: sp.bio,
        psych: sp.psych,
        skills: sp.skills,
        inventory: sp.inventory,
        coins: sp.coins,
        penalty: { activeType: null, expiresAtMs: 0, reason: "" },
        interactingStationId: null,
        inputForward: 0,
        inputStrafe: 0,
        inputSprint: false,
        inputJump: false,
        seedPhase: i * 1.37,
        blockedSeconds: 0,
        lastActionCooldownS: 0,
        offlineActions: [],
        offlineLegal: []
      });
    }

    // Seed 1 maturing AI Child raised by the settlement so lineage is visibly alive
    this.lineage.spawnChildCard(
      Date.now(),
      "botman_1",
      "Alden",
      "Voss",
      specs[0].skills,
      specs[0].psych,
      townLocalToSurfacePos(4, 9, 0),
      CHILD_MATURATION_SECONDS
    );

    // Pre-wake town cell & neighbors
    const townCell = posToQuadCell(hearthPos).cellId;
    this.ecology.wakeCell(townCell, this.worldTimeS, this.s0);
  }

  public addItem(entity: WorldEntity, kind: InventoryItem["kind"], qty: number, moisturePct?: number): void {
    if (qty <= 0) return;
    const unit = getItemUnitMassKg(kind);
    const existing = entity.inventory.find((i) => i.kind === kind);
    if (existing) {
      existing.qty += qty;
      existing.massKg = Number((existing.massKg + unit * qty).toFixed(3));
      if (moisturePct !== undefined) {
        existing.moisturePct = Math.round(((existing.moisturePct ?? 16) + moisturePct) * 0.5);
      }
    } else {
      entity.inventory.push({
        kind,
        qty,
        massKg: Number((unit * qty).toFixed(3)),
        ...(moisturePct !== undefined ? { moisturePct } : {})
      });
    }
  }

  public consumeItem(entity: WorldEntity, kind: InventoryItem["kind"], qty = 1): boolean {
    const existing = entity.inventory.find((i) => i.kind === kind);
    if (!existing || existing.qty < qty) return false;
    const unit = getItemUnitMassKg(kind);
    existing.qty -= qty;
    existing.massKg = Math.max(0, Number((existing.massKg - unit * qty).toFixed(3)));
    if (existing.qty <= 0) {
      entity.inventory = entity.inventory.filter((i) => i.kind !== kind);
    }
    return true;
  }

  public getEntityBySession(sessionToken: string): WorldEntity | undefined {
    for (const e of this.entities.values()) {
      if (e.sessionToken === sessionToken) return e;
    }
    return undefined;
  }

  public createHumanForNewcomer(sessionToken: string, rawName: string, rawFamily?: string): WorldEntity {
    const cleanName = (rawName || "Traveler").trim().slice(0, 18) || "Traveler";
    const cleanFamily = (rawFamily || "Dawn").trim().slice(0, 16) || "Dawn";
    const id = `player_${crypto.randomUUID().slice(0, 8)}`;
    const angle = Math.random() * Math.PI * 2;
    const pos = townLocalToSurfacePos(Math.cos(angle) * 6.5, Math.sin(angle) * 6.5, 0);
    const up = radialNormal(pos);
    const frame = tangentFrame(up);

    const ent: WorldEntity = {
      id,
      sessionToken,
      name: cleanName,
      familyName: cleanFamily,
      kind: "human",
      pos,
      radialVelMs: 0,
      yaw: 0,
      pitch: 0,
      up,
      forward: frame.forward,
      isMoving: false,
      isSprinting: false,
      orbitMode: false,
      jurisdictionId: "FOUNDERS_CHARTER",
      activeScale: "S2",
      bio: createInitialBiology(),
      psych: createInitialPsychology(Math.floor(Math.random() * 100)),
      skills: createInitialSkills(Math.floor(Math.random() * 100)),
      inventory: [
        { kind: "wood", qty: 4, massKg: 4.8, moisturePct: 14 },
        { kind: "berries", qty: 4, massKg: 1.0 },
        { kind: "water_flask", qty: 2, massKg: 1.0 }
      ],
      coins: 30,
      penalty: { activeType: null, expiresAtMs: 0, reason: "" },
      interactingStationId: null,
      inputForward: 0,
      inputStrafe: 0,
      inputSprint: false,
      inputJump: false,
      seedPhase: Math.random() * Math.PI * 2,
      blockedSeconds: 0,
      lastActionCooldownS: 0,
      offlineActions: [],
      offlineLegal: []
    };

    this.entities.set(id, ent);
    this.rebalanceBotmen();
    return ent;
  }

  public claimLineageForSession(sessionToken: string, cardId: string, customName?: string): WorldEntity | null {
    const card = this.lineage.claimYoungAdult(cardId);
    if (!card) return null;
    const id = `player_${crypto.randomUUID().slice(0, 8)}`;
    const pos = deserializeVec3i64(card.homePos);
    const up = radialNormal(pos);
    const frame = tangentFrame(up);

    const ent: WorldEntity = {
      id,
      sessionToken,
      name: (customName || card.name).trim().slice(0, 18) || card.name,
      familyName: card.familyName,
      kind: "human",
      pos,
      radialVelMs: 0,
      yaw: 0,
      pitch: 0,
      up,
      forward: frame.forward,
      isMoving: false,
      isSprinting: false,
      orbitMode: false,
      jurisdictionId: getJurisdictionAtDir(normalizeI64(pos)),
      activeScale: "S2",
      bio: createInitialBiology(),
      psych: { ...card.temperament },
      skills: { ...card.skills },
      inventory: [
        { kind: "wood", qty: 4, massKg: 4.8, moisturePct: 14 },
        { kind: "cooked_food", qty: 3, massKg: 0.66 },
        { kind: "water_flask", qty: 2, massKg: 1.0 }
      ],
      coins: 40,
      penalty: { activeType: null, expiresAtMs: 0, reason: "" },
      interactingStationId: null,
      inputForward: 0,
      inputStrafe: 0,
      inputSprint: false,
      inputJump: false,
      seedPhase: Math.random() * Math.PI * 2,
      blockedSeconds: 0,
      lastActionCooldownS: 0,
      offlineActions: [],
      offlineLegal: []
    };

    this.entities.set(id, ent);
    this.rebalanceBotmen();
    return ent;
  }

  public handoffToShadowBot(entityId: string, nowMs = Date.now()): void {
    const ent = this.entities.get(entityId);
    if (!ent || ent.kind !== "human") return;
    ent.kind = "shadow_bot";
    ent.inputForward = 0;
    ent.inputStrafe = 0;
    ent.inputSprint = false;
    ent.inputJump = false;
    ent.orbitMode = false;
    ent.interactingStationId = null;
    ent.offlineSinceMs = nowMs;
    ent.offlineBaselineBio = { ...ent.bio };
    ent.offlineBaselinePsych = { ...ent.psych };
    ent.offlineActions = [`Handed off to Shadow Bot (${ent.name})`];
    ent.offlineLegal = [];
    for (const s of this.stations.values()) {
      if (s.activeUserId === ent.id) s.activeUserId = null;
    }
    this.rebalanceBotmen();
  }

  public resumeHumanFromShadowBot(entityId: string, nowMs = Date.now()): WakeUpSummary | null {
    const ent = this.entities.get(entityId);
    if (!ent) return null;
    let summary: WakeUpSummary | null = null;
    if (ent.kind === "shadow_bot" && ent.offlineSinceMs) {
      const b0 = ent.offlineBaselineBio ?? ent.bio;
      const p0 = ent.offlineBaselinePsych ?? ent.psych;
      summary = {
        entityId: ent.id,
        name: ent.name,
        offlineDurationS: Math.max(1, Math.round((nowMs - ent.offlineSinceMs) / 1000)),
        actionsTaken: ent.offlineActions.slice(-8),
        legalIncidents: ent.offlineLegal.slice(-6),
        vitalDeltas: {
          caloriesKcal: Math.round(ent.bio.caloriesKcal - b0.caloriesKcal),
          hydrationPct: Math.round(ent.bio.hydrationPct - b0.hydrationPct),
          coreTempK: Number((ent.bio.coreTempK - b0.coreTempK).toFixed(2)),
          bloodIntegrity: Math.round(ent.bio.bloodIntegrity - b0.bloodIntegrity)
        },
        psychDeltas: {
          stress: Math.round(ent.psych.stress - p0.stress),
          socialNeed: Math.round(ent.psych.socialNeed - p0.socialNeed),
          sleepDebt: Math.round(ent.psych.sleepDebt - p0.sleepDebt),
          morale: Math.round(ent.psych.morale - p0.morale)
        }
      };
    }
    ent.kind = "human";
    ent.offlineSinceMs = undefined;
    ent.offlineBaselineBio = undefined;
    ent.offlineBaselinePsych = undefined;
    ent.offlineActions = [];
    ent.offlineLegal = [];
    this.rebalanceBotmen();
    return summary;
  }

  private rebalanceBotmen(): void {
    let humans = 0;
    const botmen: WorldEntity[] = [];
    for (const e of this.entities.values()) {
      if (e.kind === "human") humans++;
      else if (e.kind === "botman") botmen.push(e);
    }
    const target = this.lineage.getTargetBotmenCount(humans);
    while (botmen.length > target) {
      const drop = botmen.pop();
      if (drop) this.entities.delete(drop.id);
    }
    // Keep at least MIN_BOTMEN_COUNT alive if deaths thinned them out
    if (botmen.length < target) {
      const seeds = this.lineage.createInitialBotmen();
      for (const sp of seeds) {
        if (botmen.length >= target) break;
        if (!this.entities.has(sp.id)) {
          const up = radialNormal(sp.pos);
          const frame = tangentFrame(up);
          const newBot: WorldEntity = {
            ...sp,
            kind: "botman",
            radialVelMs: 0,
            yaw: 0,
            pitch: 0,
            up,
            forward: frame.forward,
            isMoving: false,
            isSprinting: false,
            orbitMode: false,
            jurisdictionId: getJurisdictionAtDir(normalizeI64(sp.pos)),
            activeScale: "S2",
            penalty: { activeType: null, expiresAtMs: 0, reason: "" },
            interactingStationId: null,
            inputForward: 0,
            inputStrafe: 0,
            inputSprint: false,
            inputJump: false,
            seedPhase: Math.random() * Math.PI * 2,
            blockedSeconds: 0,
            lastActionCooldownS: 0,
            offlineActions: [],
            offlineLegal: []
          };
          this.entities.set(newBot.id, newBot);
          botmen.push(newBot);
        }
      }
    }
  }

  /** Primary 20 Hz simulation tick. */
  public step(dtS = TICK_DT_S, nowMs = Date.now()): void {
    this.tickCount++;
    this.worldTimeS += dtS;
    this.s0AccumS += dtS;
    this.s1AccumS += dtS;

    // --- S0 Planetary Scale (1 Hz) ---
    if (this.s0AccumS >= 1.0) {
      this.s0 = computeS0Planetary(this.worldTimeS);
      this.s0AccumS = 0;
    }

    // --- S1 Regional Ecology Scale (0.2 Hz active cells only) ---
    const activeCells = new Set<string>();
    for (const e of this.entities.values()) {
      activeCells.add(posToQuadCell(e.pos).cellId);
    }
    if (this.s1AccumS >= 5.0) {
      this.ecology.tickActiveCells(activeCells, this.worldTimeS, this.s0, this.s1AccumS);
      this.s1AccumS = 0;
    }

    // --- S3 Micro Workbench Chemistry (20 Hz on active / burning hearths) ---
    for (const station of this.stations.values()) {
      if (station.kind === "hearth" && station.hearth) {
        const dir = normalizeI64(station.pos);
        const terrain = sampleTerrain(dir);
        const ambientK = computeLocalAmbientTempK(this.s0, dir, terrain.elevationM);
        // Only run 20 Hz fine micro-chem while actively interacted OR actively burning
        if (station.activeUserId || station.hearth.ignited || station.pendingStokeBoost > 0) {
          stepS3Hearth(station.hearth, ambientK, dtS, station.pendingStokeBoost);
          station.pendingStokeBoost = Math.max(0, station.pendingStokeBoost - dtS * 1.6);
        }
      }
    }

    // --- Legal penalty timers ---
    const allRefs = Array.from(this.entities.values()).map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      pos: e.pos,
      coins: e.coins,
      penalty: e.penalty,
      lawfulness: e.skills.lawfulness
    }));
    this.legal.tickPenalties(nowMs, allRefs);

    // --- Lineage child maturation ---
    const matured = this.lineage.tickChildren(nowMs);
    for (const child of matured) {
      this.callbacks?.broadcastAll({
        type: "EVENT_TOAST",
        level: "good",
        message: `${child.name} ${child.familyName} has matured into a claimable Young Adult!`
      });
    }

    // --- S2 Entities (Botmen, Shadow Bots, Humans) ---
    const entityList = Array.from(this.entities.values());
    const toKill: Array<{ entity: WorldEntity; cause: string }> = [];

    for (const ent of entityList) {
      ent.lastActionCooldownS = Math.max(0, ent.lastActionCooldownS - dtS);

      // Clear expired chat bubbles
      if (ent.chatBubble && nowMs >= ent.chatBubble.expiresAtMs) {
        ent.chatBubble = null;
      }

      // Compute nearest hearth, shelter, and company
      let nearestHearth: WorldStation | null = null;
      let nearestHearthDist = Infinity;
      let radiantBonusK = 0;
      let nearFire = false;
      let isSheltered = false;

      for (const s of this.stations.values()) {
        const d = distanceMetersI64(ent.pos, s.pos);
        if (s.kind === "shelter" && d < 5.5) isSheltered = true;
        if (s.kind === "hearth" && s.hearth) {
          if (d < nearestHearthDist) {
            nearestHearthDist = d;
            nearestHearth = s;
          }
          if (s.hearth.ignited && d < 12) {
            nearFire = true;
            radiantBonusK += computeRadiantHeatTempBonusK(s.hearth.radiantHeatWatts, d);
          }
        }
      }

      let nearestBotPos: Vec3i64 | null = null;
      let nearCompany = false;
      for (const other of entityList) {
        if (other.id === ent.id) continue;
        const d = distanceMetersI64(ent.pos, other.pos);
        if (d < 10) nearCompany = true;
        if (!nearestBotPos || d < distanceMetersI64(ent.pos, nearestBotPos)) {
          nearestBotPos = other.pos;
        }
      }

      // Movement vector calculation
      let moveVec: Vec3f | null = null;
      let sprint = false;
      let wantsJump = false;

      if (ent.kind === "human") {
        ent.activeScale = ent.interactingStationId ? "S3" : ent.orbitMode ? "S0" : "S2";
        if (Math.abs(ent.inputForward) > 0.01 || Math.abs(ent.inputStrafe) > 0.01) {
          const frame = tangentFrame(ent.up, ent.forward);
          const cy = Math.cos(ent.yaw);
          const sy = Math.sin(ent.yaw);
          const lookFwd = {
            x: frame.forward.x * cy + frame.right.x * sy,
            y: frame.forward.y * cy + frame.right.y * sy,
            z: frame.forward.z * cy + frame.right.z * sy
          };
          const lookRight = {
            x: frame.right.x * cy - frame.forward.x * sy,
            y: frame.right.y * cy - frame.forward.y * sy,
            z: frame.right.z * cy - frame.forward.z * sy
          };
          moveVec = {
            x: lookFwd.x * ent.inputForward + lookRight.x * ent.inputStrafe,
            y: lookFwd.y * ent.inputForward + lookRight.y * ent.inputStrafe,
            z: lookFwd.z * ent.inputForward + lookRight.z * ent.inputStrafe
          };
          sprint = ent.inputSprint && ent.bio.fatigue < 88;
        }
        wantsJump = ent.inputJump;
        ent.inputJump = false;
      } else {
        // Unified BotBrain for Botmen & Shadow Bots
        ent.activeScale = "S2";
        const decision = computeBotDecision({
          id: ent.id,
          pos: ent.pos,
          bio: ent.bio,
          psych: ent.psych,
          skills: ent.skills,
          inventory: ent.inventory,
          inDetention: ent.penalty.activeType === "DETENTION",
          nearestHearthPos: nearestHearth ? nearestHearth.pos : null,
          nearestHearthFuelKg: nearestHearth?.hearth?.fuelMassKg ?? 0,
          nearestBotPos,
          detentionCenterPos: this.detentionPos,
          blockedSeconds: ent.blockedSeconds,
          seedPhase: ent.seedPhase,
          worldTimeS: this.worldTimeS
        });
        moveVec = decision.moveDir;
        sprint = decision.wantsSprint;

        if (decision.wantsEat && ent.lastActionCooldownS <= 0) {
          if (this.consumeItem(ent, "cooked_food", 1)) {
            ent.bio.caloriesKcal = Math.min(3000, ent.bio.caloriesKcal + 520);
            ent.lastActionCooldownS = 4;
            if (ent.kind === "shadow_bot") ent.offlineActions.push("Ate cooked food");
          } else if (this.consumeItem(ent, "berries", 1)) {
            ent.bio.caloriesKcal = Math.min(3000, ent.bio.caloriesKcal + 290);
            ent.lastActionCooldownS = 4;
            if (ent.kind === "shadow_bot") ent.offlineActions.push("Ate berries");
          }
        }
        if (decision.wantsDrink && ent.lastActionCooldownS <= 0) {
          if (this.consumeItem(ent, "water_flask", 1)) {
            ent.bio.hydrationPct = Math.min(100, ent.bio.hydrationPct + 38);
            ent.lastActionCooldownS = 4;
            if (ent.kind === "shadow_bot") ent.offlineActions.push("Drank water");
          }
        }
        if ((decision.wantsForage || decision.wantsGatherWood) && ent.lastActionCooldownS <= 0) {
          const cellId = posToQuadCell(ent.pos).cellId;
          if (decision.wantsForage) {
            const got = this.ecology.harvestForage(cellId, 0.25, this.worldTimeS, this.s0);
            if (got > 0.05) {
              this.addItem(ent, "berries", 1);
              updateMovingSkill(ent.skills, "foragingRhythm", Math.min(1, ent.skills.foragingRhythm + 0.02));
              if (ent.kind === "shadow_bot") ent.offlineActions.push("Foraged wild berries");
            }
          }
          if (decision.wantsGatherWood) {
            const got = this.ecology.harvestWood(cellId, 1.2, this.worldTimeS, this.s0);
            if (got > 0.4) {
              this.addItem(ent, "wood", 1, 16);
              if (ent.kind === "shadow_bot") ent.offlineActions.push("Gathered firewood");
            }
          }
          ent.lastActionCooldownS = 8;
        }
        if (decision.wantsTendFire && nearestHearth?.hearth && ent.lastActionCooldownS <= 0) {
          if (this.consumeItem(ent, "wood", 1)) {
            nearestHearth.hearth.fuelMassKg += 1.2;
            nearestHearth.hearth.moisturePct = Math.max(8, nearestHearth.hearth.moisturePct - 2);
            nearestHearth.pendingStokeBoost = 1.4;
            updateMovingSkill(ent.skills, "firecraftPrecision", Math.min(1, ent.skills.firecraftPrecision + 0.03));
            if (ent.kind === "shadow_bot") ent.offlineActions.push("Stoked hearth with firewood");
            ent.lastActionCooldownS = 6;
          }
        }
      }

      // Apply curved tangent-plane movement & parallel transport
      const sleepSlow = 1 - (ent.psych.sleepDebt / 100) * 0.2;
      const speed = (sprint ? SPRINT_SPEED_MS : WALK_SPEED_MS) * sleepSlow;
      ent.isMoving = Boolean(moveVec && Math.hypot(moveVec.x, moveVec.y, moveVec.z) > 0.05);
      ent.isSprinting = ent.isMoving && sprint;

      const curDir = normalizeI64(ent.pos);
      const terrain = sampleTerrain(curDir);
      const curRadiusMm = BigInt(Math.round(lengthMetersI64(ent.pos) * 1000));
      let altitudeM = Math.max(0, Number(curRadiusMm - terrain.surfaceRadiusMm) / 1000);

      if (ent.orbitMode && ent.kind === "human") {
        // Debug Orbit Ascent [F]: smoothly rise to orbital altitude to inspect S0 curve & terminator
        const targetAlt = ORBIT_ALTITUDE_M;
        altitudeM = altitudeM + (targetAlt - altitudeM) * Math.min(1, dtS * 2.2);
        const rMm = terrain.surfaceRadiusMm + BigInt(Math.round(altitudeM * 1000));
        ent.pos = projectToSphereRadiusI64(curDir, rMm);
        ent.radialVelMs = 0;
      } else {
        let nextDir = curDir;
        if (ent.isMoving && moveVec) {
          const ml = Math.hypot(moveVec.x, moveVec.y, moveVec.z);
          const normM = { x: moveVec.x / ml, y: moveVec.y / ml, z: moveVec.z / ml };
          const stepM = speed * dtS;
          const stepRad = stepM / (Number(PLANET_RADIUS_MM) / 1000);
          nextDir = {
            x: curDir.x + normM.x * stepRad,
            y: curDir.y + normM.y * stepRad,
            z: curDir.z + normM.z * stepRad
          };
          const ndLen = Math.hypot(nextDir.x, nextDir.y, nextDir.z);
          nextDir = { x: nextDir.x / ndLen, y: nextDir.y / ndLen, z: nextDir.z / ndLen };
          // Keep detained entities inside the 6 m detention circle
          if (ent.penalty.activeType === "DETENTION") {
            const candidate = surfacePosOnDir(nextDir, altitudeM);
            if (distanceMetersI64(candidate, this.detentionPos) > 6.5) {
              nextDir = curDir;
            }
          }
          // Track bot unstuck detector
          if (distanceMetersI64(ent.pos, surfacePosOnDir(nextDir, altitudeM)) < 0.01) {
            ent.blockedSeconds += dtS;
          } else {
            ent.blockedSeconds = 0;
          }
          if (ent.kind !== "human") {
            ent.yaw = Math.atan2(normM.x, -normM.z);
          }
        }

        // Radial gravity + jump + safe Orbit retro-thruster descent + kinetic fall damage
        // Clamp physics integration dt so multi-second alarm()/catch-up steps never spike gravity
        const physDt = Math.min(0.25, Math.max(0.0, dtS));
        const nextTerrain = sampleTerrain(nextDir);
        const g = computeGravityMs2(altitudeM);
        if (wantsJump && altitudeM <= 0.15) {
          ent.radialVelMs = JUMP_VELOCITY_MS;
        }
        if (altitudeM > 0.01 || ent.radialVelMs > 0) {
          ent.radialVelMs -= g * physDt;
        } else {
          ent.radialVelMs = 0;
        }

        const hasOrbitGrace = (ent.orbitDescentGraceS ?? 0) > 0;
        if (hasOrbitGrace && altitudeM > 0) {
          const maxDown = altitudeM > 25 ? -18.0 : -4.0;
          if (ent.radialVelMs < maxDown) {
            ent.radialVelMs = maxDown;
          }
        }

        let nextAltM = altitudeM + ent.radialVelMs * physDt;
        if (nextAltM <= 0) {
          const impactSpeed = Math.abs(ent.radialVelMs);
          if (!hasOrbitGrace && impactSpeed > FALL_DAMAGE_THRESHOLD_MS) {
            const dmg = (impactSpeed - FALL_DAMAGE_THRESHOLD_MS) * 14;
            ent.bio.bloodIntegrity = Math.max(0, ent.bio.bloodIntegrity - dmg);
            this.callbacks?.sendToEntity(ent.id, {
              type: "EVENT_TOAST",
              level: "danger",
              message: `Fall impact (${impactSpeed.toFixed(1)} m/s): -${Math.round(dmg)} integrity`
            });
          }
          if (hasOrbitGrace) {
            ent.orbitDescentGraceS = 0;
          }
          nextAltM = 0;
          ent.radialVelMs = 0;
        } else if (hasOrbitGrace && altitudeM <= 25) {
          ent.orbitDescentGraceS = Math.max(0, (ent.orbitDescentGraceS ?? 0) - physDt);
        }
        ent.pos = projectToSphereRadiusI64(nextDir, nextTerrain.surfaceRadiusMm + BigInt(Math.round(nextAltM * 1000)));
        altitudeM = nextAltM;
      }

      // Update radial normal & parallel-transport forward
      ent.up = radialNormal(ent.pos);
      ent.forward = tangentFrame(ent.up, ent.forward).forward;
      ent.jurisdictionId = getJurisdictionAtDir(ent.up);

      // Break S3 focus if player walks away > S3_BREAK_RADIUS_M
      if (ent.interactingStationId) {
        const st = this.stations.get(ent.interactingStationId);
        if (!st || distanceMetersI64(ent.pos, st.pos) > S3_BREAK_RADIUS_M) {
          if (st && st.activeUserId === ent.id) st.activeUserId = null;
          ent.interactingStationId = null;
        }
      }

      // S2 Biology & Psychology step
      const ambientTempK = computeLocalAmbientTempK(this.s0, ent.up, terrain.elevationM + altitudeM);
      const cause = stepS2BioPsych(ent.bio, ent.psych, {
        dtS,
        ambientTempK,
        radiantHeatTempBonusK: radiantBonusK,
        isMoving: ent.isMoving,
        isSprinting: ent.isSprinting,
        isSheltered,
        nearCompany,
        nearFire,
        inDetention: ent.penalty.activeType === "DETENTION"
      });

      // Absorb skill into maturing child if nearby
      if (this.tickCount % 40 === 0 && ent.kind !== "ai_child") {
        for (const c of this.lineage.lineageCards) {
          if (c.status === "AI_CHILD") {
            const cPos = deserializeVec3i64(c.homePos);
            if (distanceMetersI64(ent.pos, cPos) < 18) {
              this.lineage.absorbSkillIntoChild(c.id, ent.skills, ent.psych);
            }
          }
        }
      }

      if (cause) {
        toKill.push({ entity: ent, cause });
      }
    }

    for (const k of toKill) {
      this.executePermanentDeath(k.entity, k.cause, nowMs);
    }
  }

  public executePermanentDeath(ent: WorldEntity, cause: string, nowMs = Date.now()): DeathRecord {
    const { record } = this.lineage.recordPermanentDeath(nowMs, this.worldTimeS, ent, cause);
    for (const s of this.stations.values()) {
      if (s.activeUserId === ent.id) s.activeUserId = null;
    }
    this.entities.delete(ent.id);
    this.callbacks?.sendToEntity(ent.id, { type: "AUTOPSY_REPORT", record });
    this.callbacks?.broadcastAll({
      type: "EVENT_TOAST",
      level: "danger",
      message: `${ent.name} ${ent.familyName} died (${cause}). Estate dropped.`
    });
    this.rebalanceBotmen();
    return record;
  }

  /** Handle an incoming client WebSocket message. */
  public handleClientMessage(entityId: string, msg: ClientMessage, nowMs = Date.now()): void {
    const ent = this.entities.get(entityId);
    if (!ent) return;

    switch (msg.type) {
      case "INPUT": {
        ent.inputForward = Math.max(-1, Math.min(1, msg.forward));
        ent.inputStrafe = Math.max(-1, Math.min(1, msg.strafe));
        ent.yaw = Number.isFinite(msg.yaw) ? msg.yaw : ent.yaw;
        ent.pitch = Math.max(-1.45, Math.min(1.45, Number.isFinite(msg.pitch) ? msg.pitch : ent.pitch));
        ent.inputSprint = Boolean(msg.sprint);
        if (msg.jump) ent.inputJump = true;
        const nextOrbit = Boolean(msg.orbitMode);
        if (ent.orbitMode && !nextOrbit) {
          ent.orbitDescentGraceS = 8.0;
        }
        ent.orbitMode = nextOrbit;
        break;
      }
      case "INTERACT_S3": {
        if (ent.interactingStationId) {
          const prev = this.stations.get(ent.interactingStationId);
          if (prev && prev.activeUserId === ent.id) prev.activeUserId = null;
          ent.interactingStationId = null;
        }
        if (msg.stationId) {
          const st = this.stations.get(msg.stationId);
          if (st && distanceMetersI64(ent.pos, st.pos) <= S3_INTERACT_RADIUS_M + 1.2) {
            st.activeUserId = ent.id;
            ent.interactingStationId = st.id;
            ent.activeScale = "S3";
          } else {
            this.callbacks?.sendToEntity(ent.id, {
              type: "EVENT_TOAST",
              level: "warn",
              message: "Move within 1.5 m of the station to enter S3 Micro Focus."
            });
          }
        }
        break;
      }
      case "S3_ACTION": {
        const st = this.stations.get(msg.stationId);
        if (!st) return;
        if (st.kind === "hearth" && st.hearth) {
          if (msg.action === "stoke") {
            st.pendingStokeBoost = 2.0;
            updateMovingSkill(ent.skills, "firecraftPrecision", 0.72);
            this.callbacks?.sendToEntity(ent.id, {
              type: "EVENT_TOAST",
              level: "info",
              message: `Stoked hearth (${Math.round(st.hearth.temperatureK)} K, moisture ${Math.round(st.hearth.moisturePct)}%).`
            });
          } else if (msg.action === "add_wood") {
            if (this.consumeItem(ent, "wood", 1)) {
              st.hearth.fuelMassKg += 1.2;
              st.hearth.moisturePct = Math.round((st.hearth.moisturePct + 16) * 0.5);
              this.callbacks?.sendToEntity(ent.id, {
                type: "EVENT_TOAST",
                level: "good",
                message: `Added 1.2 kg wood (${st.hearth.fuelMassKg.toFixed(2)} kg fuel remaining).`
              });
            }
          } else if (msg.action === "ignite") {
            if (st.hearth.moisturePct <= 24 && st.hearth.fuelMassKg > 0.05) {
              st.hearth.temperatureK = Math.max(st.hearth.temperatureK, WOOD_IGNITION_TEMP_K + 18);
              st.hearth.ignited = true;
              updateMovingSkill(ent.skills, "firecraftPrecision", 0.85);
            } else {
              this.callbacks?.sendToEntity(ent.id, {
                type: "EVENT_TOAST",
                level: "warn",
                message: `Wood too damp (${Math.round(st.hearth.moisturePct)}%) — stoke to evaporate moisture first.`
              });
            }
          } else if (msg.action === "place_food") {
            if (st.hearth.cookingItem === "none" && this.consumeItem(ent, "berries", 1)) {
              st.hearth.cookingItem = "raw";
              st.hearth.cookProgress = 0;
            }
          } else if (msg.action === "take_food") {
            if (st.hearth.cookingItem === "cooked") {
              this.addItem(ent, "cooked_food", 1);
              st.hearth.cookingItem = "none";
              st.hearth.cookProgress = 0;
              this.callbacks?.sendToEntity(ent.id, { type: "EVENT_TOAST", level: "good", message: "Recovered cooked ration (+520 kcal)!" });
            } else if (st.hearth.cookingItem === "charred") {
              this.addItem(ent, "charred_food", 1);
              st.hearth.cookingItem = "none";
              st.hearth.cookProgress = 0;
              this.callbacks?.sendToEntity(ent.id, { type: "EVENT_TOAST", level: "warn", message: "Food charred — inedible." });
            }
          }
        } else if (st.kind === "craft_bench" && msg.action === "craft_tool") {
          if (this.consumeItem(ent, "wood", 1)) {
            this.addItem(ent, "tool_flint", 1);
            updateMovingSkill(ent.skills, "firecraftPrecision", 0.78);
            this.callbacks?.sendToEntity(ent.id, { type: "EVENT_TOAST", level: "good", message: "Crafted Flint Tool." });
          }
        } else if (st.kind === "precision_range" && msg.action === "precision_shot") {
          const acc = Math.max(0, Math.min(1, msg.timing ?? 0.7));
          updateMovingSkill(ent.skills, "rangeAccuracy", acc);
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: "info",
            message: `Range shot logged: ${Math.round(acc * 100)}% accuracy (skill avg ${Math.round(ent.skills.rangeAccuracy * 100)}%).`
          });
        }
        break;
      }
      case "PLACE_STRUCTURE": {
        if (this.consumeItem(ent, "wood", msg.kind === "shelter" ? 3 : 2)) {
          const id = `${msg.kind}_${this.stationCounter++}`;
          const pos = ent.pos;
          const jid = getJurisdictionAtDir(normalizeI64(pos));
          const st: WorldStation = {
            id,
            kind: msg.kind,
            name: msg.kind === "hearth" ? `${ent.name}'s Hearth` : `${ent.name}'s Shelter`,
            pos,
            ownerId: ent.id,
            ownerName: ent.name,
            jurisdictionId: jid,
            ...(msg.kind === "hearth" ? { hearth: createInitialHearthState(id, 2.4, 15) } : {}),
            activeUserId: null,
            pendingStokeBoost: 0
          };
          this.stations.set(id, st);
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: "good",
            message: `Placed ${st.name} in ${jid === "FOUNDERS_CHARTER" ? "Town Charter" : "Unclaimed Forest"}.`
          });
        } else {
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: "warn",
            message: `Need ${msg.kind === "shelter" ? 3 : 2} wood to build a ${msg.kind}.`
          });
        }
        break;
      }
      case "FORAGE": {
        const cellId = posToQuadCell(ent.pos).cellId;
        const nearSpring = distanceMetersI64(ent.pos, surfacePosOnDir(SPRING_CENTER_DIR, 0)) < 18;
        if (nearSpring) {
          this.addItem(ent, "water_flask", 1);
          this.callbacks?.sendToEntity(ent.id, { type: "EVENT_TOAST", level: "good", message: "Filled a fresh Water Flask at the Spring." });
        } else {
          const gotFood = this.ecology.harvestForage(cellId, 0.25, this.worldTimeS, this.s0);
          const gotWood = this.ecology.harvestWood(cellId, 1.2, this.worldTimeS, this.s0);
          if (gotFood > 0.05) this.addItem(ent, "berries", 1);
          if (gotWood > 0.3) this.addItem(ent, "wood", 1, 16);
          updateMovingSkill(ent.skills, "foragingRhythm", 0.72);
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: gotFood > 0.05 || gotWood > 0.3 ? "good" : "warn",
            message:
              gotFood > 0.05 || gotWood > 0.3
                ? `Harvested berries (${gotFood.toFixed(2)} kg) & wood (${gotWood.toFixed(1)} kg) from cell ${cellId}.`
                : `Cell ${cellId} is stripped — move to healthier forest or wait for regrowth.`
          });
        }
        break;
      }
      case "CONSUME_ITEM": {
        if (this.consumeItem(ent, msg.kind, 1)) {
          if (msg.kind === "berries") ent.bio.caloriesKcal = Math.min(3000, ent.bio.caloriesKcal + 290);
          if (msg.kind === "cooked_food") ent.bio.caloriesKcal = Math.min(3000, ent.bio.caloriesKcal + 520);
          if (msg.kind === "water_flask") ent.bio.hydrationPct = Math.min(100, ent.bio.hydrationPct + 38);
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: "good",
            message: `Consumed ${msg.kind.replace("_", " ")}.`
          });
        }
        break;
      }
      case "TAKE_ESTATE": {
        const idx = this.lineage.estates.findIndex((e) => e.id === msg.estateId);
        if (idx < 0) return;
        const est = this.lineage.estates[idx];
        for (const it of est.items) {
          this.addItem(ent, it.kind, it.qty, it.moisturePct);
        }
        ent.coins += est.coins;
        this.lineage.estates.splice(idx, 1);
        this.callbacks?.sendToEntity(ent.id, {
          type: "EVENT_TOAST",
          level: "good",
          message: `Claimed estate of ${est.ownerName} (+${est.coins} coins).`
        });
        break;
      }
      case "COMMIT_TEST_CRIME": {
        const report = this.legal.reportPossibleCrime(
          nowMs,
          ent.jurisdictionId,
          msg.statute,
          {
            id: ent.id,
            name: ent.name,
            kind: ent.kind,
            pos: ent.pos,
            coins: ent.coins,
            penalty: ent.penalty,
            lawfulness: ent.skills.lawfulness
          },
          Array.from(this.entities.values()).map((e) => ({
            id: e.id,
            name: e.name,
            kind: e.kind,
            pos: e.pos,
            coins: e.coins,
            penalty: e.penalty,
            lawfulness: e.skills.lawfulness
          }))
        );
        // Sync back coins/penalty mutations
        if (report) {
          if (report.penalty === "FINE") {
            ent.coins = Math.max(0, ent.coins - report.penaltyAmount);
          } else {
            ent.penalty = {
              activeType: report.penalty,
              expiresAtMs: nowMs + report.penaltyAmount * 1000,
              reason: report.summary
            };
          }
          updateMovingSkill(ent.skills, "lawfulness", Math.max(0, ent.skills.lawfulness - 0.15));
          this.callbacks?.broadcastAll({
            type: "EVENT_TOAST",
            level: "danger",
            message: `[TOWN LEDGER] ${report.summary} Penalty: ${report.penalty} (${report.penaltyAmount}).`
          });
        } else {
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: "info",
            message:
              ent.jurisdictionId === "UNCLAIMED_FOREST"
                ? "Action occurred in UNCLAIMED FOREST — zero legal record filed."
                : "No live witness within 28 m — zero legal record filed."
          });
        }
        break;
      }
      case "CHAT": {
        const clean = msg.text.trim().slice(0, 140);
        if (!clean) return;
        ent.chatBubble = { text: clean, expiresAtMs: nowMs + 6000 };
        this.callbacks?.broadcastNear(ent.pos, PROXIMITY_CHAT_RANGE_M, {
          type: "CHAT_MSG",
          senderId: ent.id,
          senderName: ent.name,
          text: clean,
          distanceM: 0,
          timestampMs: nowMs
        });
        break;
      }
      case "OPEN_LEDGER": {
        this.callbacks?.sendToEntity(ent.id, {
          type: "LEDGER_STATE",
          reports: this.legal.reports.slice(-40).reverse(),
          reputations: this.legal.getReputations()
        });
        break;
      }
      case "DEBUG_ACTION": {
        if (msg.action === "FAST_FORWARD_CHILD") {
          const card = this.lineage.fastForwardChild(nowMs);
          this.callbacks?.broadcastAll({
            type: "EVENT_TOAST",
            level: card ? "good" : "warn",
            message: card
              ? `Fast-forwarded ${card.name} ${card.familyName} to READY_YOUNG_ADULT.`
              : "No AI Child currently maturing — spawn one first."
          });
        } else if (msg.action === "SPAWN_CHILD") {
          const card = this.lineage.spawnChildCard(
            nowMs,
            ent.id,
            ent.name,
            ent.familyName,
            ent.skills,
            ent.psych,
            ent.pos,
            CHILD_MATURATION_SECONDS
          );
          this.callbacks?.broadcastAll({
            type: "EVENT_TOAST",
            level: "good",
            message: `New AI Child ${card.name} ${card.familyName} is learning nearby skills.`
          });
        } else if (msg.action === "FAST_FORWARD_COLD") {
          const cellId = posToQuadCell(ent.pos).cellId;
          const cell = this.ecology.getCell(cellId);
          if (cell) {
            cell.active = false;
            cell.lastSimulatedAtS -= 6 * 3600;
            this.ecology.wakeCell(cellId, this.worldTimeS, this.s0);
          }
          this.callbacks?.sendToEntity(ent.id, {
            type: "EVENT_TOAST",
            level: "info",
            message: `Ran 6-hour closed-form COLD catch-up on cell ${cellId}.`
          });
        } else if (msg.action === "FORCE_DEATH_TEST") {
          this.executePermanentDeath(ent, "Fatal Hypothermia (Phase 0 test trigger)", nowMs);
        } else if (msg.action === "INSPECT_STATE") {
          const cellId = posToQuadCell(ent.pos).cellId;
          this.callbacks?.sendToEntity(ent.id, {
            type: "DEBUG_INSPECT",
            payload: {
              cellId,
              cell: this.ecology.getCell(cellId),
              ecologyStats: this.ecology.getStats(),
              reportsCount: this.legal.reports.length,
              children: this.lineage.lineageCards.length,
              estates: this.lineage.estates.length
            }
          });
        }
        break;
      }
      case "SIGN_OFF": {
        this.handoffToShadowBot(ent.id, nowMs);
        break;
      }
      default:
        break;
    }
  }

  public getLobbyTelemetry(sessionToken?: string): LobbyTelemetry {
    let humansCount = 0;
    let shadowBotsCount = 0;
    let botmenCount = 0;
    let childrenCount = 0;
    for (const e of this.entities.values()) {
      if (e.kind === "human") humansCount++;
      else if (e.kind === "shadow_bot") shadowBotsCount++;
      else if (e.kind === "botman") botmenCount++;
      else if (e.kind === "ai_child") childrenCount++;
    }
    const eco = this.ecology.getStats();
    let activeS3Count = 0;
    for (const s of this.stations.values()) {
      if (s.activeUserId) activeS3Count++;
    }
    const resumable = sessionToken ? this.getEntityBySession(sessionToken) : undefined;
    return {
      worldTimeS: this.worldTimeS,
      dayFraction: this.s0.dayFraction,
      ambientTempK: computeLocalAmbientTempK(this.s0, { x: 0, y: 1, z: 0 }, 0),
      humansCount,
      shadowBotsCount,
      botmenCount,
      childrenCount: childrenCount + this.lineage.lineageCards.filter((c) => c.status === "AI_CHILD").length,
      activeCellsCount: eco.activeCount,
      coldCellsCount: eco.coldCount,
      activeS3Count,
      townCharterStatus: "ACTIVE (3 Statutes)",
      lineageCards: this.lineage.lineageCards.filter((c) => c.status !== "CLAIMED"),
      canResume: Boolean(resumable),
      resumeName: resumable ? `${resumable.name} ${resumable.familyName}` : undefined,
      recentDeaths: this.lineage.deathRecords.slice(-5).reverse()
    };
  }

  public buildSnapshotFor(viewerId: string | null, sessionToken?: string, nowMs = Date.now()): WorldSnapshot {
    const viewer = viewerId ? this.entities.get(viewerId) : undefined;
    const entities: EntitySnapshot[] = Array.from(this.entities.values()).map((e) => ({
      id: e.id,
      name: e.name,
      familyName: e.familyName,
      kind: e.kind,
      pos: serializeVec3i64(e.pos),
      yaw: e.yaw,
      pitch: e.pitch,
      up: e.up,
      isMoving: e.isMoving,
      isSprinting: e.isSprinting,
      orbitMode: e.orbitMode,
      jurisdictionId: e.jurisdictionId,
      activeScale: e.activeScale,
      bio: e.bio,
      psych: e.psych,
      skills: e.skills,
      inventory: e.inventory,
      coins: e.coins,
      penalty: e.penalty,
      interactingStationId: e.interactingStationId,
      chatBubble: e.chatBubble
    }));

    const stations: WorldStationSnapshot[] = Array.from(this.stations.values()).map((s) => ({
      id: s.id,
      kind: s.kind,
      name: s.name,
      pos: serializeVec3i64(s.pos),
      ownerId: s.ownerId,
      ownerName: s.ownerName,
      jurisdictionId: s.jurisdictionId,
      hearth: s.hearth ? { ...s.hearth } : undefined,
      activeUserId: s.activeUserId
    }));

    const eco = this.ecology.getStats();
    let s3Count = 0;
    for (const s of this.stations.values()) if (s.activeUserId) s3Count++;
    const activeCell = viewer ? this.ecology.getCell(posToQuadCell(viewer.pos).cellId) : undefined;

    return {
      tick: this.tickCount,
      serverTimeMs: nowMs,
      s0: this.s0,
      youId: viewerId,
      entities,
      stations,
      estates: this.lineage.estates,
      activeCell,
      scaleCounts: {
        s0: 1,
        s1Active: eco.activeCount,
        s1Cold: eco.coldCount,
        s2: entities.length,
        s3: s3Count
      },
      telemetry: this.getLobbyTelemetry(sessionToken)
    };
  }

  public saveToDisk(nowMs = Date.now()): void {
    const entities: PersistedEntity[] = Array.from(this.entities.values()).map((e) => ({
      id: e.id,
      sessionToken: e.sessionToken,
      name: e.name,
      familyName: e.familyName,
      kind: e.kind,
      pos: serializeVec3i64(e.pos),
      yaw: e.yaw,
      pitch: e.pitch,
      bio: e.bio,
      psych: e.psych,
      skills: e.skills,
      inventory: e.inventory,
      coins: e.coins,
      penalty: e.penalty,
      activeScale: e.activeScale,
      offlineSinceMs: e.offlineSinceMs,
      offlineBaselineBio: e.offlineBaselineBio,
      offlineBaselinePsych: e.offlineBaselinePsych,
      offlineActions: e.offlineActions,
      offlineLegal: e.offlineLegal
    }));

    const stations: PersistedStation[] = Array.from(this.stations.values()).map((s) => ({
      id: s.id,
      kind: s.kind,
      name: s.name,
      pos: serializeVec3i64(s.pos),
      ownerId: s.ownerId,
      ownerName: s.ownerName,
      jurisdictionId: s.jurisdictionId,
      hearth: s.hearth
    }));

    const state: PersistedWorldState = {
      version: 1,
      savedAtMs: nowMs,
      worldTimeS: this.worldTimeS,
      tick: this.tickCount,
      cells: this.ecology.exportCells(),
      entities,
      stations,
      estates: this.lineage.estates,
      reports: this.legal.reports,
      reputations: this.legal.getReputations(),
      lineageCards: this.lineage.lineageCards,
      deathRecords: this.lineage.deathRecords,
      pendingAutopsies: this.lineage.exportPendingAutopsies()
    };

    this.persistence.save(state);
  }
}
