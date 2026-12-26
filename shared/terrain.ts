/**
 * Deterministic seeded sphere terrain generating:
 * - Founders' Town (flat fertile basin around +Y pole = (0, R, 0))
 * - Freshwater Spring (basin offset ~42 m from town center)
 * - Deep Wilderness Forest (ring & rolling hills outside town charter)
 * - Peaks (elevated mountain ridges across the planet)
 */
import { PLANET_RADIUS_M, PLANET_RADIUS_MM, PLANET_SEED, SPRING_RADIUS_M, TOWN_CHARTER_RADIUS_M } from "./config";
import { Vec3f, Vec3i64, normalizeF, projectToSphereRadiusI64 } from "./coords";

export type BiomeType = "town" | "spring" | "meadow" | "forest" | "peaks";

export interface TerrainSample {
  elevationM: number;
  elevationMm: bigint;
  surfaceRadiusMm: bigint;
  biome: BiomeType;
  slope: number;
  moisture: number;
}

/** Anchor direction for Founders' Town center (+Y pole) */
export const TOWN_CENTER_DIR: Vec3f = { x: 0, y: 1, z: 0 };

/** Anchor direction for the Freshwater Spring (~58 m NE of town center, right on the meadow/forest edge) */
export const SPRING_CENTER_DIR: Vec3f = normalizeF({ x: 38 / PLANET_RADIUS_M, y: 1, z: -44 / PLANET_RADIUS_M });

/** Anchor direction for the nearby Peak ridge (~240 m east of town) */
export const PEAK_CENTER_DIR: Vec3f = normalizeF({ x: 240 / PLANET_RADIUS_M, y: 1, z: 95 / PLANET_RADIUS_M });

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1597334677) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function valueNoise3D(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);

  const c000 = hash3(ix, iy, iz, seed);
  const c100 = hash3(ix + 1, iy, iz, seed);
  const c010 = hash3(ix, iy + 1, iz, seed);
  const c110 = hash3(ix + 1, iy + 1, iz, seed);
  const c001 = hash3(ix, iy, iz + 1, seed);
  const c101 = hash3(ix + 1, iy, iz + 1, seed);
  const c011 = hash3(ix, iy + 1, iz + 1, seed);
  const c111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  return lerp(
    lerp(lerp(c000, c100, fx), lerp(c010, c110, fx), fy),
    lerp(lerp(c001, c101, fx), lerp(c011, c111, fx), fy),
    fz
  );
}

function fbm3D(x: number, y: number, z: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    sum += amp * (valueNoise3D(x * freq, y * freq, z * freq, seed + i * 97) * 2 - 1);
    freq *= 2.05;
    amp *= 0.5;
  }
  return sum;
}

export function angularDistanceMeters(a: Vec3f, b: Vec3f): number {
  const na = normalizeF(a);
  const nb = normalizeF(b);
  const dot = Math.max(-1, Math.min(1, na.x * nb.x + na.y * nb.y + na.z * nb.z));
  return Math.acos(dot) * PLANET_RADIUS_M;
}

export function sampleElevationM(dirInput: Vec3f): number {
  const d = normalizeF(dirInput);
  const nBroad = fbm3D(d.x * 3.2, d.y * 3.2, d.z * 3.2, PLANET_SEED);
  const nDetail = fbm3D(d.x * 16.0, d.y * 16.0, d.z * 16.0, PLANET_SEED + 777);
  const ridge = Math.pow(Math.max(0, fbm3D(d.x * 6.5, d.y * 6.5, d.z * 6.5, PLANET_SEED + 333)), 2);

  let elev = nBroad * 42 + nDetail * 5.5 + ridge * 95;

  // Flatten Founders' Town basin smoothly around +Y pole
  const townDist = angularDistanceMeters(d, TOWN_CENTER_DIR);
  if (townDist < TOWN_CHARTER_RADIUS_M * 1.45) {
    const t = Math.max(0, Math.min(1, (townDist - TOWN_CHARTER_RADIUS_M * 0.55) / (TOWN_CHARTER_RADIUS_M * 0.9)));
    const smooth = t * t * (3 - 2 * t);
    elev = lerp(0.0, elev, smooth);
  }

  // Carve Freshwater Spring depression
  const springDist = angularDistanceMeters(d, SPRING_CENTER_DIR);
  if (springDist < SPRING_RADIUS_M * 1.7) {
    const t = Math.max(0, Math.min(1, springDist / (SPRING_RADIUS_M * 1.7)));
    elev = lerp(-2.4, elev, t * t * (3 - 2 * t));
  }

  // Sculpt prominent local peak ridge
  const peakDist = angularDistanceMeters(d, PEAK_CENTER_DIR);
  if (peakDist < 170) {
    const t = 1 - peakDist / 170;
    elev += t * t * 72;
  }

  return elev;
}

export function sampleTerrain(dirInput: Vec3f): TerrainSample {
  const d = normalizeF(dirInput);
  const elevationM = sampleElevationM(d);
  const eps = 1.5 / PLANET_RADIUS_M;
  const ex = sampleElevationM({ x: d.x + eps, y: d.y, z: d.z });
  const ez = sampleElevationM({ x: d.x, y: d.y, z: d.z + eps });
  const slope = Math.min(2, Math.hypot(ex - elevationM, ez - elevationM) / 1.5);

  const townDist = angularDistanceMeters(d, TOWN_CENTER_DIR);
  const springDist = angularDistanceMeters(d, SPRING_CENTER_DIR);
  const moistureNoise = valueNoise3D(d.x * 8, d.y * 8, d.z * 8, PLANET_SEED + 999);
  const moisture = Math.max(0, Math.min(1, moistureNoise + (springDist < 65 ? 0.45 : 0)));

  let biome: BiomeType;
  if (springDist < SPRING_RADIUS_M) {
    biome = "spring";
  } else if (townDist < TOWN_CHARTER_RADIUS_M) {
    biome = "town";
  } else if (elevationM > 36 || slope > 0.72) {
    biome = "peaks";
  } else if (moisture > 0.42 || townDist < TOWN_CHARTER_RADIUS_M + 260) {
    biome = "forest";
  } else {
    biome = "meadow";
  }

  const elevationMm = BigInt(Math.round(elevationM * 1000));
  const surfaceRadiusMm = PLANET_RADIUS_MM + elevationMm;

  return { elevationM, elevationMm, surfaceRadiusMm, biome, slope, moisture };
}

export function surfacePosOnDir(dir: Vec3f, heightOffsetM = 0): Vec3i64 {
  const t = sampleTerrain(dir);
  const rMm = t.surfaceRadiusMm + BigInt(Math.round(heightOffsetM * 1000));
  return projectToSphereRadiusI64(dir, rMm);
}

/** Place a local tangent (eastM, northM) offset near Founders' Town onto the curved planet surface. */
export function townLocalToSurfacePos(eastM: number, northM: number, heightOffsetM = 0): Vec3i64 {
  const dir = normalizeF({
    x: eastM / PLANET_RADIUS_M,
    y: 1,
    z: -northM / PLANET_RADIUS_M
  });
  return surfacePosOnDir(dir, heightOffsetM);
}
