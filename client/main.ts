/**
 * TrueDay Phase 0 — Floating-Origin Three.js 3D Client.
 * Zero external textures/CDNs. Subtracts camera Vec3i64 in BigInt millimeter
 * space before casting to Float32 meters so there is zero jitter at surface
 * or orbital altitude.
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

const SESSION_KEY = "trueday_session_token_v1";
const savedToken = localStorage.getItem(SESSION_KEY) || crypto.randomUUID();
localStorage.setItem(SESSION_KEY, savedToken);

const host = document.getElementById("canvas-host")!;
const labelHost = document.getElementById("world-labels")!;
const crosshair = document.getElementById("crosshair")!;

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = false;
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1020);
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.25, 16000);

// Lights driven by S0 solar terminator
const sunLight = new THREE.DirectionalLight(0xfff4df, 2.1);
scene.add(sunLight);
const hemiLight = new THREE.HemisphereLight(0x9ec5ff, 0x384130, 0.75);
scene.add(hemiLight);

// Starfield dome (fades in smoothly as atmospheric density drops toward orbit)
const starCount = 1400;
const starPositions = new Float32Array(starCount * 3);
for (let i = 0; i < starCount; i++) {
  const th = Math.random() * Math.PI * 2;
  const ph = Math.acos(2 * Math.random() - 1);
  const r = 6500;
  starPositions[i * 3] = r * Math.sin(ph) * Math.cos(th);
  starPositions[i * 3 + 1] = r * Math.cos(ph);
  starPositions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
const starMat = new THREE.PointsMaterial({ color: 0xe6edf3, size: 14, transparent: true, opacity: 0.25, depthWrite: false });
const starField = new THREE.Points(starGeo, starMat);
scene.add(starField);

// Build curved planet sphere centered at planet origin (positioned via floating-origin delta each frame)
const planetCenterI64: Vec3i64 = { x: 0n, y: 0n, z: 0n };
const planetGroup = new THREE.Group();
scene.add(planetGroup);

function buildPlanetMesh(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(PLANET_RADIUS_M, 72, 48);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const color = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const dir = normalizeF({ x, y, z });
    const t = sampleTerrain(dir);
    const r = PLANET_RADIUS_M + t.elevationM;
    posAttr.setXYZ(i, dir.x * r, dir.y * r, dir.z * r);

    if (t.biome === "spring") color.setHex(0x2a88c2);
    else if (t.biome === "town") color.setHex(0x7c745b);
    else if (t.biome === "forest") color.setHex(0x2c5c32);
    else if (t.biome === "peaks") color.setHex(0x7a8086);
    else color.setHex(0x527a3e);

    // Subtle elevation shading
    const shade = 0.88 + Math.min(0.24, Math.max(-0.18, t.elevationM * 0.004));
    colors[i * 3] = color.r * shade;
    colors[i * 3 + 1] = color.g * shade;
    colors[i * 3 + 2] = color.b * shade;
  }

  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.04,
    flatShading: true
  });
  return new THREE.Mesh(geo, mat);
}

planetGroup.add(buildPlanetMesh());

// Add Town Charter boundary posts around Founders' Town
const postGeo = new THREE.CylinderGeometry(0.18, 0.22, 3.2, 6);
const postMat = new THREE.MeshStandardMaterial({ color: 0x3fb950, emissive: 0x1a5a24, roughness: 0.5 });
for (let i = 0; i < 24; i++) {
  const ang = (i / 24) * Math.PI * 2;
  const p = townLocalToSurfacePos(
    Math.cos(ang) * TOWN_CHARTER_RADIUS_M,
    Math.sin(ang) * TOWN_CHARTER_RADIUS_M,
    1.5
  );
  const m = new THREE.Mesh(postGeo, postMat);
  m.position.set(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  const n = new THREE.Vector3(m.position.x, m.position.y, m.position.z).normalize();
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  planetGroup.add(m);
}

// Add procedural forest ring pine trees
const trunkGeo = new THREE.CylinderGeometry(0.28, 0.38, 3.5, 5);
const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3d28, roughness: 0.95 });
const crownGeo = new THREE.ConeGeometry(2.6, 6.8, 6);
const crownMat = new THREE.MeshStandardMaterial({ color: 0x1f4d28, roughness: 0.9, flatShading: true });

for (let i = 0; i < 42; i++) {
  const ang = (i / 42) * Math.PI * 2 + Math.sin(i * 3.1) * 0.14;
  const dist = 42 + ((i * 19) % 72);
  const p = townLocalToSurfacePos(Math.cos(ang) * dist, Math.sin(ang) * dist, 0);
  const g = new THREE.Group();
  const posV = new THREE.Vector3(Number(p.x) / 1000, Number(p.y) / 1000, Number(p.z) / 1000);
  g.position.copy(posV);
  const upV = posV.clone().normalize();
  g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upV);
  const trunk = new THREE.Mesh(trunkGeo, trunkMat);
  trunk.position.y = 1.75;
  const crown = new THREE.Mesh(crownGeo, crownMat);
  crown.position.y = 5.4;
  g.add(trunk, crown);
  planetGroup.add(g);
}

// Spring water disc shimmer
const springPos = surfacePosOnDir(SPRING_CENTER_DIR, 0.35);
const springGeo = new THREE.CircleGeometry(14.5, 24);
const springMat = new THREE.MeshStandardMaterial({ color: 0x2a9df4, roughness: 0.25, metalness: 0.2, transparent: true, opacity: 0.85 });
const springMesh = new THREE.Mesh(springGeo, springMat);
springMesh.position.set(Number(springPos.x) / 1000, Number(springPos.y) / 1000, Number(springPos.z) / 1000);
const springUp = springMesh.position.clone().normalize();
springMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), springUp);
planetGroup.add(springMesh);

// Dynamic scene objects (keyed by ID, positioned relative to camera floating origin)
const entityMeshes = new Map<string, THREE.Group>();
const entityLabels = new Map<string, HTMLDivElement>();
const stationMeshes = new Map<string, { group: THREE.Group; light?: THREE.PointLight; flame?: THREE.Mesh }>();
const estateMeshes = new Map<string, THREE.Mesh>();

// Networking state
const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
const wsUrl = `${wsProto}//${location.host}/ws`;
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

function getOrCreateEntityMesh(ent: EntitySnapshot): THREE.Group {
  let g = entityMeshes.get(ent.id);
  if (!g) {
    g = new THREE.Group();
    const bodyColor =
      ent.kind === "human" ? 0x58a6ff : ent.kind === "shadow_bot" ? 0xd29922 : ent.kind === "botman" ? 0x3fb950 : 0xa371f7;
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.32, 1.0, 4, 8),
      new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.6 })
    );
    body.position.y = 0.85;
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xe6c3a5, roughness: 0.7 })
    );
    head.position.y = 1.68;
    g.add(body, head);
    scene.add(g);
    entityMeshes.set(ent.id, g);
  }
  return g;
}

function getOrCreateStationMesh(st: WorldStationSnapshot): { group: THREE.Group; light?: THREE.PointLight; flame?: THREE.Mesh } {
  let entry = stationMeshes.get(st.id);
  if (!entry) {
    const g = new THREE.Group();
    let light: THREE.PointLight | undefined;
    let flame: THREE.Mesh | undefined;

    if (st.kind === "hearth") {
      const stone = new THREE.Mesh(
        new THREE.TorusGeometry(0.75, 0.18, 6, 12),
        new THREE.MeshStandardMaterial({ color: 0x6e7681, roughness: 0.9 })
      );
      stone.rotation.x = Math.PI / 2;
      stone.position.y = 0.15;
      flame = new THREE.Mesh(
        new THREE.ConeGeometry(0.45, 1.1, 7),
        new THREE.MeshBasicMaterial({ color: 0xff8c2b })
      );
      flame.position.y = 0.55;
      light = new THREE.PointLight(0xff8a3d, 8, 18);
      light.position.y = 1.4;
      g.add(stone, flame, light);
    } else if (st.kind === "shelter") {
      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(3.6, 2.2, 4),
        new THREE.MeshStandardMaterial({ color: 0x7c5333, roughness: 0.92 })
      );
      roof.position.y = 2.6;
      roof.rotation.y = Math.PI / 4;
      const base = new THREE.Mesh(
        new THREE.BoxGeometry(3.8, 1.8, 3.8),
        new THREE.MeshStandardMaterial({ color: 0x5d3f28, roughness: 0.95 })
      );
      base.position.y = 0.9;
      g.add(base, roof);
    } else if (st.kind === "craft_bench") {
      const top = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 0.2, 1.0),
        new THREE.MeshStandardMaterial({ color: 0x9b6b43, roughness: 0.85 })
      );
      top.position.y = 0.9;
      const legs = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.8, 0.7),
        new THREE.MeshStandardMaterial({ color: 0x4d3420, roughness: 0.95 })
      );
      legs.position.y = 0.4;
      g.add(top, legs);
    } else {
      const target = new THREE.Mesh(
        new THREE.CylinderGeometry(0.9, 0.9, 0.16, 16),
        new THREE.MeshStandardMaterial({ color: 0xf85149, roughness: 0.6 })
      );
      target.rotation.x = Math.PI / 2;
      target.position.y = 1.6;
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.1, 0.1, 1.6, 6),
        new THREE.MeshStandardMaterial({ color: 0x5d3f28 })
      );
      post.position.y = 0.8;
      g.add(post, target);
    }

    scene.add(g);
    entry = { group: g, light, flame };
    stationMeshes.set(st.id, entry);
  }
  return entry;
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

// Render loop
let lastFrameMs = performance.now();
const tmpVec = new THREE.Vector3();

function animate(nowMs: number): void {
  requestAnimationFrame(animate);
  const dtS = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
  lastFrameMs = nowMs;

  if (!latestSnap) {
    renderer.render(scene, camera);
    return;
  }

  // Determine floating origin (camera reference in exact BigInt mm)
  const you = latestSnap.entities.find((e) => e.id === myEntityId);
  const lobbyCamPos = townLocalToSurfacePos(0, -34, 18);
  const originI64: Vec3i64 = you ? deserializeVec3i64(you.pos) : lobbyCamPos;
  hud.setOriginOffsetText(formatCoordMm(originI64));

  // Position entire curved planet sphere relative to floating origin
  const pDelta = deltaToFloat32Meters(planetCenterI64, originI64);
  planetGroup.position.set(pDelta.x, pDelta.y, pDelta.z);

  // S0 Solar Terminator & sky-to-space fade
  const sDir = latestSnap.s0.solarDir;
  sunLight.position.set(sDir.x * 1200, sDir.y * 1200, sDir.z * 1200);
  const altM = Math.max(0, lengthMetersI64(originI64) - PLANET_RADIUS_M);
  const atmo = computeAtmosphereDensity(altM);
  const sunDot = you ? Math.max(0, sDir.x * you.up.x + sDir.y * you.up.y + sDir.z * you.up.z) : 0.7;

  const skyR = Math.round(11 + 88 * sunDot * atmo);
  const skyG = Math.round(16 + 132 * sunDot * atmo);
  const skyB = Math.round(32 + 185 * sunDot * atmo);
  scene.background = new THREE.Color(`rgb(${skyR},${skyG},${skyB})`);
  starMat.opacity = Math.max(0.08, Math.min(1, 1 - sunDot * atmo * 1.15));

  // Position camera using tangent-plane frame & stress-induced tremor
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

    // Dynamic crosshair sway
    crosshair.style.transform = `translate(${tx * 900}px, ${ty * 900}px)`;

    // Audio ambience update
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
    // Cinematic lobby orbit over Founders' Town
    const ang = nowMs * 0.00018;
    const targetP = deltaToFloat32Meters(townLocalToSurfacePos(0, 0, 2), originI64);
    camera.position.set(Math.cos(ang) * 42, 16, Math.sin(ang) * 42);
    camera.up.set(0, 1, 0);
    camera.lookAt(targetP.x, targetP.y, targetP.z);
  }

  // Sync stations
  const seenStations = new Set<string>();
  for (const s of latestSnap.stations) {
    seenStations.add(s.id);
    const entry = getOrCreateStationMesh(s);
    const sp = deltaToFloat32Meters(deserializeVec3i64(s.pos), originI64);
    entry.group.position.set(sp.x, sp.y, sp.z);
    const n = new THREE.Vector3(sp.x - pDelta.x, sp.y - pDelta.y, sp.z - pDelta.z).normalize();
    entry.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);

    if (entry.flame && entry.light && s.hearth) {
      const lit = s.hearth.ignited;
      entry.flame.visible = lit;
      if (lit) {
        const flicker = 0.85 + Math.sin(nowMs * 0.015 + s.id.length) * 0.18;
        entry.flame.scale.set(flicker, 0.85 + Math.sin(nowMs * 0.021) * 0.25, flicker);
        entry.light.intensity = 7.5 * flicker;
      } else {
        entry.light.intensity = 0;
      }
    }
  }

  // Sync estates
  for (const est of latestSnap.estates) {
    let m = estateMeshes.get(est.id);
    if (!m) {
      m = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 0.65, 0.65),
        new THREE.MeshStandardMaterial({ color: 0xf2cc60, roughness: 0.45 })
      );
      scene.add(m);
      estateMeshes.set(est.id, m);
    }
    const ep = deltaToFloat32Meters(deserializeVec3i64(est.pos), originI64);
    m.position.set(ep.x, ep.y + 0.35, ep.z);
  }

  // Sync entities & world-space tags
  const seenEnts = new Set<string>();
  for (const e of latestSnap.entities) {
    seenEnts.add(e.id);
    const mesh = getOrCreateEntityMesh(e);
    mesh.visible = e.id !== myEntityId || Boolean(you?.orbitMode);
    const ep = deltaToFloat32Meters(deserializeVec3i64(e.pos), originI64);
    mesh.position.set(ep.x, ep.y, ep.z);
    const upV = new THREE.Vector3(e.up.x, e.up.y, e.up.z);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upV);

    // Floating world-space tag + proximity chat bubble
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
    tmpVec.set(ep.x, ep.y + 2.25, ep.z).addScaledVector(upV, 0.1);
    const dist = tmpVec.distanceTo(camera.position);
    tmpVec.project(camera);
    if (tmpVec.z < 1 && tmpVec.z > -1 && dist < 110) {
      const x = (tmpVec.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-tmpVec.y * 0.5 + 0.5) * window.innerHeight;
      const roleTag = e.kind === "shadow_bot" ? " [BOT]" : e.kind === "botman" ? " [BOTMAN]" : e.kind === "ai_child" ? " [CHILD]" : "";
      lbl.style.display = "block";
      lbl.style.left = `${x}px`;
      lbl.style.top = `${y}px`;
      lbl.textContent = e.chatBubble ? `${e.name}${roleTag}: "${e.chatBubble.text}"` : `${e.name}${roleTag}`;
      lbl.style.borderColor = e.kind === "shadow_bot" ? "#d29922" : e.kind === "human" ? "#58a6ff" : "rgba(255,255,255,0.16)";
    } else {
      lbl.style.display = "none";
    }
  }

  for (const [id, mesh] of entityMeshes.entries()) {
    if (!seenEnts.has(id)) {
      scene.remove(mesh);
      entityMeshes.delete(id);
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
