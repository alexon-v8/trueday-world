/**
 * TrueDay Phase 0.5 HUD & Responsive Overlays.
 * Uses pure DOM + system fonts + glassmorphic dark slate aesthetic.
 * Includes mobile collapsible menu (< 768px) and throttled structural re-renders
 * so desktop clicks and mobile taps stay rock-solid during 20 Hz updates.
 */
import { WOOD_IGNITION_TEMP_K, WORLD_PHASE, WORLD_TITLE } from "../shared/config";
import { deserializeVec3i64, formatCoordMm, lengthMetersI64 } from "../shared/coords";
import { FOUNDERS_STATUTES, LegalReputation, WitnessReport } from "../shared/governance";
import { DeathRecord, WakeUpSummary } from "../shared/lineage";
import {
  ClientMessage,
  EntitySnapshot,
  LobbyTelemetry,
  WorldSnapshot,
  WorldStationSnapshot
} from "../shared/protocol";
import { computeLocalAmbientTempK } from "../shared/scales";

export interface HudActions {
  send: (msg: ClientMessage) => void;
  setTyping: (typing: boolean) => void;
  toggleOrbit: () => void;
}

export class TrueDayHud {
  private root: HTMLElement;
  private lobbyEl: HTMLElement;
  private hudTopRight: HTMLElement;
  private hudBottomLeft: HTMLElement;
  private promptEl: HTMLElement;
  private s3El: HTMLElement;
  private ledgerEl: HTMLElement;
  private inspectorEl: HTMLElement;
  private modalEl: HTMLElement;
  private toastEl: HTMLElement;
  private chatLogEl: HTMLElement | null = null;
  private chatInputEl: HTMLInputElement | null = null;

  private inWorld = false;
  private showLedger = false;
  private showInspector = false;
  private mobileMenuOpen = false;
  private lastSnapshot: WorldSnapshot | null = null;
  private lastLobby: LobbyTelemetry | null = null;
  private ledgerData: { reports: WitnessReport[]; reputations: LegalReputation[] } = {
    reports: [],
    reputations: []
  };
  private chatMessages: Array<{ sender: string; text: string; dist: number }> = [];
  private latestOriginOffset = "(0, 0, 0) mm";
  private lastLobbyRenderMs = 0;
  private lastHudRenderMs = 0;

  constructor(private actions: HudActions) {
    this.root = document.getElementById("hud-root")!;
    this.lobbyEl = this.makeDiv("interactive");
    this.hudTopRight = this.makeDiv("panel interactive hud-top-right");
    this.hudBottomLeft = this.makeDiv("panel interactive hud-bottom-left");
    this.promptEl = this.makeDiv("panel");
    this.s3El = this.makeDiv("panel interactive s3-panel");
    this.ledgerEl = this.makeDiv("panel interactive");
    this.inspectorEl = this.makeDiv("panel interactive");
    this.modalEl = this.makeDiv("interactive");
    this.toastEl = this.makeDiv("");

    Object.assign(this.lobbyEl.style, {
      position: "fixed",
      inset: "0",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      background: "rgba(13, 17, 23, 0.56)",
      backdropFilter: "blur(5px)",
      padding: "16px"
    });
    Object.assign(this.hudTopRight.style, {
      position: "fixed",
      top: "calc(14px + var(--safe-top))",
      right: "calc(14px + var(--safe-right))",
      padding: "10px 12px",
      minWidth: "242px",
      display: "none"
    });
    Object.assign(this.hudBottomLeft.style, {
      position: "fixed",
      bottom: "calc(14px + var(--safe-bottom))",
      left: "calc(14px + var(--safe-left))",
      padding: "10px 12px",
      width: "312px",
      display: "none"
    });
    Object.assign(this.promptEl.style, {
      position: "fixed",
      bottom: "calc(18px + var(--safe-bottom))",
      left: "50%",
      transform: "translateX(-50%)",
      padding: "6px 12px",
      fontSize: "12px",
      fontWeight: "600",
      display: "none",
      maxWidth: "90vw",
      textAlign: "center"
    });
    Object.assign(this.s3El.style, {
      position: "fixed",
      top: "50%",
      right: "calc(18px + var(--safe-right))",
      transform: "translateY(-50%)",
      padding: "14px",
      width: "292px",
      display: "none"
    });
    Object.assign(this.ledgerEl.style, {
      position: "fixed",
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
      padding: "16px",
      width: "min(680px, 94vw)",
      maxHeight: "84vh",
      overflowY: "auto",
      display: "none",
      zIndex: "22"
    });
    Object.assign(this.inspectorEl.style, {
      position: "fixed",
      top: "calc(14px + var(--safe-top))",
      left: "calc(14px + var(--safe-left))",
      padding: "12px",
      width: "min(330px, 92vw)",
      display: "none",
      zIndex: "21"
    });
    Object.assign(this.modalEl.style, {
      position: "fixed",
      inset: "0",
      display: "none",
      alignItems: "center",
      justifyContent: "center",
      background: "rgba(13, 17, 23, 0.72)",
      backdropFilter: "blur(5px)",
      padding: "16px",
      zIndex: "30"
    });
    Object.assign(this.toastEl.style, {
      position: "fixed",
      top: "calc(14px + var(--safe-top))",
      left: "50%",
      transform: "translateX(-50%)",
      display: "flex",
      flexDirection: "column",
      gap: "6px",
      zIndex: "25",
      pointerEvents: "none",
      maxWidth: "90vw"
    });

    this.root.append(
      this.lobbyEl,
      this.hudTopRight,
      this.hudBottomLeft,
      this.promptEl,
      this.s3El,
      this.ledgerEl,
      this.inspectorEl,
      this.modalEl,
      this.toastEl
    );

    this.renderLobby(true);
  }

