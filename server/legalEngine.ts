/**
 * Witness-Based Legal & Evidence Enforcement Engine.
 * Zero omniscient police:
 *  - Inside FOUNDERS_CHARTER, violations ONLY trigger a legal report when
 *    physically observed by a live witness within WITNESS_RANGE_M (28 m).
 *  - Outside the charter (UNCLAIMED_FOREST), zero legal record is filed.
 */
import { BANISHMENT_DURATION_S, DETENTION_DURATION_S, WITNESS_RANGE_M } from "../shared/config";
import { distanceMetersI64, Vec3i64 } from "../shared/coords";
import {
  getStatute,
  JurisdictionId,
  LegalReputation,
  PenaltyState,
  StatuteCode,
  WitnessReport
} from "../shared/governance";
import { EntityKind } from "../shared/lineage";

export interface LegalEntityRef {
  id: string;
  name: string;
  kind: EntityKind;
  pos: Vec3i64;
  coins: number;
  penalty: PenaltyState;
  lawfulness: number;
}

export class LegalEngine {
  public reports: WitnessReport[] = [];
  private reputations = new Map<string, LegalReputation>();
  private reportCounter = 1;

  constructor(initialReports?: WitnessReport[], initialReputations?: LegalReputation[]) {
    if (initialReports) {
      this.reports = initialReports.slice(-120);
      this.reportCounter = this.reports.length + 1;
    }
    if (initialReputations) {
      for (const r of initialReputations) {
        this.reputations.set(r.entityId, { ...r });
      }
    }
  }

  public getOrCreateReputation(entityId: string, name: string): LegalReputation {
    let rep = this.reputations.get(entityId);
    if (!rep) {
      rep = { entityId, name, standing: 100, infractions: 0, finesPaid: 0 };
      this.reputations.set(entityId, rep);
    }
    rep.name = name;
    return rep;
  }

  /**
   * Evaluate a potential crime. Returns the filed WitnessReport if and only if:
   *  1. Jurisdiction is FOUNDERS_CHARTER
   *  2. At least one live witness (not the offender, not an ai_child) is within WITNESS_RANGE_M
   */
  public reportPossibleCrime(
    nowMs: number,
    jurisdictionId: JurisdictionId,
    statuteCode: StatuteCode,
    offender: LegalEntityRef,
    allEntities: LegalEntityRef[],
    customSummary?: string
  ): WitnessReport | null {
    if (jurisdictionId !== "FOUNDERS_CHARTER") {
      return null; // Unclaimed forest is lawless
    }

    let closestWitness: LegalEntityRef | null = null;
    let closestDist = WITNESS_RANGE_M;

    for (const candidate of allEntities) {
      if (candidate.id === offender.id) continue;
      if (candidate.kind === "ai_child") continue;
      const dist = distanceMetersI64(offender.pos, candidate.pos);
      if (dist <= closestDist) {
        closestDist = dist;
        closestWitness = candidate;
      }
    }

    if (!closestWitness) {
      return null; // Unobserved crime generates zero legal record
    }

    const statute = getStatute(statuteCode);
    const rep = this.getOrCreateReputation(offender.id, offender.name);
    rep.infractions += 1;
    rep.standing = Math.max(0, rep.standing - (statuteCode === "THEFT" ? 12 : 22));

    let penalty: WitnessReport["penalty"] = "FINE";
    let penaltyAmount = statute.fineCoins;

    if (offender.coins >= statute.fineCoins) {
      offender.coins -= statute.fineCoins;
      rep.finesPaid += statute.fineCoins;
      penalty = "FINE";
      penaltyAmount = statute.fineCoins;
    } else if (rep.standing < 55 && statute.banishmentSeconds > 0) {
      penalty = "BANISHMENT";
      penaltyAmount = BANISHMENT_DURATION_S;
      offender.penalty = {
        activeType: "BANISHMENT",
        expiresAtMs: nowMs + BANISHMENT_DURATION_S * 1000,
        reason: `Banished: ${statute.title}`
      };
    } else {
      penalty = "DETENTION";
      penaltyAmount = DETENTION_DURATION_S;
      offender.penalty = {
        activeType: "DETENTION",
        expiresAtMs: nowMs + DETENTION_DURATION_S * 1000,
        reason: `Detained: ${statute.title}`
      };
    }

    const report: WitnessReport = {
      id: `CASE-${String(this.reportCounter++).padStart(4, "0")}`,
      timestampMs: nowMs,
      jurisdictionId,
      statute: statuteCode,
      offenderId: offender.id,
      offenderName: offender.name,
      witnessId: closestWitness.id,
      witnessName: closestWitness.name,
      witnessKind: closestWitness.kind === "ai_child" ? "botman" : closestWitness.kind,
      distanceM: Number(closestDist.toFixed(1)),
      summary:
        customSummary ??
        `${closestWitness.name} witnessed ${offender.name} violate "${statute.title}" at ${closestDist.toFixed(1)} m.`,
      penalty,
      penaltyAmount,
      resolved: true
    };

    this.reports.push(report);
    if (this.reports.length > 120) this.reports.shift();

    return report;
  }

  public tickPenalties(nowMs: number, entities: LegalEntityRef[]): void {
    for (const ent of entities) {
      if (ent.penalty.activeType && nowMs >= ent.penalty.expiresAtMs) {
        ent.penalty = { activeType: null, expiresAtMs: 0, reason: "" };
      }
    }
  }

  public getReputations(): LegalReputation[] {
    return Array.from(this.reputations.values()).sort((a, b) => b.infractions - a.infractions || a.name.localeCompare(b.name));
  }
}
