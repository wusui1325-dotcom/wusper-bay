import { VehicleTelemetry } from '../physics/VehiclePhysics';

/**
 * Multi-Layer Motorsport Acoustic & DSP Engine
 * - 6-layer synchronized powertrain (sub exhaust lope, dual-bank Fourier harmonic chorus,
 *   warm asymmetric tube saturation, dual exhaust body formants, throttle air-intake roar,
 *   precision drivetrain whine, gear-shift transients & lift-off overrun exhaust crackles)
 * - 4-band organic tire scrub & dual-formant warbling drift screech
 * - Surface-aware rolling road rumble (asphalt / concrete / steel ramp) & suspension bump thuds
 * - Speed-cubed aerodynamic wind rush
 * - Layered N2O ignition boom, sub-burner roar & release purge flutter
 * - Multi-body metallic & rubber collision synthesis
 * - Procedural open-proving-ground early-reflection reverb + dynamic Cockpit vs Exterior acoustic filtering
 */
export class CarAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private perspectiveFilter: BiquadFilterNode | null = null;
  private cabinBassShelf: BiquadFilterNode | null = null;
  private reverbSend: GainNode | null = null;

  // Shared pre-generated noise buffers (white, pink, brown)
  private whiteBuf: AudioBuffer | null = null;
  private pinkBuf: AudioBuffer | null = null;
  private brownBuf: AudioBuffer | null = null;

  // 1) 6-Layer Powertrain Engine nodes
  private engSubOsc: OscillatorNode | null = null;
  private engBankA: OscillatorNode | null = null;
  private engBankB: OscillatorNode | null = null;
  private engFifthOsc: OscillatorNode | null = null;
  private engOctOsc: OscillatorNode | null = null;
  private engLopeLfo: OscillatorNode | null = null;
  private engLopeDepth: GainNode | null = null;
  private engDriveGain: GainNode | null = null;
  private engSubFilter: BiquadFilterNode | null = null;
  private engSubGain: GainNode | null = null;
  private engBodyFormant: BiquadFilterNode | null = null;
  private engBarkFilter: BiquadFilterNode | null = null;
  private engBarkGain: GainNode | null = null;
  private engIntakeFilter: BiquadFilterNode | null = null;
  private engIntakeGain: GainNode | null = null;
  private engGearOsc: OscillatorNode | null = null;
  private engGearFilter: BiquadFilterNode | null = null;
  private engGearGain: GainNode | null = null;
  private engMasterGain: GainNode | null = null;

  // 2) 4-Band Tire Scrub & Dual-Formant Warble Screech
  private tireScrubFilter: BiquadFilterNode | null = null;
  private tireScrubGain: GainNode | null = null;
  private tireSquealF1: BiquadFilterNode | null = null;
  private tireSquealF2: BiquadFilterNode | null = null;
  private tireSquealGain: GainNode | null = null;
  private tireWarbleLfo: OscillatorNode | null = null;
  private tireWarbleDepth: GainNode | null = null;
  private tireHissFilter: BiquadFilterNode | null = null;
  private tireHissGain: GainNode | null = null;

  // 3) Road Surface Rumble & High-Speed Aerodynamic Wind
  private roadLowFilter: BiquadFilterNode | null = null;
  private roadLowGain: GainNode | null = null;
  private roadTexFilter: BiquadFilterNode | null = null;
  private roadTexGain: GainNode | null = null;
  private windLowFilter: BiquadFilterNode | null = null;
  private windHighFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  // 4) Layered N2O Burner + Jet Rush
  private n2oSubFilter: BiquadFilterNode | null = null;
  private n2oJetFilter: BiquadFilterNode | null = null;
  private n2oGain: GainNode | null = null;

  // Dynamic state tracking for transient events (gear shifts, lift-off pops, N2O ignition/purge, bumps)
  private isCockpit = false;
  private prevGearIndex = 1;
  private prevThrottle = 0;
  private prevNitrous = false;
  private prevComps: [number, number, number, number] = [0, 0, 0, 0];
  private overrunTimer = 0;
  private bumpCooldown = 0;
  private lastUpdateTime = 0;

  public enabled = true;
  private initialized = false;

  /**
   * Build warm asymmetric tube/exhaust waveshaper curve (rich 2nd+3rd harmonics, zero harsh digital clipping).
   */
  private createWarmSaturationCurve(amount = 2.6): Float32Array<ArrayBuffer> {
    const n = 2048;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      // Asymmetric soft saturation mimicking real exhaust manifold pressure pulses
      const shifted = x + 0.14 * x * x;
      curve[i] = Math.tanh(shifted * amount) / Math.tanh(amount);
    }
    return curve;
  }

  /**
   * Procedurally synthesize a subtle stereo outdoor proving-ground early-reflection impulse response.
   */
  private createTrackImpulse(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 0.42);
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      // Sparse early reflections from asphalt & perimeter barriers + soft decaying air tail
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 9.5);
        const raw = (Math.random() * 2 - 1) * env;
        lp = lp * 0.72 + raw * 0.28;
        data[i] = lp * 0.55;
      }
      // Subtle discrete barrier slapback echoes (18ms, 43ms, 86ms)
      const taps = ch === 0 ? [0.017, 0.041, 0.083] : [0.021, 0.047, 0.091];
      const amps = [0.28, 0.16, 0.09];
      for (let k = 0; k < taps.length; k++) {
        const idx = Math.min(len - 1, Math.floor(taps[k] * sr));
        data[idx] += amps[k] * (ch === 0 ? 1 : -1);
      }
    }
    return buf;
  }

  private buildNoiseBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const len = sr * 3;

    // White noise
    this.whiteBuf = ctx.createBuffer(1, len, sr);
    const w = this.whiteBuf.getChannelData(0);
    for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;

    // Voss-McCartney / Paul Kellet calibrated Pink noise (-3 dB/oct, warm natural air & rubber texture)
    this.pinkBuf = ctx.createBuffer(1, len, sr);
    const p = this.pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.13;
      b6 = white * 0.115926;
    }

    // Deep Brown noise (-6 dB/oct, heavy asphalt rumble & N2O sub-burner)
    this.brownBuf = ctx.createBuffer(1, len, sr);
    const br = this.brownBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      last = (last + 0.045 * (Math.random() * 2 - 1)) * 0.988;
      br[i] = Math.max(-1, Math.min(1, last * 4.2));
    }
  }

  private createLoopNoise(ctx: AudioContext, buf: AudioBuffer, offsetSec = 0): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.start(0, offsetSec % buf.duration);
    return src;
  }

  public init(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.buildNoiseBuffers(ctx);

      // =======================================================================
      // MASTER BUS: Perspective EQ -> Broadcast Compressor -> Early-Reflection Reverb -> Output
      // =======================================================================
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 4.0;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.12;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.enabled ? 0.52 : 0.0;

      // Dynamic acoustic perspective filter (smoothly muffles highs & boosts cabin bass in Cockpit view!)
      this.perspectiveFilter = ctx.createBiquadFilter();
      this.perspectiveFilter.type = 'lowpass';
      this.perspectiveFilter.frequency.value = this.isCockpit ? 2850 : 18500;
      this.perspectiveFilter.Q.value = 0.65;

      this.cabinBassShelf = ctx.createBiquadFilter();
      this.cabinBassShelf.type = 'lowshelf';
      this.cabinBassShelf.frequency.value = 120;
      this.cabinBassShelf.gain.value = this.isCockpit ? 4.2 : 1.0;

      const dryBus = ctx.createGain();
      dryBus.gain.value = 1.0;

      const convolver = ctx.createConvolver();
      convolver.buffer = this.createTrackImpulse(ctx);
      this.reverbSend = ctx.createGain();
      this.reverbSend.gain.value = this.isCockpit ? 0.06 : 0.17;

      dryBus.connect(this.cabinBassShelf);
      this.cabinBassShelf.connect(this.perspectiveFilter);
      this.perspectiveFilter.connect(compressor);

      dryBus.connect(this.reverbSend);
      this.reverbSend.connect(convolver);
      convolver.connect(compressor);

      compressor.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);

      // =======================================================================
      // 1) 6-LAYER PERFORMANCE POWERTRAIN ENGINE (Custom Fourier Harmonic Banks!)
      // =======================================================================
      // Custom warm exhaust PeriodicWave (strong fundamental + 2nd + 3rd, natural rolloff — zero toy buzz!)
      const subReal = new Float32Array([0, 0.95, 0.55, 0.28, 0.14, 0.06, 0.03]);
      const subImag = new Float32Array(subReal.length);
      const exhaustWave = ctx.createPeriodicWave(subReal, subImag, { disableNormalization: false });

      // Custom performance cylinder-bank harmonic spectrum (organic multi-cylinder snarl)
      const barkReal = new Float32Array([0, 0.85, 0.72, 0.58, 0.44, 0.30, 0.22, 0.14, 0.09, 0.05, 0.03]);
      const barkImag = new Float32Array([0, 0.0, 0.18, -0.12, 0.14, -0.08, 0.06, -0.04, 0.02, 0.0, 0.0]);
      const barkWave = ctx.createPeriodicWave(barkReal, barkImag, { disableNormalization: false });

      this.engMasterGain = ctx.createGain();
      this.engMasterGain.gain.value = 0.24;
      this.engMasterGain.connect(dryBus);

      // Layer 1A: Sub-Harmonic Exhaust Rumble + Idle Cam Lope AM
      this.engSubOsc = ctx.createOscillator();
      this.engSubOsc.setPeriodicWave(exhaustWave);
      this.engSubOsc.frequency.value = 32;

      const subLopeGain = ctx.createGain();
      subLopeGain.gain.value = 0.82;

      this.engLopeLfo = ctx.createOscillator();
      this.engLopeLfo.type = 'sine';
      this.engLopeLfo.frequency.value = 14;
      this.engLopeDepth = ctx.createGain();
      this.engLopeDepth.gain.value = 0.24;
      this.engLopeLfo.connect(this.engLopeDepth);
      this.engLopeDepth.connect(subLopeGain.gain);

      this.engSubFilter = ctx.createBiquadFilter();
      this.engSubFilter.type = 'lowpass';
      this.engSubFilter.frequency.value = 210;
      this.engSubFilter.Q.value = 2.6;

      this.engSubGain = ctx.createGain();
      this.engSubGain.gain.value = 0.45;

      this.engSubOsc.connect(subLopeGain);
      subLopeGain.connect(this.engSubFilter);
      this.engSubFilter.connect(this.engSubGain);
      this.engSubGain.connect(this.engMasterGain);

      // Layer 1B: Dual-Detuned Core Bank + 1.5x Fifth + 2x Octave -> Warm Tube Saturation -> Dual Formants
      this.engBankA = ctx.createOscillator();
      this.engBankA.setPeriodicWave(barkWave);
      this.engBankA.frequency.value = 64;

      this.engBankB = ctx.createOscillator();
      this.engBankB.setPeriodicWave(barkWave);
      this.engBankB.frequency.value = 64.5;

      this.engFifthOsc = ctx.createOscillator();
      this.engFifthOsc.setPeriodicWave(exhaustWave);
      this.engFifthOsc.frequency.value = 96;
      const fifthGain = ctx.createGain();
      fifthGain.gain.value = 0.36;

      this.engOctOsc = ctx.createOscillator();
      this.engOctOsc.setPeriodicWave(exhaustWave);
      this.engOctOsc.frequency.value = 128;
      const octGain = ctx.createGain();
      octGain.gain.value = 0.24;

      this.engDriveGain = ctx.createGain();
      this.engDriveGain.gain.value = 0.65;

      const exhaustShaper = ctx.createWaveShaper();
      exhaustShaper.curve = this.createWarmSaturationCurve(2.8);
      exhaustShaper.oversample = '2x';

      // Parallel chesty muffler resonator (adds thick automotive pipe resonance!)
      this.engBodyFormant = ctx.createBiquadFilter();
      this.engBodyFormant.type = 'bandpass';
      this.engBodyFormant.frequency.value = 220;
      this.engBodyFormant.Q.value = 2.1;
      const bodyGain = ctx.createGain();
      bodyGain.gain.value = 0.58;

      // Load-responsive throttle snarl filter
      this.engBarkFilter = ctx.createBiquadFilter();
      this.engBarkFilter.type = 'lowpass';
      this.engBarkFilter.frequency.value = 380;
      this.engBarkFilter.Q.value = 1.9;

      this.engBarkGain = ctx.createGain();
      this.engBarkGain.gain.value = 0.38;

      this.engBankA.connect(this.engDriveGain);
      this.engBankB.connect(this.engDriveGain);
      this.engFifthOsc.connect(fifthGain);
      fifthGain.connect(this.engDriveGain);
      this.engOctOsc.connect(octGain);
      octGain.connect(this.engDriveGain);

      this.engDriveGain.connect(exhaustShaper);
      exhaustShaper.connect(this.engBodyFormant);
      this.engBodyFormant.connect(bodyGain);
      bodyGain.connect(this.engMasterGain);

      exhaustShaper.connect(this.engBarkFilter);
      this.engBarkFilter.connect(this.engBarkGain);
      this.engBarkGain.connect(this.engMasterGain);

      // Layer 1C: Broadband Air-Intake Induction Roar (Load-coupled resonant pink noise)
      const intakeSrc = this.createLoopNoise(ctx, this.pinkBuf!, 0.2);
      this.engIntakeFilter = ctx.createBiquadFilter();
      this.engIntakeFilter.type = 'bandpass';
      this.engIntakeFilter.frequency.value = 380;
      this.engIntakeFilter.Q.value = 1.65;
      this.engIntakeGain = ctx.createGain();
      this.engIntakeGain.gain.value = 0.04;
      intakeSrc.connect(this.engIntakeFilter);
      this.engIntakeFilter.connect(this.engIntakeGain);
      this.engIntakeGain.connect(this.engMasterGain);

      // Layer 1D: Tasteful Straight-Cut Drivetrain / Performance Motor Precision Whine
      this.engGearOsc = ctx.createOscillator();
      this.engGearOsc.type = 'triangle';
      this.engGearOsc.frequency.value = 420;
      this.engGearFilter = ctx.createBiquadFilter();
      this.engGearFilter.type = 'bandpass';
      this.engGearFilter.frequency.value = 1500;
      this.engGearFilter.Q.value = 2.4;
      this.engGearGain = ctx.createGain();
      this.engGearGain.gain.value = 0.0;
      this.engGearOsc.connect(this.engGearFilter);
      this.engGearFilter.connect(this.engGearGain);
      this.engGearGain.connect(this.engMasterGain);

      this.engSubOsc.start();
      this.engLopeLfo.start();
      this.engBankA.start();
      this.engBankB.start();
      this.engFifthOsc.start();
      this.engOctOsc.start();
      this.engGearOsc.start();

      // =======================================================================
      // 2) 4-BAND ORGANIC TIRE SCRUB & DUAL-FORMANT WARBLE DRIFT SCREECH
      // =======================================================================
      const tireNoiseA = this.createLoopNoise(ctx, this.pinkBuf!, 0.7);
      const tireNoiseB = this.createLoopNoise(ctx, this.whiteBuf!, 1.3);

      // Band A: Deep rubber tread chew / cornering scrub (320-660 Hz)
      this.tireScrubFilter = ctx.createBiquadFilter();
      this.tireScrubFilter.type = 'bandpass';
      this.tireScrubFilter.frequency.value = 440;
      this.tireScrubFilter.Q.value = 2.1;
      this.tireScrubGain = ctx.createGain();
      this.tireScrubGain.gain.value = 0;
      tireNoiseA.connect(this.tireScrubFilter);
      this.tireScrubFilter.connect(this.tireScrubGain);
      this.tireScrubGain.connect(dryBus);

      // Band B & C: Dual-formant rubber squeal modulated by slow organic warble LFO
      this.tireSquealF1 = ctx.createBiquadFilter();
      this.tireSquealF1.type = 'bandpass';
      this.tireSquealF1.frequency.value = 1140;
      this.tireSquealF1.Q.value = 5.6;

      this.tireSquealF2 = ctx.createBiquadFilter();
      this.tireSquealF2.type = 'bandpass';
      this.tireSquealF2.frequency.value = 2040;
      this.tireSquealF2.Q.value = 7.4;

      this.tireWarbleLfo = ctx.createOscillator();
      this.tireWarbleLfo.type = 'sine';
      this.tireWarbleLfo.frequency.value = 5.4;
      this.tireWarbleDepth = ctx.createGain();
      this.tireWarbleDepth.gain.value = 65;
      this.tireWarbleLfo.connect(this.tireWarbleDepth);
      this.tireWarbleDepth.connect(this.tireSquealF1.frequency);
      this.tireWarbleDepth.connect(this.tireSquealF2.frequency);
      this.tireWarbleLfo.start();

      this.tireSquealGain = ctx.createGain();
      this.tireSquealGain.gain.value = 0;
      const squealF2Mix = ctx.createGain();
      squealF2Mix.gain.value = 0.48;

      tireNoiseA.connect(this.tireSquealF1);
      this.tireSquealF1.connect(this.tireSquealGain);
      tireNoiseB.connect(this.tireSquealF2);
      this.tireSquealF2.connect(squealF2Mix);
      squealF2Mix.connect(this.tireSquealGain);
      this.tireSquealGain.connect(dryBus);

      // Band D: High-frequency asphalt shear & rubber dust hiss (3600-6000 Hz)
      this.tireHissFilter = ctx.createBiquadFilter();
      this.tireHissFilter.type = 'bandpass';
      this.tireHissFilter.frequency.value = 4400;
      this.tireHissFilter.Q.value = 1.4;
      this.tireHissGain = ctx.createGain();
      this.tireHissGain.gain.value = 0;
      tireNoiseB.connect(this.tireHissFilter);
      this.tireHissFilter.connect(this.tireHissGain);
      this.tireHissGain.connect(dryBus);

      // =======================================================================
      // 3) SURFACE-AWARE ROAD ROLLING RUMBLE & HIGH-SPEED AERODYNAMIC WIND
      // =======================================================================
      const roadBrown = this.createLoopNoise(ctx, this.brownBuf!, 0.4);
      this.roadLowFilter = ctx.createBiquadFilter();
      this.roadLowFilter.type = 'lowpass';
      this.roadLowFilter.frequency.value = 175;
      this.roadLowFilter.Q.value = 0.9;
      this.roadLowGain = ctx.createGain();
      this.roadLowGain.gain.value = 0;
      roadBrown.connect(this.roadLowFilter);
      this.roadLowFilter.connect(this.roadLowGain);
      this.roadLowGain.connect(dryBus);

      const roadPink = this.createLoopNoise(ctx, this.pinkBuf!, 1.9);
      this.roadTexFilter = ctx.createBiquadFilter();
      this.roadTexFilter.type = 'bandpass';
      this.roadTexFilter.frequency.value = 540;
      this.roadTexFilter.Q.value = 1.8;
      this.roadTexGain = ctx.createGain();
      this.roadTexGain.gain.value = 0;
      roadPink.connect(this.roadTexFilter);
      this.roadTexFilter.connect(this.roadTexGain);
      this.roadTexGain.connect(dryBus);

      // High-speed wind rush (dual band air turbulence)
      const windSrc = this.createLoopNoise(ctx, this.pinkBuf!, 1.1);
      this.windLowFilter = ctx.createBiquadFilter();
      this.windLowFilter.type = 'bandpass';
      this.windLowFilter.frequency.value = 520;
      this.windLowFilter.Q.value = 0.85;

      this.windHighFilter = ctx.createBiquadFilter();
      this.windHighFilter.type = 'bandpass';
      this.windHighFilter.frequency.value = 2100;
      this.windHighFilter.Q.value = 1.3;
      const windHiMix = ctx.createGain();
      windHiMix.gain.value = 0.32;

      this.windGain = ctx.createGain();
      this.windGain.gain.value = 0;
      windSrc.connect(this.windLowFilter);
      this.windLowFilter.connect(this.windGain);
      windSrc.connect(this.windHighFilter);
      this.windHighFilter.connect(windHiMix);
      windHiMix.connect(this.windGain);
      this.windGain.connect(dryBus);

      // =======================================================================
      // 4) LAYERED N2O AFTERBURNER RUMBLE + PRESSURIZED JET RUSH
      // =======================================================================
      const n2oBrown = this.createLoopNoise(ctx, this.brownBuf!, 1.6);
      this.n2oSubFilter = ctx.createBiquadFilter();
      this.n2oSubFilter.type = 'bandpass';
      this.n2oSubFilter.frequency.value = 95;
      this.n2oSubFilter.Q.value = 1.6;

      const n2oPink = this.createLoopNoise(ctx, this.pinkBuf!, 2.2);
      this.n2oJetFilter = ctx.createBiquadFilter();
      this.n2oJetFilter.type = 'bandpass';
      this.n2oJetFilter.frequency.value = 960;
      this.n2oJetFilter.Q.value = 1.35;
      const n2oJetMix = ctx.createGain();
      n2oJetMix.gain.value = 0.62;

      this.n2oGain = ctx.createGain();
      this.n2oGain.gain.value = 0;

      n2oBrown.connect(this.n2oSubFilter);
      this.n2oSubFilter.connect(this.n2oGain);
      n2oPink.connect(this.n2oJetFilter);
      this.n2oJetFilter.connect(n2oJetMix);
      n2oJetMix.connect(this.n2oGain);
      this.n2oGain.connect(dryBus);

      this.lastUpdateTime = ctx.currentTime;
      this.initialized = true;
    } catch {
      // Web Audio unavailable
    }
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(on ? 0.52 : 0.0, this.ctx.currentTime, 0.05);
    }
  }

  /**
   * Switch acoustic routing between sealed cabin acoustics (Cockpit) and wide open track acoustics (Exterior).
   */
  public setCockpitMode(cockpit: boolean): void {
    this.isCockpit = cockpit;
    if (!this.ctx || !this.initialized) return;
    const now = this.ctx.currentTime;
    this.perspectiveFilter?.frequency.setTargetAtTime(cockpit ? 2850 : 18500, now, 0.08);
    this.cabinBassShelf?.gain.setTargetAtTime(cockpit ? 4.2 : 1.0, now, 0.08);
    this.reverbSend?.gain.setTargetAtTime(cockpit ? 0.06 : 0.17, now, 0.08);
  }

  /**
   * Crisp motorsport gear-shift mechanical thump + brief exhaust shift-braap pop.
   */
  private triggerShiftTransient(upshift: boolean, rpmNorm: number): void {
    if (!this.ctx || !this.perspectiveFilter || !this.pinkBuf) return;
    const now = this.ctx.currentTime;

    // Brief ignition-cut dip on engine bus
    if (this.engMasterGain) {
      const cur = this.engMasterGain.gain.value;
      this.engMasterGain.gain.setTargetAtTime(cur * 0.42, now, 0.008);
      this.engMasterGain.gain.setTargetAtTime(cur, now + 0.045, 0.03);
    }

    // Mechanical drivetrain clutch thump
    const thump = this.ctx.createOscillator();
    const thumpG = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(upshift ? 95 : 125, now);
    thump.frequency.exponentialRampToValueAtTime(38, now + 0.08);
    thumpG.gain.setValueAtTime(0.22 + rpmNorm * 0.14, now);
    thumpG.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    thump.connect(thumpG);
    thumpG.connect(this.perspectiveFilter);
    thump.start(now);
    thump.stop(now + 0.1);

    // Exhaust shift pop/braap on high-RPM shift
    if (rpmNorm > 0.45) {
      this.triggerExhaustPop(now + 0.015, 0.24 + rpmNorm * 0.18, upshift ? 180 : 240);
    }
  }

  /**
   * Single warm resonant exhaust backfire / overrun burble pop.
   */
  private triggerExhaustPop(when: number, level: number, centerHz: number): void {
    if (!this.ctx || !this.perspectiveFilter || !this.pinkBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkBuf;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(centerHz * (0.85 + Math.random() * 0.35), when);
    bp.Q.value = 1.9;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, when);
    g.gain.linearRampToValueAtTime(level, when + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.075 + Math.random() * 0.045);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.perspectiveFilter);
    src.start(when, Math.random() * 2.0, 0.16);
  }

  /**
   * Pressurized N2O ignition boom or release purge flutter ("pssssh-tsh").
   */
  private triggerN2OEdge(activating: boolean): void {
    if (!this.ctx || !this.perspectiveFilter || !this.pinkBuf) return;
    const now = this.ctx.currentTime;

    if (activating) {
      // Deep combustion ignition whoomp
      const boom = this.ctx.createOscillator();
      const boomG = this.ctx.createGain();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(110, now);
      boom.frequency.exponentialRampToValueAtTime(34, now + 0.18);
      boomG.gain.setValueAtTime(0.36, now);
      boomG.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      boom.connect(boomG);
      boomG.connect(this.perspectiveFilter);
      boom.start(now);
      boom.stop(now + 0.24);
    } else {
      // Wastegate / N2O purge flutter (2 quick rhythmic high-pressure release pulses)
      for (let k = 0; k < 2; k++) {
        const t0 = now + k * 0.085;
        const src = this.ctx.createBufferSource();
        src.buffer = this.pinkBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2200 - k * 420, t0);
        bp.frequency.exponentialRampToValueAtTime(1100, t0 + 0.09);
        bp.Q.value = 3.2;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(k === 0 ? 0.18 : 0.10, t0 + 0.012);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);
        src.connect(bp);
        bp.connect(g);
        g.connect(this.perspectiveFilter);
        src.start(t0, Math.random() * 1.5, 0.14);
      }
    }
  }

  /**
   * Damped rubber/strut suspension bump thud over speed bumps & landings.
   */
  private triggerSuspensionThud(strength: number): void {
    if (!this.ctx || !this.cabinBassShelf) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92 + strength * 28, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.085);
    g.gain.setValueAtTime(Math.min(0.32, strength * 0.28), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g);
    g.connect(this.cabinBassShelf);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public update(t: VehicleTelemetry): void {
    if (!this.initialized || !this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const dt = Math.min(0.1, Math.max(0.001, now - this.lastUpdateTime));
    this.lastUpdateTime = now;

    const rpmNorm = Math.max(0, Math.min(1, (t.rpm - 900) / 7100));
    const speedNorm = Math.max(0, Math.min(1, t.speedKmh / 260));
    const load = Math.max(t.throttle, t.nitrousActive ? 1.0 : 0);

    // -------------------------------------------------------------------------
    // 1) 6-LAYER POWERTRAIN SYNTHESIS
    // -------------------------------------------------------------------------
    // Realistic firing-order fundamental: warm baritone 44 Hz idle -> ferocious 196 Hz redline
    const baseHz = 44 + Math.pow(rpmNorm, 1.08) * 152 + (t.nitrousActive ? 16 : 0);
    const detuneSpread = 1.0075 + load * 0.0035;

    this.engSubOsc?.frequency.setTargetAtTime(baseHz * 0.5, now, 0.025);
    this.engBankA?.frequency.setTargetAtTime(baseHz, now, 0.022);
    this.engBankB?.frequency.setTargetAtTime(baseHz * detuneSpread, now, 0.022);
    this.engFifthOsc?.frequency.setTargetAtTime(baseHz * 1.5, now, 0.024);
    this.engOctOsc?.frequency.setTargetAtTime(baseHz * 2.0, now, 0.024);

    // Living mechanical idle cam lope (strongest at idle, smooths into tight growl at high RPM)
    const lopeHz = 11 + rpmNorm * 24;
    const lopeAmt = Math.max(0.04, 0.28 * (1 - rpmNorm * 0.85));
    this.engLopeLfo?.frequency.setTargetAtTime(lopeHz, now, 0.04);
    this.engLopeDepth?.gain.setTargetAtTime(lopeAmt, now, 0.04);

    // Dynamic throttle saturation & resonant body formants
    this.engDriveGain?.gain.setTargetAtTime(0.48 + load * 0.72 + rpmNorm * 0.28, now, 0.03);
    this.engSubFilter?.frequency.setTargetAtTime(165 + rpmNorm * 320 + load * 110, now, 0.035);
    this.engSubGain?.gain.setTargetAtTime(0.46 + (1 - rpmNorm) * 0.14 + load * 0.16, now, 0.035);

    this.engBodyFormant?.frequency.setTargetAtTime(165 + rpmNorm * 340, now, 0.04);
    this.engBarkFilter?.frequency.setTargetAtTime(320 + rpmNorm * 1850 + load * 1350, now, 0.03);
    this.engBarkGain?.gain.setTargetAtTime(0.24 + load * 0.34 + rpmNorm * 0.18, now, 0.035);

    // Air-intake induction roar surges dramatically when mashing throttle under load
    this.engIntakeFilter?.frequency.setTargetAtTime(280 + rpmNorm * 1100 + load * 420, now, 0.04);
    this.engIntakeGain?.gain.setTargetAtTime(0.02 + load * (0.14 + rpmNorm * 0.16), now, 0.04);

    // Precision drivetrain / twin-motor whine (subtle mechanical sheen at speed & throttle)
    const gearWhineHz = 360 + speedNorm * 1380 + rpmNorm * 440;
    this.engGearOsc?.frequency.setTargetAtTime(gearWhineHz, now, 0.03);
    this.engGearFilter?.frequency.setTargetAtTime(gearWhineHz * 1.15, now, 0.04);
    this.engGearGain?.gain.setTargetAtTime((0.012 + load * 0.032) * (0.25 + speedNorm * 0.75), now, 0.04);

    this.engMasterGain?.gain.setTargetAtTime(0.20 + load * 0.12 + rpmNorm * 0.08, now, 0.04);

    // Gear-shift transient detection
    if (t.gearIndex !== this.prevGearIndex && t.speedKmh > 14 && t.gearIndex > 0 && this.prevGearIndex > 0) {
      this.triggerShiftTransient(t.gearIndex > this.prevGearIndex, rpmNorm);
    }
    this.prevGearIndex = t.gearIndex;

    // Throttle lift-off overrun exhaust crackle & burble!
    if (this.prevThrottle > 0.55 && t.throttle < 0.12 && t.rpm > 3800 && t.speedKmh > 40) {
      this.overrunTimer = 0.55 + rpmNorm * 0.35;
    }
    this.prevThrottle = t.throttle;
    if (this.overrunTimer > 0) {
      this.overrunTimer -= dt;
      if (t.throttle > 0.25) {
        this.overrunTimer = 0;
      } else if (Math.random() < dt * 8.5) {
        this.triggerExhaustPop(now, 0.12 + rpmNorm * 0.14, 155 + rpmNorm * 140);
      }
    }

    // -------------------------------------------------------------------------
    // 2) 4-BAND ORGANIC TIRE SCRUB & DUAL-FORMANT DRIFT SCREECH
    // -------------------------------------------------------------------------
    const surfR = t.wheels[2].surface;
    const surfL = t.wheels[3].surface;
    const onConcrete = surfR === 'concrete' || surfL === 'concrete';
    const onMetal = surfR === 'metal' || t.wheels[0].surface === 'metal';
    const onGravel = surfR === 'gravel' || surfL === 'gravel';
    const onGrass = surfR === 'grass' || surfL === 'grass';
    const onLoose = onGravel || onGrass;
    const rawSlip = t.speedKmh > 8 ? t.tireSlipMax : 0;
    const latScrub = t.speedKmh > 25 ? Math.max(0, (Math.abs(t.latG) - 0.65) * 0.55) : 0;

    // Low-mid rubber tread chew starts early even on aggressive normal cornering
    const scrubAmt = Math.max(0, Math.min(1, Math.max((rawSlip - 0.14) / 0.55, latScrub)));
    this.tireScrubFilter?.frequency.setTargetAtTime(
      (onLoose ? 260 : onConcrete ? 320 : 410) + scrubAmt * 250 + speedNorm * 120,
      now,
      0.04
    );
    this.tireScrubGain?.gain.setTargetAtTime(scrubAmt * (onLoose ? 0.14 : onConcrete ? 0.16 : 0.22), now, 0.04);

    // Dual-formant warbling rubber squeal (suppressed naturally on loose grass & gravel!)
    const squealAmt = !onLoose && t.speedKmh > 12 ? Math.max(0, Math.min(1, (rawSlip - 0.28) / 0.62)) : 0;
    const f1Base = onConcrete ? 820 + squealAmt * 240 : 1020 + squealAmt * 380 + speedNorm * 140;
    const f2Base = onConcrete ? 1480 + squealAmt * 320 : 1860 + squealAmt * 520 + speedNorm * 180;
    this.tireSquealF1?.frequency.setTargetAtTime(f1Base, now, 0.04);
    this.tireSquealF2?.frequency.setTargetAtTime(f2Base, now, 0.04);
    this.tireSquealF1?.Q.setTargetAtTime(onConcrete ? 3.2 : 5.8, now, 0.05);
    this.tireSquealF2?.Q.setTargetAtTime(onConcrete ? 4.0 : 7.6, now, 0.05);
    this.tireWarbleLfo?.frequency.setTargetAtTime(4.2 + squealAmt * 4.5, now, 0.06);
    this.tireWarbleDepth?.gain.setTargetAtTime(35 + squealAmt * 72, now, 0.05);
    this.tireSquealGain?.gain.setTargetAtTime(Math.pow(squealAmt, 1.15) * (onConcrete ? 0.12 : 0.21), now, 0.035);

    // Fine rubber shear / gravel stone rattle hiss
    this.tireHissFilter?.frequency.setTargetAtTime(
      onGravel ? 2400 + speedNorm * 1200 : onConcrete ? 3400 : 4500 + speedNorm * 900,
      now,
      0.05
    );
    this.tireHissGain?.gain.setTargetAtTime(
      onGravel ? Math.min(0.20, speedNorm * 0.26 + rawSlip * 0.08) : squealAmt * 0.065,
      now,
      0.04
    );

    // -------------------------------------------------------------------------
    // 3) ROAD ROLLING RUMBLE, SUSPENSION THUD & AERODYNAMIC WIND
    // -------------------------------------------------------------------------
    const groundedCount = t.wheels.filter((w) => w.grounded).length;
    const rollFactor = groundedCount > 0 ? Math.min(1, t.speedKmh / 150) * (groundedCount / 4) : 0;

    this.roadLowFilter?.frequency.setTargetAtTime(110 + speedNorm * 190, now, 0.06);
    this.roadLowGain?.gain.setTargetAtTime(rollFactor * (onGravel ? 0.34 : 0.24), now, 0.05);

    this.roadTexFilter?.frequency.setTargetAtTime(
      onGravel
        ? 1180 + speedNorm * 520
        : onGrass
          ? 280 + speedNorm * 160
          : onMetal
            ? 340 + speedNorm * 220
            : onConcrete
              ? 620 + speedNorm * 260
              : 480 + speedNorm * 280,
      now,
      0.05
    );
    this.roadTexFilter?.Q.setTargetAtTime(onMetal ? 4.2 : onConcrete ? 2.8 : onGravel ? 1.1 : 1.5, now, 0.05);
    this.roadTexGain?.gain.setTargetAtTime(
      rollFactor * (onGravel ? 0.24 : onMetal ? 0.16 : onConcrete ? 0.10 : onGrass ? 0.12 : 0.075),
      now,
      0.05
    );

    // Detect sharp suspension compression spikes (speed bumps / ramp landings)
    if (this.bumpCooldown > 0) this.bumpCooldown -= dt;
    let maxCompSpike = 0;
    for (let i = 0; i < 4; i++) {
      const c = t.wheels[i].compression;
      const delta = c - this.prevComps[i];
      this.prevComps[i] = c;
      if (delta > maxCompSpike) maxCompSpike = delta;
    }
    if (maxCompSpike > 0.048 && this.bumpCooldown <= 0 && t.speedKmh > 12) {
      this.triggerSuspensionThud(Math.min(1.0, (maxCompSpike - 0.04) * 10));
      this.bumpCooldown = 0.095;
    }

    // High-speed aerodynamic wind rush (ramps steeply above 90 km/h)
    const windAmt = Math.pow(Math.max(0, (t.speedKmh - 55) / 225), 2.1);
    this.windLowFilter?.frequency.setTargetAtTime(340 + speedNorm * 680, now, 0.06);
    this.windHighFilter?.frequency.setTargetAtTime(1600 + speedNorm * 1400, now, 0.06);
    this.windGain?.gain.setTargetAtTime(Math.min(0.28, windAmt * 0.30), now, 0.06);

    // -------------------------------------------------------------------------
    // 4) LAYERED N2O BURNER & IGNITION/PURGE EDGES
    // -------------------------------------------------------------------------
    if (t.nitrousActive !== this.prevNitrous) {
      this.triggerN2OEdge(t.nitrousActive);
      this.prevNitrous = t.nitrousActive;
    }
    this.n2oSubFilter?.frequency.setTargetAtTime(t.nitrousActive ? 85 + rpmNorm * 55 : 70, now, 0.05);
    this.n2oJetFilter?.frequency.setTargetAtTime(t.nitrousActive ? 780 + rpmNorm * 820 : 480, now, 0.05);
    this.n2oGain?.gain.setTargetAtTime(t.nitrousActive ? 0.34 : 0.0, now, 0.04);
  }

  /**
   * Multi-layered physical collision audio:
   * Heavy impacts combine sub-chassis punch + distorted crunch + inharmonic metallic panel ring.
   * Light prop knocks produce crisp hollow rubber/HDPE thumps.
   */
  public playImpact(speed: number, isHeavy: boolean): void {
    if (!this.initialized || !this.ctx || !this.perspectiveFilter || !this.pinkBuf || !this.enabled) return;
    const now = this.ctx.currentTime;
    const intensity = Math.max(0.14, Math.min(1.0, speed / (isHeavy ? 18 : 13)));

    // 1) Deep physical chassis / prop body punch
    const bodyOsc = this.ctx.createOscillator();
    const bodyG = this.ctx.createGain();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(isHeavy ? 125 : 210, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(isHeavy ? 28 : 64, now + (isHeavy ? 0.24 : 0.10));
    bodyG.gain.setValueAtTime(intensity * (isHeavy ? 0.72 : 0.34), now);
    bodyG.gain.exponentialRampToValueAtTime(0.001, now + (isHeavy ? 0.28 : 0.12));
    bodyOsc.connect(bodyG);
    bodyG.connect(this.perspectiveFilter);
    bodyOsc.start(now);
    bodyOsc.stop(now + 0.30);

    // 2) Broadband crunch / scrape noise burst
    const crunchSrc = this.ctx.createBufferSource();
    crunchSrc.buffer = this.pinkBuf;
    const crunchBp = this.ctx.createBiquadFilter();
    crunchBp.type = 'bandpass';
    crunchBp.frequency.setValueAtTime(isHeavy ? 680 + intensity * 720 : 420, now);
    crunchBp.Q.value = isHeavy ? 1.1 : 1.8;
    const crunchG = this.ctx.createGain();
    crunchG.gain.setValueAtTime(intensity * (isHeavy ? 0.58 : 0.22), now);
    crunchG.gain.exponentialRampToValueAtTime(0.001, now + (isHeavy ? 0.22 : 0.085));
    crunchSrc.connect(crunchBp);
    crunchBp.connect(crunchG);
    crunchG.connect(this.perspectiveFilter);
    crunchSrc.start(now, Math.random() * 1.8, 0.28);

    // 3) Heavy wall crash metallic body-panel inharmonic ring
    if (isHeavy && intensity > 0.22) {
      const freqs = [312, 548, 887];
      for (let k = 0; k < freqs.length; k++) {
        const ring = this.ctx.createOscillator();
        const rg = this.ctx.createGain();
        ring.type = 'sine';
        ring.frequency.setValueAtTime(freqs[k] * (0.94 + Math.random() * 0.12), now);
        ring.frequency.exponentialRampToValueAtTime(freqs[k] * 0.82, now + 0.18);
        rg.gain.setValueAtTime(intensity * (0.14 / (k + 1)), now);
        rg.gain.exponentialRampToValueAtTime(0.001, now + 0.16 + k * 0.03);
        ring.connect(rg);
        rg.connect(this.perspectiveFilter);
        ring.start(now);
        ring.stop(now + 0.24);
      }
    }
  }
}