  private makeDiv(cls: string): HTMLDivElement {
    const d = document.createElement("div");
    d.className = cls;
    return d;
  }

  private isCompactViewport(): boolean {
    return window.innerWidth < 768;
  }

  public setInWorld(inWorld: boolean): void {
    this.inWorld = inWorld;
    this.lobbyEl.style.display = inWorld ? "none" : "flex";
    this.hudTopRight.style.display = inWorld ? "block" : "none";
    this.hudBottomLeft.style.display = inWorld ? "block" : "none";
    document.getElementById("crosshair")!.style.display = inWorld ? "block" : "none";
    if (!inWorld) {
      this.s3El.style.display = "none";
      this.promptEl.style.display = "none";
      this.showLedger = false;
      this.ledgerEl.style.display = "none";
      this.mobileMenuOpen = false;
      this.renderLobby(true);
    } else {
      this.lastHudRenderMs = 0;
    }
  }

  public setLobby(lobby: LobbyTelemetry): void {
    this.lastLobby = lobby;
    if (!this.inWorld) this.renderLobby(true);
  }

  public setOriginOffsetText(text: string): void {
    this.latestOriginOffset = text;
  }

  public pushToast(level: "info" | "warn" | "danger" | "good", message: string): void {
    const t = document.createElement("div");
    t.className = `badge ${
      level === "good" ? "badge-green" : level === "warn" ? "badge-amber" : level === "danger" ? "badge-red" : "badge-blue"
    }`;
    t.style.padding = "6px 12px";
    t.style.fontSize = "11.5px";
    t.style.background = "rgba(13,17,23,0.9)";
    t.style.textAlign = "center";
    t.textContent = message;
    this.toastEl.appendChild(t);
    setTimeout(() => t.remove(), 4600);
  }

  public pushChat(sender: string, text: string, dist: number): void {
    this.chatMessages.push({ sender, text, dist });
    if (this.chatMessages.length > 5) this.chatMessages.shift();
    if (this.chatLogEl) {
      this.chatLogEl.innerHTML = this.chatMessages
        .map(
          (m) =>
            `<div style="margin-bottom:2px"><b style="color:#58a6ff">${this.esc(m.sender)}</b> <span style="color:#8b949e;font-size:10px">${m.dist.toFixed(0)}m</span>: ${this.esc(m.text)}</div>`
        )
        .join("");
    }
  }

  public toggleLedger(): void {
    if (!this.inWorld) return;
    this.showLedger = !this.showLedger;
    this.ledgerEl.style.display = this.showLedger ? "block" : "none";
    if (this.showLedger) {
      this.actions.send({ type: "OPEN_LEDGER" });
      this.renderLedger();
    }
  }

  public toggleInspector(): void {
    this.showInspector = !this.showInspector;
    this.inspectorEl.style.display = this.showInspector ? "block" : "none";
    if (this.showInspector) this.renderInspector();
  }

  public focusChat(): void {
    if (!this.inWorld || !this.chatInputEl) return;
    this.actions.setTyping(true);
    this.chatInputEl.focus();
  }

  public openBuildModal(): void {
    if (!this.inWorld) return;
    this.modalEl.style.display = "flex";
    this.modalEl.innerHTML = `
      <div class="panel" style="padding:18px;width:min(330px,92vw);">
        <h3 style="margin:0 0 8px 0;">Place World Structure</h3>
        <p style="color:var(--muted);margin:0 0 12px 0;">Placed structures persist in the single-shard planet and respect the local Town Charter.</p>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <button class="btn btn-primary" id="btn-build-hearth">Build Campfire Hearth (2 Wood)</button>
          <button class="btn" id="btn-build-shelter">Build Timber Shelter (3 Wood)</button>
          <button class="btn" id="btn-build-cancel">Cancel</button>
        </div>
      </div>
    `;
    this.modalEl.querySelector("#btn-build-hearth")!.addEventListener("click", () => {
      this.actions.send({ type: "PLACE_STRUCTURE", kind: "hearth" });
      this.closeModal();
    });
    this.modalEl.querySelector("#btn-build-shelter")!.addEventListener("click", () => {
      this.actions.send({ type: "PLACE_STRUCTURE", kind: "shelter" });
      this.closeModal();
    });
    this.modalEl.querySelector("#btn-build-cancel")!.addEventListener("click", () => this.closeModal());
  }

  public setLedger(reports: WitnessReport[], reputations: LegalReputation[]): void {
    this.ledgerData = { reports, reputations };
    if (this.showLedger) this.renderLedger();
  }

