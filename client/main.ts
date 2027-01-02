/**
 * TrueDay Phase 0.7 — 60 FPS Real-Life Modern Town Streetscape, Sky IBL,
 * Realistic ~1.76 m Articulated Humans, Smooth Interpolation & Mobile Landscape.
 * Zero external CDNs, zero remote fonts, zero downloaded image textures.
 */
import * as THREE from "three";
import { PLANET_RADIUS_M, PLAYER_EYE_HEIGHT_M, SPRING_RADIUS_M, TOWN_CHARTER_RADIUS_M } from "../shared/config";
import {
  deltaToFloat32Meters,
  deserializeVec3i64,
  distanceMetersI64,
  formatCoordMm,
  lengthMetersI64,
  normalizeF,
  Vec3f,
  Vec3i64
} from "../shared/coords";
import { ClientMessage, EntitySnapshot, ServerMessage, WorldSnapshot, WorldStationSnapshot } from "../shared/protocol";
import { tangentFrame } from "../shared/quadcube";
import { computeAtmosphereDensity, computeStressTremor } from "../shared/scales";
import {
  angularDistanceMeters,
  sampleTerrain,
  SPRING_CENTER_DIR,
  surfacePosOnDir,
  townLocalToSurfacePos
} from "../shared/terrain";
import { TrueDayAudio } from "./audio";
import { TrueDayHud } from "./hud";
import { InputController } from "./input";
import { applyWasmTerrainNoise, createProceduralTextures } from "./proceduralTextures";
import { initWasmKernel, type WasmKernelApi } from "./wasmBridge";

const SESSION_KEY = "trueday_session_token_v1";
const savedToken = localStorage.getItem(SESSION_KEY) || crypto.randomUUID();
localStorage.setItem(SESSION_KEY, savedToken);

const DEFAULT_REMOTE_WS = "wss://trueday.trueday-world.workers.dev/ws";

function resolveWsUrl(): string {
  const envOverride = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_WS_URL;
  if (envOverride) return envOverride;
  const host = location.hostname;
  const isLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host.endsWith(".local") ||
    /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
  if (isLocal || host.endsWith(".workers.dev")) {
    const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${wsProto}//${location.host}/ws`;
  }
  return DEFAULT_REMOTE_WS;
}

const isMobile =
  (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) ||
  "ontouchstart" in window ||
  navigator.maxTouchPoints > 0;

const hostEl = document.getElementById("canvas-host")!;
const labelHost = document.getElementById("world-labels")!;
const crosshair = document.getElementById("crosshair")!;

const textures = createProceduralTextures();

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.25 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = isMobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
hostEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const fog = new THREE.FogExp2(0x6e8fb2, 0.002);
scene.fog = fog;
const camera = new THREE.PerspectiveCamera(isMobile ? 74 : 68, window.innerWidth / window.innerHeight, 0.2, 16000);

// --- Reusable Scratch Objects (Zero allocations inside animate!) ---
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _sunVec = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _lookDir = new THREE.Vector3();
const _rightAxis = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _q1 = new THREE.Quaternion();
const _dummy = new THREE.Object3D();
const _cTmp = new THREE.Color();
const _cHorizonDay = new THREE.Color(0x94b8db);
const _cHorizonSunset = new THREE.Color(0xe68445);
const _cHorizonNight = new THREE.Color(0x0b1224);
const _cSunDay = new THREE.Color(0xfff4df);
const _cSunLow = new THREE.Color(0xff9b4d);
const _cMoon = new THREE.Color(0x8faeff);
const _cLoam = new THREE.Color(0x8a7558);
const _cGrass = new THREE.Color(0x56823f);
const _cMoss = new THREE.Color(0x2d5e31);
const _cRock = new THREE.Color(0x70757c);
const _cSnow = new THREE.Color(0xdbe2ea);
const _cShore = new THREE.Color(0x594e3b);
const _cSpring = new THREE.Color(0x246d9e);

// --- 3-Layer Radial Lighting Rig ---
const sunLight = new THREE.DirectionalLight(0xfff1d6, 2.35);
sunLight.castShadow = true;
const shadowRes = isMobile ? 1024 : 2048;
sunLight.shadow.mapSize.set(shadowRes, shadowRes);
sunLight.shadow.camera.near = 5;
sunLight.shadow.camera.far = 185;
const sBound = isMobile ? 34 : 52;
sunLight.shadow.camera.left = -sBound;
sunLight.shadow.camera.right = sBound;
sunLight.shadow.camera.top = sBound;
sunLight.shadow.camera.bottom = -sBound;
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 0.045;
scene.add(sunLight);
scene.add(sunLight.target);

const hemiLight = new THREE.HemisphereLight(0x9ac6ff, 0x4f4638, 0.72);
scene.add(hemiLight);

const rimLight = new THREE.DirectionalLight(0x88b4ff, 0.42);
scene.add(rimLight);

// --- Custom GLSL Atmospheric Sky Dome ---
const skyUniforms = {
  uSunDir: { value: new THREE.Vector3(0.4, 0.85, 0.3).normalize() },
  uUpDir: { value: new THREE.Vector3(0, 1, 0) },
  uAtmosphere: { value: 1.0 }
};

const skyShaderMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  fog: false,
  uniforms: skyUniforms,
  vertexShader: `
    varying vec3 vWorldDir;
    void main() {
      vWorldDir = normalize(position);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform vec3 uSunDir;
    uniform vec3 uUpDir;
    uniform float uAtmosphere;
    varying vec3 vWorldDir;
    void main() {
      vec3 dir = normalize(vWorldDir);
      float elev = dot(dir, uUpDir);
      float sunElev = dot(uSunDir, uUpDir);
      float dayFactor = smoothstep(-0.18, 0.32, sunElev);
      float twilight = exp(-pow((sunElev - 0.04) * 5.2, 2.0));

      vec3 zenithDay = vec3(0.11, 0.31, 0.64);
      vec3 horizonDay = vec3(0.58, 0.74, 0.88);
      vec3 zenithNight = vec3(0.015, 0.025, 0.06);
      vec3 horizonNight = vec3(0.04, 0.065, 0.13);

      vec3 zenithCol = mix(zenithNight, zenithDay, dayFactor);
      vec3 horizonCol = mix(horizonNight, horizonDay, dayFactor);
      horizonCol = mix(horizonCol, vec3(0.95, 0.48, 0.22), twilight * 0.72);

      float t = clamp(elev, 0.0, 1.0);
      vec3 sky = mix(horizonCol, zenithCol, pow(t, 0.55));

      float sunCos = max(0.0, dot(dir, uSunDir));
      float mie = pow(sunCos, 10.0) * 0.42 + pow(sunCos, 120.0) * 0.75;
      vec3 sunTint = mix(vec3(1.0, 0.55, 0.25), vec3(1.0, 0.96, 0.86), clamp(sunElev * 2.5, 0.0, 1.0));
      sky += sunTint * mie * smoothstep(-0.12, 0.05, sunElev);
      float disc = smoothstep(0.9985, 0.9994, sunCos);
      sky += sunTint * disc * 3.0 * smoothstep(-0.1, 0.02, sunElev);

      vec3 spaceCol = vec3(0.01, 0.015, 0.032);
      vec3 finalCol = mix(spaceCol, sky, uAtmosphere * smoothstep(-0.22, 0.08, elev + 0.14));
      gl_FragColor = vec4(finalCol, 1.0);
    }
  `
});

const skyDome = new THREE.Mesh(new THREE.SphereGeometry(7200, 32, 24), skyShaderMat);
scene.add(skyDome);

// --- Live Sky IBL Reflections (PMREMGenerator, refreshed only every 30s) ---
const pmrem = new THREE.PMREMGenerator(renderer);
const iblScene = new THREE.Scene();
const iblSphere = new THREE.Mesh(new THREE.SphereGeometry(40, 16, 12), skyShaderMat);
iblScene.add(iblSphere);
let envRT: THREE.WebGLRenderTarget | null = null;
let lastIblUpdateMs = -99999;

function refreshSkyIBL(nowMs: number): void {
  if (nowMs - lastIblUpdateMs < 30_000) return;
  lastIblUpdateMs = nowMs;
  const nextRT = pmrem.fromScene(iblScene, 0.04);
  if (envRT) envRT.dispose();
  envRT = nextRT;
  scene.environment = envRT.texture;
}

