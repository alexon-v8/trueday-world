/**
 * 6-face QuadCube projection with pole/seam clamping (zero NaNs),
 * cell ID addressing, neighbor lookup, radial gravity normal,
 * and parallel-transport tangent-plane basis.
 */
import { QUADCUBE_CELLS_PER_FACE } from "./config";
import { Vec3f, Vec3i64, crossF, dotF, normalizeF, normalizeI64 } from "./coords";

export type QuadFace = 0 | 1 | 2 | 3 | 4 | 5;
// 0:+X, 1:-X, 2:+Y (North/Founders' Town), 3:-Y (South), 4:+Z, 5:-Z

export interface QuadCellAddress {
  face: QuadFace;
  ix: number;
  iy: number;
  u: number; // [-1, 1]
  v: number; // [-1, 1]
  cellId: string;
}

const FACE_NAMES = ["PX", "NX", "PY", "NY", "PZ", "NZ"] as const;

export function makeCellId(face: QuadFace, ix: number, iy: number): string {
  const N = QUADCUBE_CELLS_PER_FACE;
  const cx = Math.max(0, Math.min(N - 1, ix));
  const cy = Math.max(0, Math.min(N - 1, iy));
  return `${FACE_NAMES[face]}_${cx}_${cy}`;
}

export function parseCellId(cellId: string): { face: QuadFace; ix: number; iy: number } {
  const parts = cellId.split("_");
  const faceIdx = FACE_NAMES.indexOf(parts[0] as (typeof FACE_NAMES)[number]);
  const face = (faceIdx >= 0 ? faceIdx : 2) as QuadFace;
  const ix = Math.max(0, Math.min(QUADCUBE_CELLS_PER_FACE - 1, Number(parts[1]) || 0));
  const iy = Math.max(0, Math.min(QUADCUBE_CELLS_PER_FACE - 1, Number(parts[2]) || 0));
  return { face, ix, iy };
}

/** Map a unit direction vector to QuadCube face, continuous (u,v) in [-1,1], and discrete cellId. */
export function dirToQuadCell(dir: Vec3f): QuadCellAddress {
  const n = normalizeF(dir);
  const ax = Math.abs(n.x);
  const ay = Math.abs(n.y);
  const az = Math.abs(n.z);

  let face: QuadFace;
  let u = 0;
  let v = 0;

  if (ax >= ay && ax >= az) {
    const inv = 1 / Math.max(ax, 1e-12);
    if (n.x >= 0) {
      face = 0;
      u = -n.z * inv;
      v = n.y * inv;
    } else {
      face = 1;
      u = n.z * inv;
      v = n.y * inv;
    }
  } else if (ay >= ax && ay >= az) {
    const inv = 1 / Math.max(ay, 1e-12);
    if (n.y >= 0) {
      face = 2;
      u = n.x * inv;
      v = -n.z * inv;
    } else {
      face = 3;
      u = n.x * inv;
      v = n.z * inv;
    }
  } else {
    const inv = 1 / Math.max(az, 1e-12);
    if (n.z >= 0) {
      face = 4;
      u = n.x * inv;
      v = n.y * inv;
    } else {
      face = 5;
      u = -n.x * inv;
      v = n.y * inv;
    }
  }

  u = Math.max(-1, Math.min(1, u));
  v = Math.max(-1, Math.min(1, v));

  const N = QUADCUBE_CELLS_PER_FACE;
  const ix = Math.max(0, Math.min(N - 1, Math.floor(((u + 1) * 0.5) * N)));
  const iy = Math.max(0, Math.min(N - 1, Math.floor(((v + 1) * 0.5) * N)));

  return { face, ix, iy, u, v, cellId: makeCellId(face, ix, iy) };
}

