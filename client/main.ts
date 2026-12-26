/**
 * TrueDay Phase 0.5 — Zero-Asset Stylized-Realistic Floating-Origin 3D Client.
 * - ACESFilmicToneMapping + SRGBColorSpace + PCFSoftShadowMap (2048 desktop / 1024 mobile)
 * - Custom GLSL Rayleigh/Mie Sky Dome + dynamic FogExp2 + twinkling starfield
 * - Procedural 256x256 CanvasTextures (terrain micro-detail, wood, stone, glow, shadows)
 * - Multi-layer wind-swaying trees + InstancedMesh clutter + GLSL animated water
 * - Multi-layer flickering hearths with embers & smoke + articulated animated characters
 * - Smart WS resolution for localhost / LAN / *.workers.dev vs GitHub Pages
 */
import * as THREE from "three";
import { PLANET_RADIUS_M, PLAYER_EYE_HEIGHT_M, TOWN_CHARTER_RADIUS_M } from "../shared/config";
import {
  deltaToFloat32Meters,
  deserializeVec3i64,
  distanceMetersI64,
  formatCoordMm,
  lengthMetersI64,
  normalizeF,
  Vec3i64
} from "../shared/coords";
import { ClientMessage, EntitySnapshot, ServerMessage, WorldSnapshot, WorldStationSnapshot } from "../shared/protocol";
import { tangentFrame } from "../shared/quadcube";
import { computeAtmosphereDensity, computeStressTremor } from "../shared/scales";
import { sampleTerrain, SPRING_CENTER_DIR, surfacePosOnDir, townLocalToSurfacePos } from "../shared/terrain";
import { TrueDayAudio } from "./audio";
import { TrueDayHud } from "./hud";
import { InputController } from "./input";
import { createProceduralTextures } from "./proceduralTextures";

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

