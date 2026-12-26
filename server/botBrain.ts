/**
 * Unified Utility AI + Psychological Traits + Hardwired Autonomic Survival Reflexes.
 * Drives Botmen, Shadow Bots (offline human avatars), and AI Children identically.
 */
import { HYPOTHERMIA_WARNING_K, PLANET_RADIUS_M } from "../shared/config";
import { distanceMetersI64, normalizeF, normalizeI64, Vec3f, Vec3i64 } from "../shared/coords";
import { BiologyState, InventoryItem, PsychologyState, SkillProfile } from "../shared/lineage";
import { SPRING_CENTER_DIR, surfacePosOnDir, TOWN_CENTER_DIR } from "../shared/terrain";

export type BotIntent =
  | "IDLE"
  | "SEEK_WARMTH"
  | "FORAGE"
  | "GATHER_WOOD"
  | "SEEK_WATER"
  | "SOCIALIZE"
  | "TEND_FIRE"
  | "WANDER"
  | "DETENTION_WAIT";

export interface BotContext {
  id: string;
  pos: Vec3i64;
  bio: BiologyState;
  psych: PsychologyState;
  skills: SkillProfile;
  inventory: InventoryItem[];
  inDetention: boolean;
  nearestHearthPos: Vec3i64 | null;
  nearestHearthFuelKg: number;
  nearestBotPos: Vec3i64 | null;
  detentionCenterPos: Vec3i64;
  blockedSeconds: number;
  seedPhase: number;
  worldTimeS: number;
}

export interface BotDecision {
  intent: BotIntent;
  moveDir: Vec3f | null; // target tangent direction (unit vector on sphere or world delta)
  targetPos: Vec3i64 | null;
  wantsEat: boolean;
  wantsDrink: boolean;
  wantsForage: boolean;
  wantsGatherWood: boolean;
  wantsTendFire: boolean;
  wantsSprint: boolean;
  actionNote?: string;
}

function getQty(inv: InventoryItem[], kind: InventoryItem["kind"]): number {
  const it = inv.find((i) => i.kind === kind);
  return it ? it.qty : 0;
}

function dirTowardTarget(from: Vec3i64, to: Vec3i64): Vec3f {
  return normalizeF({
    x: Number(to.x - from.x) * 0.001,
    y: Number(to.y - from.y) * 0.001,
    z: Number(to.z - from.z) * 0.001
  });
}

