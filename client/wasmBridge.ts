import { PLANET_RADIUS_M } from "../shared/config";
import { Vec3f, normalizeF } from "../shared/coords";
import { sampleTerrain } from "../shared/terrain";

export interface WasmKernelApi {
  readonly isWasmActive: boolean;
  readonly wasmBytes: number;
  sampleElevation(dx: number, dy: number, dz: number): number;
  buildTerrainPatch(
    centerDir: Vec3f,
    patchHalfM: number,
    segs: number,
    posOut: Float32Array,
    normOut: Float32Array,
    colOut: Float32Array,
    uvOut: Float32Array
  ): number;
  stepEntitySmoothing(
    displayPos: Float32Array,
    targetPos: Float32Array,
    displayYaw: Float32Array,
    targetYaw: Float32Array,
    count: number,
    dtS: number,
    lerpRate: number
  ): void;
  generateNoiseRgba(size: number, seed: number, octaves: number, outRgba: Uint8Array): void;
}

interface RawWasmExports {
  memory: WebAssembly.Memory;
  get_arena_base: () => number;
  get_arena_size: () => number;
  kernel_sample_elevation: (dx: number, dy: number, dz: number) => number;
  kernel_sample_terrain_out: (dx: number, dy: number, dz: number, out4Ptr: number) => number;
  build_terrain_patch: (
    cx: number,
    cy: number,
    cz: number,
    patchHalfM: number,
    segs: number,
    outPosPtr: number,
    outNormPtr: number,
    outColPtr: number,
    outUvPtr: number
  ) => number;
  step_entity_smoothing: (
    displayPosPtr: number,
    targetPosPtr: number,
    displayYawPtr: number,
    targetYawPtr: number,
    count: number,
    dtS: number,
    lerpRate: number
  ) => void;
  generate_noise_rgba: (size: number, seed: number, octaves: number, outRgbaPtr: number) => void;
}

// Arena byte offsets inside the 1 MiB static C++ g_arena:
//   Max patch segs = 96 -> 9,409 verts:
//     pos:  9409 * 3 * 4 = 112,908 B (align 16 -> 114,688)
//     norm: 114,688 B
//     col:  114,688 B
//     uv:   9409 * 2 * 4 = 75,272 B (align 16 -> 77,824)
//     total patch = 421,888 B
//   Entity smoothing max 256 entities:
//     displayPos: 256 * 3 * 4 = 3,072 B (4,096)
//     targetPos:  4,096 B
//     displayYaw: 256 * 4 = 1,024 B (2,048)
//     targetYaw:  2,048 B
//     total entities = 12,288 B
//   Noise RGBA max 256x256:
//     256 * 256 * 4 = 262,144 B
//   Grand total used: 696,320 B (680 KB < 1 MiB arena)
const MAX_PATCH_VERTS = 97 * 97;
const OFF_POS = 0;
const OFF_NORM = 114_688;
const OFF_COL = 229_376;
const OFF_UV = 344_064;
const OFF_ENT_DISP_POS = 421_888;
const OFF_ENT_TARG_POS = 425_984;
const OFF_ENT_DISP_YAW = 430_080;
const OFF_ENT_TARG_YAW = 432_128;
const OFF_NOISE_RGBA = 434_176;
const MAX_ENTITIES = 256;
const MAX_NOISE_PIXELS = 256 * 256;

const TWO_PI = Math.PI * 2;

function tsHash2(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + period * 2147483647 + seed * 1597334677) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967296;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : (c * (0.305306011 * c + 0.682171111) + 0.012522878) * c;
}

