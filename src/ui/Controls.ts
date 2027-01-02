import { VehicleInput } from '../physics/VehiclePhysics';

export type SteerLayoutMode = 'buttons' | 'wheel' | 'slider';

export interface ControlCallbacks {
  onUserGesture: () => void;
  onCycleCamera: () => void;
  onSelectCameraIndex: (idx: number) => void;
  onCycleLighting: () => void;
  onCyclePaint: () => void;
  onToggleLights: () => void;
  onToggleAudio: () => void;
  onResetCar: () => void;
  onToggleFullscreen: () => void;
  onOrbitDrag: (dx: number, dy: number) => void;
  onOrbitEnd: () => void;
}

const STEER_LAYOUTS: { id: SteerLayoutMode; label: string }[] = [
  { id: 'buttons', label: '按鍵轉向' },
  { id: 'wheel', label: '方向盤' },
  { id: 'slider', label: '滑桿轉向' },
];

export class Controls {
  private readonly keys = new Set<string>();

  // Multi-touch independent state
  private leftBtnActive = false;
  private rightBtnActive = false;
  private throttleActive = false;
  private brakeActive = false;
  private handbrakeActive = false;
  private nitrousActive = false;

  // Analog slider & virtual wheel state
  private sliderPointerId: number | null = null;
  private sliderValue = 0;

  private wheelPointerId: number | null = null;
  private wheelValue = 0;
  private wheelLastAngle = 0;
  private wheelAccumRad = 0;

  // Canvas drag camera orbit
  private orbitPointerId: number | null = null;
  private lastOrbitX = 0;
  private lastOrbitY = 0;

  private layoutIndex = 0; // default: 'buttons' (most reliable on Android/iOS phones & tablets!)

  // DOM elements
  private readonly steerButtonsPad: HTMLElement;
  private readonly steerWheelPad: HTMLElement;
  private readonly steerWheelGraphic: HTMLElement;
  private readonly steerSliderPad: HTMLElement;
  private readonly steerRailSlot: HTMLElement;
  private readonly steerFillBar: HTMLElement;
  private readonly steerPctReadout: HTMLElement;
  private readonly steerKnob: HTMLElement;
  private readonly lblSteerLayout: HTMLElement;
  private readonly quickSteerTabs: NodeListOf<HTMLButtonElement>;

  constructor(canvas: HTMLCanvasElement, callbacks: ControlCallbacks) {
    this.steerButtonsPad = document.getElementById('steer-buttons-pad')!;
    this.steerWheelPad = document.getElementById('steer-wheel-pad')!;
    this.steerWheelGraphic = document.getElementById('virtual-wheel-graphic')!;
    this.steerSliderPad = document.getElementById('steer-slider-pad')!;
    this.steerRailSlot = this.steerSliderPad.querySelector('.steer-rail-slot') as HTMLElement;
    this.steerFillBar = document.getElementById('steer-fill-bar')!;
    this.steerPctReadout = document.getElementById('steer-pct-readout')!;
    this.steerKnob = document.getElementById('steer-knob')!;
    this.lblSteerLayout = document.getElementById('lbl-steer-mode')!;
    this.quickSteerTabs = document.querySelectorAll('.steer-mode-tab');

    this.bindKeyboard(callbacks);
    this.bindTouchControls(callbacks);
    this.bindCanvasOrbit(canvas, callbacks);
    this.bindToolbar(callbacks);
    this.applySteerLayout();
  }

