/**
 * Input Controller:
 *  - Pointer-lock WASD + mouse look (never locked by PsychologyState.stress)
 *  - Context keys: E (S3 Focus / Forage), B (Build Hearth/Shelter), F (Orbit Ascent),
 *    L (Town Legal Ledger), Tab (Engineering Inspector), Enter (Proximity Chat)
 */
export interface InputState {
  forward: number;
  strafe: number;
  yaw: number;
  pitch: number;
  sprint: boolean;
  jump: boolean;
  orbitMode: boolean;
}

export interface InputCallbacks {
  onInteract: () => void;
  onBuild: () => void;
  onToggleLedger: () => void;
  onToggleInspector: () => void;
  onFocusChat: () => void;
  onOrbitToggle: (enabled: boolean) => void;
  onForage: () => void;
  onUnlockAudio: () => void;
}

export class InputController {
  private keys = new Set<string>();
  public yaw = 0;
  public pitch = -0.08;
  public orbitMode = false;
  private jumpQueued = false;
  private disabledForTyping = false;
  private isDragging = false;
  private lastX = 0;
  private lastY = 0;

  constructor(private dom: HTMLElement, private cb: InputCallbacks) {
    this.bind();
  }

  public setTyping(typing: boolean): void {
    this.disabledForTyping = typing;
    if (typing) this.keys.clear();
  }

  public toggleOrbit(): void {
    this.orbitMode = !this.orbitMode;
    this.cb.onOrbitToggle(this.orbitMode);
  }

  private bind(): void {
    window.addEventListener("keydown", (e) => {
      this.cb.onUnlockAudio();
      if (e.code === "Tab") {
        e.preventDefault();
        this.cb.onToggleInspector();
        return;
      }
      if (this.disabledForTyping) return;
      if (e.code === "Enter") {
        e.preventDefault();
        this.cb.onFocusChat();
        return;
      }
      if (e.repeat && ["KeyE", "KeyB", "KeyF", "KeyL", "KeyG"].includes(e.code)) return;

      this.keys.add(e.code);
      if (e.code === "Space") this.jumpQueued = true;
      if (e.code === "KeyE") this.cb.onInteract();
      if (e.code === "KeyB") this.cb.onBuild();
      if (e.code === "KeyF") this.toggleOrbit();
      if (e.code === "KeyL") this.cb.onToggleLedger();
      if (e.code === "KeyG") this.cb.onForage();
    });

    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
    });

    // Pointer lock OR fallback click-drag look so headless/touch/sandboxed browsers work smoothly
    this.dom.addEventListener("mousedown", (e) => {
      this.cb.onUnlockAudio();
      if (e.button === 0 && !this.disabledForTyping) {
        this.isDragging = true;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        if (document.pointerLockElement !== this.dom && this.dom.requestPointerLock) {
          try {
            this.dom.requestPointerLock();
          } catch {
            // fallback drag remains active
          }
        }
      }
    });

    window.addEventListener("mouseup", () => {
      this.isDragging = false;
    });

    window.addEventListener("mousemove", (e) => {
      if (this.disabledForTyping) return;
      let dx = 0;
      let dy = 0;
      if (document.pointerLockElement === this.dom) {
        dx = e.movementX;
        dy = e.movementY;
      } else if (this.isDragging) {
        dx = e.clientX - this.lastX;
        dy = e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      } else {
        return;
      }
      this.yaw -= dx * 0.0024;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - dy * 0.0024));
    });
  }

  public getState(): InputState {
    if (this.disabledForTyping) {
      return {
        forward: 0,
        strafe: 0,
        yaw: this.yaw,
        pitch: this.pitch,
        sprint: false,
        jump: false,
        orbitMode: this.orbitMode
      };
    }
    const forward = (this.keys.has("KeyW") || this.keys.has("ArrowUp") ? 1 : 0) - (this.keys.has("KeyS") || this.keys.has("ArrowDown") ? 1 : 0);
    const strafe = (this.keys.has("KeyD") || this.keys.has("ArrowRight") ? 1 : 0) - (this.keys.has("KeyA") || this.keys.has("ArrowLeft") ? 1 : 0);
    const sprint = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    const jump = this.jumpQueued;
    this.jumpQueued = false;
    return {
      forward,
      strafe,
      yaw: this.yaw,
      pitch: this.pitch,
      sprint,
      jump,
      orbitMode: this.orbitMode
    };
  }
}