const renderer = new THREE.WebGLRenderer({ antialias: !isMobile, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
hostEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const fog = new THREE.FogExp2(0x6e8fb2, 0.0022);
scene.fog = fog;
const camera = new THREE.PerspectiveCamera(isMobile ? 74 : 68, window.innerWidth / window.innerHeight, 0.25, 16000);

// --- 3-Layer Radial Lighting Rig ---
const sunLight = new THREE.DirectionalLight(0xfff1d6, 2.35);
sunLight.castShadow = true;
const shadowRes = isMobile ? 1024 : 2048;
sunLight.shadow.mapSize.set(shadowRes, shadowRes);
sunLight.shadow.camera.near = 1;
sunLight.shadow.camera.far = 240;
const sBound = isMobile ? 48 : 72;
sunLight.shadow.camera.left = -sBound;
sunLight.shadow.camera.right = sBound;
sunLight.shadow.camera.top = sBound;
sunLight.shadow.camera.bottom = -sBound;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);
scene.add(sunLight.target);

const hemiLight = new THREE.HemisphereLight(0x9ac6ff, 0x4b4235, 0.72);
scene.add(hemiLight);

const rimLight = new THREE.DirectionalLight(0x88b4ff, 0.42);
scene.add(rimLight);

// --- Custom GLSL Atmospheric Sky Dome ---
const skyUniforms = {
  uSunDir: { value: new THREE.Vector3(0.4, 0.85, 0.3).normalize() },
  uUpDir: { value: new THREE.Vector3(0, 1, 0) },
  uAtmosphere: { value: 1.0 }
};

const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(7200, 32, 24),
  new THREE.ShaderMaterial({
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

        // Rayleigh gradient from zenith to horizon
        vec3 zenithDay = vec3(0.11, 0.31, 0.64);
        vec3 horizonDay = vec3(0.58, 0.74, 0.88);
        vec3 zenithNight = vec3(0.015, 0.025, 0.06);
        vec3 horizonNight = vec3(0.04, 0.065, 0.13);

        vec3 zenithCol = mix(zenithNight, zenithDay, dayFactor);
        vec3 horizonCol = mix(horizonNight, horizonDay, dayFactor);
        horizonCol = mix(horizonCol, vec3(0.95, 0.48, 0.22), twilight * 0.72);

        float t = clamp(elev, 0.0, 1.0);
        vec3 sky = mix(horizonCol, zenithCol, pow(t, 0.55));

        // Mie halo + solar disc
        float sunCos = max(0.0, dot(dir, uSunDir));
        float mie = pow(sunCos, 10.0) * 0.42 + pow(sunCos, 120.0) * 0.75;
        vec3 sunTint = mix(vec3(1.0, 0.55, 0.25), vec3(1.0, 0.96, 0.86), clamp(sunElev * 2.5, 0.0, 1.0));
        sky += sunTint * mie * smoothstep(-0.12, 0.05, sunElev);
        float disc = smoothstep(0.9985, 0.9994, sunCos);
        sky += sunTint * disc * 3.0 * smoothstep(-0.1, 0.02, sunElev);

        // Fade to crisp space black in orbit
        vec3 spaceCol = vec3(0.01, 0.015, 0.032);
        vec3 finalCol = mix(spaceCol, sky, uAtmosphere * smoothstep(-0.22, 0.08, elev + 0.14));
        gl_FragColor = vec4(finalCol, 1.0);
      }
    `
  })
);
scene.add(skyDome);

// --- Multi-Size Twinkling Starfield ---
const starCount = 1600;
const starPositions = new Float32Array(starCount * 3);
const starColors = new Float32Array(starCount * 3);
const starCol = new THREE.Color();
for (let i = 0; i < starCount; i++) {
  const th = Math.random() * Math.PI * 2;
  const ph = Math.acos(2 * Math.random() - 1);
  const r = 6400;
  starPositions[i * 3] = r * Math.sin(ph) * Math.cos(th);
  starPositions[i * 3 + 1] = r * Math.cos(ph);
  starPositions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  const tint = Math.random();
  if (tint < 0.2) starCol.setHex(0xbcd7ff);
  else if (tint < 0.4) starCol.setHex(0xffe7c2);
  else starCol.setHex(0xf0f6fc);
  const b = 0.65 + Math.random() * 0.35;
  starColors[i * 3] = starCol.r * b;
  starColors[i * 3 + 1] = starCol.g * b;
  starColors[i * 3 + 2] = starCol.b * b;
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
starGeo.setAttribute("color", new THREE.BufferAttribute(starColors, 3));
const starMat = new THREE.PointsMaterial({
  size: isMobile ? 16 : 14,
  vertexColors: true,
  transparent: true,
  opacity: 0.25,
  depthWrite: false,
  fog: false
});
const starField = new THREE.Points(starGeo, starMat);
scene.add(starField);

// --- Planet Group (Floating-Origin Relative) ---
const planetCenterI64: Vec3i64 = { x: 0n, y: 0n, z: 0n };
const planetGroup = new THREE.Group();
scene.add(planetGroup);

function buildPlanetMesh(): THREE.Mesh {
  const segW = isMobile ? 76 : 96;
  const segH = isMobile ? 52 : 64;
  const geo = new THREE.SphereGeometry(PLANET_RADIUS_M, segW, segH);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const color = new THREE.Color();
  const cLoam = new THREE.Color(0x7a6850);
  const cGrass = new THREE.Color(0x4d7738);
  const cMoss = new THREE.Color(0x28542d);
  const cRock = new THREE.Color(0x6e7378);
  const cSnow = new THREE.Color(0xd8e0e8);
  const cShore = new THREE.Color(0x4e4838);
  const cSpring = new THREE.Color(0x236a99);

  for (let i = 0; i < posAttr.count; i++) {
    const dir = normalizeF({ x: posAttr.getX(i), y: posAttr.getY(i), z: posAttr.getZ(i) });
    const t = sampleTerrain(dir);
    const r = PLANET_RADIUS_M + t.elevationM;
    posAttr.setXYZ(i, dir.x * r, dir.y * r, dir.z * r);

    if (t.biome === "spring") {
      color.copy(cSpring).lerp(cShore, Math.min(1, Math.max(0, (t.elevationM + 2.4) / 2.2)));
    } else if (t.biome === "town") {
      color.copy(cLoam).lerp(cGrass, 0.28 + Math.min(0.25, t.moisture * 0.2));
    } else if (t.biome === "forest") {
      color.copy(cMoss).lerp(cGrass, 0.22);
    } else if (t.biome === "peaks") {
      color.copy(cRock);
    } else {
      color.copy(cGrass);
    }

    // Slope-based cliff rock blending
    const cliffBlend = Math.max(0, Math.min(1, (t.slope - 0.35) / 0.45));
    color.lerp(cRock, cliffBlend * 0.85);

    // Altitude snow cap blending
    if (t.elevationM > 46) {
      const snowBlend = Math.max(0, Math.min(1, (t.elevationM - 46) / 28));
      color.lerp(cSnow, snowBlend * 0.9);
    }

    // Subtle valley ambient occlusion & micro tint variation
    const ao = 0.84 + Math.min(0.22, Math.max(-0.18, t.elevationM * 0.0045));
    colors[i * 3] = Math.min(1, color.r * ao);
    colors[i * 3 + 1] = Math.min(1, color.g * ao);
    colors[i * 3 + 2] = Math.min(1, color.b * ao);
  }

  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: textures.terrainBump,
    bumpScale: 0.35,
    roughnessMap: textures.terrainRoughness,
    roughness: 0.92,
    metalness: 0.03
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

planetGroup.add(buildPlanetMesh());

// Shared procedural wood & stone materials
const woodMat = new THREE.MeshStandardMaterial({
  map: textures.woodAlbedo,
  bumpMap: textures.woodBump,
  bumpScale: 0.14,
  roughness: 0.88,
  metalness: 0.02
});
const stoneMat = new THREE.MeshStandardMaterial({
  map: textures.stoneAlbedo,
  bumpMap: textures.stoneBump,
  bumpScale: 0.18,
  roughness: 0.92,
  metalness: 0.04
});

// Subtle Founders' Plaza cobblestone pad
const plazaPos = townLocalToSurfacePos(0, 0, 0.04);
const plazaMesh = new THREE.Mesh(new THREE.CircleGeometry(11.5, 28), stoneMat);
plazaMesh.position.set(Number(plazaPos.x) / 1000, Number(plazaPos.y) / 1000, Number(plazaPos.z) / 1000);
plazaMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), plazaMesh.position.clone().normalize());
plazaMesh.receiveShadow = true;
planetGroup.add(plazaMesh);

// Town Charter boundary posts (wood + glowing green lantern cap)
const postGeo = new THREE.CylinderGeometry(0.16, 0.22, 3.0, 6);
const capGeo = new THREE.SphereGeometry(0.24, 8, 6);
const capMat = new THREE.MeshStandardMaterial({ color: 0x3fb950, emissive: 0x2ea043, emissiveIntensity: 0.9, roughness: 0.35 });
for (let i = 0; i < 24; i++) {
  const ang = (i / 24) * Math.PI * 2;
  const p = townLocalToSurfacePos(Math.cos(ang) * TOWN_CHARTER_RADIUS_M, Math.sin(ang) * TOWN_CHARTER_RADIUS_M, 0);
  const g = new THREE.Group();
  const pv = new THREE.Vector3(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  g.position.copy(pv);
  g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pv.clone().normalize());
  const post = new THREE.Mesh(postGeo, woodMat);
  post.position.y = 1.5;
  post.castShadow = true;
  const cap = new THREE.Mesh(capGeo, capMat);
  cap.position.y = 3.15;
  g.add(post, cap);
  planetGroup.add(g);
}

// --- Multi-Layer Perturbed Pine Trees with Vertex Wind Sway ---
const windUniforms = { uTime: { value: 0 } };
const trunkGeo = new THREE.CylinderGeometry(0.22, 0.42, 4.2, 6);
const trunkMat = new THREE.MeshStandardMaterial({
  map: textures.woodAlbedo,
  color: 0x7b5e46,
  roughness: 0.95
});

function makeCanopyMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.02,
    flatShading: true
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniforms.uTime;
    shader.vertexShader = `uniform float uTime;\n` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       float hFactor = max(0.0, transformed.y * 0.22);
       float sway = sin(uTime * 1.4 + position.x * 0.7 + position.z * 0.7) * 0.16 * hFactor;
       transformed.x += sway;
       transformed.z += cos(uTime * 1.1 + position.y * 0.6) * 0.1 * hFactor;`
    );
  };
  return mat;
}