// --- High-Altitude Drifting Cloud Layer ---
const cloudUniforms = {
  uTime: { value: 0 },
  uAtmosphere: { value: 1.0 },
  uDayFactor: { value: 0.9 }
};
const cloudDome = new THREE.Mesh(
  new THREE.SphereGeometry(PLANET_RADIUS_M + 185, 32, 20),
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: cloudUniforms,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAtmosphere;
      uniform float uDayFactor;
      varying vec3 vDir;
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      void main() {
        if (vDir.y < 0.08) discard;
        vec2 uv = vDir.xz / max(0.25, vDir.y + 0.15) * 4.5 + vec2(uTime * 0.014, uTime * 0.006);
        float n = noise(uv) * 0.6 + noise(uv * 2.2) * 0.3 + noise(uv * 4.5) * 0.1;
        float alpha = smoothstep(0.56, 0.82, n) * smoothstep(0.08, 0.38, vDir.y) * uAtmosphere * 0.42;
        vec3 col = mix(vec3(0.22, 0.28, 0.42), vec3(0.96, 0.97, 0.99), uDayFactor);
        gl_FragColor = vec4(col, alpha);
      }
    `
  })
);

// --- Multi-Size Twinkling Starfield ---
const starCount = isMobile ? 900 : 1500;
const starPositions = new Float32Array(starCount * 3);
const starColors = new Float32Array(starCount * 3);
for (let i = 0; i < starCount; i++) {
  const th = Math.random() * Math.PI * 2;
  const ph = Math.acos(2 * Math.random() - 1);
  const r = 6400;
  starPositions[i * 3] = r * Math.sin(ph) * Math.cos(th);
  starPositions[i * 3 + 1] = r * Math.cos(ph);
  starPositions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  const tint = Math.random();
  if (tint < 0.2) _cTmp.setHex(0xbcd7ff);
  else if (tint < 0.4) _cTmp.setHex(0xffe7c2);
  else _cTmp.setHex(0xf0f6fc);
  const b = 0.65 + Math.random() * 0.35;
  starColors[i * 3] = _cTmp.r * b;
  starColors[i * 3 + 1] = _cTmp.g * b;
  starColors[i * 3 + 2] = _cTmp.b * b;
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
starGeo.setAttribute("color", new THREE.BufferAttribute(starColors, 3));
const starMat = new THREE.PointsMaterial({
  size: isMobile ? 16 : 14,
  vertexColors: true,
  transparent: true,
  opacity: 0.22,
  depthWrite: false,
  fog: false
});
const starField = new THREE.Points(starGeo, starMat);
scene.add(starField);

// --- Dual-Layer Planet (Inset Global Sphere + High-Res Local Curved Terrain Patch) ---
const planetCenterI64: Vec3i64 = { x: 0n, y: 0n, z: 0n };
const planetGroup = new THREE.Group();
scene.add(planetGroup);
planetGroup.add(cloudDome);

function colorForTerrain(t: ReturnType<typeof sampleTerrain>, out: THREE.Color): void {
  if (t.biome === "spring") {
    out.copy(_cSpring).lerp(_cShore, Math.min(1, Math.max(0, (t.elevationM + 2.4) / 2.2)));
  } else if (t.biome === "town") {
    out.copy(_cLoam).lerp(_cGrass, 0.38 + Math.min(0.24, t.moisture * 0.2));
  } else if (t.biome === "forest") {
    out.copy(_cMoss).lerp(_cGrass, 0.24);
  } else if (t.biome === "peaks") {
    out.copy(_cRock);
  } else {
    out.copy(_cGrass);
  }
  const cliffBlend = Math.max(0, Math.min(1, (t.slope - 0.35) / 0.45));
  out.lerp(_cRock, cliffBlend * 0.85);
  if (t.elevationM > 46) {
    const snowBlend = Math.max(0, Math.min(1, (t.elevationM - 46) / 28));
    out.lerp(_cSnow, snowBlend * 0.9);
  }
  const ao = 0.86 + Math.min(0.2, Math.max(-0.18, t.elevationM * 0.0045));
  out.multiplyScalar(ao);
}

function buildGlobalPlanetMesh(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(PLANET_RADIUS_M, isMobile ? 56 : 76, isMobile ? 40 : 52);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    const dir = normalizeF({ x: posAttr.getX(i), y: posAttr.getY(i), z: posAttr.getZ(i) });
    const t = sampleTerrain(dir);
    const r = PLANET_RADIUS_M + t.elevationM - 0.65;
    posAttr.setXYZ(i, dir.x * r, dir.y * r, dir.z * r);
    colorForTerrain(t, _cTmp);
    colors[i * 3] = Math.min(1, _cTmp.r);
    colors[i * 3 + 1] = Math.min(1, _cTmp.g);
    colors[i * 3 + 2] = Math.min(1, _cTmp.b);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.02 }));
}
planetGroup.add(buildGlobalPlanetMesh());

// High-resolution curved local terrain patch (64x64 mobile / 96x96 desktop)
const PATCH_HALF_M = 160;
const PATCH_SEGS = isMobile ? 64 : 96;
const localPatchGeo = new THREE.BufferGeometry();
const localPatchVertCount = (PATCH_SEGS + 1) * (PATCH_SEGS + 1);
const localPositions = new Float32Array(localPatchVertCount * 3);
const localNormals = new Float32Array(localPatchVertCount * 3);
const localColors = new Float32Array(localPatchVertCount * 3);
const localUvs = new Float32Array(localPatchVertCount * 2);
const localIndices = new Uint32Array(PATCH_SEGS * PATCH_SEGS * 6);
let ptr = 0;
for (let z = 0; z < PATCH_SEGS; z++) {
  for (let x = 0; x < PATCH_SEGS; x++) {
    const a = z * (PATCH_SEGS + 1) + x;
    const b = a + 1;
    const c = (z + 1) * (PATCH_SEGS + 1) + x;
    const d = c + 1;
    localIndices[ptr++] = a;
    localIndices[ptr++] = b;
    localIndices[ptr++] = c;
    localIndices[ptr++] = b;
    localIndices[ptr++] = d;
    localIndices[ptr++] = c;
  }
}
localPatchGeo.setAttribute("position", new THREE.BufferAttribute(localPositions, 3));
localPatchGeo.setAttribute("normal", new THREE.BufferAttribute(localNormals, 3));
localPatchGeo.setAttribute("color", new THREE.BufferAttribute(localColors, 3));
localPatchGeo.setAttribute("uv", new THREE.BufferAttribute(localUvs, 2));
localPatchGeo.setIndex(new THREE.BufferAttribute(localIndices, 1));
const localPatchMesh = new THREE.Mesh(
  localPatchGeo,
  new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: textures.grassAlbedo,
    bumpMap: textures.grassBump,
    bumpScale: 0.22,
    roughnessMap: textures.terrainRoughness,
    roughness: 0.94,
    metalness: 0.02
  })
);
localPatchMesh.receiveShadow = true;
localPatchMesh.castShadow = false;
planetGroup.add(localPatchMesh);

let wasmKernel: WasmKernelApi | null = null;
const debugObj = {
  drawCalls: 0,
  triangles: 0,
  fps: 60,
  computeKernel: "TS Fallback",
  patchBuildMs: 0
};
(window as unknown as { __truedayDebug: typeof debugObj }).__truedayDebug = debugObj;

let patchCenterDir: Vec3f = { x: 0, y: 1, z: 0 };
function rebuildLocalTerrainPatch(centerDir: Vec3f): void {
  const t0 = performance.now();
  patchCenterDir = normalizeF(centerDir);
  const posAttr = localPatchGeo.attributes.position as THREE.BufferAttribute;
  const normAttr = localPatchGeo.attributes.normal as THREE.BufferAttribute;
  const colAttr = localPatchGeo.attributes.color as THREE.BufferAttribute;
  const uvAttr = localPatchGeo.attributes.uv as THREE.BufferAttribute;

  if (wasmKernel) {
    wasmKernel.buildTerrainPatch(
      patchCenterDir,
      PATCH_HALF_M,
      PATCH_SEGS,
      localPositions,
      localNormals,
      localColors,
      localUvs
    );
    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    localPatchGeo.computeBoundingSphere();
  } else {
    const frame = tangentFrame(patchCenterDir);
    let vi = 0;
    for (let iz = 0; iz <= PATCH_SEGS; iz++) {
      const northM = (iz / PATCH_SEGS * 2 - 1) * PATCH_HALF_M;
      for (let ix = 0; ix <= PATCH_SEGS; ix++) {
        const eastM = (ix / PATCH_SEGS * 2 - 1) * PATCH_HALF_M;
        const dir = normalizeF({
          x: patchCenterDir.x + (frame.right.x * eastM + frame.forward.x * northM) / PLANET_RADIUS_M,
          y: patchCenterDir.y + (frame.right.y * eastM + frame.forward.y * northM) / PLANET_RADIUS_M,
          z: patchCenterDir.z + (frame.right.z * eastM + frame.forward.z * northM) / PLANET_RADIUS_M
        });
        const t = sampleTerrain(dir);
        const r = PLANET_RADIUS_M + t.elevationM;
        posAttr.setXYZ(vi, dir.x * r, dir.y * r, dir.z * r);
        colorForTerrain(t, _cTmp);
        colAttr.setXYZ(vi, Math.min(1, _cTmp.r), Math.min(1, _cTmp.g), Math.min(1, _cTmp.b));
        uvAttr.setXY(vi, eastM / 2.8, northM / 2.8);
        vi++;
      }
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    localPatchGeo.computeVertexNormals();
    localPatchGeo.computeBoundingSphere();
  }
  debugObj.patchBuildMs = performance.now() - t0;
}
rebuildLocalTerrainPatch({ x: 0, y: 1, z: 0 });

// Non-blocking C++17 WASM kernel bootstrap
initWasmKernel().then((k) => {
  wasmKernel = k;
  debugObj.computeKernel = k.isWasmActive
    ? `C++ WASM (active, ${(k.wasmBytes / 1024).toFixed(1)} KB)`
    : "TS Fallback";
  if (k.isWasmActive) {
    applyWasmTerrainNoise(textures, k);
  }
  rebuildLocalTerrainPatch(patchCenterDir);
});

// --- Shared PBR Materials ---
const woodMat = new THREE.MeshStandardMaterial({ map: textures.woodAlbedo, bumpMap: textures.woodBump, bumpScale: 0.16, roughness: 0.86 });
const darkTimberMat = new THREE.MeshStandardMaterial({ map: textures.woodAlbedo, color: 0x6c513a, bumpMap: textures.woodBump, bumpScale: 0.14, roughness: 0.9 });
const shingleMat = new THREE.MeshStandardMaterial({ map: textures.shingleAlbedo, bumpMap: textures.shingleBump, bumpScale: 0.22, roughness: 0.88 });
const masonryMat = new THREE.MeshStandardMaterial({ map: textures.masonryAlbedo, bumpMap: textures.masonryBump, bumpScale: 0.22, roughness: 0.94 });
const stoneMat = new THREE.MeshStandardMaterial({ map: textures.stoneAlbedo, bumpMap: textures.stoneBump, bumpScale: 0.18, roughness: 0.92 });
const cobbleMat = new THREE.MeshStandardMaterial({ map: textures.cobbleAlbedo, bumpMap: textures.cobbleBump, bumpScale: 0.24, roughness: 0.88 });
const asphaltMat = new THREE.MeshStandardMaterial({
  map: textures.asphaltAlbedo,
  bumpMap: textures.asphaltBump,
  bumpScale: 0.16,
  roughnessMap: textures.asphaltRoughness,
  roughness: 0.82,
  metalness: 0.08
});
const concreteMat = new THREE.MeshStandardMaterial({ map: textures.concreteAlbedo, bumpMap: textures.concreteBump, bumpScale: 0.14, roughness: 0.88 });
const brickMat = new THREE.MeshStandardMaterial({ map: textures.brickAlbedo, bumpMap: textures.brickBump, bumpScale: 0.2, roughness: 0.9 });
const stuccoMat = new THREE.MeshStandardMaterial({ map: textures.stuccoAlbedo, roughness: 0.86 });
const windowGlassMat = new THREE.MeshStandardMaterial({
  map: textures.windowFacadeAlbedo,
  emissiveMap: textures.windowEmissive,
  emissive: 0xffc870,
  emissiveIntensity: 0.35,
  roughness: 0.14,
  metalness: 0.65
});
const metalMat = new THREE.MeshStandardMaterial({ color: 0x383f47, roughness: 0.38, metalness: 0.82 });
const lampBulbMat = new THREE.MeshStandardMaterial({ color: 0xfff2cc, emissive: 0xffc46b, emissiveIntensity: 0.6, roughness: 0.25 });

function isInsideSpringExclusion(dir: Vec3f): boolean {
  if (angularDistanceMeters(dir, SPRING_CENTER_DIR) < SPRING_RADIUS_M + 2.8) return true;
  const t = sampleTerrain(dir);
  return t.biome === "spring" || t.elevationM < -0.25;
}

// Helper to build a curved ring strip flush with the sphere surface
function buildCurvedRing(innerR: number, outerR: number, elevOffset: number, segs: number, mat: THREE.Material, uScale = 1): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const ang = (i / segs) * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const pIn = townLocalToSurfacePos(ca * innerR, sa * innerR, elevOffset);
    const pOut = townLocalToSurfacePos(ca * outerR, sa * outerR, elevOffset);
    positions.push(Number(pIn.x) / 1000, Number(pIn.y) / 1000, Number(pIn.z) / 1000);
    positions.push(Number(pOut.x) / 1000, Number(pOut.y) / 1000, Number(pOut.z) / 1000);
    uvs.push((i / segs) * uScale, 0);
    uvs.push((i / segs) * uScale, 1);
    if (i < segs) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, c, b, d);
    }
  }
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// Curved Founders' Cobblestone Plaza
function buildCurvedPlaza(): THREE.Mesh {
  const radius = 12.0;
  const rings = 6;
  const segs = 32;
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let ir = 0; ir <= rings; ir++) {
    const rM = (ir / rings) * radius;
    for (let is = 0; is <= segs; is++) {
      const ang = (is / segs) * Math.PI * 2;
      const eM = Math.cos(ang) * rM;
      const nM = Math.sin(ang) * rM;
      const p = townLocalToSurfacePos(eM, nM, 0.035);
      positions.push(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
      uvs.push(eM / (radius * 2) + 0.5, nM / (radius * 2) + 0.5);
    }
  }
  const stride = segs + 1;
  for (let ir = 0; ir < rings; ir++) {
    for (let is = 0; is < segs; is++) {
      const a = ir * stride + is;
      const b = a + 1;
      const c = (ir + 1) * stride + is;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, cobbleMat);
  mesh.receiveShadow = true;
  return mesh;
}
planetGroup.add(buildCurvedPlaza());

// Paved Asphalt Road Loop (r = 22..29 m) + Raised Concrete Sidewalks (inner 19..22, outer 29..32)
planetGroup.add(buildCurvedRing(22.0, 29.0, 0.08, 64, asphaltMat, 1.0));
planetGroup.add(buildCurvedRing(19.2, 22.0, 0.13, 64, concreteMat, 2.0));
planetGroup.add(buildCurvedRing(29.0, 31.8, 0.13, 64, concreteMat, 2.0));

// --- Helper to Anchor a Group onto Founders' Town Surface ---
function placeOnTownSurface(obj: THREE.Object3D, eastM: number, northM: number, yawRad = 0, elevOff = 0): void {
  const p = townLocalToSurfacePos(eastM, northM, elevOff);
  obj.position.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  const up = obj.position.clone().normalize();
  obj.quaternion.setFromUnitVectors(_worldUp, up);
  obj.rotateY(yawRad);
}

// --- 4 Modern Real-Life Town Landmarks (Deep 3 m Foundations) ---
function addModernBuildings(): void {
  const nightWindowMats = [windowGlassMat];

  // 1. Corner Grocery / Market (NW corner)
  const market = new THREE.Group();
  const mBase = new THREE.Mesh(new THREE.BoxGeometry(10.6, 3.0, 7.6), masonryMat);
  mBase.position.y = -1.35;
  mBase.receiveShadow = true;
  const mBody = new THREE.Mesh(new THREE.BoxGeometry(10.2, 4.4, 7.2), brickMat);
  mBody.position.y = 2.2;
  mBody.castShadow = true;
  mBody.receiveShadow = true;
  const mGlass = new THREE.Mesh(new THREE.BoxGeometry(8.6, 2.8, 0.14), windowGlassMat);
  mGlass.position.set(0, 1.65, 3.62);
  const mAwning = new THREE.Mesh(new THREE.BoxGeometry(9.4, 0.22, 1.6), new THREE.MeshStandardMaterial({ color: 0x2b6e44, roughness: 0.72 }));
  mAwning.position.set(0, 3.15, 4.2);
  mAwning.rotation.x = 0.18;
  mAwning.castShadow = true;
  const mRoof = new THREE.Mesh(new THREE.BoxGeometry(10.7, 0.35, 7.7), metalMat);
  mRoof.position.y = 4.55;
  mRoof.castShadow = true;
  const mHvac = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.9, 1.4), stuccoMat);
  mHvac.position.set(-2.6, 5.1, -1.2);
  mHvac.castShadow = true;
  market.add(mBase, mBody, mGlass, mAwning, mRoof, mHvac);
  placeOnTownSurface(market, -24, 29, 0.62);
  planetGroup.add(market);

  // 2. Two-Story Town Apartments (NE)
  const apt = new THREE.Group();
  const aBase = new THREE.Mesh(new THREE.BoxGeometry(11.6, 3.0, 8.2), masonryMat);
  aBase.position.y = -1.35;
  const aBody = new THREE.Mesh(new THREE.BoxGeometry(11.2, 7.6, 7.8), stuccoMat);
  aBody.position.y = 3.8;
  aBody.castShadow = true;
  aBody.receiveShadow = true;
  const aWinF = new THREE.Mesh(new THREE.BoxGeometry(9.6, 5.6, 0.16), windowGlassMat);
  aWinF.position.set(0, 4.1, 3.92);
  const aWinB = aWinF.clone();
  aWinB.position.z = -3.92;
  const aBalc = new THREE.Mesh(new THREE.BoxGeometry(9.8, 0.18, 1.35), concreteMat);
  aBalc.position.set(0, 3.95, 4.55);
  aBalc.castShadow = true;
  const aRail = new THREE.Mesh(new THREE.BoxGeometry(9.8, 0.85, 0.08), metalMat);
  aRail.position.set(0, 4.45, 5.18);
  const aRoof = new THREE.Mesh(new THREE.BoxGeometry(11.7, 0.42, 8.3), metalMat);
  aRoof.position.y = 7.8;
  aRoof.castShadow = true;
  apt.add(aBase, aBody, aWinF, aWinB, aBalc, aRail, aRoof);
  placeOnTownSurface(apt, 26, 26, -0.78);
  planetGroup.add(apt);

  // 3. Community Civic Hall & Illuminated Legal Board (SW)
  const civic = new THREE.Group();
  const cBase = new THREE.Mesh(new THREE.BoxGeometry(12.2, 3.2, 8.6), masonryMat);
  cBase.position.y = -1.25;
  const cSteps = new THREE.Mesh(new THREE.BoxGeometry(8.0, 0.45, 2.0), concreteMat);
  cSteps.position.set(0, 0.3, 4.8);
  cSteps.receiveShadow = true;
  const cBody = new THREE.Mesh(new THREE.BoxGeometry(11.2, 5.4, 7.6), concreteMat);
  cBody.position.y = 2.95;
  cBody.castShadow = true;
  cBody.receiveShadow = true;
  const cGlass = new THREE.Mesh(new THREE.BoxGeometry(6.8, 3.4, 0.16), windowGlassMat);
  cGlass.position.set(0, 2.55, 3.82);
  const colGeo = new THREE.CylinderGeometry(0.28, 0.32, 4.9, 10);
  for (const cx of [-4.4, -2.0, 2.0, 4.4]) {
    const col = new THREE.Mesh(colGeo, stuccoMat);
    col.position.set(cx, 2.75, 4.55);
    col.castShadow = true;
    civic.add(col);
  }
  const cCornice = new THREE.Mesh(new THREE.BoxGeometry(12.4, 0.55, 9.8), masonryMat);
  cCornice.position.set(0, 5.65, 0.5);
  cCornice.castShadow = true;
  const board = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, 1.4, 0.18),
    new THREE.MeshStandardMaterial({ color: 0x1e2b38, emissive: 0x265d82, emissiveIntensity: 0.45 })
  );
  board.position.set(-4.2, 1.85, 5.15);
  civic.add(cBase, cSteps, cBody, cGlass, cCornice, board);
  placeOnTownSurface(civic, -28, -22, 2.35);
  planetGroup.add(civic);

  // 4. Timber Workshop / Garage (SE near Craft Bench)
  const garage = new THREE.Group();
  const gBase = new THREE.Mesh(new THREE.BoxGeometry(8.6, 3.0, 6.6), masonryMat);
  gBase.position.y = -1.35;
  const gBody = new THREE.Mesh(new THREE.BoxGeometry(8.2, 3.8, 6.2), woodMat);
  gBody.position.y = 1.9;
  gBody.castShadow = true;
  gBody.receiveShadow = true;
  const gDoor = new THREE.Mesh(new THREE.BoxGeometry(3.8, 2.7, 0.16), metalMat);
  gDoor.position.set(0, 1.45, 3.12);
  const gRoof = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.34, 6.8), shingleMat);
  gRoof.position.y = 3.95;
  gRoof.castShadow = true;
  garage.add(gBase, gBody, gDoor, gRoof);
  placeOnTownSurface(garage, 25, -24, -2.25);
  planetGroup.add(garage);

  void nightWindowMats;
}
addModernBuildings();

// --- 4 Sculpted Modern Parked Cars (Clearcoat Metallic Paint + Tinted Glass + Wheels) ---
function addParkedCars(): void {
  const carColors = [0x264b73, 0x8f2d2b, 0x3b4852, 0xd8dce0];
  const carSpecs: Array<[number, number, number]> = [
    [25.5, 0, Math.PI / 2],
    [-25.5, 0, -Math.PI / 2],
    [0, 25.5, 0],
    [0, -25.5, Math.PI]
  ];
  const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1d21, roughness: 0.92 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8cfd6, roughness: 0.25, metalness: 0.9 });
  const cabinGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x101822,
    roughness: 0.08,
    metalness: 0.25,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08
  });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff6dd, emissive: 0xffeba8, emissiveIntensity: 0.6 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xcc241b, emissiveIntensity: 0.55 });

  carSpecs.forEach(([em, nm, yaw], idx) => {
    const car = new THREE.Group();
    const paint = new THREE.MeshPhysicalMaterial({
      color: carColors[idx % carColors.length],
      roughness: 0.26,
      metalness: 0.55,
      clearcoat: 0.95,
      clearcoatRoughness: 0.14
    });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.68, 4.35), paint);
    chassis.position.y = 0.62;
    chassis.castShadow = true;
    chassis.receiveShadow = true;

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.62, 2.25), cabinGlassMat);
    cabin.position.set(0, 1.2, -0.15);
    cabin.castShadow = true;

    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.09, 1.92), paint);
    roof.position.set(0, 1.53, -0.18);
    car.add(chassis, cabin, roof);

    for (const wx of [-0.94, 0.94]) {
      for (const wz of [-1.32, 1.32]) {
        const w = new THREE.Mesh(wheelGeo, tireMat);
        w.position.set(wx, 0.34, wz);
        w.castShadow = true;
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.26, 8), rimMat);
        rim.rotation.z = Math.PI / 2;
        rim.position.set(wx, 0.34, wz);
        car.add(w, rim);
      }
    }
    for (const lx of [-0.66, 0.66]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.08), headMat);
      hl.position.set(lx, 0.68, 2.18);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.14, 0.08), tailMat);
      tl.position.set(lx, 0.72, -2.18);
      car.add(hl, tl);
    }

    placeOnTownSurface(car, em, nm, yaw);
    planetGroup.add(car);
  });
}
addParkedCars();

// --- INSTANCED Static World Batching (Cuts Draw Calls ~75%!) ---
function buildInstancedBatch(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  matrices: THREE.Matrix4[],
  castShadow: boolean,
  receiveShadow: boolean
): void {
  if (matrices.length === 0) return;
  const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
  inst.castShadow = castShadow;
  inst.receiveShadow = receiveShadow;
  for (let i = 0; i < matrices.length; i++) inst.setMatrixAt(i, matrices[i]);
  inst.instanceMatrix.needsUpdate = true;
  planetGroup.add(inst);
}

// 1. Town Charter Boundary Posts + Glowing Lantern Caps (2 draw calls instead of 48!)
const postMats: THREE.Matrix4[] = [];
const capMats: THREE.Matrix4[] = [];
for (let i = 0; i < 24; i++) {
  const ang = (i / 24) * Math.PI * 2;
  const p = townLocalToSurfacePos(Math.cos(ang) * TOWN_CHARTER_RADIUS_M, Math.sin(ang) * TOWN_CHARTER_RADIUS_M, 0);
  _v1.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  _q1.setFromUnitVectors(_worldUp, _v1.clone().normalize());
  _dummy.position.copy(_v1);
  _dummy.quaternion.copy(_q1);
  _dummy.scale.set(1, 1, 1);
  _dummy.updateMatrix();
  postMats.push(_dummy.matrix.clone());
  _dummy.position.copy(_v1).addScaledVector(_v1.clone().normalize(), 3.1);
  _dummy.updateMatrix();
  capMats.push(_dummy.matrix.clone());
}
const bPostGeo = new THREE.CylinderGeometry(0.16, 0.22, 3.0, 6);
bPostGeo.translate(0, 1.5, 0);
buildInstancedBatch(bPostGeo, darkTimberMat, postMats, true, false);
buildInstancedBatch(
  new THREE.SphereGeometry(0.24, 8, 6),
  new THREE.MeshStandardMaterial({ color: 0x3fb950, emissive: 0x2ea043, emissiveIntensity: 0.9, roughness: 0.35 }),
  capMats,
  false,
  false
);

// 2. Streetlamps around the road loop (2 draw calls instead of 24!)
const lampPoleMats: THREE.Matrix4[] = [];
const lampBulbMats: THREE.Matrix4[] = [];
for (let i = 0; i < 12; i++) {
  const ang = (i / 12) * Math.PI * 2 + 0.26;
  const p = townLocalToSurfacePos(Math.cos(ang) * 20.6, Math.sin(ang) * 20.6, 0.08);
  _v1.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  const up = _v1.clone().normalize();
  _q1.setFromUnitVectors(_worldUp, up);
  _dummy.position.copy(_v1);
  _dummy.quaternion.copy(_q1);
  _dummy.scale.set(1, 1, 1);
  _dummy.updateMatrix();
  lampPoleMats.push(_dummy.matrix.clone());
  _dummy.position.copy(_v1).addScaledVector(up, 5.2);
  _dummy.updateMatrix();
  lampBulbMats.push(_dummy.matrix.clone());
}
const lPoleGeo = new THREE.CylinderGeometry(0.08, 0.13, 5.2, 6);
lPoleGeo.translate(0, 2.6, 0);
buildInstancedBatch(lPoleGeo, metalMat, lampPoleMats, true, false);
buildInstancedBatch(new THREE.SphereGeometry(0.28, 8, 6), lampBulbMat, lampBulbMats, false, false);

// 3. Park Benches around Founders' Plaza (1 draw call!)
const benchMats: THREE.Matrix4[] = [];
for (let i = 0; i < 4; i++) {
  const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
  const p = townLocalToSurfacePos(Math.cos(ang) * 14.5, Math.sin(ang) * 14.5, 0.04);
  _v1.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  _q1.setFromUnitVectors(_worldUp, _v1.clone().normalize());
  _dummy.position.copy(_v1);
  _dummy.quaternion.copy(_q1);
  _dummy.rotateY(-ang + Math.PI / 2);
  _dummy.scale.set(1, 1, 1);
  _dummy.updateMatrix();
  benchMats.push(_dummy.matrix.clone());
}
const benchGeo = new THREE.BoxGeometry(2.1, 0.52, 0.62);
benchGeo.translate(0, 0.36, 0);
buildInstancedBatch(benchGeo, darkTimberMat, benchMats, true, true);

// 4. Instanced Multi-Layer Pine Trees (4 draw calls total instead of 200+!)
const windUniforms = { uTime: { value: 0 } };
const trunkGeo = new THREE.CylinderGeometry(0.22, 0.42, 4.2, 6);
trunkGeo.translate(0, 2.1, 0);
const canopyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, flatShading: true });
canopyMat.onBeforeCompile = (shader) => {
  shader.uniforms.uTime = windUniforms.uTime;
  shader.vertexShader = `uniform float uTime;\n` + shader.vertexShader;
  shader.vertexShader = shader.vertexShader.replace(
    "#include <begin_vertex>",
    `#include <begin_vertex>
     float hFactor = max(0.0, transformed.y * 0.2);
     float sway = sin(uTime * 1.4 + position.x * 0.7 + position.z * 0.7) * 0.14 * hFactor;
     transformed.x += sway;`
  );
};
function makePineTier(radius: number, height: number, yBase: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(radius, height, 8, 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const cTop = new THREE.Color(0x3f7539);
  const cBot = new THREE.Color(0x16331c);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (y < height * 0.42) {
      const jit = 0.88 + Math.sin(x * 3.1 + z * 2.7 + seed) * 0.18;
      pos.setX(i, x * jit);
      pos.setZ(i, z * jit);
    }
    const t = Math.max(0, Math.min(1, (y + height * 0.5) / height));
    _cTmp.copy(cBot).lerp(cTop, t);
    colors[i * 3] = _cTmp.r;
    colors[i * 3 + 1] = _cTmp.g;
    colors[i * 3 + 2] = _cTmp.b;
  }
  g.translate(0, yBase, 0);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

const treeMatrices: THREE.Matrix4[] = [];
const treeTarget = isMobile ? 38 : 56;
for (let i = 0; i < treeTarget * 2 && treeMatrices.length < treeTarget; i++) {
  const ang = (i / treeTarget) * Math.PI * 2 + Math.sin(i * 3.1) * 0.16;
  const dist = 42 + ((i * 23) % 78);
  const dir = normalizeF({
    x: (Math.cos(ang) * dist) / PLANET_RADIUS_M,
    y: 1,
    z: -(Math.sin(ang) * dist) / PLANET_RADIUS_M
  });
  if (isInsideSpringExclusion(dir)) continue;
  const p = surfacePosOnDir(dir, 0);
  _v1.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  _q1.setFromUnitVectors(_worldUp, _v1.clone().normalize());
  const sc = 0.85 + ((i * 17) % 10) * 0.048;
  _dummy.position.copy(_v1);
  _dummy.quaternion.copy(_q1);
  _dummy.scale.setScalar(sc);
  _dummy.updateMatrix();
  treeMatrices.push(_dummy.matrix.clone());
}
const woodTrunkMat = new THREE.MeshStandardMaterial({ map: textures.woodAlbedo, color: 0x7b5e46, roughness: 0.95 });
buildInstancedBatch(trunkGeo, woodTrunkMat, treeMatrices, true, true);
buildInstancedBatch(makePineTier(3.2, 4.4, 4.3, 1), canopyMat, treeMatrices, !isMobile, false);
buildInstancedBatch(makePineTier(2.4, 3.8, 6.2, 2), canopyMat, treeMatrices, false, false);
buildInstancedBatch(makePineTier(1.5, 3.1, 7.8, 3), canopyMat, treeMatrices, false, false);

// 5. Instanced Grass, Pebbles & Shrubs (Spring-Safe & Outside Road Loop)
function scatterInstanced(geo: THREE.BufferGeometry, mat: THREE.Material, count: number, minR: number, maxR: number, scaleMin: number, scaleMax: number, yOff: number, seed: number): void {
  const mats: THREE.Matrix4[] = [];
  for (let i = 0; i < count * 2 && mats.length < count; i++) {
    const h1 = Math.sin(i * 12.9898 + seed) * 43758.5453;
    const h2 = Math.sin(i * 78.233 + seed * 1.7) * 24634.6345;
    const f1 = h1 - Math.floor(h1);
    const f2 = h2 - Math.floor(h2);
    const ang = f1 * Math.PI * 2;
    const dist = minR + Math.sqrt(f2) * (maxR - minR);
    if (dist > 18.8 && dist < 32.5) continue; // keep paved road & sidewalks clean!
    const dir = normalizeF({
      x: (Math.cos(ang) * dist) / PLANET_RADIUS_M,
      y: 1,
      z: -(Math.sin(ang) * dist) / PLANET_RADIUS_M
    });
    if (isInsideSpringExclusion(dir)) continue;
    const p = surfacePosOnDir(dir, 0);
    _v1.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
    const up = _v1.clone().normalize();
    _q1.setFromUnitVectors(_worldUp, up);
    _dummy.position.copy(_v1).addScaledVector(up, yOff);
    _dummy.quaternion.copy(_q1);
    _dummy.rotateY(f1 * Math.PI * 2);
    const s = scaleMin + f2 * (scaleMax - scaleMin);
    _dummy.scale.setScalar(s);
    _dummy.updateMatrix();
    mats.push(_dummy.matrix.clone());
  }
  buildInstancedBatch(geo, mat, mats, false, true);
}
scatterInstanced(new THREE.ConeGeometry(0.15, 0.52, 4), new THREE.MeshStandardMaterial({ color: 0x4b7d35, roughness: 0.9, flatShading: true }), isMobile ? 120 : 260, 12.5, 88, 0.7, 1.4, 0.2, 11);
scatterInstanced(new THREE.DodecahedronGeometry(0.28, 0), new THREE.MeshStandardMaterial({ color: 0x767c82, roughness: 0.95, flatShading: true }), isMobile ? 45 : 95, 13, 95, 0.55, 1.5, 0.08, 29);
scatterInstanced(new THREE.DodecahedronGeometry(0.75, 1), new THREE.MeshStandardMaterial({ color: 0x2d5e2e, roughness: 0.92, flatShading: true }), isMobile ? 22 : 44, 34, 85, 0.65, 1.35, 0.34, 43);

// --- Animated GLSL Water Shader (Flush inside Spring Basin at -0.35 m with Shoreline Foam) ---
const waterUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.4, 0.85, 0.3).normalize() },
  uSkyColor: { value: new THREE.Color(0x6da8e8) }
};
const springWaterR = PLANET_RADIUS_M - 0.35;
const springMesh = new THREE.Mesh(
  new THREE.CircleGeometry(15.2, 36),
  new THREE.ShaderMaterial({
    transparent: true,
    uniforms: waterUniforms,
    vertexShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec3 p = position;
        p.z += sin(p.x * 0.9 + uTime * 2.1) * 0.04 + cos(p.y * 1.1 - uTime * 1.7) * 0.035;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vViewPos = -mv.xyz;
        vNormalW = normalize(mat3(modelMatrix) * vec3(-cos(p.x * 0.9 + uTime * 2.1) * 0.07, sin(p.y * 1.1 - uTime * 1.7) * 0.07, 1.0));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSkyColor;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewPos;
      void main() {
        float dist = length(vUv - vec2(0.5)) * 2.0;
        vec3 shallow = vec3(0.18, 0.62, 0.72);
        vec3 deep = vec3(0.05, 0.25, 0.48);
        vec3 base = mix(deep, shallow, smoothstep(0.52, 0.96, dist));
        float ripple = sin((vUv.x + vUv.y) * 30.0 + uTime * 2.4) * 0.04 + cos((vUv.x - vUv.y) * 24.0 - uTime * 1.9) * 0.03;
        vec3 N = normalize(vNormalW + vec3(ripple, ripple, 0.0));
        vec3 V = normalize(vViewPos);
        float fresnel = pow(1.0 - max(0.0, dot(N, V)), 3.0);
        vec3 refl = mix(base, uSkyColor, clamp(fresnel * 0.72, 0.08, 0.66));
        float foamNoise = sin(atan(vUv.y - 0.5, vUv.x - 0.5) * 14.0 + uTime * 1.6) * 0.025;
        float foam = smoothstep(0.82 + foamNoise, 0.93 + foamNoise, dist) * (1.0 - smoothstep(0.96, 1.0, dist));
        refl = mix(refl, vec3(0.92, 0.96, 0.98), foam * 0.55);
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(0.0, dot(N, H)), 64.0) * 0.9;
        gl_FragColor = vec4(refl + vec3(1.0, 0.95, 0.82) * spec, smoothstep(1.0, 0.88, dist) * 0.9);
      }
    `
  })
);
springMesh.position.set(SPRING_CENTER_DIR.x * springWaterR, SPRING_CENTER_DIR.y * springWaterR, SPRING_CENTER_DIR.z * springWaterR);
springMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), springMesh.position.clone().normalize());
planetGroup.add(springMesh);

