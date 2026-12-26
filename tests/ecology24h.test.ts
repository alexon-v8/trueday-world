import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PersistenceManager } from "../server/persistence";
import { TrueDayWorld } from "../server/world";

describe("24-Hour Accelerated Botmen Ecology & Persistence", () => {
  it("keeps >= 50% of 12 Botmen alive with sustainable forest biomass over 24 simulated hours", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trueday-eco-"));
    const world = new TrueDayWorld(new PersistenceManager(tmpDir));
    expect(world.entities.size).toBe(12);

    // Run 24 hours accelerated (dt = 6s per step -> 14,400 steps is super fast)
    const steps = 14_400;
    const dtS = 6.0;
    for (let i = 0; i < steps; i++) {
      world.step(dtS, 1_000_000 + i * 6000);
    }

    const aliveBotmen = Array.from(world.entities.values()).filter((e) => e.kind === "botman").length;
    expect(aliveBotmen).toBeGreaterThanOrEqual(6);

    const ecoStats = world.ecology.getStats();
    expect(ecoStats.totalTreeBiomass).toBeGreaterThan(200);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("atomically saves and reloads world state (shelters, hearths, ecology, ledger, Botmen, estates)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trueday-persist-"));
    const pm = new PersistenceManager(tmpDir);
    const w1 = new TrueDayWorld(pm);
    const p = w1.createHumanForNewcomer("tok_test_1234", "Maya", "Sol");
    w1.handleClientMessage(p.id, { type: "PLACE_STRUCTURE", kind: "shelter" });
    w1.handleClientMessage(p.id, { type: "COMMIT_TEST_CRIME", statute: "THEFT" });
    w1.executePermanentDeath(p, "Fatal Hypothermia Test", 55555);
    w1.saveToDisk(55555);

    const w2 = new TrueDayWorld(pm);
    expect(w2.stations.size).toBe(w1.stations.size);
    expect(w2.legal.reports.length).toBe(w1.legal.reports.length);
    expect(w2.lineage.estates.length).toBe(w1.lineage.estates.length);
    expect(w2.lineage.deathRecords.length).toBe(1);
    expect(w2.entities.size).toBeGreaterThanOrEqual(4);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