export function computeBotDecision(ctx: BotContext): BotDecision {
  const decision: BotDecision = {
    intent: "IDLE",
    moveDir: null,
    targetPos: null,
    wantsEat: false,
    wantsDrink: false,
    wantsForage: false,
    wantsGatherWood: false,
    wantsTendFire: false,
    wantsSprint: false
  };

  // --- 1. Hardwired Autonomic Survival Reflexes ---
  if (ctx.bio.caloriesKcal < 1150 && (getQty(ctx.inventory, "cooked_food") > 0 || getQty(ctx.inventory, "berries") > 0)) {
    decision.wantsEat = true;
    decision.actionNote = "Ate carried food (autonomic reflex)";
  }
  if (ctx.bio.hydrationPct < 52 && getQty(ctx.inventory, "water_flask") > 0) {
    decision.wantsDrink = true;
    decision.actionNote = "Drank from water flask (autonomic reflex)";
  }

  // Unstuck step if blocked > 8 seconds
  if (ctx.blockedSeconds > 8) {
    const angle = ctx.seedPhase + ctx.worldTimeS * 0.7;
    decision.intent = "WANDER";
    decision.moveDir = normalizeF({ x: Math.cos(angle), y: 0, z: Math.sin(angle) });
    decision.actionNote = "Unstuck step reflex";
    return decision;
  }

  // Detention bounds
  if (ctx.inDetention) {
    decision.intent = "DETENTION_WAIT";
    const d = distanceMetersI64(ctx.pos, ctx.detentionCenterPos);
    if (d > 5.0) {
      decision.targetPos = ctx.detentionCenterPos;
      decision.moveDir = dirTowardTarget(ctx.pos, ctx.detentionCenterPos);
    }
    return decision;
  }

  // Hypothermia autonomic reflex
  if (ctx.bio.coreTempK < HYPOTHERMIA_WARNING_K && ctx.nearestHearthPos) {
    const d = distanceMetersI64(ctx.pos, ctx.nearestHearthPos);
    decision.intent = "SEEK_WARMTH";
    decision.targetPos = ctx.nearestHearthPos;
    decision.wantsSprint = ctx.bio.coreTempK < 306.8;
    if (d > 2.2) {
      decision.moveDir = dirTowardTarget(ctx.pos, ctx.nearestHearthPos);
    } else if (getQty(ctx.inventory, "wood") > 0 && ctx.nearestHearthFuelKg < 3.5) {
      decision.wantsTendFire = true;
    }
    return decision;
  }

  // --- 2. Psychology-Weighted Utility AI ---
  const woodQty = getQty(ctx.inventory, "wood");
  const foodQty = getQty(ctx.inventory, "berries") + getQty(ctx.inventory, "cooked_food");
  const waterQty = getQty(ctx.inventory, "water_flask");

  const stressBias = ctx.psych.stress / 100; // high stress -> cautious, fire/safety seeking
  const socialBias = ctx.psych.socialNeed / 100;

  const scores: Array<{ intent: BotIntent; score: number }> = [
    {
      intent: "SEEK_WATER",
      score: (ctx.bio.hydrationPct < 60 ? 75 : waterQty < 1 ? 48 : 8) + (1 - ctx.bio.hydrationPct / 100) * 40
    },
    {
      intent: "FORAGE",
      score: (foodQty < 2 ? 56 : ctx.bio.caloriesKcal < 1400 ? 64 : 18) + (ctx.skills.foragingRhythm * 12) - stressBias * 14
    },
    {
      intent: "GATHER_WOOD",
      score: (woodQty < 2 ? 46 : 12) + ctx.skills.firecraftPrecision * 8 - stressBias * 10
    },
    {
      intent: "TEND_FIRE",
      score: ctx.nearestHearthPos && ctx.nearestHearthFuelKg < 2.8 && woodQty > 0 ? 70 + stressBias * 15 : 4
    },
    {
      intent: "SOCIALIZE",
      score: socialBias * 68 + (stressBias > 0.55 ? 24 : 0)
    },
    {
      intent: "WANDER",
      score: 18 - stressBias * 12
    }
  ];

  scores.sort((a, b) => b.score - a.score);
  const best = scores[0].intent;
  decision.intent = best;

  const springPos = surfacePosOnDir(SPRING_CENTER_DIR, 0);
  const townPos = surfacePosOnDir(TOWN_CENTER_DIR, 0);
  const phaseAngle = ctx.seedPhase + Math.floor(ctx.worldTimeS / 22) * 1.1;

  switch (best) {
    case "SEEK_WATER": {
      const dist = distanceMetersI64(ctx.pos, springPos);
      if (dist > 6.5) {
        decision.targetPos = springPos;
        decision.moveDir = dirTowardTarget(ctx.pos, springPos);
      } else {
        decision.wantsDrink = true;
        decision.wantsForage = true;
      }
      break;
    }
    case "TEND_FIRE": {
      if (ctx.nearestHearthPos) {
        const dist = distanceMetersI64(ctx.pos, ctx.nearestHearthPos);
        if (dist > 2.4) {
          decision.targetPos = ctx.nearestHearthPos;
          decision.moveDir = dirTowardTarget(ctx.pos, ctx.nearestHearthPos);
        } else {
          decision.wantsTendFire = true;
        }
      }
      break;
    }
    case "SOCIALIZE": {
      const target = ctx.nearestHearthPos ?? ctx.nearestBotPos ?? townPos;
      const dist = distanceMetersI64(ctx.pos, target);
      if (dist > 4.8) {
        decision.targetPos = target;
        decision.moveDir = dirTowardTarget(ctx.pos, target);
      }
      break;
    }
    case "FORAGE":
    case "GATHER_WOOD": {
      // Forest ring sits ~40..65 m from town center
      const curDir = normalizeI64(ctx.pos);
      const distFromTown = Math.acos(Math.max(-1, Math.min(1, curDir.y))) * PLANET_RADIUS_M;
      if (distFromTown < 30 || distFromTown > 82) {
        const targetDir = normalizeF({
          x: Math.cos(phaseAngle) * (48 / PLANET_RADIUS_M),
          y: 1,
          z: Math.sin(phaseAngle) * (48 / PLANET_RADIUS_M)
        });
        const dest = surfacePosOnDir(targetDir, 0);
        decision.targetPos = dest;
        decision.moveDir = dirTowardTarget(ctx.pos, dest);
      } else {
        // Gentle local harvest loop
        decision.wantsForage = best === "FORAGE";
        decision.wantsGatherWood = best === "GATHER_WOOD";
        const driftAngle = ctx.seedPhase + ctx.worldTimeS * 0.25;
        decision.moveDir = normalizeF({ x: Math.cos(driftAngle), y: 0, z: Math.sin(driftAngle) });
      }
      break;
    }
    case "WANDER":
    default: {
      const targetDist = 14 + ((Math.sin(ctx.seedPhase * 3.1) * 0.5 + 0.5) * 18);
      const targetDir = normalizeF({
        x: Math.cos(phaseAngle) * (targetDist / PLANET_RADIUS_M),
        y: 1,
        z: Math.sin(phaseAngle) * (targetDist / PLANET_RADIUS_M)
      });
      const dest = surfacePosOnDir(targetDir, 0);
      if (distanceMetersI64(ctx.pos, dest) > 3.5) {
        decision.targetPos = dest;
        decision.moveDir = dirTowardTarget(ctx.pos, dest);
      }
      break;
    }
  }

  return decision;
}