// --- Realistic ~1.76 m Articulated Humanoid Character Rig (2-Segment Knees & Elbows!) ---
interface EntityRig {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  leftShoulder: THREE.Group;
  rightShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightElbow: THREE.Group;
  leftHip: THREE.Group;
  rightHip: THREE.Group;
  leftKnee: THREE.Group;
  rightKnee: THREE.Group;
  displayPos: Vec3f;
  displayYaw: number;
  initialized: boolean;
  phase: number;
}
interface StationVisual {
  group: THREE.Group;
  light?: THREE.PointLight;
  flames?: THREE.Mesh[];
  embers?: THREE.Points;
  smoke?: THREE.Mesh[];
}

const entityRigs = new Map<string, EntityRig>();
const entityLabels = new Map<string, HTMLDivElement>();
const stationMeshes = new Map<string, StationVisual>();
const estateMeshes = new Map<string, THREE.Mesh>();

// Grounded modern clothing palette (earth/denim/olive/rust/slate)
function jacketColor(ent: EntitySnapshot): number {
  const palette = [0x3d4e5c, 0x5c4738, 0x455945, 0x6b3e3b, 0x3b4252, 0x595346, 0x2f4858];
  let sum = 0;
  for (let i = 0; i < ent.familyName.length + ent.name.length; i++) sum += (ent.familyName + ent.name).charCodeAt(i);
  return palette[sum % palette.length];
}
function roleBadgeColor(ent: EntitySnapshot): number {
  if (ent.kind === "human") return 0x58a6ff;
  if (ent.kind === "shadow_bot") return 0xd29922;
  if (ent.kind === "ai_child") return 0xa371f7;
  return 0x3fb950;
}
function hairColor(ent: EntitySnapshot): number {
  const palette = [0x231b15, 0x423022, 0x664628, 0x1a1a20, 0x876944];
  let sum = 0;
  for (let i = 0; i < ent.name.length; i++) sum += ent.name.charCodeAt(i);
  return palette[sum % palette.length];
}
function skinTone(ent: EntitySnapshot): number {
  const tones = [0xe8c4a6, 0xd9ae89, 0xc49068, 0xf0d2b8, 0x9c6d4c];
  let sum = 0;
  for (let i = 0; i < ent.name.length; i++) sum += ent.name.charCodeAt(i);
  return tones[sum % tones.length];
}