function createTsFallback(): WasmKernelApi {
  return {
    isWasmActive: false,
    wasmBytes: 0,
    sampleElevation(dx: number, dy: number, dz: number): number {
      return sampleTerrain({ x: dx, y: dy, z: dz }).elevationM;
    },
    buildTerrainPatch(centerDir, patchHalfM, segs, posOut, normOut, colOut, uvOut): number {
      const c = normalizeF(centerDir);
      const ref = Math.abs(c.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      const right = normalizeF({
        x: ref.y * c.z - ref.z * c.y,
        y: ref.z * c.x - ref.x * c.z,
        z: ref.x * c.y - ref.y * c.x
      });
      const forward = normalizeF({
        x: c.y * right.z - c.z * right.y,
        y: c.z * right.x - c.x * right.z,
        z: c.x * right.y - c.y * right.x
      });

      const stride = segs + 1;
      let vi = 0;
      for (let iz = 0; iz <= segs; iz++) {
        const northM = (iz / segs * 2 - 1) * patchHalfM;
        for (let ix = 0; ix <= segs; ix++) {
          const eastM = (ix / segs * 2 - 1) * patchHalfM;
          const d = normalizeF({
            x: c.x + (right.x * eastM + forward.x * northM) / PLANET_RADIUS_M,
            y: c.y + (right.y * eastM + forward.y * northM) / PLANET_RADIUS_M,
            z: c.z + (right.z * eastM + forward.z * northM) / PLANET_RADIUS_M
          });
          const t = sampleTerrain(d);
          const r = PLANET_RADIUS_M + t.elevationM;
          const p3 = vi * 3;
          posOut[p3] = d.x * r;
          posOut[p3 + 1] = d.y * r;
          posOut[p3 + 2] = d.z * r;

          let br = 0.616, bg = 0.722, bb = 0.506;
          if (t.biome === "town") { br = 0.659; bg = 0.729; bb = 0.561; }
          else if (t.biome === "spring") { br = 0.353; bg = 0.471; bb = 0.376; }
          else if (t.biome === "forest") { br = 0.545; bg = 0.663; bb = 0.478; }
          else if (t.biome === "peaks") { br = 0.541; bg = 0.529; bb = 0.514; }
          let cr = srgbToLinear(br), cg = srgbToLinear(bg), cb = srgbToLinear(bb);
          if (t.elevationM < 0 && t.biome !== "town") {
            const w = Math.max(0, Math.min(1, -t.elevationM * 0.45)) * 0.7;
            cr += (srgbToLinear(0.659) - cr) * w;
            cg += (srgbToLinear(0.588) - cg) * w;
            cb += (srgbToLinear(0.478) - cb) * w;
          }
          if (t.slope > 0.3) {
            const w = Math.max(0, Math.min(1, (t.slope - 0.3) / 0.45)) * 0.85;
            cr += (srgbToLinear(0.478) - cr) * w;
            cg += (srgbToLinear(0.459) - cg) * w;
            cb += (srgbToLinear(0.431) - cb) * w;
          }
          if (t.elevationM > 46) {
            const w = Math.max(0, Math.min(1, (t.elevationM - 46) / 28)) * 0.9;
            cr += (srgbToLinear(0.910) - cr) * w;
            cg += (srgbToLinear(0.933) - cg) * w;
            cb += (srgbToLinear(0.961) - cb) * w;
          }
          const ao = 0.86 + Math.min(0.2, Math.max(-0.18, t.elevationM * 0.0045));
          colOut[p3] = Math.min(1, cr * ao);
          colOut[p3 + 1] = Math.min(1, cg * ao);
          colOut[p3 + 2] = Math.min(1, cb * ao);

          const p2 = vi * 2;
          uvOut[p2] = eastM / 2.8;
          uvOut[p2 + 1] = northM / 2.8;
          vi++;
        }
      }

      for (let iz = 0; iz <= segs; iz++) {
        const z0 = iz > 0 ? iz - 1 : 0;
        const z1 = iz < segs ? iz + 1 : segs;
        for (let ix = 0; ix <= segs; ix++) {
          const x0 = ix > 0 ? ix - 1 : 0;
          const x1 = ix < segs ? ix + 1 : segs;
          const iL = (iz * stride + x0) * 3;
          const iR = (iz * stride + x1) * 3;
          const iD = (z0 * stride + ix) * 3;
          const iU = (z1 * stride + ix) * 3;
          const tx = posOut[iR] - posOut[iL];
          const ty = posOut[iR + 1] - posOut[iL + 1];
          const tz = posOut[iR + 2] - posOut[iL + 2];
          const bx = posOut[iU] - posOut[iD];
          const by = posOut[iU + 1] - posOut[iD + 1];
          const bz = posOut[iU + 2] - posOut[iD + 2];
          const n = normalizeF({ x: by * tz - bz * ty, y: bz * tx - bx * tz, z: bx * ty - by * tx });
          const o3 = (iz * stride + ix) * 3;
          normOut[o3] = n.x;
          normOut[o3 + 1] = n.y;
          normOut[o3 + 2] = n.z;
        }
      }
      return vi;
    },
    stepEntitySmoothing(displayPos, targetPos, displayYaw, targetYaw, count, dtS, lerpRate): void {
      const alpha = 1 - Math.exp(-lerpRate * dtS);
      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        displayPos[i3] += (targetPos[i3] - displayPos[i3]) * alpha;
        displayPos[i3 + 1] += (targetPos[i3 + 1] - displayPos[i3 + 1]) * alpha;
        displayPos[i3 + 2] += (targetPos[i3 + 2] - displayPos[i3 + 2]) * alpha;
        let diff = targetYaw[i] - displayYaw[i];
        while (diff > Math.PI) diff -= TWO_PI;
        while (diff < -Math.PI) diff += TWO_PI;
        displayYaw[i] += diff * alpha;
      }
    },
    generateNoiseRgba(size, seed, octaves, outRgba): void {
      const oct = Math.max(1, Math.min(6, octaves));
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          let sum = 0, amp = 0.5, norm = 0, period = 4;
          for (let o = 0; o < oct; o++) {
            const sx = u * period, sy = v * period;
            const ix = Math.floor(sx), iy = Math.floor(sy);
            const fx = sx - ix, fy = sy - iy;
            const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
            const a = tsHash2(ix, iy, period, seed + o * 131);
            const b = tsHash2(ix + 1, iy, period, seed + o * 131);
            const c = tsHash2(ix, iy + 1, period, seed + o * 131);
            const d = tsHash2(ix + 1, iy + 1, period, seed + o * 131);
            const n = a + (b - a) * ux + (c - a + (a - b - c + d) * ux) * uy;
            sum += amp * n;
            norm += amp;
            amp *= 0.5;
            period *= 2;
          }
          const bVal = Math.max(0, Math.min(255, Math.round((sum / norm) * 255)));
          const idx = (y * size + x) * 4;
          outRgba[idx] = bVal;
          outRgba[idx + 1] = bVal;
          outRgba[idx + 2] = bVal;
          outRgba[idx + 3] = 255;
        }
      }
    }
  };
}

