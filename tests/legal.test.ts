import { describe, expect, it } from "vitest";
import { LegalEngine } from "../server/legalEngine";
import { townLocalToSurfacePos } from "../shared/terrain";

describe("Witness-Based Legal System", () => {
  it("logs a witness report and applies bounded fine inside FOUNDERS_CHARTER when observed", () => {
    const legal = new LegalEngine();
    const offender = {
      id: "p1",
      name: "Alice",
      kind: "human" as const,
      pos: townLocalToSurfacePos(0, 0, 0),
      coins: 30,
      penalty: { activeType: null, expiresAtMs: 0, reason: "" },
      lawfulness: 0.9
    };
    const witness = {
      id: "b1",
      name: "Alden",
      kind: "botman" as const,
      pos: townLocalToSurfacePos(10, 0, 0), // 10 m away (< 28 m witness range)
      coins: 20,
      penalty: { activeType: null, expiresAtMs: 0, reason: "" },
      lawfulness: 0.95
    };

    const report = legal.reportPossibleCrime(1000, "FOUNDERS_CHARTER", "THEFT", offender, [offender, witness]);
    expect(report).not.toBeNull();
    expect(report?.witnessName).toBe("Alden");
    expect(report?.penalty).toBe("FINE");
    expect(offender.coins).toBe(15);
    expect(legal.reports.length).toBe(1);
  });

  it("generates zero legal record for unobserved theft in UNCLAIMED_FOREST", () => {
    const legal = new LegalEngine();
    const offender = {
      id: "p2",
      name: "Bob",
      kind: "human" as const,
      pos: townLocalToSurfacePos(120, 0, 0),
      coins: 30,
      penalty: { activeType: null, expiresAtMs: 0, reason: "" },
      lawfulness: 0.8
    };
    const farWitness = {
      id: "b1",
      name: "Alden",
      kind: "botman" as const,
      pos: townLocalToSurfacePos(0, 0, 0),
      coins: 20,
      penalty: { activeType: null, expiresAtMs: 0, reason: "" },
      lawfulness: 0.95
    };

    const report = legal.reportPossibleCrime(2000, "UNCLAIMED_FOREST", "THEFT", offender, [offender, farWitness]);
    expect(report).toBeNull();
    expect(legal.reports.length).toBe(0);
    expect(offender.coins).toBe(30);
  });
});