  public showWakeUpReel(summary: WakeUpSummary): void {
    this.modalEl.style.display = "flex";
    const s = summary;
    this.modalEl.innerHTML = `
      <div class="panel" style="padding:20px;width:min(460px,94vw);max-height:86vh;overflow-y:auto;">
        <div class="badge badge-blue" style="margin-bottom:8px;">WAKE-UP REEL • SHADOW BOT HANDOFF</div>
        <h2 style="margin:0 0 6px 0;">Welcome back, ${this.esc(s.name)}</h2>
        <div style="color:var(--muted);margin-bottom:12px;">Your avatar stayed live for <b>${s.offlineDurationS}s</b> under autonomous Shadow Bot control.</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">
          <div style="background:rgba(13,17,23,0.75);padding:8px;border-radius:7px;border:1px solid var(--border);">
            <div style="color:var(--muted);font-size:11px;">Vital Deltas</div>
            <div>Calories: <b>${s.vitalDeltas.caloriesKcal >= 0 ? "+" : ""}${s.vitalDeltas.caloriesKcal} kcal</b></div>
            <div>Hydration: <b>${s.vitalDeltas.hydrationPct >= 0 ? "+" : ""}${s.vitalDeltas.hydrationPct}%</b></div>
            <div>Core Temp: <b>${s.vitalDeltas.coreTempK >= 0 ? "+" : ""}${s.vitalDeltas.coreTempK} K</b></div>
          </div>
          <div style="background:rgba(13,17,23,0.75);padding:8px;border-radius:7px;border:1px solid var(--border);">
            <div style="color:var(--muted);font-size:11px;">Psych Deltas</div>
            <div>Stress: <b>${s.psychDeltas.stress >= 0 ? "+" : ""}${s.psychDeltas.stress}</b></div>
            <div>Social Need: <b>${s.psychDeltas.socialNeed >= 0 ? "+" : ""}${s.psychDeltas.socialNeed}</b></div>
            <div>Morale: <b>${s.psychDeltas.morale >= 0 ? "+" : ""}${s.psychDeltas.morale}</b></div>
          </div>
        </div>
        <div style="background:rgba(13,17,23,0.75);padding:8px;border-radius:7px;border:1px solid var(--border);margin-bottom:14px;">
          <div style="color:var(--muted);font-size:11px;margin-bottom:4px;">Shadow Bot Actions</div>
          ${s.actionsTaken.map((a) => `<div style="font-size:12px;">• ${this.esc(a)}</div>`).join("") || `<div style="color:var(--muted);">Quietly maintained vitals near town.</div>`}
        </div>
        <button class="btn btn-primary" style="width:100%;" id="btn-close-modal">Resume Control</button>
      </div>
    `;
    this.modalEl.querySelector("#btn-close-modal")!.addEventListener("click", () => this.closeModal());
  }

  public showAutopsy(record: DeathRecord): void {
    this.modalEl.style.display = "flex";
    const r = record;
    this.modalEl.innerHTML = `
      <div class="panel" style="padding:20px;width:min(460px,94vw);max-height:86vh;overflow-y:auto;border-color:rgba(248,81,73,0.5);">
        <div class="badge badge-red" style="margin-bottom:8px;">PERMANENT DEATH • FORENSIC AUTOPSY</div>
        <h2 style="margin:0 0 4px 0;">${this.esc(r.name)} ${this.esc(r.familyName)}</h2>
        <div style="color:#ffa198;font-weight:600;margin-bottom:10px;">Cause: ${this.esc(r.cause)}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;font-size:12px;">
          <div style="background:rgba(13,17,23,0.75);padding:8px;border-radius:7px;border:1px solid var(--border);">
            <div>Core Temp: <b>${(r.finalVitals.coreTempK - 273.15).toFixed(1)} °C</b></div>
            <div>Calories: <b>${Math.round(r.finalVitals.caloriesKcal)} kcal</b></div>
            <div>Hydration: <b>${Math.round(r.finalVitals.hydrationPct)}%</b></div>
            <div>Integrity: <b>${Math.round(r.finalVitals.bloodIntegrity)}%</b></div>
          </div>
          <div style="background:rgba(13,17,23,0.75);padding:8px;border-radius:7px;border:1px solid var(--border);">
            <div>Stress: <b>${Math.round(r.finalPsych.stress)}</b></div>
            <div>Morale: <b>${Math.round(r.finalPsych.morale)}</b></div>
            <div>Estate Items: <b>${r.inheritedItems} dropped</b></div>
            <div>Estate ID: <span class="mono" style="font-size:10px;">${r.estateId}</span></div>
          </div>
        </div>
        <p style="color:var(--muted);margin:0 0 12px 0;">Their inventory & coins remain in the persistent world as an estate. Claim a matured Young Adult or arrive as a Newcomer.</p>
        <button class="btn btn-danger" style="width:100%;" id="btn-autopsy-lobby">Return to Lineage Lobby</button>
      </div>
    `;
    this.modalEl.querySelector("#btn-autopsy-lobby")!.addEventListener("click", () => {
      this.closeModal();
      this.setInWorld(false);
    });
  }

  private closeModal(): void {
    this.modalEl.style.display = "none";
  }

  public updateSnapshot(snap: WorldSnapshot, nearestStation: WorldStationSnapshot | null, nearestDistM: number): void {
    this.lastSnapshot = snap;
    this.lastLobby = snap.telemetry;
    const now = performance.now();

    if (!this.inWorld) {
      if (now - this.lastLobbyRenderMs > 900) {
        this.renderLobby(false);
      }
      return;
    }

    const you = snap.entities.find((e) => e.id === snap.youId);
    if (!you) return;

    if (now - this.lastHudRenderMs > 420) {
      this.renderTopRight(snap, you);
      this.renderBottomLeft(you);
      this.lastHudRenderMs = now;
    }
    this.renderPrompt(you, nearestStation, nearestDistM);

    const activeStation = you.interactingStationId
      ? snap.stations.find((s) => s.id === you.interactingStationId) ?? null
      : null;
    this.renderS3Overlay(activeStation);

    if (this.showInspector && now - this.lastLobbyRenderMs > 450) {
      this.renderInspector();
      this.lastLobbyRenderMs = now;
    }
  }

