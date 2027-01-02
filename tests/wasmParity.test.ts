import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeF } from "../shared/coords";
import { PEAK_CENTER_DIR, sampleElevationM, SPRING_CENTER_DIR, TOWN_CENTER_DIR } from "../shared/terrain";

const WASM_PATH = path.resolve(process.cwd(), "client/public/wasm/trueday_kernel.wasm");

interface KernelExports {
  memory: WebAssembly.Memory;
  get_arena_base: () => number;
  get_arena_size: () => number;
  kernel_sample_elevation: (dx: number, dy: number, dz: number) => number;
  build_terrain_patch: (
    cx: number,
    cy: number,
    cz: number,
    patchHalfM: number,
    segs: number,
    outPos: number,
    outNorm: number,
    outCol: number,
    outUv: number
  ) => number;
  step_entity_smoothing: (
    dispPos: number,
    targPos: number,
    dispYaw: number,
    targYaw: number,
    count: number,
    dtS: number,
    lerpRate: number
  ) => void;
  generate_noise_rgba: (size: number, seed: number, octaves: number, outRgba: number) => void;
}

async function loadKernel(): Promise<{ exports: KernelExports; bytes: number }> {
  const buf = fs.readFileSync(WASM_PATH);
  const mod = await WebAssembly.compile(buf);
  expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
  const inst = await WebAssembly.instantiate(mod, {});
  return { exports: inst.exports as unknown as KernelExports, bytes: buf.byteLength };
}

describe("C++17 WebAssembly Compute Kernel Parity", () => {
  it("loads standalone with 0 imports, < 64 KB binary, and >= 1 MiB arena", async () => {
    const { exports, bytes } = await loadKernel();
    expect(bytes).toBeGreaterThan(1000);
    expect(bytes).toBeLessThan(65536);
    expect(exports.get_arena_size()).toBeGreaterThanOrEqual(1048576);
  });

  it("matches shared/terrain.ts elevation within < 0.05 m across town pole, spring, peak, and sphere", async () => {
    const { exports } = await loadKernel();
    const dirs = [
      TOWN_CENTER_DIR,
      normalizeF({ x: 0.005, y: 1, z: -0.004 }), // near +Y pole inside Founders' Town
      normalizeF({ x: 0.03, y: 1, z: 0.02 }),
      SPRING_CENTER_DIR,
      PEAK_CENTER_DIR,
      normalizeF({ x: 1, y: 0.2, z: -0.3 }),
      normalizeF({ x: -0.6, y: -0.5, z: 0.7 }),
      normalizeF({ x: 0, y: -1, z: 0 })
    ];
    for (const d of dirs) {
      const wasmElev = exports.kernel_sample_elevation(d.x, d.y, d.z);
      const tsElev = sampleElevationM(d);
      expect(Number.isFinite(wasmElev)).toBe(true);
      expect(Math.abs(wasmElev - tsElev)).toBeLessThan(0.05);
    }
  });

  it("generates finite local curved terrain patch geometry matching exact vertex count", async () => {
    const { exports } = await loadKernel();
    const base = exports.get_arena_base();
    const segs = 32;
    const expected = (segs + 1) * (segs + 1);
    const n = exports.build_terrain_patch(
      0, 1, 0,
      160, segs,
      base,
      base + 114_688,
      base + 229_376,
      base + 344_064
    );
    expect(n).toBe(expected);
    const pos = new Float32Array(exports.memory.buffer, base, n * 3);
    const norm = new Float32Array(exports.memory.buffer, base + 114_688, n * 3);
    const col = new Float32Array(exports.memory.buffer, base + 229_376, n * 3);
    for (let i = 0; i < pos.length; i++) {
      expect(Number.isFinite(pos[i])).toBe(true);
      expect(Number.isFinite(norm[i])).toBe(true);
      expect(Number.isFinite(col[i])).toBe(true);
    }
    // At center of Founders' Town (+Y pole), radial normal points strongly upward (+Y)
    const mid = (Math.floor(segs / 2) * (segs + 1) + Math.floor(segs / 2)) * 3;
    expect(norm[mid + 1]).toBeGreaterThan(0.95);
  });

  it("smooths entity positions and shortest-arc yaw wrap-around (-pi <-> +pi)", async () => {
    const { exports } = await loadKernel();
    const base = exports.get_arena_base();
    const dp = new Float32Array(exports.memory.buffer, base + 421_888, 3);
    const tp = new Float32Array(exports.memory.buffer, base + 425_984, 3);
    const dy = new Float32Array(exports.memory.buffer, base + 430_080, 1);
    const ty = new Float32Array(exports.memory.buffer, base + 432_128, 1);
    dp.set([0, 0, 0]);
    tp.set([10, 0, -5]);
    dy[0] = Math.PI - 0.1;
    ty[0] = -Math.PI + 0.1; // shortest arc is +0.2 rad, not -6.08 rad!

    exports.step_entity_smoothing(
      base + 421_888, base + 425_984,
      base + 430_080, base + 432_128,
      1, 0.05, 10
    );
    expect(dp[0]).toBeGreaterThan(3);
    expect(dp[0]).toBeLessThan(10);
    expect(dp[2]).toBeLessThan(-1);
    expect(dy[0]).toBeGreaterThan(Math.PI - 0.1);
  });

  it("generates tileable RGBA8 noise with opaque alpha and spatial variation", async () => {
    const { exports } = await loadKernel();
    const base = exports.get_arena_base();
    const size = 64;
    exports.generate_noise_rgba(size, 1337, 4, base + 434_176);
    const out = new Uint8Array(exports.memory.buffer, base + 434_176, size * size * 4);
    let minV = 255, maxV = 0;
    for (let i = 0; i < size * size; i++) {
      const r = out[i * 4];
      const a = out[i * 4 + 3];
      expect(a).toBe(255);
      if (r < minV) minV = r;
      if (r > maxV) maxV = r;
    }
    expect(maxV - minV).toBeGreaterThan(40);
  });
});