function getOrCreateEntityRig(ent: EntitySnapshot): EntityRig {
  let rig = entityRigs.get(ent.id);
  if (!rig) {
    const group = new THREE.Group();
    const bodyGroup = new THREE.Group();
    const scale = ent.kind === "ai_child" ? 0.72 : 1.0;

    const shadowDisc = new THREE.Mesh(
      new THREE.PlaneGeometry(1.1 * scale, 1.1 * scale),
      new THREE.MeshBasicMaterial({ map: textures.contactShadow, transparent: true, depthWrite: false })
    );
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.03;
    group.add(shadowDisc);

    const clothMat = new THREE.MeshStandardMaterial({ color: jacketColor(ent), roughness: 0.78 });
    const innerShirtMat = new THREE.MeshStandardMaterial({ color: 0xc8ccd0, roughness: 0.85 });
    const pantMat = new THREE.MeshStandardMaterial({ color: 0x2e3640, roughness: 0.88 });
    const skinMat = new THREE.MeshStandardMaterial({ color: skinTone(ent), roughness: 0.65 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x24201c, roughness: 0.86 });
    const hairMat = new THREE.MeshStandardMaterial({ color: hairColor(ent), roughness: 0.84 });
    const badgeMat = new THREE.MeshStandardMaterial({ color: roleBadgeColor(ent), emissive: roleBadgeColor(ent), emissiveIntensity: 0.45 });

    // Sculpted Torso (~1.76 m human ~7.3-head ratio)
    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.145, 0.34, 10), clothMat);
    chest.scale.set(1.15, 1.0, 0.72);
    chest.position.y = 1.24;
    chest.castShadow = true;
    const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.138, 0.18, 10), clothMat);
    waist.scale.set(1.12, 1.0, 0.72);
    waist.position.y = 1.0;
    waist.castShadow = true;
    const hips = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.155, 0.16, 10), pantMat);
    hips.scale.set(1.1, 1.0, 0.76);
    hips.position.y = 0.86;
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.152, 0.152, 0.045, 10), shoeMat);
    belt.scale.set(1.12, 1.0, 0.75);
    belt.position.y = 0.92;
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.08, 8), innerShirtMat);
    collar.position.y = 1.43;

    // Oval Sculpted Head + Ears + Eyes (sclera + iris) + Nose + Mouth + 4 Hairstyles
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.068, 0.11, 8), skinMat);
    neck.position.y = 1.47;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.128, 14, 12), skinMat);
    head.scale.set(0.86, 1.06, 0.94);
    head.position.y = 1.63;
    head.castShadow = true;

    const earGeo = new THREE.SphereGeometry(0.025, 6, 6);
    const earL = new THREE.Mesh(earGeo, skinMat);
    earL.position.set(-0.108, 1.63, 0);
    const earR = new THREE.Mesh(earGeo, skinMat);
    earR.position.set(0.108, 1.63, 0);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.046, 5), skinMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, 1.615, -0.128);

    const scleraMat = new THREE.MeshBasicMaterial({ color: 0xf4f6f8 });
    const irisMat = new THREE.MeshBasicMaterial({ color: 0x1b222c });
    for (const ex of [-0.04, 0.04]) {
      const sc = new THREE.Mesh(new THREE.SphereGeometry(0.017, 6, 6), scleraMat);
      sc.position.set(ex, 1.645, -0.106);
      const ir = new THREE.Mesh(new THREE.SphereGeometry(0.009, 6, 6), irisMat);
      ir.position.set(ex, 1.645, -0.12);
      bodyGroup.add(sc, ir);
    }

    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.008, 0.01), new THREE.MeshBasicMaterial({ color: 0x7b4c3d }));
    mouth.position.set(0, 1.575, -0.11);

    // 4 deterministic procedural hairstyles
    const style = (ent.name.charCodeAt(0) || 0) % 4;
    const hairCrown = new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
    hairCrown.scale.set(0.88, 1.05, 0.96);
    hairCrown.position.y = 1.64;
    hairCrown.rotation.x = 0.24;
    bodyGroup.add(hairCrown);
    if (style === 1) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.11, 0.16), hairMat);
      side.position.set(0.095, 1.69, -0.02);
      bodyGroup.add(side);
    } else if (style === 2) {
      const bob = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.135, 0.18, 10), hairMat);
      bob.position.set(0, 1.56, 0.03);
      bodyGroup.add(bob);
    } else if (style === 3) {
      const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.04, 0.14, 4, 6), hairMat);
      tail.position.set(0, 1.58, 0.13);
      tail.rotation.x = 0.35;
      bodyGroup.add(tail);
    }

    // 2-Segment Articulated Arms (Shoulder -> Upper Arm -> Elbow -> Forearm -> Hand)
    const buildArm = (side: -1 | 1): { shoulder: THREE.Group; elbow: THREE.Group } => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.235, 1.36, 0);
      const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.042, 0.28, 7), clothMat);
      upper.position.y = -0.14;
      upper.castShadow = true;
      const elbow = new THREE.Group();
      elbow.position.y = -0.28;
      const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.033, 0.26, 7), clothMat);
      fore.position.y = -0.13;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.038, 7, 6), skinMat);
      hand.position.y = -0.28;
      elbow.add(fore, hand);
      if (side === 1) {
        // Subtle role indicator wristband
        const band = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.032, 8), badgeMat);
        band.position.y = -0.23;
        elbow.add(band);
      }
      shoulder.add(upper, elbow);
      return { shoulder, elbow };
    };
    const lArm = buildArm(-1);
    const rArm = buildArm(1);

    // 2-Segment Articulated Legs (Hip -> Thigh -> Knee -> Calf -> Sneaker)
    const buildLeg = (side: -1 | 1): { hip: THREE.Group; knee: THREE.Group } => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.095, 0.82, 0);
      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.052, 0.4, 8), pantMat);
      thigh.position.y = -0.2;
      thigh.castShadow = true;
      const knee = new THREE.Group();
      knee.position.y = -0.4;
      const calf = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.038, 0.36, 8), pantMat);
      calf.position.y = -0.18;
      calf.castShadow = true;
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.085, 0.21), shoeMat);
      shoe.position.set(0, -0.38, -0.045);
      shoe.castShadow = true;
      knee.add(calf, shoe);
      hip.add(thigh, knee);
      return { hip, knee };
    };
    const lLeg = buildLeg(-1);
    const rLeg = buildLeg(1);

    bodyGroup.add(chest, waist, hips, belt, collar, neck, head, earL, earR, nose, mouth, lArm.shoulder, rArm.shoulder, lLeg.hip, rLeg.hip);
    bodyGroup.scale.setScalar(scale);
    group.add(bodyGroup);
    scene.add(group);

    rig = {
      group,
      bodyGroup,
      leftShoulder: lArm.shoulder,
      rightShoulder: rArm.shoulder,
      leftElbow: lArm.elbow,
      rightElbow: rArm.elbow,
      leftHip: lLeg.hip,
      rightHip: rLeg.hip,
      leftKnee: lLeg.knee,
      rightKnee: rLeg.knee,
      displayPos: { x: 0, y: 0, z: 0 },
      displayYaw: ent.yaw,
      initialized: false,
      phase: Math.random() * Math.PI * 2
    };
    entityRigs.set(ent.id, rig);
  }
  return rig;
}

