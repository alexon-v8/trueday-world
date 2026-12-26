/**
 * Procedural WebAudio Synthesizer (zero audio asset files).
 * Generates footsteps, stress-scaled heartbeat, campfire crackle, wood chop,
 * and wind fading cleanly to silent vacuum at orbital altitude.
 */
export class TrueDayAudio {
  private ctx: AudioContext | null = null;
  private windGain: GainNode | null = null;
  private fireGain: GainNode | null = null;
  private stepAccum = 0;
  private beatAccum = 0;
  private enabled = false;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.enabled = true;
      this.setupAmbience();
    } catch {
      this.enabled = false;
    }
  }

  private setupAmbience(): void {
    if (!this.ctx) return;
    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

    // Wind loop
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = noiseBuffer;
    windSrc.loop = true;
    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 340;
    windFilter.Q.value = 1.4;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(windFilter).connect(this.windGain).connect(this.ctx.destination);
    windSrc.start();

    // Hearth crackle loop
    const fireSrc = this.ctx.createBufferSource();
    fireSrc.buffer = noiseBuffer;
    fireSrc.loop = true;
    const fireFilter = this.ctx.createBiquadFilter();
    fireFilter.type = "lowpass";
    fireFilter.frequency.value = 620;
    this.fireGain = this.ctx.createGain();
    this.fireGain.gain.value = 0;
    fireSrc.connect(fireFilter).connect(this.fireGain).connect(this.ctx.destination);
    fireSrc.start();
  }

  public update(dtS: number, params: {
    altitudeM: number;
    stress: number;
    heartRateBpm: number;
    isMoving: boolean;
    isSprinting: boolean;
    nearestFireDistM: number;
  }): void {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;

    const now = this.ctx.currentTime;
    // Wind fades cleanly to silent vacuum in space
    const atmo = Math.exp(-Math.max(0, params.altitudeM) / 1400);
    if (this.windGain) {
      this.windGain.gain.setTargetAtTime(0.028 * atmo, now, 0.25);
    }
    if (this.fireGain) {
      const fireVol = params.nearestFireDistM < 14 ? (1 - params.nearestFireDistM / 14) * 0.045 : 0;
      this.fireGain.gain.setTargetAtTime(fireVol, now, 0.18);
    }

    // Footsteps
    if (params.isMoving && params.altitudeM < 2.0) {
      this.stepAccum += dtS * (params.isSprinting ? 2.6 : 1.7);
      if (this.stepAccum >= 0.65) {
        this.stepAccum = 0;
        this.playStep();
      }
    }

    // Heartbeat scaled by stress & BPM
    if (params.stress > 38) {
      const interval = Math.max(0.35, 60 / Math.max(60, params.heartRateBpm));
      this.beatAccum += dtS;
      if (this.beatAccum >= interval) {
        this.beatAccum = 0;
        this.playHeartbeat(Math.min(0.18, (params.stress - 35) / 360));
      }
    }
  }

  private playStep(): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(92 + Math.random() * 24, this.ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(38, this.ctx.currentTime + 0.07);
    gain.gain.setValueAtTime(0.045, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.08);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + 0.09);
  }

  private playHeartbeat(vol: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const pulse = (offset: number, freq: number, amp: number) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t + offset);
      osc.frequency.exponentialRampToValueAtTime(32, t + offset + 0.1);
      gain.gain.setValueAtTime(amp, t + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.11);
      osc.connect(gain).connect(this.ctx.destination);
      osc.start(t + offset);
      osc.stop(t + offset + 0.12);
    };
    pulse(0, 66, vol);
    pulse(0.16, 54, vol * 0.72);
  }

  public playChop(): void {
    if (!this.ctx || this.ctx.state !== "running") return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(160, this.ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(52, this.ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.07, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.1);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + 0.11);
  }
}