function makePineTier(radius: number, height: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(radius, height, 8, 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const cTop = new THREE.Color(0x3a7038);
  const cBot = new THREE.Color(0x16331c);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (y < height * 0.42) {
      const jitter = 0.88 + Math.sin(x * 3.1 + z * 2.7 + seed) * 0.18;
      pos.setX(i, x * jitter);
      pos.setZ(i, z * jitter);
    }
    const t = Math.max(0, Math.min(1, (y + height * 0.5) / height));
    tmp.copy(cBot).lerp(cTop, t);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

const canopyMat = makeCanopyMaterial();
const tier1 = makePineTier(3.2, 4.4, 1);
const tier2 = makePineTier(2.4, 3.8, 2);
const tier3 = makePineTier(1.5, 3.1, 3);

const treeCount = isMobile ? 38 : 54;
for (let i = 0; i < treeCount; i++) {
  const ang = (i / treeCount) * Math.PI * 2 + Math.sin(i * 3.1) * 0.16;
  const dist = 38 + ((i * 23) % 82);
  const p = townLocalToSurfacePos(Math.cos(ang) * dist, Math.sin(ang) * dist, 0);
  const g = new THREE.Group();
  const pv = new THREE.Vector3(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  g.position.copy(pv);
  g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pv.clone().normalize());
  const sc = 0.82 + ((i * 17) % 10) * 0.048;
  g.scale.setScalar(sc);

  const trunk = new THREE.Mesh(trunkGeo, trunkMat);
  trunk.position.y = 2.0;
  trunk.castShadow = true;
  const c1 = new THREE.Mesh(tier1, canopyMat);
  c1.position.y = 4.4;
  c1.castShadow = true;
  const c2 = new THREE.Mesh(tier2, canopyMat);
  c2.position.y = 6.3;
  const c3 = new THREE.Mesh(tier3, canopyMat);
  c3.position.y = 7.9;
  g.add(trunk, c1, c2, c3);
  planetGroup.add(g);
}

// --- InstancedMesh Ground Clutter (Grass Tufts, Shrubs, Pebbles) ---
const dummy = new THREE.Object3D();
const qUp = new THREE.Quaternion();
const worldUp = new THREE.Vector3(0, 1, 0);

function scatterInstanced(geo: THREE.BufferGeometry, mat: THREE.Material, count: number, minR: number, maxR: number, scaleMin: number, scaleMax: number, yOffset: number, seed: number): void {
  const inst = new THREE.InstancedMesh(geo, mat, count);
  inst.receiveShadow = true;
  for (let i = 0; i < count; i++) {
    const h1 = Math.sin(i * 12.9898 + seed) * 43758.5453;
    const h2 = Math.sin(i * 78.233 + seed * 1.7) * 24634.6345;
    const f1 = h1 - Math.floor(h1);
    const f2 = h2 - Math.floor(h2);
    const ang = f1 * Math.PI * 2;
    const dist = minR + Math.sqrt(f2) * (maxR - minR);
    const p = townLocalToSurfacePos(Math.cos(ang) * dist, Math.sin(ang) * dist, 0);
    const pv = new THREE.Vector3(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
    const upV = pv.clone().normalize();
    qUp.setFromUnitVectors(worldUp, upV);
    dummy.position.copy(pv).addScaledVector(upV, yOffset);
    dummy.quaternion.copy(qUp);
    dummy.rotateY(f1 * Math.PI * 2);
    const s = scaleMin + f2 * (scaleMax - scaleMin);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
  }
  inst.instanceMatrix.needsUpdate = true;
  planetGroup.add(inst);
}

const grassGeo = new THREE.ConeGeometry(0.16, 0.55, 4);
const grassMat = new THREE.MeshStandardMaterial({ color: 0x4b7d35, roughness: 0.9, flatShading: true });
scatterInstanced(grassGeo, grassMat, isMobile ? 160 : 320, 11, 88, 0.7, 1.45, 0.22, 11);

const pebbleGeo = new THREE.DodecahedronGeometry(0.28, 0);
const pebbleMat = new THREE.MeshStandardMaterial({ color: 0x767c82, roughness: 0.95, flatShading: true });
scatterInstanced(pebbleGeo, pebbleMat, isMobile ? 60 : 120, 9, 95, 0.55, 1.65, 0.08, 29);

const shrubGeo = new THREE.DodecahedronGeometry(0.75, 1);
const shrubMat = new THREE.MeshStandardMaterial({ color: 0x2d5e2e, roughness: 0.92, flatShading: true });
scatterInstanced(shrubGeo, shrubMat, isMobile ? 28 : 52, 22, 85, 0.65, 1.35, 0.36, 43);

// --- Animated GLSL Water Shader (Freshwater Spring) ---
const waterUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.4, 0.85, 0.3).normalize() },
  uSkyColor: { value: new THREE.Color(0x6da8e8) }
};
const springPos = surfacePosOnDir(SPRING_CENTER_DIR, 0.35);
const springMesh = new THREE.Mesh(
  new THREE.CircleGeometry(14.8, 36),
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
        float w = sin(p.x * 0.9 + uTime * 2.1) * 0.05 + cos(p.y * 1.1 - uTime * 1.7) * 0.04;
        p.z += w;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vViewPos = -mv.xyz;
        vNormalW = normalize(mat3(modelMatrix) * vec3(-cos(p.x * 0.9 + uTime * 2.1) * 0.08, sin(p.y * 1.1 - uTime * 1.7) * 0.08, 1.0));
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
        vec3 base = mix(deep, shallow, smoothstep(0.55, 0.98, dist));

        float ripple = sin((vUv.x + vUv.y) * 28.0 + uTime * 2.4) * 0.04 + cos((vUv.x - vUv.y) * 22.0 - uTime * 1.9) * 0.03;
        vec3 N = normalize(vNormalW + vec3(ripple, ripple, 0.0));
        vec3 V = normalize(vViewPos);
        float fresnel = pow(1.0 - max(0.0, dot(N, V)), 3.0);
        vec3 refl = mix(base, uSkyColor, clamp(fresnel * 0.75, 0.08, 0.68));

        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(0.0, dot(N, H)), 64.0) * 0.9;
        float alpha = smoothstep(1.0, 0.86, dist) * 0.88;
        gl_FragColor = vec4(refl + vec3(1.0, 0.95, 0.82) * spec, alpha);
      }
    `
  })
);
springMesh.position.set(Number(springPos.x) / 1000, Number(springPos.y) / 1000, Number(springPos.z) / 1000);
springMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), springMesh.position.clone().normalize());
planetGroup.add(springMesh);

// --- Articulated Stylized Characters ---
interface EntityRig {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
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

function roleColor(ent: EntitySnapshot): number {
  if (ent.kind === "human") return 0x4b96ef;
  if (ent.kind === "shadow_bot") return 0xd29922;
  if (ent.kind === "ai_child") return 0xa371f7;
  // Subtle distinct tunic palette per Botman family
  const palette = [0x3fb950, 0x3b8f6e, 0x5c8a47, 0x458588, 0x7c9a52, 0x2e8b57];
  let sum = 0;
  for (let i = 0; i < ent.familyName.length; i++) sum += ent.familyName.charCodeAt(i);
  return palette[sum % palette.length];
}

function getOrCreateEntityRig(ent: EntitySnapshot): EntityRig {
  let rig = entityRigs.get(ent.id);
  if (!rig) {
    const group = new THREE.Group();
    const bodyGroup = new THREE.Group();
    const scale = ent.kind === "ai_child" ? 0.72 : 1.0;

    // Ground contact shadow
    const shadowDisc = new THREE.Mesh(
      new THREE.PlaneGeometry(1.15 * scale, 1.15 * scale),
      new THREE.MeshBasicMaterial({ map: textures.contactShadow, transparent: true, depthWrite: false })
    );
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.03;
    group.add(shadowDisc);

    const tunicMat = new THREE.MeshStandardMaterial({ color: roleColor(ent), roughness: 0.78 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xe6c3a5, roughness: 0.68 });
    const pantMat = new THREE.MeshStandardMaterial({ color: 0x3a3e47, roughness: 0.88 });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.56, 0.26), tunicMat);
    torso.position.y = 1.06;
    torso.castShadow = true;

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 12, 10), skinMat);
    head.position.y = 1.56;
    head.castShadow = true;

    const armGeo = new THREE.BoxGeometry(0.14, 0.48, 0.14);
    const leftArm = new THREE.Mesh(armGeo, tunicMat);
    leftArm.position.set(-0.31, 1.04, 0);
    leftArm.castShadow = true;
    const rightArm = new THREE.Mesh(armGeo, tunicMat);
    rightArm.position.set(0.31, 1.04, 0);
    rightArm.castShadow = true;

    const legGeo = new THREE.BoxGeometry(0.17, 0.62, 0.17);
    const leftLeg = new THREE.Mesh(legGeo, pantMat);
    leftLeg.position.set(-0.13, 0.42, 0);
    leftLeg.castShadow = true;
    const rightLeg = new THREE.Mesh(legGeo, pantMat);
    rightLeg.position.set(0.13, 0.42, 0);
    rightLeg.castShadow = true;

    bodyGroup.add(torso, head, leftArm, rightArm, leftLeg, rightLeg);
    bodyGroup.scale.setScalar(scale);
    group.add(bodyGroup);
    scene.add(group);

    rig = { group, bodyGroup, leftArm, rightArm, leftLeg, rightLeg, phase: Math.random() * Math.PI * 2 };
    entityRigs.set(ent.id, rig);
  }
  return rig;
}

function getOrCreateStationMesh(st: WorldStationSnapshot): StationVisual {
  let entry = stationMeshes.get(st.id);
  if (!entry) {
    const g = new THREE.Group();
    if (st.kind === "hearth") {
      // Stone hearth ring
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.2, 7, 14), stoneMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.16;
      ring.receiveShadow = true;
      ring.castShadow = true;
      g.add(ring);

      // Crossed firewood logs
      const logGeo = new THREE.CylinderGeometry(0.08, 0.09, 1.05, 6);
      for (let i = 0; i < 3; i++) {
        const log = new THREE.Mesh(logGeo, woodMat);
        log.position.y = 0.2;
        log.rotation.z = Math.PI / 2.2;
        log.rotation.y = (i / 3) * Math.PI;
        g.add(log);
      }

      // Multi-layer additive flickering flame planes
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

      // Rising ember particles
      const eCount = isMobile ? 14 : 24;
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
        new THREE.PointsMaterial({
          map: textures.softGlow,
          color: 0xffa64d,
          size: 0.24,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      g.add(embers);

      // Soft drifting smoke puffs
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
      const base = new THREE.Mesh(new THREE.BoxGeometry(4.0, 2.0, 4.0), woodMat);
      base.position.y = 1.0;
      base.castShadow = true;
      base.receiveShadow = true;
      const roof = new THREE.Mesh(new THREE.ConeGeometry(3.8, 2.3, 4), stoneMat);
      roof.position.y = 3.05;
      roof.rotation.y = Math.PI / 4;
      roof.castShadow = true;
      g.add(base, roof);
      scene.add(g);
      entry = { group: g };
    } else if (st.kind === "craft_bench") {
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.22, 1.05), woodMat);
      top.position.y = 0.92;
      top.castShadow = true;
      const legs = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.84, 0.72), woodMat);
      legs.position.y = 0.42;
      legs.castShadow = true;
      g.add(top, legs);
      scene.add(g);
      entry = { group: g };
    } else {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 1.7, 6), woodMat);
      post.position.y = 0.85;
      post.castShadow = true;
      const target = new THREE.Mesh(
        new THREE.CylinderGeometry(0.9, 0.9, 0.18, 18),
        new THREE.MeshStandardMaterial({ color: 0xf85149, roughness: 0.55 })
      );
      target.rotation.x = Math.PI / 2;
      target.position.y = 1.65;
      const bull = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.32, 0.2, 14),
        new THREE.MeshStandardMaterial({ color: 0xf0f6fc, roughness: 0.5 })
      );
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
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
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
    if (you.interactingStationId) {
      send({ type: "INTERACT_S3", stationId: null });
    } else if (nearestStation && nearestDistM <= 3.0) {
      send({ type: "INTERACT_S3", stationId: nearestStation.id });
    } else {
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
  ws.addEventListener("open", () => {
    send({ type: "HELLO", sessionToken: savedToken });
  });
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
      if (msg.snapshot.youId) {
        myEntityId = msg.snapshot.youId;
      }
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
  ws.addEventListener("close", () => {
    setTimeout(connectWs, 1800);
  });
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

// Send input at 20 Hz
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

// --- Render Loop ---
let lastFrameMs = performance.now();
const tmpVec = new THREE.Vector3();
const cHorizonDay = new THREE.Color(0x94b8db);
const cHorizonSunset = new THREE.Color(0xe68445);
const cHorizonNight = new THREE.Color(0x0b1224);
const cSunDay = new THREE.Color(0xfff4df);
const cSunLow = new THREE.Color(0xff9b4d);
const cMoon = new THREE.Color(0x8faeff);

function animate(nowMs: number): void {
  requestAnimationFrame(animate);
  const dtS = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
  lastFrameMs = nowMs;
  const timeS = nowMs * 0.001;

  windUniforms.uTime.value = timeS;
  waterUniforms.uTime.value = timeS;

  if (!latestSnap) {
    renderer.render(scene, camera);
    return;
  }

  const you = latestSnap.entities.find((e) => e.id === myEntityId);
  const lobbyCamPos = townLocalToSurfacePos(0, -34, 18);
  const originI64: Vec3i64 = you ? deserializeVec3i64(you.pos) : lobbyCamPos;
  hud.setOriginOffsetText(formatCoordMm(originI64));

  const pDelta = deltaToFloat32Meters(planetCenterI64, originI64);
  planetGroup.position.set(pDelta.x, pDelta.y, pDelta.z);

  // S0 Solar Terminator, dynamic sky dome, fog & 3-layer lighting shift
  const sDir = latestSnap.s0.solarDir;
  const sunVec = new THREE.Vector3(sDir.x, sDir.y, sDir.z).normalize();
  const upVec = you ? new THREE.Vector3(you.up.x, you.up.y, you.up.z).normalize() : new THREE.Vector3(0, 1, 0);
  const altM = Math.max(0, lengthMetersI64(originI64) - PLANET_RADIUS_M);
  const atmo = computeAtmosphereDensity(altM);
  const sunElev = sunVec.dot(upVec);
  const dayFactor = Math.max(0, Math.min(1, (sunElev + 0.14) / 0.42));
  const twilight = Math.exp(-Math.pow((sunElev - 0.04) * 5.2, 2));

  skyUniforms.uSunDir.value.copy(sunVec);
  skyUniforms.uUpDir.value.copy(upVec);
  skyUniforms.uAtmosphere.value = atmo;
  skyDome.position.copy(camera.position);
  starField.position.copy(camera.position);
  starMat.opacity = Math.max(0.08, Math.min(1, 1 - dayFactor * atmo * 1.15));

  // Sun / moon directional light & rim fill
  sunLight.position.copy(sunVec).multiplyScalar(95);
  sunLight.target.position.set(0, 0, 0);
  if (sunElev > -0.05) {
    sunLight.color.copy(cSunLow).lerp(cSunDay, Math.max(0, Math.min(1, sunElev * 3)));
    sunLight.intensity = 1.2 + dayFactor * 1.3;
  } else {
    sunLight.color.copy(cMoon);
    sunLight.intensity = 0.55;
  }
  rimLight.position.copy(sunVec).multiplyScalar(-50);

  // Horizon-matched FogExp2 fading smoothly to 0 in orbit
  fog.color.copy(cHorizonNight).lerp(cHorizonDay, dayFactor).lerp(cHorizonSunset, twilight * 0.65);
  fog.density = 0.0024 * atmo * atmo;
  waterUniforms.uSunDir.value.copy(sunVec);
  waterUniforms.uSkyColor.value.copy(fog.color);

  // Camera
  if (you) {
    const frame = tangentFrame(you.up);
    const upV = new THREE.Vector3(frame.up.x, frame.up.y, frame.up.z);
    const fwdV = new THREE.Vector3(frame.forward.x, frame.forward.y, frame.forward.z);
    const tremor = computeStressTremor(you.psych.stress, you.psych.sleepDebt);
    const tx = Math.sin(nowMs * 0.025) * tremor;
    const ty = Math.cos(nowMs * 0.031) * tremor;

    if (you.orbitMode) {
      camera.position.copy(upV).multiplyScalar(32).addScaledVector(fwdV, -22);
      camera.up.copy(upV);
      camera.lookAt(planetGroup.position);
    } else {
      camera.position.copy(upV).multiplyScalar(PLAYER_EYE_HEIGHT_M);
      camera.up.copy(upV);
      const lookDir = fwdV.clone().applyAxisAngle(upV, -input.yaw);
      const rightAxis = new THREE.Vector3().crossVectors(lookDir, upV).normalize();
      lookDir.applyAxisAngle(rightAxis, input.pitch + ty);
      lookDir.applyAxisAngle(upV, tx);
      camera.lookAt(camera.position.clone().add(lookDir));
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
    const ang = nowMs * 0.00016;
    const targetP = deltaToFloat32Meters(townLocalToSurfacePos(0, 0, 2.2), originI64);
    camera.position.set(Math.cos(ang) * 44, 15, Math.sin(ang) * 44);
    camera.up.set(0, 1, 0);
    camera.lookAt(targetP.x, targetP.y, targetP.z);
  }

  // Sync stations (flickering additive flames, embers, smoke)
  for (const s of latestSnap.stations) {
    const entry = getOrCreateStationMesh(s);
    const sp = deltaToFloat32Meters(deserializeVec3i64(s.pos), originI64);
    entry.group.position.set(sp.x, sp.y, sp.z);
    const n = new THREE.Vector3(sp.x - pDelta.x, sp.y - pDelta.y, sp.z - pDelta.z).normalize();
    entry.group.quaternion.setFromUnitVectors(worldUp, n);

    if (entry.flames && entry.light && s.hearth) {
      const lit = s.hearth.ignited;
      const flicker = 0.88 + Math.sin(nowMs * 0.017 + s.id.length) * 0.16;
      entry.flames.forEach((f, idx) => {
        f.visible = lit;
        if (lit) {
          f.scale.set(flicker, 0.85 + Math.sin(nowMs * 0.023 + idx) * 0.24, flicker);
        }
      });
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
        entry.smoke.forEach((sm, idx) => {
          sm.visible = lit;
          if (lit) {
            const p = ((timeS * 0.35 + idx * 0.33) % 1);
            sm.position.y = 1.5 + p * 3.0;
            sm.position.x = Math.sin(timeS * 0.9 + idx) * 0.35 * p;
            sm.scale.setScalar(0.8 + p * 1.1);
            (sm.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.22;
          }
        });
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
    m.position.set(ep.x, ep.y + 0.35, ep.z);
  }

  // Sync articulated entities & distance-faded tags (fade 16 m -> 28 m)
  const seenEnts = new Set<string>();
  for (const e of latestSnap.entities) {
    seenEnts.add(e.id);
    const rig = getOrCreateEntityRig(e);
    rig.group.visible = e.id !== myEntityId || Boolean(you?.orbitMode);
    const ep = deltaToFloat32Meters(deserializeVec3i64(e.pos), originI64);
    rig.group.position.set(ep.x, ep.y, ep.z);
    const upV = new THREE.Vector3(e.up.x, e.up.y, e.up.z);
    rig.group.quaternion.setFromUnitVectors(worldUp, upV);

    // Procedural walk / sprint / idle breathing / shivering animation
    const speedAnim = e.isSprinting ? 11.5 : e.isMoving ? 7.2 : 1.6;
    rig.phase += dtS * speedAnim;
    const swing = e.isMoving ? Math.sin(rig.phase) * (e.isSprinting ? 0.72 : 0.48) : 0;
    rig.leftLeg.rotation.x = swing;
    rig.rightLeg.rotation.x = -swing;
    rig.leftArm.rotation.x = -swing * 0.85;
    rig.rightArm.rotation.x = swing * 0.85;
    const coldShiver = e.bio.coreTempK < 308.0 ? Math.sin(timeS * 42) * 0.025 : 0;
    rig.bodyGroup.position.y = Math.abs(Math.sin(rig.phase * 0.5)) * (e.isMoving ? 0.06 : 0.015);
    rig.bodyGroup.rotation.z = coldShiver;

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
    tmpVec.set(ep.x, ep.y + (e.kind === "ai_child" ? 1.6 : 2.15), ep.z);
    const dist = tmpVec.distanceTo(camera.position);
    tmpVec.project(camera);
    if (tmpVec.z < 1 && tmpVec.z > -1 && dist < 28) {
      const x = (tmpVec.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-tmpVec.y * 0.5 + 0.5) * window.innerHeight;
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
}

requestAnimationFrame(animate);

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
