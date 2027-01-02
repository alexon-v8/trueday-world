# TrueDay — Multi-Scale Single-Shard Persistent 3D Planet Spine

**TrueDay** is a real-time, single-shard persistent 3D realistic life-simulator foundation where **one continuously running authoritative planet and orbital space** exists for all players (no solo worlds, no pause button). Instead of simulating every molecule globally, TrueDay uses a **4-Tier Scale-Leveling Simulation Engine** (`S0` Planetary → `S1` Regional Ecology & Jurisdiction → `S2` Human Physics/Biology/Psychology/Law → `S3` Micro Workbench Chemistry/Precision) with strict mass/energy conservation across scale transitions. On first boot, **12 autonomous Botmen** inhabit the planet; when a human disconnects, their avatar remains live as a **Shadow Bot** driven by their real habits and psychology.

## Live Links
- **Live App (Cloudflare Workers):** https://trueday.trueday-world.workers.dev
- **Live Mirror (GitHub Pages):** https://alexon-v8.github.io/trueday-world/
- **Health Endpoint:** https://trueday.trueday-world.workers.dev/health

---

## Core Systems Overview

| Tier / System | Cadence | What It Simulates |
| :--- | :--- | :--- |
| **S0 — Planetary & Orbital** | `1 Hz` global | `BigInt` millimeter coordinates (`Vec3i64`) with floating-origin `Float32` camera subtraction, rotating solar terminator, ambient temperature curve, radial gravity falloff, and atmospheric density fade into orbital space. |
| **S1 — Regional Ecology & Jurisdiction** | `0.2 Hz` active / closed-form `COLD` | Per-`QuadCube` cell `soilFertility`, `treeBiomass`, `forageDensity`, `wildlifePop`, spatial diffusion across neighbors, and analytical closed-form `COLD` catch-up on re-entry. |
| **S2 — Human Meso Scale** | `20 Hz` active | Tangent-plane movement aligned to radial normal (zero pole gimbal lock), kinetic fall damage, coupled `BiologyState` (`caloriesKcal`, `hydrationPct`, `coreTempK`, `bloodIntegrity`, `fatigue`), and `PsychologyState` (`stress`, `socialNeed`, `sleepDebt`, `morale`). |
| **S3 — Micro Workbench Chemistry** | `20 Hz` on-demand (`<= 1.5 m`) | Live thermal hearth chemistry: wood moisture evaporation, `573 K` ignition threshold, exact fuel mass → ash conservation, inverse-square radiant heat, food cooking curve (`raw → cooked → charred`), craft bench, and precision range telemetry. |
| **Legal & Witness System** | Event-driven | `FOUNDERS_CHARTER` (3 statutes) vs `UNCLAIMED_FOREST` (lawless). Crimes only file a **Town Legal Ledger** report when observed within `28 m` by a live witness (human, Botman, or Shadow Bot) and enforce bounded fines, detention, or banishment. |
| **Botmen, Shadow Bots & Lineage** | Continuous | 12 seeded Botmen on boot (scales dynamically with humans), unified Utility AI + psychology + hardwired autonomic survival reflexes, **Wake-Up Reel** on reconnect, **Forensic Autopsy** on permanent death with persistent estates, and `AI_CHILD → READY_YOUNG_ADULT` generational lineage claiming. |

---

## Controls

### Desktop (Keyboard & Mouse)
- `W` / `A` / `S` / `D` or Arrow Keys — Move along curved planet tangent plane
- Mouse Look (click canvas for pointer lock, or click-and-drag fallback) — Look around
- `Shift` — Sprint | `Space` — Jump
- `E` — Interact / enter or exit **S3 Micro Focus** (or forage when away from stations)
- `G` — Forage berries/wood or fill water flask near the Spring
- `B` — Place Campfire Hearth or Timber Shelter
- `F` — Toggle debug **Orbit Ascent** (`S0` atmospheric/space view)
- `L` — Toggle **Town Legal Ledger**
- `Tab` — Toggle **Engineering Inspector** (`Vec3i64` mm coords, S1 cell metrics, Phase 0 debug triggers)
- `Enter` — Spatial proximity text chat (`35 m` range)