  private applySteerLayout(): void {
    const mode = STEER_LAYOUTS[this.layoutIndex];
    this.steerButtonsPad.classList.toggle('hidden', mode.id !== 'buttons');
    this.steerWheelPad.classList.toggle('hidden', mode.id !== 'wheel');
    this.steerSliderPad.classList.toggle('hidden', mode.id !== 'slider');
    this.lblSteerLayout.textContent = mode.label;
    this.quickSteerTabs.forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.mode === mode.id);
    });
    this.leftBtnActive = false;
    this.rightBtnActive = false;
    this.sliderValue = 0;
    this.wheelValue = 0;
    this.wheelAccumRad = 0;
    this.updateSliderVisual(0, 0);
    this.updateWheelVisual(0);
  }

  private bindKeyboard(cb: ControlCallbacks): void {
    window.addEventListener('keydown', (e) => {
      cb.onUserGesture();
      const k = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(k)) {
        e.preventDefault();
      }
      if (!e.repeat) {
        if (k === 'KeyC') cb.onCycleCamera();
        else if (k === 'KeyT') cb.onCycleLighting();
        else if (k === 'KeyP') cb.onCyclePaint();
        else if (k === 'KeyL') cb.onToggleLights();
        else if (k === 'KeyR') cb.onResetCar();
        else if (k === 'KeyF') cb.onToggleFullscreen();
        else if (k === 'Digit1') cb.onSelectCameraIndex(0);
        else if (k === 'Digit2') cb.onSelectCameraIndex(1);
        else if (k === 'Digit3') cb.onSelectCameraIndex(2);
        else if (k === 'Digit4') cb.onSelectCameraIndex(3);
        else if (k === 'Digit5') cb.onSelectCameraIndex(4);
      }
      this.keys.add(k);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.resetAllTouch();
    });
  }

  private resetAllTouch(): void {
    this.leftBtnActive = false;
    this.rightBtnActive = false;
    this.throttleActive = false;
    this.brakeActive = false;
    this.handbrakeActive = false;
    this.nitrousActive = false;
    this.sliderPointerId = null;
    this.sliderValue = 0;
    this.wheelPointerId = null;
    this.wheelValue = 0;
    this.wheelAccumRad = 0;
    this.orbitPointerId = null;
    this.updateSliderVisual(0, 0);
    this.updateWheelVisual(0);
    document.querySelectorAll('.ctrl-btn.pressed').forEach((el) => el.classList.remove('pressed'));
  }

  private updateSliderVisual(rawVal: number, mappedVal: number): void {
    const rect = this.steerRailSlot.getBoundingClientRect();
    const knobW = this.steerKnob.offsetWidth || 42;
    const maxTravel = Math.max(34, (rect.width - knobW) * 0.5 - 3);
    this.steerKnob.style.transform = `translateX(${(rawVal * maxTravel).toFixed(1)}px)`;
    this.steerKnob.classList.toggle('active', Math.abs(rawVal) > 0.025);

    const pct = Math.min(50, Math.abs(rawVal) * 50);
    if (pct < 1.2) {
      this.steerFillBar.style.width = '0%';
      this.steerPctReadout.textContent = 'CENTER';
      this.steerPctReadout.classList.remove('active');
    } else {
      this.steerFillBar.style.width = `${pct.toFixed(1)}%`;
      this.steerFillBar.style.left = rawVal < 0 ? `${(50 - pct).toFixed(1)}%` : '50%';
      const displayPct = Math.round(Math.abs(mappedVal) * 100);
      this.steerPctReadout.textContent = `${rawVal < 0 ? 'L' : 'R'} ${displayPct}%`;
      this.steerPctReadout.classList.add('active');
    }
  }

  private updateWheelVisual(val: number): void {
    const deg = val * 135;
    this.steerWheelGraphic.style.transform = `rotate(${deg.toFixed(1)}deg)`;
  }

  private bindTouchControls(cb: ControlCallbacks): void {
    // 0) Quick 1-Tap Steer Mode Switcher above Left Steering Deck
    this.quickSteerTabs.forEach((tab) => {
      tab.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cb.onUserGesture();
        const idx = STEER_LAYOUTS.findIndex((m) => m.id === tab.dataset.mode);
        if (idx >= 0) {
          this.layoutIndex = idx;
          this.applySteerLayout();
        }
      });
    });

    // 1) Multi-touch Hold Buttons (guaranteed independent pointerId sets!)
    const bindHoldBtn = (id: string, onChange: (down: boolean) => void) => {
      const el = document.getElementById(id)!;
      const pointers = new Set<number>();

      const sync = () => {
        const active = pointers.size > 0;
        el.classList.toggle('pressed', active);
        onChange(active);
      };

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cb.onUserGesture();
        pointers.add(e.pointerId);
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        sync();
      });

      const release = (e: PointerEvent) => {
        if (!pointers.has(e.pointerId)) return;
        pointers.delete(e.pointerId);
        sync();
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
    };

    bindHoldBtn('btn-steer-left', (d) => (this.leftBtnActive = d));
    bindHoldBtn('btn-steer-right', (d) => (this.rightBtnActive = d));
    bindHoldBtn('btn-throttle', (d) => (this.throttleActive = d));
    bindHoldBtn('btn-brake', (d) => (this.brakeActive = d));
    bindHoldBtn('btn-handbrake', (d) => (this.handbrakeActive = d));
    bindHoldBtn('btn-nitrous', (d) => (this.nitrousActive = d));

    // 2) Calibrated Proportional Analog Slider (Ultra-fine control around 10%-50% for micro-drifting!)
    const computeSlider = (clientX: number) => {
      const rect = this.steerRailSlot.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const half = Math.max(30, rect.width * 0.5 - 22);
      const raw = Math.max(-1, Math.min(1, (clientX - cx) / half));
      const abs = Math.abs(raw);
      const deadzone = 0.025;
      this.sliderValue = abs < deadzone ? 0 : Math.sign(raw) * Math.pow((abs - deadzone) / (1 - deadzone), 1.14);
      this.updateSliderVisual(raw, this.sliderValue);
    };

    this.steerSliderPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cb.onUserGesture();
      this.sliderPointerId = e.pointerId;
      try {
        this.steerSliderPad.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      computeSlider(e.clientX);
    });
    this.steerSliderPad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.sliderPointerId) return;
      e.preventDefault();
      computeSlider(e.clientX);
    });
    const endSlider = (e: PointerEvent) => {
      if (e.pointerId !== this.sliderPointerId) return;
      this.sliderPointerId = null;
      this.sliderValue = 0;
      this.updateSliderVisual(0, 0);
    };
    this.steerSliderPad.addEventListener('pointerup', endSlider);
    this.steerSliderPad.addEventListener('pointercancel', endSlider);

    // 3) Rotatable Virtual Steering Wheel
    const getAngle = (clientX: number, clientY: number): number => {
      const rect = this.steerWheelPad.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      return Math.atan2(clientY - cy, clientX - cx);
    };

    this.steerWheelPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cb.onUserGesture();
      this.wheelPointerId = e.pointerId;
      this.wheelLastAngle = getAngle(e.clientX, e.clientY);
      try {
        this.steerWheelPad.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });
    this.steerWheelPad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.wheelPointerId) return;
      e.preventDefault();
      const a = getAngle(e.clientX, e.clientY);
      let delta = a - this.wheelLastAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      this.wheelLastAngle = a;
      const maxRad = (135 * Math.PI) / 180;
      this.wheelAccumRad = Math.max(-maxRad, Math.min(maxRad, this.wheelAccumRad + delta));
      this.wheelValue = this.wheelAccumRad / maxRad;
      this.updateWheelVisual(this.wheelValue);
    });
    const endWheel = (e: PointerEvent) => {
      if (e.pointerId !== this.wheelPointerId) return;
      this.wheelPointerId = null;
      this.wheelAccumRad = 0;
      this.wheelValue = 0;
      this.updateWheelVisual(0);
    };
    this.steerWheelPad.addEventListener('pointerup', endWheel);
    this.steerWheelPad.addEventListener('pointercancel', endWheel);
  }

  private bindCanvasOrbit(canvas: HTMLCanvasElement, cb: ControlCallbacks): void {
    canvas.addEventListener('pointerdown', (e) => {
      cb.onUserGesture();
      if (this.orbitPointerId !== null) return;
      this.orbitPointerId = e.pointerId;
      this.lastOrbitX = e.clientX;
      this.lastOrbitY = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.orbitPointerId) return;
      const dx = e.clientX - this.lastOrbitX;
      const dy = e.clientY - this.lastOrbitY;
      this.lastOrbitX = e.clientX;
      this.lastOrbitY = e.clientY;
      cb.onOrbitDrag(dx, dy);
    });
    const endOrbit = (e: PointerEvent) => {
      if (e.pointerId !== this.orbitPointerId) return;
      this.orbitPointerId = null;
      cb.onOrbitEnd();
    };
    window.addEventListener('pointerup', endOrbit);
    window.addEventListener('pointercancel', endOrbit);
  }

  private bindToolbar(cb: ControlCallbacks): void {
    const click = (id: string, fn: () => void) => {
      document.getElementById(id)?.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.onUserGesture();
        fn();
      });
    };

    click('btn-camera', cb.onCycleCamera);
    click('btn-time', cb.onCycleLighting);
    click('btn-paint', cb.onCyclePaint);
    click('btn-lights', cb.onToggleLights);
    click('btn-audio', cb.onToggleAudio);
    click('btn-reset', cb.onResetCar);
    click('btn-fullscreen', cb.onToggleFullscreen);
    click('btn-steer-mode', () => {
      this.layoutIndex = (this.layoutIndex + 1) % STEER_LAYOUTS.length;
      this.applySteerLayout();
    });

    const settingsBtn = document.getElementById('btn-settings');
    const settingsDrawer = document.getElementById('settings-drawer');
    if (settingsBtn && settingsDrawer) {
      settingsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.onUserGesture();
        const open = settingsDrawer.classList.toggle('hidden');
        settingsBtn.classList.toggle('active', !open);
      });
      // Close drawer automatically when touching driving canvas
      document.getElementById('game-canvas')?.addEventListener('pointerdown', () => {
        if (!settingsDrawer.classList.contains('hidden')) {
          settingsDrawer.classList.add('hidden');
          settingsBtn.classList.remove('active');
        }
      });
    }
  }

  public getInput(): VehicleInput {
    // 1) Keyboard
    const kLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const kRight = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const kThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const kBrake = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const kHandbrake = this.keys.has('Space');
    const kNitrous = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('KeyN');

    // 2) Standard Gamepad API (Xbox / PlayStation / Mobile Bluetooth controllers)
    let gpSteer = 0;
    let gpThrottle = 0;
    let gpBrake = 0;
    let gpHandbrake = false;
    let gpNitrous = false;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (!gp) continue;
      const axis0 = gp.axes[0] || 0;
      if (Math.abs(axis0) > 0.08) gpSteer = Math.sign(axis0) * ((Math.abs(axis0) - 0.08) / 0.92);
      gpThrottle = Math.max(gpThrottle, gp.buttons[7]?.value || 0); // RT / R2
      gpBrake = Math.max(gpBrake, gp.buttons[6]?.value || 0);       // LT / L2
      if (gp.buttons[0]?.pressed || gp.buttons[2]?.pressed) gpHandbrake = true; // A / X
      if (gp.buttons[1]?.pressed || gp.buttons[5]?.pressed) gpNitrous = true;   // B / RB
      break;
    }

    // 3) Combine Touch + Keyboard + Gamepad cleanly
    const mode = STEER_LAYOUTS[this.layoutIndex].id;
    let steer = 0;
    if (mode === 'slider' && Math.abs(this.sliderValue) > 0.001) {
      steer = this.sliderValue;
    } else if (mode === 'wheel' && Math.abs(this.wheelValue) > 0.001) {
      steer = this.wheelValue;
    } else if (this.leftBtnActive !== this.rightBtnActive) {
      steer = this.leftBtnActive ? -1 : 1;
    } else if (kLeft !== kRight) {
      steer = kLeft ? -1 : 1;
    } else if (Math.abs(gpSteer) > 0.01) {
      steer = gpSteer;
    }

    const throttle = Math.max(this.throttleActive || kThrottle ? 1 : 0, gpThrottle);
    const brake = Math.max(this.brakeActive || kBrake ? 1 : 0, gpBrake);
    const handbrake = this.handbrakeActive || kHandbrake || gpHandbrake;
    const nitrous = this.nitrousActive || kNitrous || gpNitrous;

    return { steer, throttle, brake, handbrake, nitrous };
  }
}
