/**
 * Procedural In-Memory PBR CanvasTexture Generator (zero network requests).
 * Generates seamless 256x256 albedo, bump, roughness, and emissive maps once at startup:
 *  - Terrain micro-detail, grass/meadow, cobblestone plaza
 *  - Modern town: asphalt tarmac, concrete sidewalk, running-bond brick, stucco, glass facade
 *  - Timber planks, roof shingles, stone masonry, soft glow particles, contact shadow
 */
import * as THREE from "three";
import type { WasmKernelApi } from "./wasmBridge";

export interface ProceduralTextureSet {
  terrainBump: THREE.CanvasTexture;
  terrainRoughness: THREE.CanvasTexture;
  grassAlbedo: THREE.CanvasTexture;
  grassBump: THREE.CanvasTexture;
  cobbleAlbedo: THREE.CanvasTexture;
  cobbleBump: THREE.CanvasTexture;
  asphaltAlbedo: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  concreteAlbedo: THREE.CanvasTexture;
  concreteBump: THREE.CanvasTexture;
  brickAlbedo: THREE.CanvasTexture;
  brickBump: THREE.CanvasTexture;
  stuccoAlbedo: THREE.CanvasTexture;
  windowFacadeAlbedo: THREE.CanvasTexture;
  windowEmissive: THREE.CanvasTexture;
  woodAlbedo: THREE.CanvasTexture;
  woodBump: THREE.CanvasTexture;
  shingleAlbedo: THREE.CanvasTexture;
  shingleBump: THREE.CanvasTexture;
  masonryAlbedo: THREE.CanvasTexture;
  masonryBump: THREE.CanvasTexture;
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
  return [c, c.getContext("2d")!];
}

function configureSeamless(tex: THREE.CanvasTexture, repeatX: number, repeatY: number, isColor = false): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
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
        const v = a + (b - a) * sx + (c + (d - c) * sx - (a + (b - a) * sx)) * sy;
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
    const bv = Math.round(55 + n * 195);
    const rv = Math.round(170 + (1 - n) * 76);
    const idx = i * 4;
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
    rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
    rImg.data[idx + 3] = 255;
  }
  bumpCtx.putImageData(bImg, 0, 0);
  roughCtx.putImageData(rImg, 0, 0);
  return {
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 1, 1, false),
    roughness: configureSeamless(new THREE.CanvasTexture(roughC), 1, 1, false)
  };
}

function createGrassTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const noise = makeSeamlessNoise(size, 2241, 4);
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const rand = seededRand(2242);
  const aImg = albCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = noise[i];
    const idx = i * 4;
    aImg.data[idx] = Math.round(182 + n * 58);
    aImg.data[idx + 1] = Math.round(192 + n * 52);
    aImg.data[idx + 2] = Math.round(168 + n * 48);
    aImg.data[idx + 3] = 255;
    const bv = Math.round(70 + n * 120);
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
  }
  albCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  for (let i = 0; i < 620; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 6 + rand() * 10;
    const ang = -Math.PI / 2 + (rand() - 0.5) * 0.9;
    const bright = rand() > 0.4;
    albCtx.strokeStyle = bright ? "rgba(225,240,200,0.45)" : "rgba(115,135,95,0.38)";
    albCtx.lineWidth = 1.1;
    bumpCtx.strokeStyle = bright ? "rgba(235,235,235,0.65)" : "rgba(95,95,95,0.5)";
    bumpCtx.lineWidth = 1.2;
    for (const ox of [0, -size, size]) {
      albCtx.beginPath();
      albCtx.moveTo(x + ox, y);
      albCtx.lineTo(x + ox + Math.cos(ang) * len, y + Math.sin(ang) * len);
      albCtx.stroke();
      bumpCtx.beginPath();
      bumpCtx.moveTo(x + ox, y);
      bumpCtx.lineTo(x + ox + Math.cos(ang) * len, y + Math.sin(ang) * len);
      bumpCtx.stroke();
    }
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 1, 1, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 1, 1, false)
  };
}

function createCobbleTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const rand = seededRand(5150);
  albCtx.fillStyle = "#4d4c47";
  albCtx.fillRect(0, 0, size, size);
  bumpCtx.fillStyle = "#2b2b2b";
  bumpCtx.fillRect(0, 0, size, size);
  const rows = 6;
  const cols = 6;
  const rw = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const offsetX = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const px = c * cw + offsetX + 3;
      const py = r * rw + 3;
      const pw = cw - 6;
      const ph = rw - 6;
      const tone = Math.round(135 + rand() * 48);
      const warm = Math.round((rand() - 0.3) * 18);
      albCtx.fillStyle = `rgb(${tone + warm},${tone + Math.round(warm * 0.5)},${tone - 4})`;
      albCtx.beginPath();
      albCtx.roundRect(px, py, pw, ph, 7);
      albCtx.fill();
      albCtx.fillStyle = "rgba(255,250,240,0.12)";
      albCtx.fillRect(px + 3, py + 2, pw - 6, 4);
      const bv = Math.round(170 + rand() * 60);
      bumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bumpCtx.beginPath();
      bumpCtx.roundRect(px, py, pw, ph, 7);
      bumpCtx.fill();
    }
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 8, 8, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 8, 8, false)
  };
}

function createAsphaltTextures(): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 256;
  const noise = makeSeamlessNoise(size, 3301, 4);
  const fine = makeSeamlessNoise(size, 3307, 2);
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const [roughC, roughCtx] = makeCanvas(size);
  const aImg = albCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);
  const rImg = roughCtx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const agg = noise[i] * 0.55 + fine[i] * 0.45;
    const base = 42 + agg * 34;
    const idx = i * 4;
    aImg.data[idx] = Math.round(base);
    aImg.data[idx + 1] = Math.round(base + 1);
    aImg.data[idx + 2] = Math.round(base + 4);
    aImg.data[idx + 3] = 255;
    const bv = Math.round(70 + agg * 150);
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
    // Slight smooth tire-wear sheen (roughness 0.55..0.88)
    const rv = Math.round(145 + (1 - fine[i]) * 82);
    rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
    rImg.data[idx + 3] = 255;
  }
  albCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  roughCtx.putImageData(rImg, 0, 0);
  // Subtle dashed center lane line
  albCtx.fillStyle = "rgba(232, 200, 92, 0.72)";
  albCtx.fillRect(0, size * 0.5 - 3, size * 0.48, 6);
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 16, 1, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 16, 1, false),
    roughness: configureSeamless(new THREE.CanvasTexture(roughC), 16, 1, false)
  };
}

function createConcreteTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const noise = makeSeamlessNoise(size, 4409, 3);
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const aImg = albCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 165 + noise[i] * 38;
    const idx = i * 4;
    aImg.data[idx] = Math.round(v + 3);
    aImg.data[idx + 1] = Math.round(v + 2);
    aImg.data[idx + 2] = Math.round(v - 2);
    aImg.data[idx + 3] = 255;
    const bv = Math.round(130 + noise[i] * 80);
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
  }
  albCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  // Sidewalk slab expansion joints
  albCtx.strokeStyle = "rgba(70,74,78,0.55)";
  albCtx.lineWidth = 3;
  bumpCtx.strokeStyle = "rgba(40,40,40,0.85)";
  bumpCtx.lineWidth = 4;
  for (let g = 0; g <= size; g += 64) {
    albCtx.beginPath(); albCtx.moveTo(g, 0); albCtx.lineTo(g, size); albCtx.stroke();
    albCtx.beginPath(); albCtx.moveTo(0, g); albCtx.lineTo(size, g); albCtx.stroke();
    bumpCtx.beginPath(); bumpCtx.moveTo(g, 0); bumpCtx.lineTo(g, size); bumpCtx.stroke();
    bumpCtx.beginPath(); bumpCtx.moveTo(0, g); bumpCtx.lineTo(size, g); bumpCtx.stroke();
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 12, 2, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 12, 2, false)
  };
}

function createBrickTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const rand = seededRand(8123);
  albCtx.fillStyle = "#b7b1a6"; // mortar
  albCtx.fillRect(0, 0, size, size);
  bumpCtx.fillStyle = "#303030";
  bumpCtx.fillRect(0, 0, size, size);
  const rows = 10;
  const cols = 4;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const px = c * cw + off + 2;
      const py = r * rh + 2;
      const rr = 142 + Math.round(rand() * 44);
      const gg = 74 + Math.round(rand() * 28);
      const bb = 58 + Math.round(rand() * 22);
      albCtx.fillStyle = `rgb(${rr},${gg},${bb})`;
      albCtx.fillRect(px, py, cw - 4, rh - 4);
      const bv = 175 + Math.round(rand() * 55);
      bumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bumpCtx.fillRect(px, py, cw - 4, rh - 4);
    }
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 2, 1.5, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 2, 1.5, false)
  };
}

