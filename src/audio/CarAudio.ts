/**
 * Physically-inspired procedural Web Audio engine for Tesla Model 3 Dual-Motor EV
 * Generates:
 *  - Electric inverter & permanent-magnet motor harmonic whine (torque & speed responsive)
 *  - Tire-on-asphalt rolling road texture (band-shaped pink noise)
 *  - Aerodynamic wind rush at highway speeds
 *  - Lateral-slip tire scrub / drift squeal
 *  - Damped impact thud on barrier contact
 */
export class CarAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private motorOsc1: OscillatorNode | null = null;
  private motorOsc2: OscillatorNode | null = null;
  private motorGain: GainNode | null = null;
  private motorFilter: BiquadFilterNode | null = null;

  private roadGain: GainNode | null = null;
  private roadFilter: BiquadFilterNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;

  private squealGain: GainNode | null = null;
  private squealFilter: BiquadFilterNode | null = null;

  public enabled = true;
  private initialized = false;

  public init(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.enabled ? 0.42 : 0.0;
    master.connect(ctx.destination);
    this.masterGain = master;

    // 1) EV Dual-Motor Harmonic Whine
    const motorFilter = ctx.createBiquadFilter();
    motorFilter.type = 'bandpass';
    motorFilter.frequency.value = 420;
    motorFilter.Q.value = 2.4;

    const motorGain = ctx.createGain();
    motorGain.gain.value = 0.001;

    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = 120;

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 240;

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.25;

    osc1.connect(motorFilter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(motorFilter);
    motorFilter.connect(motorGain);
    motorGain.connect(master);

    osc1.start();
    osc2.start();

    this.motorOsc1 = osc1;
    this.motorOsc2 = osc2;
    this.motorFilter = motorFilter;
    this.motorGain = motorGain;

    // Create shared pink-ish noise buffer (2 seconds loop)
    const sampleRate = ctx.sampleRate;
    const len = sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, len, sampleRate);
    const data = noiseBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
      b6 = white * 0.115926;
    }

    // 2) Tire-on-Asphalt Road Rolling Rumble
    const roadSrc = ctx.createBufferSource();
    roadSrc.buffer = noiseBuf;
    roadSrc.loop = true;
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'lowpass';
    roadFilter.frequency.value = 260;
    const roadGain = ctx.createGain();
    roadGain.gain.value = 0.001;
    roadSrc.connect(roadFilter);
    roadFilter.connect(roadGain);
    roadGain.connect(master);
    roadSrc.start();
    this.roadFilter = roadFilter;
    this.roadGain = roadGain;

    // 3) Aerodynamic Wind Rush
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = noiseBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 650;
    windFilter.Q.value = 0.9;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.001;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // 4) Tire Drift / Brake Squeal
    const squealSrc = ctx.createBufferSource();
    squealSrc.buffer = noiseBuf;
    squealSrc.loop = true;
    const squealFilter = ctx.createBiquadFilter();
    squealFilter.type = 'bandpass';
    squealFilter.frequency.value = 1320;
    squealFilter.Q.value = 14.0;
    const squealGain = ctx.createGain();
    squealGain.gain.value = 0.0001;
    squealSrc.connect(squealFilter);
    squealFilter.connect(squealGain);
    squealGain.connect(master);
    squealSrc.start();
    this.squealFilter = squealFilter;
    this.squealGain = squealGain;

    this.initialized = true;
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(on ? 0.42 : 0.0, this.ctx.currentTime, 0.06);
    }
  }

  public update(speedKmh: number, torqueLoad: number, tireSlip: number): void {
    if (!this.initialized || !this.ctx || !this.enabled) return;
    if (this.ctx.state === 'suspended') return;

    const now = this.ctx.currentTime;
    const speedNorm = Math.min(1, Math.abs(speedKmh) / 240);
    const loadAbs = Math.min(1, Math.abs(torqueLoad));

    // EV motor whine frequency climbs smoothly with wheel RPM
    const baseFreq = 110 + speedNorm * 690 + loadAbs * 45;
    this.motorOsc1!.frequency.setTargetAtTime(baseFreq, now, 0.04);
    this.motorOsc2!.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.04);
    this.motorFilter!.frequency.setTargetAtTime(baseFreq * 1.45, now, 0.05);
    const motorVol = (0.012 + loadAbs * 0.095 + speedNorm * 0.055) * Math.min(1, Math.abs(speedKmh) / 8 + loadAbs * 0.5);
    this.motorGain!.gain.setTargetAtTime(motorVol, now, 0.05);

    // Asphalt tire rolling noise
    const roadVol = Math.pow(speedNorm, 0.85) * 0.52;
    this.roadGain!.gain.setTargetAtTime(roadVol, now, 0.06);
    this.roadFilter!.frequency.setTargetAtTime(160 + speedNorm * 720, now, 0.08);

    // High-speed aerodynamic wind rush
    const windFactor = Math.max(0, (Math.abs(speedKmh) - 55) / 185);
    this.windGain!.gain.setTargetAtTime(windFactor * windFactor * 0.48, now, 0.08);
    this.windFilter!.frequency.setTargetAtTime(420 + windFactor * 900, now, 0.1);

    // Tire scrub / drift squeal
    const slipClamped = Math.max(0, Math.min(1, (tireSlip - 0.18) * 1.45));
    const squealVol = slipClamped * Math.min(1, Math.abs(speedKmh) / 18) * 0.24;
    this.squealGain!.gain.setTargetAtTime(squealVol, now, 0.04);
    this.squealFilter!.frequency.setTargetAtTime(1180 + slipClamped * 320, now, 0.05);
  }

  public playImpact(strength: number): void {
    if (!this.initialized || !this.ctx || !this.enabled || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.18);
    g.gain.setValueAtTime(Math.min(0.45, strength * 0.35), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.23);
  }
}