// --- Stations (Hearths, Timber Cabin, Craft Bench, Precision Range) ---
function createGabledRoofGeometry(width: number, depth: number, height: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(0, height);
  shape.lineTo(hw, 0);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return geo;
}

function getOrCreateStationMesh(st: WorldStationSnapshot): StationVisual {
  let entry = stationMeshes.get(st.id);
  if (!entry) {
    const g = new THREE.Group();
    if (st.kind === "hearth") {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.2, 7, 14), stoneMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.14;
      ring.receiveShadow = true;
      ring.castShadow = true;
      g.add(ring);

      const logGeo = new THREE.CylinderGeometry(0.08, 0.09, 1.05, 6);
      for (let i = 0; i < 3; i++) {
        const log = new THREE.Mesh(logGeo, darkTimberMat);
        log.position.y = 0.2;
        log.rotation.z = Math.PI / 2.2;
        log.rotation.y = (i / 3) * Math.PI;
        g.add(log);
      }
      const flames: THREE.Mesh[] = [];
      const fColors = [0xff6a1a, 0xffaa2b, 0xfff0a0];
      const fScales = [1.0, 0.72, 0.42];
      for (let i = 0; i < 3; i++) {
        const f = new THREE.Mesh(
          new THREE.ConeGeometry(0.42 * fScales[i], 1.25 * fScales[i], 6),
          new THREE.MeshBasicMaterial({
            color: fColors[i],
            transparent: true,
            opacity: i === 2 ? 0.92 : 0.75,
            blending: THREE.AdditiveBlending,
            depthWrite: false
          })
        );
        f.position.y = 0.56 * fScales[i] + 0.12;
        g.add(f);
        flames.push(f);
      }
      const eCount = isMobile ? 12 : 20;
      const ePos = new Float32Array(eCount * 3);
      for (let i = 0; i < eCount; i++) {
        ePos[i * 3] = (Math.random() - 0.5) * 0.7;
        ePos[i * 3 + 1] = 0.3 + Math.random() * 2.2;
        ePos[i * 3 + 2] = (Math.random() - 0.5) * 0.7;
      }
      const eGeo = new THREE.BufferGeometry();
      eGeo.setAttribute("position", new THREE.BufferAttribute(ePos, 3));
      const embers = new THREE.Points(
        eGeo,
        new THREE.PointsMaterial({ map: textures.softGlow, color: 0xffa64d, size: 0.24, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      g.add(embers);
      const smoke: THREE.Mesh[] = [];
      for (let i = 0; i < 3; i++) {
        const s = new THREE.Mesh(
          new THREE.SphereGeometry(0.32 + i * 0.14, 7, 6),
          new THREE.MeshBasicMaterial({ color: 0x8b949e, transparent: true, opacity: 0.2, depthWrite: false })
        );
        s.position.y = 1.6 + i * 0.95;
        g.add(s);
        smoke.push(s);
      }
      const light = new THREE.PointLight(0xff8e3c, 11, 20, 1.5);
      light.position.y = 1.45;
      g.add(light);
      scene.add(g);
      entry = { group: g, light, flames, embers, smoke };
    } else if (st.kind === "shelter") {
      const foundation = new THREE.Mesh(new THREE.BoxGeometry(4.5, 3.05, 4.1), masonryMat);
      foundation.position.y = -1.275;
      foundation.receiveShadow = true;
      foundation.castShadow = true;
      const walls = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.2, 3.8), woodMat);
      walls.position.y = 1.35;
      walls.castShadow = true;
      walls.receiveShadow = true;
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.65, 0.1), darkTimberMat);
      door.position.set(0, 1.07, 1.9);
      const step = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.24, 0.72), masonryMat);
      step.position.set(0, 0.14, 2.18);
      const roof = new THREE.Mesh(createGabledRoofGeometry(5.1, 4.7, 1.65), shingleMat);
      roof.position.y = 2.42;
      roof.castShadow = true;
      const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.85, 0.68), masonryMat);
      chimney.position.set(1.25, 3.65, -0.75);
      chimney.castShadow = true;
      g.add(foundation, walls, door, step, roof, chimney);
      scene.add(g);
      entry = { group: g };
    } else if (st.kind === "craft_bench") {
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.16, 1.05), woodMat);
      top.position.y = 0.92;
      top.castShadow = true;
      const legGeo = new THREE.BoxGeometry(0.14, 0.92, 0.14);
      for (const lx of [-0.9, 0.9]) {
        for (const lz of [-0.38, 0.38]) {
          const leg = new THREE.Mesh(legGeo, darkTimberMat);
          leg.position.set(lx, 0.46, lz);
          g.add(leg);
        }
      }
      const anvil = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.24, 0.28), stoneMat);
      anvil.position.set(0.55, 1.12, 0.08);
      g.add(top, anvil);
      scene.add(g);
      entry = { group: g };
    } else {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 1.7, 6), darkTimberMat);
      post.position.y = 0.85;
      const target = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 0.18, 16), new THREE.MeshStandardMaterial({ color: 0xf85149, roughness: 0.55 }));
      target.rotation.x = Math.PI / 2;
      target.position.y = 1.65;
      const bull = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.2, 12), new THREE.MeshStandardMaterial({ color: 0xf0f6fc, roughness: 0.5 }));
      bull.rotation.x = Math.PI / 2;
      bull.position.y = 1.65;
      g.add(post, target, bull);
      scene.add(g);
      entry = { group: g };
    }
    stationMeshes.set(st.id, entry);
  }
  return entry;
}