let cachedPromise: Promise<WasmKernelApi> | null = null;

function wrapExports(exp: RawWasmExports, wasmBytes: number): WasmKernelApi {
  const base = exp.get_arena_base();
  const arenaSize = exp.get_arena_size();
  const fallback = createTsFallback();

  if (arenaSize < OFF_NOISE_RGBA + MAX_NOISE_PIXELS * 4) {
    console.warn("[WASM] Arena smaller than expected; using TS fallback.");
    return fallback;
  }

  return {
    isWasmActive: true,
    wasmBytes,
    sampleElevation(dx, dy, dz) {
      return exp.kernel_sample_elevation(dx, dy, dz);
    },
    buildTerrainPatch(centerDir, patchHalfM, segs, posOut, normOut, colOut, uvOut) {
      const verts = (segs + 1) * (segs + 1);
      if (verts > MAX_PATCH_VERTS) {
        return fallback.buildTerrainPatch(centerDir, patchHalfM, segs, posOut, normOut, colOut, uvOut);
      }
      const n = exp.build_terrain_patch(
        centerDir.x,
        centerDir.y,
        centerDir.z,
        patchHalfM,
        segs,
        base + OFF_POS,
        base + OFF_NORM,
        base + OFF_COL,
        base + OFF_UV
      );
      const buf = exp.memory.buffer;
      posOut.set(new Float32Array(buf, base + OFF_POS, n * 3));
      normOut.set(new Float32Array(buf, base + OFF_NORM, n * 3));
      colOut.set(new Float32Array(buf, base + OFF_COL, n * 3));
      uvOut.set(new Float32Array(buf, base + OFF_UV, n * 2));
      return n;
    },
    stepEntitySmoothing(displayPos, targetPos, displayYaw, targetYaw, count, dtS, lerpRate) {
      if (count <= 0) return;
      if (count > MAX_ENTITIES) {
        fallback.stepEntitySmoothing(displayPos, targetPos, displayYaw, targetYaw, count, dtS, lerpRate);
        return;
      }
      const buf = exp.memory.buffer;
      const wDispPos = new Float32Array(buf, base + OFF_ENT_DISP_POS, count * 3);
      const wTargPos = new Float32Array(buf, base + OFF_ENT_TARG_POS, count * 3);
      const wDispYaw = new Float32Array(buf, base + OFF_ENT_DISP_YAW, count);
      const wTargYaw = new Float32Array(buf, base + OFF_ENT_TARG_YAW, count);
      wDispPos.set(displayPos.subarray(0, count * 3));
      wTargPos.set(targetPos.subarray(0, count * 3));
      wDispYaw.set(displayYaw.subarray(0, count));
      wTargYaw.set(targetYaw.subarray(0, count));

      exp.step_entity_smoothing(
        base + OFF_ENT_DISP_POS,
        base + OFF_ENT_TARG_POS,
        base + OFF_ENT_DISP_YAW,
        base + OFF_ENT_TARG_YAW,
        count,
        dtS,
        lerpRate
      );

      displayPos.set(wDispPos);
      displayYaw.set(wDispYaw);
    },
    generateNoiseRgba(size, seed, octaves, outRgba) {
      if (size <= 0 || size * size > MAX_NOISE_PIXELS) {
        fallback.generateNoiseRgba(size, seed, octaves, outRgba);
        return;
      }
      exp.generate_noise_rgba(size, seed, octaves, base + OFF_NOISE_RGBA);
      outRgba.set(new Uint8Array(exp.memory.buffer, base + OFF_NOISE_RGBA, size * size * 4));
    }
  };
}