  private renderLobby(force: boolean): void {
    if (!force && document.activeElement?.id === "newcomer-name") return;
    this.lastLobbyRenderMs = performance.now();
    const l = this.lastLobby;
    const readyCards = l ? l.lineageCards.filter((c) => c.status === "READY_YOUNG_ADULT") : [];
    const childCards = l ? l.lineageCards.filter((c) => c.status === "AI_CHILD") : [];

    const prevNameInput = this.lobbyEl.querySelector("#newcomer-name") as HTMLInputElement | null;
    const keepName = prevNameInput?.value ?? "Alex";

    this.lobbyEl.innerHTML = `
      <div class="panel lobby-card" style="width:min(680px,96vw);padding:24px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
          <div>
            <h1 style="margin:0;font-size:24px;letter-spacing:-0.02em;">${WORLD_TITLE}</h1>
            <div style="color:var(--muted);font-size:12px;">Phase 0.5 • Single-Shard Persistent Multi-Scale Planet</div>
          </div>
          <span class="badge badge-green">LIVE 20 Hz SERVER</span>
        </div>

        <div class="lobby-stats" style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px;">
          <div style="background:rgba(13,17,23,0.72);padding:10px;border-radius:8px;border:1px solid var(--border);">
            <div style="color:var(--muted);font-size:10px;">WORLD CLOCK</div>
            <div class="mono" style="font-size:14px;font-weight:700;">${l ? this.formatClock(l.dayFraction) : "--:--"}</div>
            <div style="color:var(--muted);font-size:10px;">${l ? `${(l.ambientTempK - 273.15).toFixed(1)} °C` : "--"}</div>
          </div>
          <div style="background:rgba(13,17,23,0.72);padding:10px;border-radius:8px;border:1px solid var(--border);">
            <div style="color:var(--muted);font-size:10px;">CITIZENS</div>
            <div style="font-size:14px;font-weight:700;">${l ? `${l.humansCount}H • ${l.shadowBotsCount}SB • ${l.botmenCount}BM` : "--"}</div>
            <div style="color:var(--muted);font-size:10px;">${l ? `${l.childrenCount} maturing` : ""}</div>
          </div>
          <div style="background:rgba(13,17,23,0.72);padding:10px;border-radius:8px;border:1px solid var(--border);">
            <div style="color:var(--muted);font-size:10px;">SCALES (S0-S3)</div>
            <div style="font-size:14px;font-weight:700;">${l ? `S1:${l.activeCellsCount} • S3:${l.activeS3Count}` : "--"}</div>
            <div style="color:var(--muted);font-size:10px;">${l ? `${l.coldCellsCount} COLD cells` : ""}</div>
          </div>
          <div style="background:rgba(13,17,23,0.72);padding:10px;border-radius:8px;border:1px solid var(--border);">
            <div style="color:var(--muted);font-size:10px;">TOWN CHARTER</div>
            <div style="font-size:12px;font-weight:700;color:var(--green);margin-top:2px;">${l?.townCharterStatus ?? "ACTIVE"}</div>
          </div>
        </div>

        ${
          l?.canResume
            ? `<div style="background:rgba(63,185,80,0.12);border:1px solid rgba(63,185,80,0.42);padding:12px;border-radius:8px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <div>
                  <div style="font-weight:700;color:#7ee787;">Resume Living Character</div>
                  <div style="color:var(--muted);font-size:12px;">${this.esc(l.resumeName ?? "Your avatar")} is live under Shadow Bot autonomy.</div>
                </div>
                <button class="btn btn-primary" id="btn-resume">Resume</button>
              </div>`
            : ""
        }

        <div style="margin-bottom:14px;">
          <div style="font-size:11px;font-weight:700;color:var(--muted);margin-bottom:6px;text-transform:uppercase;">Claim Young-Adult Lineage (${readyCards.length} Ready • ${childCards.length} Maturing)</div>
          ${
            readyCards.length > 0
              ? `<div class="lobby-cards-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                  ${readyCards
                    .map(
                      (c) => `
                    <div style="background:rgba(13,17,23,0.72);border:1px solid var(--border);border-radius:8px;padding:10px;display:flex;justify-content:space-between;align-items:center;">
                      <div>
                        <div style="font-weight:700;">${this.esc(c.name)} ${this.esc(c.familyName)}</div>
                        <div style="color:var(--muted);font-size:11px;">Forage ${Math.round(c.skills.foragingRhythm * 100)}% • Fire ${Math.round(c.skills.firecraftPrecision * 100)}%</div>
                      </div>
                      <button class="btn btn-primary btn-claim" data-card-id="${c.id}">Claim</button>
                    </div>`
                    )
                    .join("")}
                </div>`
              : `<div style="color:var(--muted);font-size:12px;background:rgba(13,17,23,0.72);border:1px solid var(--border);padding:10px;border-radius:8px;">No Young Adults ready yet. ${childCards.length > 0 ? `${childCards.length} AI Child currently absorbing skills in Founders' Town.` : "Arrive as a newcomer to start a lineage."}</div>`
          }
        </div>

        <div style="border-top:1px solid var(--border);padding-top:14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input type="text" id="newcomer-name" value="${this.esc(keepName)}" placeholder="Your character name" style="flex:1;min-width:140px;" />
          <button class="btn btn-primary" id="btn-arrive">Arrive as Newcomer</button>
        </div>
      </div>
    `;

