/**
 * Cloudflare Workers + SQLite Durable Object host for TrueDay Phase 0.
 *  - Serves client/dist static assets via env.ASSETS
 *  - Routes GET /health and /ws WebSocket upgrades to the single global
 *    TrueDayPlanetDO instance ("earth-shard-0") for true single-shard persistence.
 *  - Persists authoritative world state in Durable Object SQLite KV storage.
 */
import { PERSIST_INTERVAL_MS, TICK_DT_S, TICK_RATE_S2_HZ, WORLD_PHASE, WORLD_TITLE } from "../shared/config";
import { distanceMetersI64, Vec3i64 } from "../shared/coords";
import { ClientMessage, ServerMessage } from "../shared/protocol";
import type { PersistedWorldState } from "../server/persistence";
import { TrueDayWorld } from "../server/world";

interface Env {
  PLANET: DurableObjectNamespace;
  ASSETS: Fetcher;
}

interface DOClientConn {
  ws: WebSocket;
  sessionToken: string;
  entityId: string | null;
}

const STATE_KEY = "trueday_world_state_v1";

/** In-memory adapter implementing the PersistenceManager interface used by TrueDayWorld. */
class MemoryPersistenceAdapter {
  private snapshot: PersistedWorldState | null;
  constructor(initial: PersistedWorldState | null) {
    this.snapshot = initial;
  }
  public getFilePath(): string {
    return "durable-object://earth-shard-0/world-state";
  }
  public save(state: PersistedWorldState): void {
    this.snapshot = state;
  }
  public load(): PersistedWorldState | null {
    return this.snapshot;
  }
  public getLatest(): PersistedWorldState | null {
    return this.snapshot;
  }
}

export class TrueDayPlanetDO implements DurableObject {
  private state: DurableObjectState;
  private world: TrueDayWorld | null = null;
  private adapter: MemoryPersistenceAdapter | null = null;
  private connections = new Set<DOClientConn>();
  private entityToConn = new Map<string, DOClientConn>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private persistTimer: ReturnType<typeof setInterval> | null = null;
  private lastTickMs = Date.now();
  private snapshotCounter = 0;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async ensureWorld(): Promise<TrueDayWorld> {
    if (this.world) return this.world;

    const stored = (await this.state.storage.get<PersistedWorldState>(STATE_KEY)) ?? null;
    this.adapter = new MemoryPersistenceAdapter(stored);
    // Cast adapter to any so TrueDayWorld uses Durable Object storage instead of node:fs
    this.world = new TrueDayWorld(this.adapter as unknown as import("../server/persistence").PersistenceManager);

    this.world.setCallbacks({
      sendToEntity: (entityId, msg) => {
        const conn = this.entityToConn.get(entityId);
        if (conn) this.sendJson(conn.ws, msg);
      },
      broadcastAll: (msg) => {
        for (const c of this.connections) this.sendJson(c.ws, msg);
      },
      broadcastNear: (origin: Vec3i64, rangeM: number, msg: ServerMessage) => {
        if (!this.world) return;
        for (const c of this.connections) {
          if (!c.entityId) continue;
          const ent = this.world.entities.get(c.entityId);
          if (!ent) continue;
          const dist = distanceMetersI64(origin, ent.pos);
          if (dist <= rangeM) {
            if (msg.type === "CHAT_MSG") {
              this.sendJson(c.ws, { ...msg, distanceM: Number(dist.toFixed(1)) });
            } else {
              this.sendJson(c.ws, msg);
            }
          }
        }
      }
    });

    this.startLoops();
    return this.world;
  }