function createStuccoAlbedo(): THREE.CanvasTexture {
  const size = 256;
  const noise = makeSeamlessNoise(size, 6229, 3);
  const [c, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 205 + noise[i] * 32;
    const idx = i * 4;
    img.data[idx] = Math.round(v);
    img.data[idx + 1] = Math.round(v - 4);
    img.data[idx + 2] = Math.round(v - 12);
    img.data[idx + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return configureSeamless(new THREE.CanvasTexture(c), 2, 2, true);
}

function createWindowFacadeTextures(): { albedo: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const size = 256;
  const [albC, albCtx] = makeCanvas(size);
  const [emC, emCtx] = makeCanvas(size);
  const rand = seededRand(9907);
  albCtx.fillStyle = "#2b323b"; // aluminum mullion frame
  albCtx.fillRect(0, 0, size, size);
  emCtx.fillStyle = "#000000";
  emCtx.fillRect(0, 0, size, size);
  const rows = 4;
  const cols = 4;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = c * cw + 6;
      const py = r * rh + 6;
      const pw = cw - 12;
      const ph = rh - 12;
      const lit = rand() > 0.38;
      // Interior subtle room gradient
      const g = albCtx.createLinearGradient(px, py, px, py + ph);
      g.addColorStop(0, lit ? "#5f7a96" : "#223244");
      g.addColorStop(1, lit ? "#38485a" : "#141d28");
      albCtx.fillStyle = g;
      albCtx.fillRect(px, py, pw, ph);
      // Subtle curtain/blind strip
      albCtx.fillStyle = "rgba(220,210,190,0.16)";
      albCtx.fillRect(px, py, pw * 0.25, ph);
      if (lit) {
        const eg = emCtx.createLinearGradient(px, py, px, py + ph);
        eg.addColorStop(0, "rgba(255,212,138,0.88)");
        eg.addColorStop(1, "rgba(235,160,72,0.45)");
        emCtx.fillStyle = eg;
        emCtx.fillRect(px + 2, py + 2, pw - 4, ph - 4);
      }
    }
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 1, 1, true),
    emissive: configureSeamless(new THREE.CanvasTexture(emC), 1, 1, true)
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
    const plank = Math.floor((y / size) * 7);
    const seam = Math.abs((y / size) * 7 - Math.round((y / size) * 7)) < 0.032;
    const plankTone = ((plank * 37) % 10) * 0.018 - 0.08;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const grain = Math.sin(y * 0.45 + noise[i] * 10.0) * 0.5 + 0.5;
      const fine = noise[i] * 0.3 + grain * 0.7;
      const darken = seam ? 0.35 : 1.0 + plankTone;
      const idx = i * 4;
      aImg.data[idx] = Math.round(Math.max(0, Math.min(255, (108 + fine * 76) * darken)));
      aImg.data[idx + 1] = Math.round(Math.max(0, Math.min(255, (72 + fine * 52) * darken)));
      aImg.data[idx + 2] = Math.round(Math.max(0, Math.min(255, (42 + fine * 30) * darken)));
      aImg.data[idx + 3] = 255;
      const bv = Math.round(seam ? 25 : 85 + fine * 145);
      bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }
  albCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 2, 1.5, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 2, 1.5, false)
  };
}

function createShingleTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const rand = seededRand(6061);
  albCtx.fillStyle = "#3a2f2a";
  albCtx.fillRect(0, 0, size, size);
  bumpCtx.fillStyle = "#222";
  bumpCtx.fillRect(0, 0, size, size);
  const rows = 8;
  const cols = 8;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const px = c * cw + off + 1;
      const py = r * rh + 1;
      const shade = 68 + Math.round(rand() * 34);
      albCtx.fillStyle = `rgb(${shade + 18},${shade + 4},${shade - 6})`;
      albCtx.fillRect(px, py, cw - 2, rh - 2);
      albCtx.fillStyle = "rgba(0,0,0,0.28)";
      albCtx.fillRect(px, py + rh - 5, cw - 2, 3);
      const bv = 135 + Math.round(rand() * 85);
      bumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bumpCtx.fillRect(px, py, cw - 2, rh - 3);
    }
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 3, 2, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 3, 2, false)
  };
}

function createMasonryTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const [albC, albCtx] = makeCanvas(size);
  const [bumpC, bumpCtx] = makeCanvas(size);
  const rand = seededRand(9091);
  albCtx.fillStyle = "#484c50";
  albCtx.fillRect(0, 0, size, size);
  bumpCtx.fillStyle = "#282828";
  bumpCtx.fillRect(0, 0, size, size);
  const rows = 6;
  const cols = 4;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const px = c * cw + off + 2;
      const py = r * rh + 2;
      const g = 112 + Math.round(rand() * 44);
      albCtx.fillStyle = `rgb(${g + 4},${g + 2},${g})`;
      albCtx.fillRect(px, py, cw - 4, rh - 4);
      const bv = 165 + Math.round(rand() * 65);
      bumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bumpCtx.fillRect(px, py, cw - 4, rh - 4);
    }
  }
  return {
    albedo: configureSeamless(new THREE.CanvasTexture(albC), 2, 1.5, true),
    bump: configureSeamless(new THREE.CanvasTexture(bumpC), 2, 1.5, false)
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
  const grass = createGrassTextures();
  const cobble = createCobbleTextures();
  const asphalt = createAsphaltTextures();
  const concrete = createConcreteTextures();
  const brick = createBrickTextures();
  const windowFacade = createWindowFacadeTextures();
  const wood = createWoodTextures();
  const shingle = createShingleTextures();
  const masonry = createMasonryTextures();
  const stone = createStoneTextures();
  return {
    terrainBump: terrain.bump,
    terrainRoughness: terrain.roughness,
    grassAlbedo: grass.albedo,
    grassBump: grass.bump,
    cobbleAlbedo: cobble.albedo,
    cobbleBump: cobble.bump,
    asphaltAlbedo: asphalt.albedo,
    asphaltBump: asphalt.bump,
    asphaltRoughness: asphalt.roughness,
    concreteAlbedo: concrete.albedo,
    concreteBump: concrete.bump,
    brickAlbedo: brick.albedo,
    brickBump: brick.bump,
    stuccoAlbedo: createStuccoAlbedo(),
    windowFacadeAlbedo: windowFacade.albedo,
    windowEmissive: windowFacade.emissive,
    woodAlbedo: wood.albedo,
    woodBump: wood.bump,
    shingleAlbedo: shingle.albedo,
    shingleBump: shingle.bump,
    masonryAlbedo: masonry.albedo,
    masonryBump: masonry.bump,
    stoneAlbedo: stone.albedo,
    stoneBump: stone.bump,
    softGlow: createRadialSprite("rgba(255,255,255,1)", "rgba(255,220,160,0.45)", "rgba(255,120,20,0)"),
    contactShadow: createRadialSprite("rgba(0,0,0,0.48)", "rgba(0,0,0,0.2)", "rgba(0,0,0,0)")
  };
}

/** Upgrade terrain bump/roughness maps with seamless C++ WASM value noise once kernel is ready. */
export function applyWasmTerrainNoise(textures: ProceduralTextureSet, kernel: WasmKernelApi): void {
  if (!kernel.isWasmActive) return;
  const size = 256;
  const raw = new Uint8Array(size * size * 4);
  kernel.generateNoiseRgba(size, 1337, 4, raw);

  const [bumpC, bumpCtx] = makeCanvas(size);
  const [roughC, roughCtx] = makeCanvas(size);
  const bImg = bumpCtx.createImageData(size, size);
  const rImg = roughCtx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const idx = i * 4;
    const n = raw[idx] / 255;
    const bv = Math.round(55 + n * 195);
    const rv = Math.round(170 + (1 - n) * 76);
    bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
    bImg.data[idx + 3] = 255;
    rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
    rImg.data[idx + 3] = 255;
  }
  bumpCtx.putImageData(bImg, 0, 0);
  roughCtx.putImageData(rImg, 0, 0);
  textures.terrainBump.image = bumpC;
  textures.terrainBump.needsUpdate = true;
  textures.terrainRoughness.image = roughC;
  textures.terrainRoughness.needsUpdate = true;
}