    this.lobbyEl.querySelector("#btn-resume")?.addEventListener("click", () => {
      this.actions.send({ type: "RESUME_CHARACTER" });
    });
    this.lobbyEl.querySelector("#btn-arrive")?.addEventListener("click", () => {
      const nameEl = this.lobbyEl.querySelector("#newcomer-name") as HTMLInputElement;
      this.actions.send({ type: "ARRIVE_NEWCOMER", name: nameEl?.value || "Traveler" });
    });
    this.lobbyEl.querySelectorAll(".btn-claim").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cardId = btn.getAttribute("data-card-id");
        if (cardId) this.actions.send({ type: "CLAIM_LINEAGE", cardId });
      });
    });
  }

  private renderTopRight(snap: WorldSnapshot, you: EntitySnapshot): void {
    const pos = deserializeVec3i64(you.pos);
    const altM = Math.max(0, lengthMetersI64(pos) - 2000);
    const ambientK = computeLocalAmbientTempK(snap.s0, you.up, altM);
    const inTown = you.jurisdictionId === "FOUNDERS_CHARTER";
    const compact = this.isCompactViewport();

    if (compact) {
      const mobileInvHtml = you.inventory
        .filter((i) => i.kind === "berries" || i.kind === "cooked_food" || i.kind === "water_flask")
        .map(
          (i) =>
            `<button class="btn m-inv-item" data-kind="${i.kind}" style="padding:4px 6px;font-size:10.5px;">${i.kind.replace("_", " ")} <b>${i.qty}</b></button>`
        )
        .join("");

      this.hudTopRight.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
          <span class="badge badge-blue">${you.activeScale}</span>
          <button class="btn" id="btn-mobile-menu" style="padding:4px 8px;font-size:11px;">${this.mobileMenuOpen ? "Close" : "Menu"}</button>
        </div>
        ${
          this.mobileMenuOpen
            ? `<div style="display:flex;flex-direction:column;gap:5px;margin-top:8px;min-width:142px;">
                <span class="badge ${inTown ? "badge-green" : "badge-amber"}" style="justify-content:center;">${inTown ? "CHARTER" : "FOREST"}</span>
                <div class="mono" style="font-size:10px;text-align:center;color:var(--muted);white-space:nowrap;">${this.formatClock(snap.s0.dayFraction)} • ${(ambientK - 273.15).toFixed(0)}°C • ${altM.toFixed(0)}m</div>
                <button class="btn" id="btn-m-orbit" style="padding:5px 8px;font-size:11px;">${you.orbitMode ? "Descend [F]" : "Orbit [F]"}</button>
                <button class="btn" id="btn-m-forage" style="padding:5px 8px;font-size:11px;">Forage [G]</button>
                ${
                  mobileInvHtml
                    ? `<div style="border-top:1px solid var(--border);padding-top:5px;display:flex;flex-direction:column;gap:4px;">
                        <div style="font-size:9.5px;color:var(--muted);text-transform:uppercase;font-weight:700;">Bag</div>
                        ${mobileInvHtml}
                      </div>`
                    : ""
                }
                <div style="border-top:1px solid var(--border);padding-top:5px;display:flex;flex-direction:column;gap:4px;">
                  <button class="btn" id="btn-ledger" style="padding:5px 8px;font-size:11px;">Ledger</button>
                  <button class="btn" id="btn-insp" style="padding:5px 8px;font-size:11px;">Inspector</button>
                  <button class="btn" id="btn-chat-open" style="padding:5px 8px;font-size:11px;">Chat</button>
                  <button class="btn btn-amber" id="btn-signoff" style="padding:5px 8px;font-size:11px;">Sign Off</button>
                </div>
              </div>`
            : ""
        }
      `;
      this.hudTopRight.querySelector("#btn-mobile-menu")!.addEventListener("click", () => {
        this.mobileMenuOpen = !this.mobileMenuOpen;
        this.renderTopRight(snap, you);
      });
      this.hudTopRight.querySelector("#btn-m-orbit")?.addEventListener("click", () => {
        this.mobileMenuOpen = false;
        this.actions.toggleOrbit();
      });
      this.hudTopRight.querySelector("#btn-m-forage")?.addEventListener("click", () => {
        this.actions.send({ type: "FORAGE" });
      });
      this.hudTopRight.querySelectorAll(".m-inv-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          const k = btn.getAttribute("data-kind");
          if (k === "berries" || k === "cooked_food" || k === "water_flask") {
            this.actions.send({ type: "CONSUME_ITEM", kind: k });
          }
        });
      });
      this.hudTopRight.querySelector("#btn-ledger")?.addEventListener("click", () => {
        this.mobileMenuOpen = false;
        this.toggleLedger();
      });
      this.hudTopRight.querySelector("#btn-insp")?.addEventListener("click", () => {
        this.mobileMenuOpen = false;
        this.toggleInspector();
      });
      this.hudTopRight.querySelector("#btn-chat-open")?.addEventListener("click", () => {
        this.mobileMenuOpen = false;
        const text = window.prompt("Spatial proximity chat (35m):");
        if (text && text.trim()) this.actions.send({ type: "CHAT", text: text.trim() });
      });
      this.hudTopRight.querySelector("#btn-signoff")?.addEventListener("click", () => {
        this.actions.send({ type: "SIGN_OFF" });
      });
      return;
    }

    this.hudTopRight.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span class="badge badge-blue">SCALE ${you.activeScale}</span>
        <span class="badge ${inTown ? "badge-green" : "badge-amber"}">${inTown ? "FOUNDERS CHARTER" : "UNCLAIMED FOREST"}</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
        <span style="color:var(--muted);">Planet Time</span>
        <span class="mono"><b>${this.formatClock(snap.s0.dayFraction)}</b> • ${(ambientK - 273.15).toFixed(1)}°C</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:8px;">
        <span style="color:var(--muted);">Altitude</span>
        <span class="mono"><b>${altM.toFixed(1)} m</b> ${you.orbitMode ? "• ORBIT" : ""}</span>
      </div>
      ${
        you.penalty.activeType
          ? `<div class="badge badge-red" style="width:100%;justify-content:center;margin-bottom:8px;">${you.penalty.activeType}: ${Math.max(0, Math.round((you.penalty.expiresAtMs - Date.now()) / 1000))}s</div>`
          : ""
      }
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
        <button class="btn" id="btn-orbit">${you.orbitMode ? "Descend [F]" : "Orbit [F]"}</button>
        <button class="btn" id="btn-ledger">Ledger [L]</button>
      </div>
      <button class="btn btn-amber" id="btn-signoff" style="width:100%;margin-top:6px;">Sign Off (Shadow Bot)</button>
    `;

    this.hudTopRight.querySelector("#btn-orbit")!.addEventListener("click", () => this.actions.toggleOrbit());
    this.hudTopRight.querySelector("#btn-ledger")!.addEventListener("click", () => this.toggleLedger());
    this.hudTopRight.querySelector("#btn-signoff")!.addEventListener("click", () => {
      this.actions.send({ type: "SIGN_OFF" });
    });
  }

  private renderBottomLeft(you: EntitySnapshot): void {
    const coreC = you.bio.coreTempK - 273.15;
    const invHtml = you.inventory
      .map(
        (i) =>
          `<button class="btn inv-item" data-kind="${i.kind}" style="padding:3px 7px;font-size:10.5px;">${i.kind.replace("_", " ")} <b>${i.qty}</b></button>`
      )
      .join("");

    const wasFocused = document.activeElement === this.chatInputEl;
    const prevDraft = this.chatInputEl?.value ?? "";

    this.hudBottomLeft.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px;">
        <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"><b>${this.esc(you.name)}</b> <span style="color:var(--muted);font-size:11px;">${this.esc(you.familyName)}</span></div>
        <div style="font-size:10.5px;color:#f2cc60;white-space:nowrap;"><b>${you.coins}</b>c • ${you.bio.heartRateBpm} bpm</div>
      </div>
      ${this.barRow("Core", `${coreC.toFixed(1)}°C`, Math.min(100, Math.max(0, (coreC - 28) * 10)), coreC < 35.5 ? "#f85149" : "#3fb950")}
      ${this.barRow("Energy", `${Math.round(you.bio.caloriesKcal)} kcal`, (you.bio.caloriesKcal / 2600) * 100, "#d29922")}
      ${this.barRow("Hydr.", `${Math.round(you.bio.hydrationPct)}%`, you.bio.hydrationPct, "#58a6ff")}
      ${this.barRow("Integ.", `${Math.round(you.bio.bloodIntegrity)}%`, you.bio.bloodIntegrity, you.bio.bloodIntegrity < 40 ? "#f85149" : "#3fb950")}
      <div class="hud-desktop-only" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin:6px 0;font-size:10px;color:var(--muted);background:rgba(13,17,23,0.68);padding:5px 7px;border-radius:6px;">
        <div>Stress <b style="color:${you.psych.stress > 55 ? "#ffa198" : "#e6edf3"}">${Math.round(you.psych.stress)}</b></div>
        <div>Social <b style="color:var(--text)">${Math.round(you.psych.socialNeed)}</b></div>
        <div>Sleep <b style="color:var(--text)">${Math.round(you.psych.sleepDebt)}</b></div>
      </div>
      <div class="hud-desktop-only" style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">
        ${invHtml}
        <button class="btn" id="btn-forage" style="padding:3px 7px;font-size:10.5px;">[G] Forage</button>
      </div>
      <div id="chat-log" class="hud-desktop-only" style="font-size:11px;max-height:58px;overflow:hidden;margin-bottom:4px;"></div>
      <input type="text" id="chat-input" class="hud-desktop-only" value="${this.esc(prevDraft)}" placeholder="[Enter] Proximity chat (35m)..." style="width:100%;padding:5px 8px;font-size:11px;" />
    `;

    this.chatLogEl = this.hudBottomLeft.querySelector("#chat-log");
    this.chatInputEl = this.hudBottomLeft.querySelector("#chat-input") as HTMLInputElement | null;
    if (this.chatLogEl && this.chatMessages.length) {
      this.chatLogEl.innerHTML = this.chatMessages
        .map(
          (m) =>
            `<div style="margin-bottom:2px"><b style="color:#58a6ff">${this.esc(m.sender)}</b> <span style="color:#8b949e;font-size:10px">${m.dist.toFixed(0)}m</span>: ${this.esc(m.text)}</div>`
        )
        .join("");
    }
    if (this.chatInputEl) {
      if (wasFocused) this.chatInputEl.focus();
      this.chatInputEl.addEventListener("focus", () => this.actions.setTyping(true));
      this.chatInputEl.addEventListener("blur", () => this.actions.setTyping(false));
      this.chatInputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const txt = this.chatInputEl!.value.trim();
          if (txt) this.actions.send({ type: "CHAT", text: txt });
          this.chatInputEl!.value = "";
          this.chatInputEl!.blur();
        } else if (e.key === "Escape") {
          this.chatInputEl!.blur();
        }
      });
    }

    this.hudBottomLeft.querySelector("#btn-forage")?.addEventListener("click", () => {
      this.actions.send({ type: "FORAGE" });
    });
    this.hudBottomLeft.querySelectorAll(".inv-item").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.getAttribute("data-kind");
        if (k === "berries" || k === "cooked_food" || k === "water_flask") {
          this.actions.send({ type: "CONSUME_ITEM", kind: k });
        }
      });
    });
  }

  private barRow(label: string, valText: string, pct: number, color: string): string {
    const w = Math.max(0, Math.min(100, pct));
    return `
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:3px;font-size:10.5px;">
        <span style="width:42px;color:var(--muted);flex-shrink:0;">${label}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${w}%;background:${color};"></div></div>
        <span class="mono" style="min-width:56px;text-align:right;font-size:10px;white-space:nowrap;flex-shrink:0;">${valText}</span>
      </div>
    `;
  }

  private renderPrompt(you: EntitySnapshot, nearest: WorldStationSnapshot | null, distM: number): void {
    if (this.isCompactViewport()) {
      this.promptEl.style.display = "none";
      return;
    }
    if (you.interactingStationId) {
      this.promptEl.style.display = "block";
      this.promptEl.innerHTML = `<span class="badge badge-blue">S3 MICRO FOCUS</span> Press <b>[E]</b> to exit • World remains live`;
      return;
    }
    if (nearest && distM <= 3.0) {
      this.promptEl.style.display = "block";
      this.promptEl.innerHTML = `[E] S3 Micro Focus: <b>${this.esc(nearest.name)}</b> (${distM.toFixed(1)} m) &nbsp;•&nbsp; [B] Build &nbsp;•&nbsp; [L] Ledger`;
    } else {
      this.promptEl.style.display = "none";
    }
  }

  private renderS3Overlay(station: WorldStationSnapshot | null): void {
    if (!station) {
      this.s3El.style.display = "none";
      return;
    }
    this.s3El.style.display = "block";

    if (station.kind === "hearth" && station.hearth) {
      const h = station.hearth;
      const tempPct = Math.min(100, ((h.temperatureK - 270) / 700) * 100);
      const ignPct = ((WOOD_IGNITION_TEMP_K - 270) / 700) * 100;
      this.s3El.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span class="badge badge-amber">S3 MICRO HEARTH</span>
          <span class="badge ${h.ignited ? "badge-green" : "badge-red"}">${h.ignited ? "IGNITED" : "COLD / DAMP"}</span>
        </div>
        <h3 style="margin:0 0 8px 0;">${this.esc(station.name)}</h3>
        <div style="font-size:12px;margin-bottom:6px;">
          <div style="display:flex;justify-content:space-between;"><span>Temperature</span><b class="mono">${Math.round(h.temperatureK)} K (ign ${WOOD_IGNITION_TEMP_K} K)</b></div>
          <div style="position:relative;height:8px;background:rgba(255,255,255,0.12);border-radius:4px;margin:4px 0 8px 0;">
            <div style="width:${tempPct}%;height:100%;background:${h.ignited ? "#f0883e" : "#58a6ff"};border-radius:4px;"></div>
            <div style="position:absolute;left:${ignPct}%;top:-2px;bottom:-2px;width:2px;background:#fff;" title="573 K Ignition"></div>
          </div>
          <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Wood Moisture</span><b class="mono">${h.moisturePct.toFixed(1)}%</b></div>
          <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Fuel Mass</span><b class="mono">${h.fuelMassKg.toFixed(2)} kg</b></div>
          <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Burn Rate</span><b class="mono">${(h.burnRateKgPerS * 1000).toFixed(2)} g/s</b></div>
          <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Ash Conserved</span><b class="mono">${h.ashMassKg.toFixed(3)} kg</b></div>
          <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span>Radiant Output</span><b class="mono">${Math.round(h.radiantHeatWatts)} W</b></div>
          <div style="background:rgba(13,17,23,0.75);padding:7px;border-radius:6px;border:1px solid var(--border);margin-bottom:8px;">
            Cooking: <b>${h.cookingItem.toUpperCase()}</b> (${Math.round(Math.min(100, (h.cookProgress / 1.15) * 100))}%)
            <div style="font-size:10px;color:var(--muted);">raw → cooked (45%) → charred (115%)</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <button class="btn" id="s3-stoke">Stoke / Dry</button>
          <button class="btn" id="s3-add-wood">+1.2kg Wood</button>
          <button class="btn btn-amber" id="s3-ignite">Ignite</button>
          <button class="btn btn-primary" id="s3-food">${h.cookingItem === "none" ? "Cook Berries" : "Take Food"}</button>
        </div>
      `;
      this.s3El.querySelector("#s3-stoke")!.addEventListener("click", () => this.actions.send({ type: "S3_ACTION", stationId: station.id, action: "stoke" }));
      this.s3El.querySelector("#s3-add-wood")!.addEventListener("click", () => this.actions.send({ type: "S3_ACTION", stationId: station.id, action: "add_wood" }));
      this.s3El.querySelector("#s3-ignite")!.addEventListener("click", () => this.actions.send({ type: "S3_ACTION", stationId: station.id, action: "ignite" }));
      this.s3El.querySelector("#s3-food")!.addEventListener("click", () =>
        this.actions.send({
          type: "S3_ACTION",
          stationId: station.id,
          action: h.cookingItem === "none" ? "place_food" : "take_food"
        })
      );
      return;
    }

    if (station.kind === "craft_bench") {
      this.s3El.innerHTML = `
        <span class="badge badge-blue" style="margin-bottom:8px;">S3 CRAFT BENCH</span>
        <h3 style="margin:0 0 8px 0;">${this.esc(station.name)}</h3>
        <button class="btn btn-primary" style="width:100%;" id="s3-craft">Craft Flint Tool (1 Wood)</button>
      `;
      this.s3El.querySelector("#s3-craft")!.addEventListener("click", () =>
        this.actions.send({ type: "S3_ACTION", stationId: station.id, action: "craft_tool" })
      );
      return;
    }

    if (station.kind === "precision_range") {
      this.s3El.innerHTML = `
        <span class="badge badge-blue" style="margin-bottom:8px;">S3 PRECISION RANGE</span>
        <h3 style="margin:0 0 8px 0;">${this.esc(station.name)}</h3>
        <p style="font-size:11px;color:var(--muted);">Aim accuracy feeds directly into your SkillProfile moving average for Shadow Bot handoff.</p>
        <button class="btn btn-primary" style="width:100%;" id="s3-shot">Fire Practice Shot</button>
      `;
      this.s3El.querySelector("#s3-shot")!.addEventListener("click", () =>
        this.actions.send({ type: "S3_ACTION", stationId: station.id, action: "precision_shot", timing: 0.65 + Math.random() * 0.3 })
      );
    }
  }

  private renderLedger(): void {
    const reportsHtml = this.ledgerData.reports
      .slice(0, 12)
      .map(
        (r) => `
      <div style="background:rgba(13,17,23,0.75);border:1px solid var(--border);border-radius:7px;padding:8px;margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;font-size:11px;gap:6px;flex-wrap:wrap;">
          <b>${r.id} • ${r.statute}</b>
          <span class="badge badge-red">${r.penalty} (${r.penaltyAmount})</span>
        </div>
        <div style="font-size:12px;margin-top:2px;">${this.esc(r.summary)}</div>
        <div style="font-size:10px;color:var(--muted);">Witness: ${this.esc(r.witnessName)} [${r.witnessKind}] at ${r.distanceM} m</div>
      </div>`
      )
      .join("");

    this.ledgerEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;">Town Legal Ledger</h2>
          <div style="color:var(--muted);font-size:11px;">Witness-evidence only • Zero omniscient police • Unclaimed Forest is lawless</div>
        </div>
        <button class="btn" id="btn-close-ledger">Close [L]</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:12px;">
        ${FOUNDERS_STATUTES.map(
          (s) => `<div style="background:rgba(13,17,23,0.75);border:1px solid var(--border);border-radius:7px;padding:8px;">
            <div style="font-weight:700;font-size:11px;color:#f2cc60;">${s.code}</div>
            <div style="font-size:11px;">${s.title}</div>
          </div>`
        ).join("")}
      </div>
      <div style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap;">
        <button class="btn btn-amber" id="btn-test-theft">Test Theft Here</button>
        <button class="btn btn-danger" id="btn-test-assault">Test Assault Here</button>
      </div>
      <div style="font-size:11px;font-weight:700;color:var(--muted);margin-bottom:6px;">WITNESS REPORTS (${this.ledgerData.reports.length})</div>
      ${reportsHtml || `<div style="color:var(--muted);font-size:12px;">No witness reports filed yet.</div>`}
    `;
    this.ledgerEl.querySelector("#btn-close-ledger")!.addEventListener("click", () => this.toggleLedger());
    this.ledgerEl.querySelector("#btn-test-theft")!.addEventListener("click", () => {
      this.actions.send({ type: "COMMIT_TEST_CRIME", statute: "THEFT" });
      setTimeout(() => this.actions.send({ type: "OPEN_LEDGER" }), 120);
    });
    this.ledgerEl.querySelector("#btn-test-assault")!.addEventListener("click", () => {
      this.actions.send({ type: "COMMIT_TEST_CRIME", statute: "ASSAULT" });
      setTimeout(() => this.actions.send({ type: "OPEN_LEDGER" }), 120);
    });
  }

  private renderInspector(): void {
    const snap = this.lastSnapshot;
    const you = snap?.entities.find((e) => e.id === snap.youId);
    const cell = snap?.activeCell;
    this.inspectorEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span class="badge badge-blue">ENGINEERING INSPECTOR [TAB]</span>
        <button class="btn" id="btn-close-insp" style="padding:2px 6px;font-size:10px;">×</button>
      </div>
      <div class="mono" style="font-size:10px;background:rgba(13,17,23,0.75);padding:7px;border-radius:6px;border:1px solid var(--border);margin-bottom:8px;">
        <div><b>Pos i64:</b> ${you ? formatCoordMm(deserializeVec3i64(you.pos)) : "N/A"}</div>
        <div><b>Origin:</b> ${this.latestOriginOffset}</div>
        <div><b>Tick:</b> ${snap?.tick ?? 0} • S0:${snap?.scaleCounts.s0 ?? 1} S1A:${snap?.scaleCounts.s1Active ?? 0} S1C:${snap?.scaleCounts.s1Cold ?? 0} S2:${snap?.scaleCounts.s2 ?? 0} S3:${snap?.scaleCounts.s3 ?? 0}</div>
      </div>
      <div style="font-size:11px;background:rgba(13,17,23,0.75);padding:7px;border-radius:6px;border:1px solid var(--border);margin-bottom:8px;">
        <div style="font-weight:700;margin-bottom:3px;">S1 Cell: ${cell?.cellId ?? "N/A"}</div>
        <div>Fertility: <b>${cell ? (cell.soilFertility * 100).toFixed(1) : "--"}%</b> • Trees: <b>${cell ? cell.treeBiomass.toFixed(0) : "--"} kg</b></div>
        <div>Forage: <b>${cell ? cell.forageDensity.toFixed(1) : "--"} kg</b> • Wildlife: <b>${cell ? cell.wildlifePop.toFixed(1) : "--"}</b></div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">
        <button class="btn" id="dbg-spawn-child">Spawn AI Child</button>
        <button class="btn btn-primary" id="dbg-ff-child">FF Child Mature</button>
        <button class="btn" id="dbg-cold">6h COLD Catch-Up</button>
        <button class="btn btn-danger" id="dbg-death">Test Permadeath</button>
      </div>
    `;
    this.inspectorEl.querySelector("#btn-close-insp")!.addEventListener("click", () => this.toggleInspector());
    this.inspectorEl.querySelector("#dbg-spawn-child")!.addEventListener("click", () => this.actions.send({ type: "DEBUG_ACTION", action: "SPAWN_CHILD" }));
    this.inspectorEl.querySelector("#dbg-ff-child")!.addEventListener("click", () => this.actions.send({ type: "DEBUG_ACTION", action: "FAST_FORWARD_CHILD" }));
    this.inspectorEl.querySelector("#dbg-cold")!.addEventListener("click", () => this.actions.send({ type: "DEBUG_ACTION", action: "FAST_FORWARD_COLD" }));
    this.inspectorEl.querySelector("#dbg-death")!.addEventListener("click", () => this.actions.send({ type: "DEBUG_ACTION", action: "FORCE_DEATH_TEST" }));
  }

  private formatClock(dayFraction: number): string {
    const mins = Math.floor(dayFraction * 24 * 60);
    const hh = String(Math.floor(mins / 60) % 24).padStart(2, "0");
    const mm = String(mins % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  private esc(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
  }
}