  private sendJson(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket closed
    }
  }

  private startLoops(): void {
    if (!this.tickTimer) {
      this.lastTickMs = Date.now();
      this.tickTimer = setInterval(() => {
        if (!this.world) return;
        const nowMs = Date.now();
        const elapsed = Math.min(0.2, Math.max(0.01, (nowMs - this.lastTickMs) / 1000));
        this.lastTickMs = nowMs;

        this.world.step(TICK_DT_S || elapsed, nowMs);
        this.snapshotCounter++;

        if (this.snapshotCounter % 2 === 0 && this.connections.size > 0) {
          for (const c of this.connections) {
            const snap = this.world.buildSnapshotFor(c.entityId, c.sessionToken, nowMs);
            this.sendJson(c.ws, { type: "SNAPSHOT", snapshot: snap });
          }
        }
      }, 1000 / TICK_RATE_S2_HZ);
    }

    if (!this.persistTimer) {
      this.persistTimer = setInterval(() => {
        this.persistNow().catch(() => {});
      }, PERSIST_INTERVAL_MS);
    }
  }

  private async persistNow(): Promise<void> {
    if (!this.world || !this.adapter) return;
    this.world.saveToDisk();
    const latest = this.adapter.getLatest();
    if (latest) {
      await this.state.storage.put(STATE_KEY, latest);
    }
  }

  async alarm(): Promise<void> {
    const world = await this.ensureWorld();
    // Advance closed-form catch-up tick when woken by alarm (e.g., zero clients online)
    world.step(5.0, Date.now());
    await this.persistNow();
    await this.state.storage.setAlarm(Date.now() + 60_000);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const world = await this.ensureWorld();

    if (url.pathname === "/health") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, OPTIONS",
            "access-control-allow-headers": "content-type"
          }
        });
      }
      const telemetry = world.getLobbyTelemetry();
      return new Response(
        JSON.stringify({
          status: "ok",
          runtime: "cloudflare-workers-durable-object",
          shard: "earth-shard-0",
          title: WORLD_TITLE,
          phase: WORLD_PHASE,
          tick: world.tickCount,
          worldTimeS: Math.round(world.worldTimeS),
          humans: telemetry.humansCount,
          shadowBots: telemetry.shadowBotsCount,
          botmen: telemetry.botmenCount,
          activeCells: telemetry.activeCellsCount,
          coldCells: telemetry.coldCellsCount
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, OPTIONS"
          }
        }
      );
    }

    if (url.pathname === "/ws" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [clientWs, serverWs] = Object.values(pair);
      serverWs.accept();

      const conn: DOClientConn = {
        ws: serverWs,
        sessionToken: crypto.randomUUID(),
        entityId: null
      };
      this.connections.add(conn);

      // Schedule keep-alive alarm when first client connects
      this.state.waitUntil(this.state.storage.setAlarm(Date.now() + 60_000));

      serverWs.addEventListener("message", (ev) => {
        let msg: ClientMessage;
        try {
          msg = JSON.parse(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)) as ClientMessage;
        } catch {
          return;
        }

        if (msg.type === "PING") {
          this.sendJson(serverWs, { type: "PONG", clientTimeMs: msg.clientTimeMs, serverTimeMs: Date.now() });
          return;
        }

        if (msg.type === "HELLO") {
          if (msg.sessionToken && msg.sessionToken.length >= 8) {
            conn.sessionToken = msg.sessionToken;
          }
          const existing = world.getEntityBySession(conn.sessionToken);
          const pendingAutopsy = world.lineage.pendingAutopsies.get(conn.sessionToken);
          this.sendJson(serverWs, {
            type: "WELCOME",
            sessionToken: conn.sessionToken,
            playerId: existing?.id ?? null,
            lobby: world.getLobbyTelemetry(conn.sessionToken)
          });
          if (pendingAutopsy) {
            this.sendJson(serverWs, { type: "AUTOPSY_REPORT", record: pendingAutopsy });
            world.lineage.pendingAutopsies.delete(conn.sessionToken);
          }
          return;
        }

        if (msg.type === "RESUME_CHARACTER") {
          const existing = world.getEntityBySession(conn.sessionToken);
          if (existing) {
            conn.entityId = existing.id;
            this.entityToConn.set(existing.id, conn);
            const wakeUp = world.resumeHumanFromShadowBot(existing.id);
            this.sendJson(serverWs, {
              type: "WELCOME",
              sessionToken: conn.sessionToken,
              playerId: existing.id,
              lobby: world.getLobbyTelemetry(conn.sessionToken)
            });
            if (wakeUp) {
              this.sendJson(serverWs, { type: "WAKE_UP_REEL", summary: wakeUp });
            }
          } else {
            this.sendJson(serverWs, { type: "EVENT_TOAST", level: "warn", message: "No living character found to resume." });
          }
          return;
        }

        if (msg.type === "ARRIVE_NEWCOMER") {
          const created = world.createHumanForNewcomer(conn.sessionToken, msg.name, msg.familyName);
          conn.entityId = created.id;
          this.entityToConn.set(created.id, conn);
          this.sendJson(serverWs, {
            type: "WELCOME",
            sessionToken: conn.sessionToken,
            playerId: created.id,
            lobby: world.getLobbyTelemetry(conn.sessionToken)
          });
          this.sendJson(serverWs, {
            type: "EVENT_TOAST",
            level: "good",
            message: `Welcome to Founders' Town, ${created.name} ${created.familyName}.`
          });
          this.state.waitUntil(this.persistNow());
          return;
        }

        if (msg.type === "CLAIM_LINEAGE") {
          const claimed = world.claimLineageForSession(conn.sessionToken, msg.cardId, msg.customName);
          if (claimed) {
            conn.entityId = claimed.id;
            this.entityToConn.set(claimed.id, conn);
            this.sendJson(serverWs, {
              type: "WELCOME",
              sessionToken: conn.sessionToken,
              playerId: claimed.id,
              lobby: world.getLobbyTelemetry(conn.sessionToken)
            });
            this.sendJson(serverWs, {
              type: "EVENT_TOAST",
              level: "good",
              message: `Claimed Young Adult ${claimed.name} ${claimed.familyName} with inherited skills!`
            });
            this.state.waitUntil(this.persistNow());
          } else {
            this.sendJson(serverWs, { type: "EVENT_TOAST", level: "warn", message: "Lineage card is no longer available." });
          }
          return;
        }

        if (msg.type === "SIGN_OFF" && conn.entityId) {
          world.handoffToShadowBot(conn.entityId);
          this.entityToConn.delete(conn.entityId);
          conn.entityId = null;
          this.sendJson(serverWs, {
            type: "WELCOME",
            sessionToken: conn.sessionToken,
            playerId: null,
            lobby: world.getLobbyTelemetry(conn.sessionToken)
          });
          this.state.waitUntil(this.persistNow());
          return;
        }

        if (conn.entityId) {
          world.handleClientMessage(conn.entityId, msg);
        }
      });

      const cleanup = () => {
        this.connections.delete(conn);
        if (conn.entityId) {
          const ent = world.entities.get(conn.entityId);
          if (ent && ent.kind === "human") {
            world.handoffToShadowBot(conn.entityId);
          }
          if (this.entityToConn.get(conn.entityId) === conn) {
            this.entityToConn.delete(conn.entityId);
          }
          this.state.waitUntil(this.persistNow());
        }
      };
      serverWs.addEventListener("close", cleanup);
      serverWs.addEventListener("error", cleanup);

      return new Response(null, { status: 101, webSocket: clientWs });
    }

    return new Response("Not found", { status: 404 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" || url.pathname === "/ws") {
      const id = env.PLANET.idFromName("earth-shard-0");
      return env.PLANET.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};
