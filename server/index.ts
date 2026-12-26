/**
 * TrueDay Phase 0 Authoritative Server.
 * Binds 0.0.0.0:${PORT || 8080}:
 *  - GET /health -> 200 OK JSON (Railway healthcheck + UptimeRobot keep-alive)
 *  - Static serving of client/dist in production
 *  - WebSocket real-time single-shard simulation protocol
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { PERSIST_INTERVAL_MS, TICK_DT_S, TICK_RATE_S2_HZ, WORLD_PHASE, WORLD_TITLE } from "../shared/config";
import { distanceMetersI64, Vec3i64 } from "../shared/coords";
import { ClientMessage, ServerMessage } from "../shared/protocol";
import { TrueDayWorld } from "./world";

const PORT = Number(process.env.PORT) || 8080;
const HOST = "0.0.0.0";
const CLIENT_DIST = path.resolve(process.cwd(), "client/dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

interface ClientConn {
  ws: WebSocket;
  sessionToken: string;
  entityId: string | null;
}

const world = new TrueDayWorld();
const connections = new Set<ClientConn>();
const entityToConn = new Map<string, ClientConn>();

function sendJson(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

world.setCallbacks({
  sendToEntity(entityId, msg) {
    const conn = entityToConn.get(entityId);
    if (conn) sendJson(conn.ws, msg);
  },
  broadcastAll(msg) {
    for (const c of connections) sendJson(c.ws, msg);
  },
  broadcastNear(origin: Vec3i64, rangeM: number, msg: ServerMessage) {
    for (const c of connections) {
      if (!c.entityId) continue;
      const ent = world.entities.get(c.entityId);
      if (!ent) continue;
      const dist = distanceMetersI64(origin, ent.pos);
      if (dist <= rangeM) {
        if (msg.type === "CHAT_MSG") {
          sendJson(c.ws, { ...msg, distanceM: Number(dist.toFixed(1)) });
        } else {
          sendJson(c.ws, msg);
        }
      }
    }
  }
});

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath === "/health") {
    const telemetry = world.getLobbyTelemetry();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(
      JSON.stringify({
        status: "ok",
        title: WORLD_TITLE,
        phase: WORLD_PHASE,
        tick: world.tickCount,
        worldTimeS: Math.round(world.worldTimeS),
        humans: telemetry.humansCount,
        shadowBots: telemetry.shadowBotsCount,
        botmen: telemetry.botmenCount,
        activeCells: telemetry.activeCellsCount,
        coldCells: telemetry.coldCellsCount
      })
    );
    return;
  }

  // Static production client serving from client/dist
  if (fs.existsSync(CLIENT_DIST)) {
    const safeRel = path.normalize(urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, ""));
    let filePath = path.join(CLIENT_DIST, safeRel);
    if (!filePath.startsWith(CLIENT_DIST)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(CLIENT_DIST, "index.html");
    }
    if (fs.existsSync(filePath)) {
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
  }

  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(`${WORLD_TITLE} (${WORLD_PHASE}) server running. Connect via Vite dev client or run npm run build.`);
});

const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  const conn: ClientConn = {
    ws,
    sessionToken: crypto.randomUUID(),
    entityId: null
  };
  connections.add(conn);

  ws.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      return;
    }

    if (msg.type === "PING") {
      sendJson(ws, { type: "PONG", clientTimeMs: msg.clientTimeMs, serverTimeMs: Date.now() });
      return;
    }

    if (msg.type === "HELLO") {
      if (msg.sessionToken && msg.sessionToken.length >= 8) {
        conn.sessionToken = msg.sessionToken;
      }
      const existing = world.getEntityBySession(conn.sessionToken);
      const pendingAutopsy = world.lineage.pendingAutopsies.get(conn.sessionToken);
      sendJson(ws, {
        type: "WELCOME",
        sessionToken: conn.sessionToken,
        playerId: existing?.id ?? null,
        lobby: world.getLobbyTelemetry(conn.sessionToken)
      });
      if (pendingAutopsy) {
        sendJson(ws, { type: "AUTOPSY_REPORT", record: pendingAutopsy });
        world.lineage.pendingAutopsies.delete(conn.sessionToken);
      }
      return;
    }

    if (msg.type === "RESUME_CHARACTER") {
      const existing = world.getEntityBySession(conn.sessionToken);
      if (existing) {
        conn.entityId = existing.id;
        entityToConn.set(existing.id, conn);
        const wakeUp = world.resumeHumanFromShadowBot(existing.id);
        sendJson(ws, {
          type: "WELCOME",
          sessionToken: conn.sessionToken,
          playerId: existing.id,
          lobby: world.getLobbyTelemetry(conn.sessionToken)
        });
        if (wakeUp) {
          sendJson(ws, { type: "WAKE_UP_REEL", summary: wakeUp });
        }
      } else {
        sendJson(ws, { type: "EVENT_TOAST", level: "warn", message: "No living character found to resume." });
      }
      return;
    }

    if (msg.type === "ARRIVE_NEWCOMER") {
      const created = world.createHumanForNewcomer(conn.sessionToken, msg.name, msg.familyName);
      conn.entityId = created.id;
      entityToConn.set(created.id, conn);
      sendJson(ws, {
        type: "WELCOME",
        sessionToken: conn.sessionToken,
        playerId: created.id,
        lobby: world.getLobbyTelemetry(conn.sessionToken)
      });
      sendJson(ws, {
        type: "EVENT_TOAST",
        level: "good",
        message: `Welcome to Founders' Town, ${created.name} ${created.familyName}.`
      });
      return;
    }

    if (msg.type === "CLAIM_LINEAGE") {
      const claimed = world.claimLineageForSession(conn.sessionToken, msg.cardId, msg.customName);
      if (claimed) {
        conn.entityId = claimed.id;
        entityToConn.set(claimed.id, conn);
        sendJson(ws, {
          type: "WELCOME",
          sessionToken: conn.sessionToken,
          playerId: claimed.id,
          lobby: world.getLobbyTelemetry(conn.sessionToken)
        });
        sendJson(ws, {
          type: "EVENT_TOAST",
          level: "good",
          message: `Claimed Young Adult ${claimed.name} ${claimed.familyName} with inherited skills!`
        });
      } else {
        sendJson(ws, { type: "EVENT_TOAST", level: "warn", message: "Lineage card is no longer available." });
      }
      return;
    }

    if (msg.type === "SIGN_OFF" && conn.entityId) {
      world.handoffToShadowBot(conn.entityId);
      entityToConn.delete(conn.entityId);
      conn.entityId = null;
      sendJson(ws, {
        type: "WELCOME",
        sessionToken: conn.sessionToken,
        playerId: null,
        lobby: world.getLobbyTelemetry(conn.sessionToken)
      });
      return;
    }

    if (conn.entityId) {
      world.handleClientMessage(conn.entityId, msg);
    }
  });

  ws.on("close", () => {
    connections.delete(conn);
    if (conn.entityId) {
      const ent = world.entities.get(conn.entityId);
      if (ent && ent.kind === "human") {
        world.handoffToShadowBot(conn.entityId);
      }
      if (entityToConn.get(conn.entityId) === conn) {
        entityToConn.delete(conn.entityId);
      }
    }
  });
});

// 20 Hz continuous authoritative simulation loop
let lastTickMs = Date.now();
let snapshotCounter = 0;

setInterval(() => {
  const nowMs = Date.now();
  const elapsed = Math.min(0.2, Math.max(0.01, (nowMs - lastTickMs) / 1000));
  lastTickMs = nowMs;

  world.step(TICK_DT_S || elapsed, nowMs);
  snapshotCounter++;

  // Broadcast snapshots at 10 Hz for smooth motion & light bandwidth
  if (snapshotCounter % 2 === 0) {
    for (const c of connections) {
      const snap = world.buildSnapshotFor(c.entityId, c.sessionToken, nowMs);
      sendJson(c.ws, { type: "SNAPSHOT", snapshot: snap });
    }
  }
}, 1000 / TICK_RATE_S2_HZ);

// Atomic persistence every 15s
setInterval(() => {
  world.saveToDisk();
}, PERSIST_INTERVAL_MS);

function gracefulShutdown() {
  try {
    world.saveToDisk();
  } catch {
    // ignore save error on exit
  }
  process.exit(0);
}

process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);

server.listen(PORT, HOST, () => {
  console.log(`[TrueDay] Authoritative server listening on http://${HOST}:${PORT} (${world.entities.size} entities active)`);
});