// --- Networking ---
const wsUrl = resolveWsUrl();
let ws: WebSocket | null = null;
let latestSnap: WorldSnapshot | null = null;
let myEntityId: string | null = null;
let nearestStation: WorldStationSnapshot | null = null;
let nearestDistM = Infinity;

const audio = new TrueDayAudio();
function send(msg: ClientMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

const hud = new TrueDayHud({
  send,
  setTyping: (t) => input.setTyping(t),
  toggleOrbit: () => input.toggleOrbit()
});

const input = new InputController(renderer.domElement, {
  onInteract: () => {
    const you = latestSnap?.entities.find((e) => e.id === myEntityId);
    if (!you) return;
    if (you.interactingStationId) send({ type: "INTERACT_S3", stationId: null });
    else if (nearestStation && nearestDistM <= 3.0) send({ type: "INTERACT_S3", stationId: nearestStation.id });
    else {
      send({ type: "FORAGE" });
      audio.playChop();
    }
  },
  onBuild: () => hud.openBuildModal(),
  onToggleLedger: () => hud.toggleLedger(),
  onToggleInspector: () => hud.toggleInspector(),
  onFocusChat: () => hud.focusChat(),
  onOrbitToggle: () => {},
  onForage: () => {
    send({ type: "FORAGE" });
    audio.playChop();
  },
  onUnlockAudio: () => audio.unlock()
});

function connectWs(): void {
  ws = new WebSocket(wsUrl);
  ws.addEventListener("open", () => send({ type: "HELLO", sessionToken: savedToken }));
  ws.addEventListener("message", (ev) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(ev.data as string) as ServerMessage;
    } catch {
      return;
    }
    if (msg.type === "WELCOME") {
      localStorage.setItem(SESSION_KEY, msg.sessionToken);
      myEntityId = msg.playerId;
      hud.setLobby(msg.lobby);
      hud.setInWorld(Boolean(msg.playerId));
      input.setInWorld(Boolean(msg.playerId));
    } else if (msg.type === "SNAPSHOT") {
      latestSnap = msg.snapshot;
      if (msg.snapshot.youId) myEntityId = msg.snapshot.youId;
      updateNearestStation();
      hud.updateSnapshot(msg.snapshot, nearestStation, nearestDistM);
    } else if (msg.type === "EVENT_TOAST") {
      hud.pushToast(msg.level, msg.message);
    } else if (msg.type === "CHAT_MSG") {
      hud.pushChat(msg.senderName, msg.text, msg.distanceM);
    } else if (msg.type === "LEDGER_STATE") {
      hud.setLedger(msg.reports, msg.reputations);
    } else if (msg.type === "WAKE_UP_REEL") {
      hud.showWakeUpReel(msg.summary);
    } else if (msg.type === "AUTOPSY_REPORT") {
      myEntityId = null;
      input.setInWorld(false);
      hud.showAutopsy(msg.record);
    }
  });
  ws.addEventListener("close", () => setTimeout(connectWs, 1800));
}
connectWs();

