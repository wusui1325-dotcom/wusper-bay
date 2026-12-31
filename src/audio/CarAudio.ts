import { VehicleTelemetry } from '../physics/VehiclePhysics';

export class CarAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  // Dual-layer motorsport powertrain synth (warm harmonic rumble + induction whine)
  private engOscMain: OscillatorNode | null = null;
  private engOscSub: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engGain: GainNode | null = null;

  // Tire screech / rubber scrub layer
  private skidFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;

  // Nitrous turbine rush layer
  private n2oFilter: BiquadFilterNode | null = null;
  private n2oGain: GainNode | null = null;

  public enabled = true;
  private initialized = false;

  public init(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.enabled ? 0.32 : 0.0;
      this.masterGain.connect(this.ctx.destination);

      // 1) Engine Harmonic Layer
      this.engOscMain = this.ctx.createOscillator();
      this.engOscMain.type = 'sawtooth';
      this.engOscMain.frequency.value = 55;

      this.engOscSub = this.ctx.createOscillator();
      this.engOscSub.type = 'triangle';
      this.engOscSub.frequency.value = 27.5;

      this.engFilter = this.ctx.createBiquadFilter();
      this.engFilter.type = 'lowpass';
      this.engFilter.frequency.value = 240;
      this.engFilter.Q.value = 2.4;

      this.engGain = this.ctx.createGain();
      this.engGain.gain.value = 0.08;

      this.engOscMain.connect(this.engFilter);
      this.engOscSub.connect(this.engFilter);
      this.engFilter.connect(this.engGain);
      this.engGain.connect(this.masterGain);

      this.engOscMain.start();
      this.engOscSub.start();

      // Shared white noise buffer for tire screech & nitrous jet
      const bufSize = this.ctx.sampleRate * 2;
      const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        ch[i] = Math.random() * 2 - 1;
      }

      // 2) Tire Screech Layer
      const skidNoise = this.ctx.createBufferSource();
      skidNoise.buffer = noiseBuf;
      skidNoise.loop = true;

      this.skidFilter = this.ctx.createBiquadFilter();
      this.skidFilter.type = 'bandpass';
      this.skidFilter.frequency.value = 1180;
      this.skidFilter.Q.value = 6.2;

      this.skidGain = this.ctx.createGain();
      this.skidGain.gain.value = 0;

      skidNoise.connect(this.skidFilter);
      this.skidFilter.connect(this.skidGain);
      this.skidGain.connect(this.masterGain);
      skidNoise.start();

      // 3) Nitrous Oxide (N2O) Jet Rush Layer
      const n2oNoise = this.ctx.createBufferSource();
      n2oNoise.buffer = noiseBuf;
      n2oNoise.loop = true;

      this.n2oFilter = this.ctx.createBiquadFilter();
      this.n2oFilter.type = 'bandpass';
      this.n2oFilter.frequency.value = 680;
      this.n2oFilter.Q.value = 1.6;

      this.n2oGain = this.ctx.createGain();
      this.n2oGain.gain.value = 0;

      n2oNoise.connect(this.n2oFilter);
      this.n2oFilter.connect(this.n2oGain);
      this.n2oGain.connect(this.masterGain);
      n2oNoise.start();

      this.initialized = true;
    } catch {
      // Audio unavailable
    }
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(on ? 0.32 : 0.0, this.ctx.currentTime, 0.05);
    }
  }

  public update(t: VehicleTelemetry): void {
    if (!this.initialized || !this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;

    const rpmNorm = Math.max(0, Math.min(1, (t.rpm - 900) / 7100));
    const load = Math.max(t.throttle, t.nitrousActive ? 1.0 : 0);

    // Engine fundamental & harmonic cutoff
    const baseHz = 46 + rpmNorm * 175 + (t.nitrousActive ? 22 : 0);
    this.engOscMain?.frequency.setTargetAtTime(baseHz, now, 0.03);
    this.engOscSub?.frequency.setTargetAtTime(baseHz * 0.5, now, 0.03);
    this.engFilter?.frequency.setTargetAtTime(220 + rpmNorm * 1150 + load * 650, now, 0.04);
    this.engGain?.gain.setTargetAtTime(0.06 + load * 0.14 + rpmNorm * 0.07, now, 0.04);

    // Tire slip screech
    const slip = t.speedKmh > 12 ? Math.max(0, Math.min(1, (t.tireSlipMax - 0.25) / 0.7)) : 0;
    const onConcrete = t.wheels[2].surface === 'concrete';
    this.skidFilter?.frequency.setTargetAtTime(
      onConcrete ? 820 + slip * 260 : 1080 + slip * 480,
      now,
      0.04
    );
    this.skidFilter?.Q.setTargetAtTime(onConcrete ? 2.8 : 6.4, now, 0.05);
    this.skidGain?.gain.setTargetAtTime(slip * 0.24, now, 0.04);

    // N2O turbine jet roar
    this.n2oFilter?.frequency.setTargetAtTime(t.nitrousActive ? 740 + rpmNorm * 520 : 400, now, 0.06);
    this.n2oGain?.gain.setTargetAtTime(t.nitrousActive ? 0.34 : 0.0, now, 0.05);
  }

  public playImpact(speed: number, isHeavy: boolean): void {
    if (!this.initialized || !this.ctx || !this.masterGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    const intensity = Math.max(0.12, Math.min(1.0, speed / (isHeavy ? 18 : 14)));

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isHeavy ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isHeavy ? 115 : 210, now);
    osc.frequency.exponentialRampToValueAtTime(isHeavy ? 32 : 72, now + (isHeavy ? 0.24 : 0.11));

    gain.gain.setValueAtTime(intensity * (isHeavy ? 0.65 : 0.32), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isHeavy ? 0.28 : 0.13));

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }
}