### Mobile & Tablet (Touch Controls — Portrait & Landscape)
- Touch devices automatically display translucent on-screen controls with dedicated portrait and compact landscape HUD layouts:
  - **Left Thumb Joystick** — Smooth movement (subtle idle hint ring; push to outer edge to sprint)
  - **Right Screen Drag** — Smooth camera yaw/pitch look
  - **Action Buttons** — `Jump`, `E` (Interact/S3), `B` (Build), `Sprint`
  - **Fullscreen / Landscape (`⛶`)** — 1-tap fullscreen and landscape orientation lock (where supported)
  - **Collapsible Menu** — Quick access to **Orbit / Descend**, **Inventory / Bag** (consume berries, cooked food, water flasks, **Forage**), Ledger, Chat, Sign Off, and Inspector on narrow/landscape screens

---

## Local / LAN Quickstart

```bash
npm install
npm run build:wasm # Optional: recompile native/wasm/trueday_kernel.cpp -> client/public/wasm/trueday_kernel.wasm (~9.9 KB, 0 imports; supports emcc or clang++ wasm32)
npm run test       # Run all 15 Vitest tests (including C++ WASM <-> shared/terrain.ts parity < 0.05 m)
npm run build      # TypeScript typecheck (tsc --noEmit) + Vite production bundle (~648 KB, zero external assets)
npm run dev        # Concurrent authoritative server (:8080) + Vite client (:5173)
```

---

## Deployment Architecture
- **Cloudflare Workers + SQLite Durable Object (`earth-shard-0`)** — Serves `client/dist` via `env.ASSETS` and hosts the authoritative single-shard world inside `TrueDayPlanetDO` (`worker/index.ts`, `wrangler.jsonc`), with Durable Object SQLite persistence, 60s `alarm()` catch-up, and `observability` logs & traces enabled.
- **GitHub Pages Client Mirror** — Built automatically via `.github/workflows/pages.yml` (`base: './'`) and connects directly to `wss://trueday.trueday-world.workers.dev/ws` (configurable via `VITE_WS_URL`).
- **Self-Hosted Node.js / LAN** — `Dockerfile` and `server/index.ts` provide a standalone `0.0.0.0:8080` server with atomic `data/world-state.json` persistence (`.tmp` → rename).

---

## Roadmap
- **Phase 0** — Multi-scale single-shard planet spine (`S0`–`S3`), Botmen, Shadow Bots, witness law, lineage, Cloudflare DO deployment.
- **Phase 0.5** — Zero-asset procedural 3D visual overhaul (`ACESFilmic`, soft shadows, GLSL sky/water/wind, `CanvasTexture` detail, articulated characters), mobile touch UI, `README.md`, and GitHub Pages mirror.
- **Phase 0.6** — Dual-layer high-res curved local terrain patch, procedural grass/cobblestone/timber/shingle/masonry textures, spring-safe prop culling, grounded timber architecture, and safe retro-thruster Orbit descent (with unit test coverage and `alarm()` physics step clamping).
- **Phase 0.7** — Fixed horizontal look direction, 60 FPS optimizations (`InstancedMesh` batching, smooth interpolation/dead-reckoning, zero per-frame allocations, mobile `PCFShadowMap`), dedicated mobile landscape HUD + 1-tap Fullscreen/Landscape button, modern Founders' Town streetscape (curved asphalt road loop, raised concrete sidewalks, 4 grounded landmarks, sculpted clearcoat parked cars, streetlamps, benches, drifting GLSL clouds, `PMREMGenerator` sky IBL), realistic ~1.76 m human rigs with 2-segment articulated limbs, and reload HUD recovery.
- **Phase 0.8** — Hybrid TypeScript/Three.js + freestanding C++17 WebAssembly compute kernel (`native/wasm/trueday_kernel.cpp` → `client/public/wasm/trueday_kernel.wasm`, **~9.9 KB, 0 imports**, 1 MiB static zero-GC arena) offloading local curved terrain patch generation, batch entity smoothing, and tileable procedural noise texture synthesis with automatic TS fallback and Vitest parity suite (`15/15` passing).
- **Phase 1** — Expanded crafting recipes, modular shelters, weather & precipitation coupling to S1 soil moisture.
- **Phase 2** — Opt-in WebRTC spatial voice, household trade/contracts, and expanded charter governance.
- **Phase 3** — High-altitude orbital stations, richer terrain LOD, and advanced PBR shaders.