function updateNearestStation(): void {
  nearestStation = null;
  nearestDistM = Infinity;
  if (!latestSnap || !myEntityId) return;
  const you = latestSnap.entities.find((e) => e.id === myEntityId);
  if (!you) return;
  const yp = deserializeVec3i64(you.pos);
  for (const s of latestSnap.stations) {
    const d = distanceMetersI64(yp, deserializeVec3i64(s.pos));
    if (d < nearestDistM) {
      nearestDistM = d;
      nearestStation = s;
    }
  }
}

setInterval(() => {
  if (myEntityId && ws && ws.readyState === WebSocket.OPEN) {
    const st = input.getState();
    send({
      type: "INPUT",
      forward: st.forward,
      strafe: st.strafe,
      yaw: st.yaw,
      pitch: st.pitch,
      sprint: st.sprint,
      jump: st.jump,
      orbitMode: st.orbitMode
    });
  }
}, 50);

// Pre-allocated zero-GC buffers for WASM batch entity smoothing (max 256 entities)
const _MAX_SMOOTH_ENTS = 256;
const _smoothDispPos = new Float32Array(_MAX_SMOOTH_ENTS * 3);
const _smoothTargPos = new Float32Array(_MAX_SMOOTH_ENTS * 3);
const _smoothDispYaw = new Float32Array(_MAX_SMOOTH_ENTS);
const _smoothTargYaw = new Float32Array(_MAX_SMOOTH_ENTS);
const _smoothRigs: EntityRig[] = new Array(_MAX_SMOOTH_ENTS);

