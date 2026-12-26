/**
 * Procedural In-Memory CanvasTexture Generator (zero network requests).
 * Creates seamless 256x256 bump, roughness, and albedo textures once at startup
 * for terrain micro-detail, wood planks, stone/soil mottling, particles, and
 * soft character contact shadows.
 */
import * as THREE from "three";

export interface ProceduralTextureSet {
  terrainBump: THREE.CanvasTexture;
  terrainRoughness: THREE.CanvasTexture;
  woodAlbedo: THREE.CanvasTexture;
  woodBump: THREE.CanvasTexture;
  stoneAlbedo: THREE.CanvasTexture;
  stoneBump: THREE.CanvasTexture;
  softGlow: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
}

function seededRand(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size = 256): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  return [c, ctx];
}

function configureSeamless(tex: THREE.CanvasTexture, repeatX: number, repeatY: number, isColor = false): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeSeamlessNoise(size: number, seed: number, octaves: number): Float32Array {
  const rand = seededRand(seed);
  const grid = new Float32Array(size * size);
  for (let o = 0; o < octaves; o++) {
    const step = Math.max(4, Math.floor(size / Math.pow(2, o + 2)));
    const cells = Math.ceil(size / step);
    const amp = Math.pow(0.5, o + 1);
    const base = new Float32Array(cells * cells);
    for (let i = 0; i < base.length; i++) base[i] = rand();

    for (let y = 0; y < size; y++) {
      const fy = (y / step) % cells;
      const y0 = Math.floor(fy) % cells;
      const y1 = (y0 + 1) % cells;
      const ty = fy - Math.floor(fy);
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / step) % cells;
        const x0 = Math.floor(fx) % cells;
        const x1 = (x0 + 1) % cells;
        const tx = fx - Math.floor(fx);
        const sx = tx * tx * (3 - 2 * tx);

        const a = base[y0 * cells + x0];
        const b = base[y0 * cells + x1];
        const c = base[y1 * cells + x0];
        const d = base[y1 * cells + x1];
        const v = (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
        grid[y * size + x] += v * amp;
      }
    }
  }
  return grid;
}

function createTerrainTextures(): { bump: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const size = 256;
  const noise = makeSeamlessNoise(size, 1337, 4);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const [roughC, roughCtx] = makeCanvas(size);
  const bImg = bumpCtx.createImageData(size, size);
  const rImg = roughCtx.createImageData(size, size);

  for (let i = 0; i < size * size; i++) {
    const n = Math.max(0, Math.min(1, noise[i]));
    const bv = Math.round(60 + n * 185);
    const rv = Math.round(165 + (1 - n) * 80);
    const idx = i * 4;
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
    rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
    rImg.data[idx + 3] = 255;
  }
  bumpCtx.putImageData(bImg, 0, 0);
  roughCtx.putImageData(rImg, 0, 0);

  return {
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 48, 32, false),
    roughness: configureSeamless(new THREE.CanvasTexture(roughC), 48, 32, false)
  };
}

function createWoodTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const noise = makeSeamlessNoise(size, 4201, 3);
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const aImg = albCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const plank = Math.floor((y / size) * 6);
    const seam = Math.abs(((y / size) * 6) - Math.round((y / size) * 6)) < 0.035;
    const plankTone = ((plank * 37) % 10) * 0.015 - 0.06;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const grain = Math.sin((y * 0.42) + noise[i] * 9.5) * 0.5 + 0.5;
      const fine = noise[i] * 0.3 + grain * 0.7;
      const darken = seam ? 0.38 : 1.0 + plankTone;
      const idx = i * 4;
      aImg.data[idx] = Math.round(Math.max(0, Math.min(255, (92 + fine * 72) * darken)));
      aImg.data[idx + 1] = Math.round(Math.max(0, Math.min(255, (62 + fine * 48) * darken)));
      aImg.data[idx + 2] = Math.round(Math.max(0, Math.min(255, (38 + fine * 28) * darken)));
      aImg.data[idx + 3] = 255;

      const bv = Math.round(seam ? 30 : 85 + fine * 140);
      bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }
  albCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);

  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 2, 2, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 2, 2, false)
  };
}

function createStoneTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const noise = makeSeamlessNoise(size, 7771, 4);
  const fine = makeSeamlessNoise(size, 8883, 2);
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const aImg = albCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);

  for (let i = 0; i < size * size; i++) {
    const v = noise[i] * 0.65 + fine[i] * 0.35;
    const warm = fine[i] * 14;
    const idx = i * 4;
    aImg.data[idx] = Math.round(92 + v * 90 + warm);
    aImg.data[idx + 1] = Math.round(94 + v * 86 + warm * 0.6);
    aImg.data[idx + 2] = Math.round(96 + v * 82);
    aImg.data[idx + 3] = 255;

    const bv = Math.round(60 + v * 175);
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
  }
  albCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);

  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 3, 3, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 3, 3, false)
  };
}

function createRadialSprite(inner: string, mid: string, outer: string): THREE.CanvasTexture {
  const size = 128;
  const [c, ctx] = makeCanvas(size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.45, mid);
  grad.addColorStop(1, outer);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextures(): ProceduralTextureSet {
  const terrain = createTerrainTextures();
  const wood = createWoodTextures();
  const stone = createStoneTextures();
  return {
    terrainBump: terrain.bump,
    terrainRoughness: terrain.roughness,
    woodAlbedo: wood.albedo,
    woodBump: wood.bump,
    stoneAlbedo: stone.albedo,
    stoneBump: stone.bump,
    softGlow: createRadialSprite("rgba(255,255,255,1)", "rgba(255,220,160,0.45)", "rgba(255,120,20,0)"),
    contactShadow: createRadialSprite("rgba(0,0,0,0.48)", "rgba(0,0,0,0.2)", "rgba(0,0,0,0)")
  };
}
