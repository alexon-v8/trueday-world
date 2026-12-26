/**
 * S1 Regional Ecology Engine:
 *  - Active QuadCube cells tick at 0.2 Hz with damped logistic growth + neighbor diffusion.
 *  - Uninhabited COLD cells consume zero tick CPU and catch up via closed-form analytical
 *    equations (exponential Newton cooling + logistic growth) on re-entry.
 */
import { getJurisdictionAtDir } from "../shared/governance";
import { cellIdToCenterDir, getCellNeighbors } from "../shared/quadcube";
import {
  computeLocalAmbientTempK,
  diffuseS1Neighbors,
  S0PlanetaryState,
  S1CellEcology,
  stepS1CellClosedForm
} from "../shared/scales";
import { sampleTerrain } from "../shared/terrain";

export class EcologyEngine {
  private cells = new Map<string, S1CellEcology>();

  constructor(initialCells?: S1CellEcology[]) {
    if (initialCells) {
      for (const c of initialCells) {
        this.cells.set(c.cellId, { ...c });
      }
    }
  }

  public getOrCreateCell(cellId: string, worldTimeS: number, s0: S0PlanetaryState): S1CellEcology {
    let cell = this.cells.get(cellId);
    if (!cell) {
      const dir = cellIdToCenterDir(cellId);
      const terrain = sampleTerrain(dir);
      const jurisdictionId = getJurisdictionAtDir(dir);
      const isForest = terrain.biome === "forest";
      const isTown = terrain.biome === "town";
      const isPeaks = terrain.biome === "peaks";

      const treeCapacity = isForest ? 2600 : isTown ? 550 : isPeaks ? 300 : 1200;
      const forageCapacity = isForest ? 180 : isTown ? 95 : isPeaks ? 35 : 140;
      const wildlifeCapacity = isForest ? 14 : isTown ? 3.5 : isPeaks ? 4 : 8;

      cell = {
        cellId,
        soilFertility: isPeaks ? 0.35 : isForest ? 0.88 : isTown ? 0.72 : 0.78,
        treeBiomass: treeCapacity * 0.78,
        treeCapacity,
        forageDensity: forageCapacity * 0.82,
        forageCapacity,
        wildlifePop: wildlifeCapacity * 0.72,
        wildlifeCapacity,
        jurisdictionId,
        lastSimulatedAtS: worldTimeS,
        ambientTempK: computeLocalAmbientTempK(s0, dir, terrain.elevationM),
        active: false
      };
      this.cells.set(cellId, cell);
    }
    return cell;
  }

  /** Activate a cell and run closed-form COLD catch-up if elapsed time > 0. */
  public wakeCell(cellId: string, worldTimeS: number, s0: S0PlanetaryState): S1CellEcology {
    const cell = this.getOrCreateCell(cellId, worldTimeS, s0);
    const dtS = Math.max(0, worldTimeS - cell.lastSimulatedAtS);
    if (!cell.active && dtS > 0.5) {
      const dir = cellIdToCenterDir(cellId);
      const terrain = sampleTerrain(dir);
      const targetTempK = computeLocalAmbientTempK(s0, dir, terrain.elevationM);
      stepS1CellClosedForm(cell, dtS, targetTempK);
      cell.lastSimulatedAtS = worldTimeS;
    }
    cell.active = true;
    return cell;
  }

  /** Tick ONLY active cells at S1 cadence (0.2 Hz), marking uninhabited cells COLD. */
  public tickActiveCells(activeCellIds: Set<string>, worldTimeS: number, s0: S0PlanetaryState, dtS: number): void {
    for (const cell of this.cells.values()) {
      if (!activeCellIds.has(cell.cellId)) {
        cell.active = false;
      }
    }

    for (const cellId of activeCellIds) {
      const cell = this.wakeCell(cellId, worldTimeS, s0);
      const dir = cellIdToCenterDir(cellId);
      const terrain = sampleTerrain(dir);
      const targetTempK = computeLocalAmbientTempK(s0, dir, terrain.elevationM);

      const elapsed = Math.max(dtS, worldTimeS - cell.lastSimulatedAtS);
      stepS1CellClosedForm(cell, elapsed, targetTempK);
      cell.lastSimulatedAtS = worldTimeS;

      const neighborIds = getCellNeighbors(cellId);
      const neighbors: S1CellEcology[] = [];
      for (const nid of neighborIds) {
        const nb = this.cells.get(nid);
        if (nb) neighbors.push(nb);
      }
      diffuseS1Neighbors(cell, neighbors, elapsed);
    }
  }

  /** Exact mass-conserving harvest commit from S2/S3 back up to S1 cell. */
  public harvestForage(cellId: string, amountKg: number, worldTimeS: number, s0: S0PlanetaryState): number {
    const cell = this.wakeCell(cellId, worldTimeS, s0);
    const taken = Math.max(0, Math.min(cell.forageDensity, amountKg));
    cell.forageDensity = Math.max(0, cell.forageDensity - taken);
    cell.soilFertility = Math.max(0.05, cell.soilFertility - taken * 0.0008);
    return taken;
  }

  public harvestWood(cellId: string, amountKg: number, worldTimeS: number, s0: S0PlanetaryState): number {
    const cell = this.wakeCell(cellId, worldTimeS, s0);
    const taken = Math.max(0, Math.min(cell.treeBiomass, amountKg));
    cell.treeBiomass = Math.max(0, cell.treeBiomass - taken);
    cell.soilFertility = Math.max(0.05, cell.soilFertility - taken * 0.00018);
    return taken;
  }

  public getStats(): { activeCount: number; coldCount: number; totalTreeBiomass: number; totalForage: number } {
    let activeCount = 0;
    let coldCount = 0;
    let totalTreeBiomass = 0;
    let totalForage = 0;
    for (const c of this.cells.values()) {
      if (c.active) activeCount++;
      else coldCount++;
      totalTreeBiomass += c.treeBiomass;
      totalForage += c.forageDensity;
    }
    return { activeCount, coldCount, totalTreeBiomass, totalForage };
  }

  public exportCells(): S1CellEcology[] {
    return Array.from(this.cells.values()).map((c) => ({ ...c }));
  }

  public getCell(cellId: string): S1CellEcology | undefined {
    return this.cells.get(cellId);
  }
}