function shortestAngleLerp(cur: number, target: number, alpha: number): number {
  let diff = ((target - cur + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return cur + diff * alpha;
}

// --- 60 FPS Render Loop (Zero Per-Frame Object Allocations) ---
let lastFrameMs = performance.now();
let fpsSmooth = 60;
const _localPredOffset = new THREE.Vector3();

function animate(nowMs: number): void {
  requestAnimationFrame(animate);
  const dtS = Math.min(0.1, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
  lastFrameMs = nowMs;
  fpsSmooth = fpsSmooth * 0.92 + (1 / dtS) * 0.08;
  const timeS = nowMs * 0.001;

  windUniforms.uTime.value = timeS;
  waterUniforms.uTime.value = timeS;
  cloudUniforms.uTime.value = timeS;

  if (!latestSnap) {
    renderer.render(scene, camera);
    return;
  }

  const you = latestSnap.entities.find((e) => e.id === myEntityId);
  const lobbyCamPos = townLocalToSurfacePos(0, -34, 18);
  const originI64: Vec3i64 = you ? deserializeVec3i64(you.pos) : lobbyCamPos;
  hud.setOriginOffsetText(formatCoordMm(originI64));

  // Recenter high-res local terrain patch cleanly in 65 m snaps
  if (you && angularDistanceMeters(you.up, patchCenterDir) > 65) {
    rebuildLocalTerrainPatch(you.up);
  }

  // Lightweight local dead-reckoning for silky 60 FPS movement between 10 Hz server snapshots
  if (you && !you.orbitMode) {
    const st = input.getState();
    const moveMag = Math.hypot(st.forward, st.strafe);
    if (moveMag > 0.05) {
      const frame = tangentFrame(you.up);
      const spd = st.sprint ? 7.8 : 4.6;
      const cy = Math.cos(input.yaw);
      const sy = Math.sin(input.yaw);
      _v1.set(frame.forward.x * cy + frame.right.x * sy, frame.forward.y * cy + frame.right.y * sy, frame.forward.z * cy + frame.right.z * sy);
      _v2.set(frame.right.x * cy - frame.forward.x * sy, frame.right.y * cy - frame.forward.y * sy, frame.right.z * cy - frame.forward.z * sy);
      _localPredOffset.addScaledVector(_v1, (st.forward / moveMag) * spd * dtS * 0.25);
      _localPredOffset.addScaledVector(_v2, (st.strafe / moveMag) * spd * dtS * 0.25);
    }
    _localPredOffset.multiplyScalar(Math.exp(-dtS * 14));
  } else {
    _localPredOffset.set(0, 0, 0);
  }

  const pDelta = deltaToFloat32Meters(planetCenterI64, originI64);
  planetGroup.position.set(pDelta.x - _localPredOffset.x, pDelta.y - _localPredOffset.y, pDelta.z - _localPredOffset.z);

  const sDir = latestSnap.s0.solarDir;
  _sunVec.set(sDir.x, sDir.y, sDir.z).normalize();
  if (you) _upVec.set(you.up.x, you.up.y, you.up.z).normalize();
  else _upVec.set(0, 1, 0);

  const altM = Math.max(0, lengthMetersI64(originI64) - PLANET_RADIUS_M);
  const atmo = computeAtmosphereDensity(altM);
  const sunElev = _sunVec.dot(_upVec);
  const dayFactor = Math.max(0, Math.min(1, (sunElev + 0.14) / 0.42));
  const twilight = Math.exp(-Math.pow((sunElev - 0.04) * 5.2, 2));

  skyUniforms.uSunDir.value.copy(_sunVec);
  skyUniforms.uUpDir.value.copy(_upVec);
  skyUniforms.uAtmosphere.value = atmo;
  cloudUniforms.uAtmosphere.value = atmo;
  cloudUniforms.uDayFactor.value = dayFactor;
  skyDome.position.copy(camera.position);
  starField.position.copy(camera.position);
  starMat.opacity = Math.max(0.08, Math.min(1, 1 - dayFactor * atmo * 1.15));

  // Refresh PMREM sky IBL every 30s (zero per-frame overhead)
  refreshSkyIBL(nowMs);

  // Nighttime lighting boost on windows & streetlamps
  const nightGlow = dayFactor < 0.45 ? 1.45 : 0.28;
  windowGlassMat.emissiveIntensity = nightGlow;
  lampBulbMat.emissiveIntensity = dayFactor < 0.45 ? 2.2 : 0.35;

  sunLight.position.copy(_sunVec).multiplyScalar(84);
  sunLight.target.position.set(0, 0, 0);
  sunLight.target.updateMatrixWorld();
  if (sunElev > -0.05) {
    sunLight.color.copy(_cSunLow).lerp(_cSunDay, Math.max(0, Math.min(1, sunElev * 3)));
    sunLight.intensity = 1.2 + dayFactor * 1.3;
  } else {
    sunLight.color.copy(_cMoon);
    sunLight.intensity = 0.55;
  }
  rimLight.position.copy(_sunVec).multiplyScalar(-50);

  fog.color.copy(_cHorizonNight).lerp(_cHorizonDay, dayFactor).lerp(_cHorizonSunset, twilight * 0.65);
  fog.density = 0.002 * atmo * atmo;
  waterUniforms.uSunDir.value.copy(_sunVec);
  waterUniforms.uSkyColor.value.copy(fog.color);

  // Camera
  if (you) {
    const frame = tangentFrame(you.up);
    _v1.set(frame.up.x, frame.up.y, frame.up.z);
    _v2.set(frame.forward.x, frame.forward.y, frame.forward.z);
    const tremor = computeStressTremor(you.psych.stress, you.psych.sleepDebt);
    const tx = Math.sin(nowMs * 0.025) * tremor;
    const ty = Math.cos(nowMs * 0.031) * tremor;

    if (you.orbitMode) {
      camera.position.copy(_v1).multiplyScalar(32).addScaledVector(_v2, -22);
      camera.up.copy(_v1);
      camera.lookAt(planetGroup.position);
    } else {
      camera.position.copy(_v1).multiplyScalar(PLAYER_EYE_HEIGHT_M);
      camera.up.copy(_v1);
      _lookDir.copy(_v2).applyAxisAngle(_v1, -input.yaw);
      _rightAxis.crossVectors(_lookDir, _v1).normalize();
      _lookDir.applyAxisAngle(_rightAxis, input.pitch + ty);
      _lookDir.applyAxisAngle(_v1, tx);
      _v3.copy(camera.position).add(_lookDir);
      camera.lookAt(_v3);
    }
    crosshair.style.transform = `translate(${tx * 900}px, ${ty * 900}px)`;

    let fireDist = 999;
    for (const s of latestSnap.stations) {
      if (s.kind === "hearth" && s.hearth?.ignited) {
        const d = distanceMetersI64(originI64, deserializeVec3i64(s.pos));
        if (d < fireDist) fireDist = d;
      }
    }
    audio.update(dtS, {
      altitudeM: altM,
      stress: you.psych.stress,
      heartRateBpm: you.bio.heartRateBpm,
      isMoving: you.isMoving,
      isSprinting: you.isSprinting,
      nearestFireDistM: fireDist
    });
  } else {
    const ang = nowMs * 0.00014;
    const targetP = deltaToFloat32Meters(townLocalToSurfacePos(0, 0, 2.5), originI64);
    camera.position.set(Math.cos(ang) * 46, 16, Math.sin(ang) * 46);
    camera.up.set(0, 1, 0);
    camera.lookAt(targetP.x, targetP.y, targetP.z);
  }

  // Sync stations
  for (const s of latestSnap.stations) {
    const entry = getOrCreateStationMesh(s);
    const sp = deltaToFloat32Meters(deserializeVec3i64(s.pos), originI64);
    entry.group.position.set(sp.x - _localPredOffset.x, sp.y - _localPredOffset.y, sp.z - _localPredOffset.z);
    _v3.set(sp.x - pDelta.x, sp.y - pDelta.y, sp.z - pDelta.z).normalize();
    entry.group.quaternion.setFromUnitVectors(_worldUp, _v3);

    if (entry.flames && entry.light && s.hearth) {
      const lit = s.hearth.ignited;
      const flicker = 0.88 + Math.sin(nowMs * 0.017 + s.id.length) * 0.16;
      for (let i = 0; i < entry.flames.length; i++) {
        entry.flames[i].visible = lit;
        if (lit) entry.flames[i].scale.set(flicker, 0.85 + Math.sin(nowMs * 0.023 + i) * 0.24, flicker);
      }
      if (entry.embers) {
        entry.embers.visible = lit;
        if (lit) {
          const ep = entry.embers.geometry.attributes.position as THREE.BufferAttribute;
          for (let i = 0; i < ep.count; i++) {
            let y = ep.getY(i) + dtS * (1.2 + (i % 4) * 0.25);
            if (y > 2.8) y = 0.3;
            ep.setY(i, y);
          }
          ep.needsUpdate = true;
        }
      }
      if (entry.smoke) {
        for (let i = 0; i < entry.smoke.length; i++) {
          const sm = entry.smoke[i];
          sm.visible = lit;
          if (lit) {
            const p = (timeS * 0.35 + i * 0.33) % 1;
            sm.position.y = 1.5 + p * 3.0;
            sm.position.x = Math.sin(timeS * 0.9 + i) * 0.35 * p;
            sm.scale.setScalar(0.8 + p * 1.1);
            (sm.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.22;
          }
        }
      }
      entry.light.intensity = lit ? 10.5 * flicker : 0;
    }
  }

  // Sync estates
  for (const est of latestSnap.estates) {
    let m = estateMeshes.get(est.id);
    if (!m) {
      m = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 0.65, 0.65),
        new THREE.MeshStandardMaterial({ color: 0xf2cc60, roughness: 0.42, metalness: 0.2 })
      );
      m.castShadow = true;
      scene.add(m);
      estateMeshes.set(est.id, m);
    }
    const ep = deltaToFloat32Meters(deserializeVec3i64(est.pos), originI64);
    m.position.set(ep.x - _localPredOffset.x, ep.y - _localPredOffset.y + 0.35, ep.z - _localPredOffset.z);
  }

  // Sync smoothed articulated humans with 2-segment knee/elbow bends (batched via C++ WASM kernel)
  const alphaPos = 1 - Math.exp(-dtS * 10);
  const seenEnts = new Set<string>();
  let smoothCount = 0;
  for (const e of latestSnap.entities) {
    seenEnts.add(e.id);
    const rig = getOrCreateEntityRig(e);
    rig.group.visible = e.id !== myEntityId || Boolean(you?.orbitMode);
    const ep = deltaToFloat32Meters(deserializeVec3i64(e.pos), originI64);
    const tx = ep.x - _localPredOffset.x;
    const ty = ep.y - _localPredOffset.y;
    const tz = ep.z - _localPredOffset.z;
    if (!rig.initialized) {
      rig.displayPos.x = tx;
      rig.displayPos.y = ty;
      rig.displayPos.z = tz;
      rig.displayYaw = e.yaw;
      rig.initialized = true;
    } else if (wasmKernel && smoothCount < _MAX_SMOOTH_ENTS) {
      const i3 = smoothCount * 3;
      _smoothDispPos[i3] = rig.displayPos.x;
      _smoothDispPos[i3 + 1] = rig.displayPos.y;
      _smoothDispPos[i3 + 2] = rig.displayPos.z;
      _smoothTargPos[i3] = tx;
      _smoothTargPos[i3 + 1] = ty;
      _smoothTargPos[i3 + 2] = tz;
      _smoothDispYaw[smoothCount] = rig.displayYaw;
      _smoothTargYaw[smoothCount] = e.yaw;
      _smoothRigs[smoothCount] = rig;
      smoothCount++;
    } else {
      rig.displayPos.x += (tx - rig.displayPos.x) * alphaPos;
      rig.displayPos.y += (ty - rig.displayPos.y) * alphaPos;
      rig.displayPos.z += (tz - rig.displayPos.z) * alphaPos;
      rig.displayYaw = shortestAngleLerp(rig.displayYaw, e.yaw, alphaPos);
    }
  }
  if (wasmKernel && smoothCount > 0) {
    wasmKernel.stepEntitySmoothing(
      _smoothDispPos,
      _smoothTargPos,
      _smoothDispYaw,
      _smoothTargYaw,
      smoothCount,
      dtS,
      10
    );
    for (let i = 0; i < smoothCount; i++) {
      const r = _smoothRigs[i];
      const i3 = i * 3;
      r.displayPos.x = _smoothDispPos[i3];
      r.displayPos.y = _smoothDispPos[i3 + 1];
      r.displayPos.z = _smoothDispPos[i3 + 2];
      r.displayYaw = _smoothDispYaw[i];
    }
  }
  for (const e of latestSnap.entities) {
    const rig = getOrCreateEntityRig(e);
    rig.group.position.set(rig.displayPos.x, rig.displayPos.y, rig.displayPos.z);
    _v3.set(e.up.x, e.up.y, e.up.z);
    rig.group.quaternion.setFromUnitVectors(_worldUp, _v3);
    rig.bodyGroup.rotation.y = -rig.displayYaw;

    // 2-segment knee/elbow gait animation
    const speedAnim = e.isSprinting ? 11.2 : e.isMoving ? 7.0 : 1.7;
    rig.phase += dtS * speedAnim;
    const s = Math.sin(rig.phase);
    const stride = e.isMoving ? (e.isSprinting ? 0.62 : 0.44) : 0.03;
    rig.leftHip.rotation.x = s * stride;
    rig.rightHip.rotation.x = -s * stride;
    // Knees bend backward (positive X rotation in local -Z forward space) during swing
    rig.leftKnee.rotation.x = e.isMoving ? Math.max(0, -s) * (e.isSprinting ? 0.95 : 0.62) : 0.05;
    rig.rightKnee.rotation.x = e.isMoving ? Math.max(0, s) * (e.isSprinting ? 0.95 : 0.62) : 0.05;
    rig.leftShoulder.rotation.x = -s * stride * 0.8;
    rig.rightShoulder.rotation.x = s * stride * 0.8;
    // Elbows bend naturally forward (negative X rotation)
    rig.leftElbow.rotation.x = e.isMoving ? -0.35 - Math.max(0, -s) * 0.45 : -0.14;
    rig.rightElbow.rotation.x = e.isMoving ? -0.35 - Math.max(0, s) * 0.45 : -0.14;
    rig.bodyGroup.position.y = Math.abs(Math.sin(rig.phase * 0.5)) * (e.isMoving ? 0.045 : 0.01);
    rig.bodyGroup.rotation.z = e.bio.coreTempK < 308.0 ? Math.sin(timeS * 42) * 0.02 : 0;

    let lbl = entityLabels.get(e.id);
    if (!lbl) {
      lbl = document.createElement("div");
      lbl.className = "entity-tag";
      labelHost.appendChild(lbl);
      entityLabels.set(e.id, lbl);
    }
    if (e.id === myEntityId) {
      lbl.style.display = "none";
      continue;
    }
    _v4.set(rig.displayPos.x, rig.displayPos.y + (e.kind === "ai_child" ? 1.55 : 2.05), rig.displayPos.z);
    const dist = _v4.distanceTo(camera.position);
    _v4.project(camera);
    if (_v4.z < 1 && _v4.z > -1 && dist < 28) {
      const x = (_v4.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-_v4.y * 0.5 + 0.5) * window.innerHeight;
      const fade = dist <= 16 ? 1 : Math.max(0, 1 - (dist - 16) / 12);
      const roleTag = e.kind === "shadow_bot" ? " [BOT]" : e.kind === "botman" ? " [BOTMAN]" : e.kind === "ai_child" ? " [CHILD]" : "";
      lbl.style.display = "block";
      lbl.style.opacity = fade.toFixed(2);
      lbl.style.left = `${x}px`;
      lbl.style.top = `${y}px`;
      lbl.textContent = e.chatBubble ? `${e.name}${roleTag}: "${e.chatBubble.text}"` : `${e.name}${roleTag}`;
      lbl.style.borderColor = e.kind === "shadow_bot" ? "#d29922" : e.kind === "human" ? "#58a6ff" : "rgba(255,255,255,0.18)";
    } else {
      lbl.style.display = "none";
    }
  }

  for (const [id, rig] of entityRigs.entries()) {
    if (!seenEnts.has(id)) {
      scene.remove(rig.group);
      entityRigs.delete(id);
      entityLabels.get(id)?.remove();
      entityLabels.delete(id);
    }
  }

  renderer.render(scene, camera);
  debugObj.drawCalls = renderer.info.render.calls;
  debugObj.triangles = renderer.info.render.triangles;
  debugObj.fps = Math.round(fpsSmooth);
}

requestAnimationFrame(animate);

function handleResize(): void {
  const w = window.visualViewport?.width ?? window.innerWidth;
  const h = window.visualViewport?.height ?? window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}
window.addEventListener("resize", handleResize);
window.addEventListener("orientationchange", () => setTimeout(handleResize, 120));
window.visualViewport?.addEventListener("resize", handleResize);