/** Map QuadCube face + (u, v) in [-1, 1] back to a normalized unit sphere direction. */
export function quadUVToDir(face: QuadFace, u: number, v: number): Vec3f {
  const cu = Math.max(-1, Math.min(1, u));
  const cv = Math.max(-1, Math.min(1, v));
  let raw: Vec3f;
  switch (face) {
    case 0:
      raw = { x: 1, y: cv, z: -cu };
      break;
    case 1:
      raw = { x: -1, y: cv, z: cu };
      break;
    case 2:
      raw = { x: cu, y: 1, z: -cv };
      break;
    case 3:
      raw = { x: cu, y: -1, z: cv };
      break;
    case 4:
      raw = { x: cu, y: cv, z: 1 };
      break;
    case 5:
      raw = { x: -cu, y: cv, z: -1 };
      break;
  }
  return normalizeF(raw);
}

/** Center unit direction for a cellId. */
export function cellIdToCenterDir(cellId: string): Vec3f {
  const { face, ix, iy } = parseCellId(cellId);
  const N = QUADCUBE_CELLS_PER_FACE;
  const u = ((ix + 0.5) / N) * 2 - 1;
  const v = ((iy + 0.5) / N) * 2 - 1;
  return quadUVToDir(face, u, v);
}

/** Returns 4-neighborhood cell IDs across face seams seamlessly. */
export function getCellNeighbors(cellId: string): string[] {
  const { face, ix, iy } = parseCellId(cellId);
  const N = QUADCUBE_CELLS_PER_FACE;
  const step = 2 / N;
  const uCenter = ((ix + 0.5) / N) * 2 - 1;
  const vCenter = ((iy + 0.5) / N) * 2 - 1;

  const offsets: Array<[number, number]> = [
    [step, 0],
    [-step, 0],
    [0, step],
    [0, -step]
  ];

  const seen = new Set<string>();
  const neighbors: string[] = [];

  for (const [du, dv] of offsets) {
    const nu = uCenter + du;
    const nv = vCenter + dv;
    let raw: Vec3f;
    switch (face) {
      case 0:
        raw = { x: 1, y: nv, z: -nu };
        break;
      case 1:
        raw = { x: -1, y: nv, z: nu };
        break;
      case 2:
        raw = { x: nu, y: 1, z: -nv };
        break;
      case 3:
        raw = { x: nu, y: -1, z: nv };
        break;
      case 4:
        raw = { x: nu, y: nv, z: 1 };
        break;
      case 5:
        raw = { x: -nu, y: nv, z: -1 };
        break;
    }
    const addr = dirToQuadCell(raw);
    if (addr.cellId !== cellId && !seen.has(addr.cellId)) {
      seen.add(addr.cellId);
      neighbors.push(addr.cellId);
    }
  }
  return neighbors;
}

export function posToQuadCell(pos: Vec3i64): QuadCellAddress {
  return dirToQuadCell(normalizeI64(pos));
}

export function radialNormal(pos: Vec3i64): Vec3f {
  return normalizeI64(pos);
}

/**
 * Compute an orthonormal tangent-plane frame (east, north, up) aligned with
 * the radial normal using parallel transport against a stable reference vector.
 */
export function tangentFrame(upInput: Vec3f, prevForward?: Vec3f): {
  up: Vec3f;
  forward: Vec3f;
  right: Vec3f;
} {
  const up = normalizeF(upInput);
  let ref = prevForward && Number.isFinite(prevForward.x) ? prevForward : { x: 0, y: 0, z: -1 };
  let projected = {
    x: ref.x - up.x * dotF(ref, up),
    y: ref.y - up.y * dotF(ref, up),
    z: ref.z - up.z * dotF(ref, up)
  };
  let plen = Math.hypot(projected.x, projected.y, projected.z);
  if (plen < 1e-5) {
    // Fallback axis guaranteed not parallel to up
    ref = Math.abs(up.x) < 0.8 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    projected = {
      x: ref.x - up.x * dotF(ref, up),
      y: ref.y - up.y * dotF(ref, up),
      z: ref.z - up.z * dotF(ref, up)
    };
    plen = Math.hypot(projected.x, projected.y, projected.z);
  }
  const forward = { x: projected.x / plen, y: projected.y / plen, z: projected.z / plen };
  const right = normalizeF(crossF(forward, up));
  return { up, forward, right };
}
