/**
 * Input Controller (Desktop + Mobile Touch):
 *  - Desktop: Pointer-lock WASD + mouse look + drag fallback (never locked by stress)
 *  - Mobile / Touch: Auto-detected left virtual joystick + right screen touch look
 *    + compact action buttons (Jump, E, B, F, Sprint).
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
  public readonly isTouchDevice: boolean;

  private jumpQueued = false;
  private disabledForTyping = false;
  private isDragging = false;
  private lastX = 0;
  private lastY = 0;

  // Touch joystick & look state
  private touchForward = 0;
  private touchStrafe = 0;
  private touchSprint = false;
  private joyTouchId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private lookTouchId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private inWorld = false;

  private touchOverlayEl: HTMLElement | null;
  private joyZoneEl: HTMLElement | null;
  private joyBaseEl: HTMLElement | null;
  private joyKnobEl: HTMLElement | null;

  constructor(private dom: HTMLElement, private cb: InputCallbacks) {
    this.isTouchDevice =
      (typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(pointer: coarse)").matches) ||
      "ontouchstart" in window ||
      navigator.maxTouchPoints > 0;

    this.touchOverlayEl = document.getElementById("touch-controls");
    this.joyZoneEl = document.getElementById("touch-joystick-zone");
    this.joyBaseEl = document.getElementById("touch-joystick-base");
    this.joyKnobEl = document.getElementById("touch-joystick-knob");

    this.bindDesktop();
    this.bindTouch();
  }

  public setInWorld(inWorld: boolean): void {
    this.inWorld = inWorld;
    if (this.touchOverlayEl) {
      this.touchOverlayEl.style.display = inWorld && this.isTouchDevice ? "block" : "none";
    }
    if (!inWorld) {
      this.touchForward = 0;
      this.touchStrafe = 0;
      this.joyTouchId = null;
      this.lookTouchId = null;
      if (this.joyBaseEl) this.joyBaseEl.classList.remove("active");
      if (this.joyKnobEl) this.joyKnobEl.style.transform = "translate(0px, 0px)";
    }
  }

  public setTyping(typing: boolean): void {
    this.disabledForTyping = typing;
    if (typing) {
      this.keys.clear();
      this.touchForward = 0;
      this.touchStrafe = 0;
    }
  }

  public toggleOrbit(): void {
    this.orbitMode = !this.orbitMode;
    this.cb.onOrbitToggle(this.orbitMode);
  }

  private bindDesktop(): void {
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

    this.dom.addEventListener("mousedown", (e) => {
      this.cb.onUnlockAudio();
      if (e.button === 0 && !this.disabledForTyping) {
        this.isDragging = true;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        if (!this.isTouchDevice && document.pointerLockElement !== this.dom && this.dom.requestPointerLock) {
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

  private bindTouch(): void {
    const maxRadius = 46;

    if (this.joyZoneEl && this.joyBaseEl && this.joyKnobEl) {
      this.joyZoneEl.addEventListener(
        "touchstart",
        (e) => {
          this.cb.onUnlockAudio();
          if (!this.inWorld || this.disabledForTyping || this.joyTouchId !== null) return;
          const t = e.changedTouches[0];
          const rect = this.joyZoneEl!.getBoundingClientRect();
          this.joyTouchId = t.identifier;
          this.joyOriginX = t.clientX;
          this.joyOriginY = t.clientY;
          this.joyBaseEl!.classList.add("active");
          this.joyBaseEl!.style.left = `${t.clientX - rect.left}px`;
          this.joyBaseEl!.style.top = `${t.clientY - rect.top}px`;
          this.joyBaseEl!.style.bottom = "auto";
          this.joyKnobEl!.style.transform = `translate(0px, 0px)`;
          e.preventDefault();
        },
        { passive: false }
      );

      this.joyZoneEl.addEventListener(
        "touchmove",
        (e) => {
          if (this.joyTouchId === null) return;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (t.identifier !== this.joyTouchId) continue;
            const dx = t.clientX - this.joyOriginX;
            const dy = t.clientY - this.joyOriginY;
            const dist = Math.hypot(dx, dy);
            const clamped = Math.min(maxRadius, dist);
            const nx = dist > 0.01 ? dx / dist : 0;
            const ny = dist > 0.01 ? dy / dist : 0;
            this.joyKnobEl!.style.transform = `translate(${nx * clamped}px, ${ny * clamped}px)`;
            const mag = clamped / maxRadius;
            this.touchStrafe = nx * mag;
            this.touchForward = -ny * mag;
            e.preventDefault();
          }
        },
        { passive: false }
      );

      const endJoy = (e: TouchEvent) => {
        for (let i = 0; i < e.changedTouches.length; i++) {
          if (e.changedTouches[i].identifier === this.joyTouchId) {
            this.joyTouchId = null;
            this.touchForward = 0;
            this.touchStrafe = 0;
            this.joyBaseEl!.classList.remove("active");
            this.joyBaseEl!.style.left = "78px";
            this.joyBaseEl!.style.top = "auto";
            this.joyBaseEl!.style.bottom = "62px";
            this.joyKnobEl!.style.transform = "translate(0px, 0px)";
          }
        }
      };
      this.joyZoneEl.addEventListener("touchend", endJoy);
      this.joyZoneEl.addEventListener("touchcancel", endJoy);
    }

    // Right-side touch camera look on the 3D canvas
    this.dom.addEventListener(
      "touchstart",
      (e) => {
        this.cb.onUnlockAudio();
        if (!this.inWorld || this.disabledForTyping || this.lookTouchId !== null) return;
        const t = e.changedTouches[0];
        this.lookTouchId = t.identifier;
        this.lookLastX = t.clientX;
        this.lookLastY = t.clientY;
      },
      { passive: true }
    );

    this.dom.addEventListener(
      "touchmove",
      (e) => {
        if (this.lookTouchId === null) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier !== this.lookTouchId) continue;
          const dx = t.clientX - this.lookLastX;
          const dy = t.clientY - this.lookLastY;
          this.lookLastX = t.clientX;
          this.lookLastY = t.clientY;
          this.yaw -= dx * 0.0046;
          this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - dy * 0.0042));
          e.preventDefault();
        }
      },
      { passive: false }
    );

    const endLook = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.lookTouchId) {
          this.lookTouchId = null;
        }
      }
    };
    this.dom.addEventListener("touchend", endLook);
    this.dom.addEventListener("touchcancel", endLook);

    // Compact action buttons
    const bindBtn = (id: string, fn: () => void) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.cb.onUnlockAudio();
        fn();
      });
    };
    bindBtn("tc-interact", () => this.cb.onInteract());
    bindBtn("tc-jump", () => {
      this.jumpQueued = true;
    });
    bindBtn("tc-build", () => this.cb.onBuild());
    bindBtn("tc-orbit", () => this.toggleOrbit());

    const sprintBtn = document.getElementById("tc-sprint");
    if (sprintBtn) {
      sprintBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.touchSprint = !this.touchSprint;
        sprintBtn.classList.toggle("active", this.touchSprint);
      });
    }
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
    const kbFwd =
      (this.keys.has("KeyW") || this.keys.has("ArrowUp") ? 1 : 0) -
      (this.keys.has("KeyS") || this.keys.has("ArrowDown") ? 1 : 0);
    const kbStrafe =
      (this.keys.has("KeyD") || this.keys.has("ArrowRight") ? 1 : 0) -
      (this.keys.has("KeyA") || this.keys.has("ArrowLeft") ? 1 : 0);

    const forward = Math.abs(this.touchForward) > 0.05 ? this.touchForward : kbFwd;
    const strafe = Math.abs(this.touchStrafe) > 0.05 ? this.touchStrafe : kbStrafe;
    const joyMag = Math.hypot(this.touchForward, this.touchStrafe);
    const sprint =
      this.keys.has("ShiftLeft") ||
      this.keys.has("ShiftRight") ||
      this.touchSprint ||
      joyMag > 0.9;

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
