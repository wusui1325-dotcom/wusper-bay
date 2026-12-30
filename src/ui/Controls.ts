import { DrivingInput } from '../vehicle/CarController';

export interface ControlCallbacks {
  onCycleCamera: () => void;
  onCycleTime: () => void;
  onCyclePaint: () => void;
  onToggleLights: () => void;
  onToggleAudio: () => void;
  onResetCar: () => void;
  onToggleFullscreen: () => void;
  onOrbitDrag: (dx: number, dy: number) => void;
  onOrbitEnd: () => void;
  onUserGesture: () => void;
}

export class Controls {
  private keys = new Set<string>();

  // Simultaneous multi-touch pointer states
  private steerPointerId: number | null = null;
  private touchSteerValue = 0; // -1 to +1
  private leftBtnActive = false;
  private rightBtnActive = false;
  private throttleActive = false;
  private brakeActive = false;
  private handbrakeActive = false;

  // Canvas drag camera orbit state
  private orbitPointerId: number | null = null;
  private lastOrbitX = 0;
  private lastOrbitY = 0;

  public steerMode: 'slider' | 'buttons' = 'slider';

  private steerSliderPad: HTMLElement;
  private steerKnob: HTMLElement;
  private steerButtonsPad: HTMLElement;
  private lblSteerMode: HTMLElement;

  constructor(canvas: HTMLCanvasElement, callbacks: ControlCallbacks) {
    this.steerSliderPad = document.getElementById('steer-slider-pad')!;
    this.steerKnob = document.getElementById('steer-knob')!;
    this.steerButtonsPad = document.getElementById('steer-buttons-pad')!;
    this.lblSteerMode = document.getElementById('lbl-steer-mode')!;

    this.bindKeyboard(callbacks);
    this.bindTouchDriving(callbacks);
    this.bindCanvasOrbit(canvas, callbacks);
    this.bindToolbar(callbacks);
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
        else if (k === 'KeyT') cb.onCycleTime();
        else if (k === 'KeyP') cb.onCyclePaint();
        else if (k === 'KeyL') cb.onToggleLights();
        else if (k === 'KeyR') cb.onResetCar();
        else if (k === 'KeyF') cb.onToggleFullscreen();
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
    this.steerPointerId = null;
    this.touchSteerValue = 0;
    this.leftBtnActive = false;
    this.rightBtnActive = false;
    this.throttleActive = false;
    this.brakeActive = false;
    this.handbrakeActive = false;
    this.orbitPointerId = null;
    this.updateKnobVisual(0);
    document.querySelectorAll('.ctrl-btn.pressed').forEach((el) => el.classList.remove('pressed'));
  }

  private updateKnobVisual(val: number): void {
    const rect = this.steerSliderPad.getBoundingClientRect();
    const maxTravel = Math.max(40, rect.width * 0.5 - 36);
    this.steerKnob.style.transform = `translateX(${(val * maxTravel).toFixed(1)}px)`;
  }

  private bindTouchDriving(cb: ControlCallbacks): void {
    // 1) Precision Analog Steering Slider Pad
    const computeSliderVal = (clientX: number) => {
      const rect = this.steerSliderPad.getBoundingClientRect();
      const center = rect.left + rect.width * 0.5;
      const half = Math.max(30, rect.width * 0.5 - 22);
      const raw = (clientX - center) / half;
      const clamped = Math.max(-1, Math.min(1, raw));
      // Gentle deadzone + slightly progressive curve for fine highway control
      const abs = Math.abs(clamped);
      const shaped = abs < 0.06 ? 0 : Math.sign(clamped) * Math.pow((abs - 0.06) / 0.94, 1.15);
      this.touchSteerValue = shaped;
      this.updateKnobVisual(clamped);
    };

    this.steerSliderPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cb.onUserGesture();
      this.steerPointerId = e.pointerId;
      this.steerSliderPad.setPointerCapture(e.pointerId);
      computeSliderVal(e.clientX);
    });

    this.steerSliderPad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.steerPointerId) return;
      e.preventDefault();
      computeSliderVal(e.clientX);
    });

    const releaseSlider = (e: PointerEvent) => {
      if (e.pointerId !== this.steerPointerId) return;
      this.steerPointerId = null;
      this.touchSteerValue = 0;
      this.updateKnobVisual(0);
    };
    this.steerSliderPad.addEventListener('pointerup', releaseSlider);
    this.steerSliderPad.addEventListener('pointercancel', releaseSlider);

    // 2) Tactile Hold Buttons helper (supports simultaneous multi-touch via pointerId!)
    const bindHoldBtn = (id: string, onChange: (pressed: boolean) => void) => {
      const el = document.getElementById(id)!;
      const activeIds = new Set<number>();

      const sync = () => {
        const isDown = activeIds.size > 0;
        el.classList.toggle('pressed', isDown);
        onChange(isDown);
      };

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cb.onUserGesture();
        activeIds.add(e.pointerId);
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture unavailable
        }
        sync();
      });

      const end = (e: PointerEvent) => {
        if (!activeIds.has(e.pointerId)) return;
        activeIds.delete(e.pointerId);
        sync();
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      el.addEventListener('lostpointercapture', end);
    };

    bindHoldBtn('btn-steer-left', (d) => (this.leftBtnActive = d));
    bindHoldBtn('btn-steer-right', (d) => (this.rightBtnActive = d));
    bindHoldBtn('btn-throttle', (d) => (this.throttleActive = d));
    bindHoldBtn('btn-brake', (d) => (this.brakeActive = d));
    bindHoldBtn('btn-handbrake', (d) => (this.handbrakeActive = d));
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
      document.getElementById(id)!.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.onUserGesture();
        fn();
      });
    };

    click('btn-camera', cb.onCycleCamera);
    click('btn-time', cb.onCycleTime);
    click('btn-paint', cb.onCyclePaint);
    click('btn-lights', cb.onToggleLights);
    click('btn-audio', cb.onToggleAudio);
    click('btn-reset', cb.onResetCar);
    click('btn-fullscreen', cb.onToggleFullscreen);
    click('btn-steer-mode', () => {
      this.steerMode = this.steerMode === 'slider' ? 'buttons' : 'slider';
      this.steerSliderPad.classList.toggle('hidden', this.steerMode !== 'slider');
      this.steerButtonsPad.classList.toggle('hidden', this.steerMode !== 'buttons');
      this.lblSteerMode.textContent = this.steerMode === 'slider' ? '滑控' : '按鍵';
      this.touchSteerValue = 0;
      this.leftBtnActive = false;
      this.rightBtnActive = false;
      this.updateKnobVisual(0);
    });
  }

  public getInput(): DrivingInput {
    // Combine keyboard + touch seamlessly
    const kLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const kRight = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const kUp = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const kDown = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const kSpace = this.keys.has('Space');

    let steer = 0;
    if (this.steerMode === 'slider' && Math.abs(this.touchSteerValue) > 0.001) {
      steer = this.touchSteerValue;
    } else if (this.leftBtnActive !== this.rightBtnActive) {
      steer = this.leftBtnActive ? -1 : 1;
    } else if (kLeft !== kRight) {
      steer = kLeft ? -1 : 1;
    }

    const throttle = this.throttleActive || kUp ? 1 : 0;
    const brake = this.brakeActive || kDown ? 1 : 0;
    const handbrake = this.handbrakeActive || kSpace;

    return { steer, throttle, brake, handbrake };
  }
}
