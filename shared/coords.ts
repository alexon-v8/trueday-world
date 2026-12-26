/**
 * Exact 64-bit integer millimeter coordinate math using BigInt.
 * 1 unit = 1 millimeter (mm). Floating-origin conversion always subtracts
 * the camera/reference Vec3i64 in BigInt space before casting to IEEE-754 meters.
 */

export interface Vec3i64 {
  x: bigint;
  y: bigint;
  z: bigint;
}

export interface Vec3f {
  x: number;
  y: number;
  z: number;
}

export interface Vec3i64JSON {
  x: string;
  y: string;
  z: string;
}

export const ZERO_I64: Vec3i64 = { x: 0n, y: 0n, z: 0n };

export function vec3i64(x: bigint | number, y: bigint | number, z: bigint | number): Vec3i64 {
  return {
    x: typeof x === "bigint" ? x : BigInt(Math.round(x)),
    y: typeof y === "bigint" ? y : BigInt(Math.round(y)),
    z: typeof z === "bigint" ? z : BigInt(Math.round(z))
  };
}

export function mmFromMeters(x: number, y: number, z: number): Vec3i64 {
  return {
    x: BigInt(Math.round(x * 1000)),
    y: BigInt(Math.round(y * 1000)),
    z: BigInt(Math.round(z * 1000))
  };
}

export function addI64(a: Vec3i64, b: Vec3i64): Vec3i64 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subI64(a: Vec3i64, b: Vec3i64): Vec3i64 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function addMetersI64(pos: Vec3i64, dx: number, dy: number, dz: number): Vec3i64 {
  return {
    x: pos.x + BigInt(Math.round(dx * 1000)),
    y: pos.y + BigInt(Math.round(dy * 1000)),
    z: pos.z + BigInt(Math.round(dz * 1000))
  };
}

export function lengthSqI64(v: Vec3i64): bigint {
  return v.x * v.x + v.y * v.y + v.z * v.z;
}

/** Integer sqrt for non-negative BigInt via Newton's method. */
export function sqrtBigInt(value: bigint): bigint {
  if (value <= 0n) return 0n;
  if (value < 4n) return 1n;
  let x = value;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + value / x) >> 1n;
  }
  return x;
}

export function lengthMetersI64(v: Vec3i64): number {
  return Number(sqrtBigInt(lengthSqI64(v))) / 1000;
}

export function distanceMetersI64(a: Vec3i64, b: Vec3i64): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  // Use exact BigInt distance up to large ranges, then convert safely
  const dSq = dx * dx + dy * dy + dz * dz;
  if (dSq === 0n) return 0;
  return Number(sqrtBigInt(dSq)) / 1000;
}

/**
 * Floating-origin projection: subtract origin in exact BigInt mm space,
 * then cast the small relative delta to Float32 meters.
 */
export function deltaToFloat32Meters(pos: Vec3i64, origin: Vec3i64): Vec3f {
  const dx = Number(pos.x - origin.x) * 0.001;
  const dy = Number(pos.y - origin.y) * 0.001;
  const dz = Number(pos.z - origin.z) * 0.001;
  return {
    x: Math.fround(dx),
    y: Math.fround(dy),
    z: Math.fround(dz)
  };
}

/**
 * Convert Vec3i64 direction to a normalized floating-point unit vector.
 * Uses BigInt scaling so even planetary distances produce zero NaNs.
 */
export function normalizeI64(v: Vec3i64): Vec3f {
  const lenMm = Number(sqrtBigInt(lengthSqI64(v)));
  if (lenMm <= 0) return { x: 0, y: 1, z: 0 };
  const x = Number(v.x) / lenMm;
  const y = Number(v.y) / lenMm;
  const z = Number(v.z) / lenMm;
  const inv = 1 / Math.hypot(x, y, z);
  return { x: x * inv, y: y * inv, z: z * inv };
}

export function normalizeF(v: Vec3f): Vec3f {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-12) return { x: 0, y: 1, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function dotF(a: Vec3f, b: Vec3f): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossF(a: Vec3f, b: Vec3f): Vec3f {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

export function scaleF(v: Vec3f, s: number): Vec3f {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function addF(a: Vec3f, b: Vec3f): Vec3f {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subF(a: Vec3f, b: Vec3f): Vec3f {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function projectToSphereRadiusI64(dir: Vec3f, radiusMm: bigint): Vec3i64 {
  const n = normalizeF(dir);
  const r = Number(radiusMm);
  return {
    x: BigInt(Math.round(n.x * r)),
    y: BigInt(Math.round(n.y * r)),
    z: BigInt(Math.round(n.z * r))
  };
}

export function serializeVec3i64(v: Vec3i64): Vec3i64JSON {
  return { x: v.x.toString(), y: v.y.toString(), z: v.z.toString() };
}

export function deserializeVec3i64(j: Vec3i64JSON): Vec3i64 {
  return { x: BigInt(j.x), y: BigInt(j.y), z: BigInt(j.z) };
}

export function formatCoordMm(v: Vec3i64): string {
  return `(${v.x.toString()}, ${v.y.toString()}, ${v.z.toString()}) mm`;
}