export function initWasmKernel(): Promise<WasmKernelApi> {
  if (cachedPromise) return cachedPromise;
  cachedPromise = (async () => {
    try {
      const wasmUrl = "./wasm/trueday_kernel.wasm";
      let instance: WebAssembly.Instance;
      let byteLen = 0;

      if (typeof WebAssembly.instantiateStreaming === "function") {
        try {
          const resp = await fetch(wasmUrl);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const cl = resp.headers.get("content-length");
          if (cl) byteLen = Number(cl) || 0;
          const res = await WebAssembly.instantiateStreaming(resp, {});
          instance = res.instance;
        } catch {
          const resp = await fetch(wasmUrl);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const buf = await resp.arrayBuffer();
          byteLen = buf.byteLength;
          const res = await WebAssembly.instantiate(buf, {});
          instance = res.instance;
        }
      } else {
        const resp = await fetch(wasmUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        byteLen = buf.byteLength;
        const res = await WebAssembly.instantiate(buf, {});
        instance = res.instance;
      }

      return wrapExports(instance.exports as unknown as RawWasmExports, byteLen);
    } catch (err) {
      console.warn("[TrueDay] WASM kernel unavailable, running TypeScript fallback:", err);
      return createTsFallback();
    }
  })();
  return cachedPromise;
}
