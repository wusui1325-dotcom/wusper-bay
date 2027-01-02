import { VehicleTelemetry } from '../physics/VehiclePhysics';

/**
 * Ultra-compact, low-profile motorsport telemetry bar (244x52 logical px — ~74% less screen area!)
 * Zero neon, zero bulky dark card blocking the car or steering wheel.
 */
export class InstrumentCluster {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly w = 248;
  private readonly h = 54;
  private readonly dpr: number;

  private readonly driftBanner: HTMLElement;
  private readonly driftAngleEl: HTMLElement;
  private readonly driftDistEl: HTMLElement;
  private readonly n2oBtnFill: HTMLElement;
  private readonly n2oBtnRing: SVGCircleElement | null;
  private readonly n2oBtnPct: HTMLElement;
  private readonly n2oBtn: HTMLElement;
  private readonly n2oRingCircumference = 2 * Math.PI * 29;

  constructor() {
    this.canvas = document.getElementById('cluster-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = this.w * this.dpr;
    this.canvas.height = this.h * this.dpr;
    this.ctx.scale(this.dpr, this.dpr);

    this.driftBanner = document.getElementById('drift-banner')!;
    this.driftAngleEl = document.getElementById('drift-angle-val')!;
    this.driftDistEl = document.getElementById('drift-dist-val')!;
    this.n2oBtnFill = document.getElementById('n2o-btn-fill')!;
    this.n2oBtnRing = document.getElementById('n2o-btn-ring') as SVGCircleElement | null;
    this.n2oBtnPct = document.getElementById('n2o-btn-pct')!;
    this.n2oBtn = document.getElementById('btn-nitrous')!;
    if (this.n2oBtnRing) {
      this.n2oBtnRing.style.strokeDasharray = `${this.n2oRingCircumference.toFixed(2)}`;
    }
  }

  public render(t: VehicleTelemetry, fps: number): void {
    const ctx = this.ctx;
    const W = this.w;
    const H = this.h;
    ctx.clearRect(0, 0, W, H);

    // =========================================================================
    // 1) TOP SEGMENTED MOTORSPORT RPM TACHOMETER BAR (24 precision ticks)
    // =========================================================================
    const segCount = 24;
    const padX = 8;
    const barW = W - padX * 2;
    const segGap = 2;
    const segW = (barW - segGap * (segCount - 1)) / segCount;
    const rpmNorm = Math.max(0, Math.min(1, t.rpm / t.maxRpm));
    const litSegs = Math.round(rpmNorm * segCount);

    for (let i = 0; i < segCount; i++) {
      const sx = padX + i * (segW + segGap);
      const isLit = i < litSegs;
      const isRed = i >= 20;
      const isAmber = i >= 16 && i < 20;

      if (isLit) {
        ctx.fillStyle = isRed
          ? '#c9382b'
          : isAmber
            ? '#d99926'
            : t.nitrousActive
              ? '#4b95db'
              : '#e2e7ee';
      } else {
        ctx.fillStyle = isRed ? 'rgba(201, 56, 43, 0.24)' : 'rgba(255, 255, 255, 0.11)';
      }
      ctx.fillRect(sx, 5, segW, 5.5);
    }

    // =========================================================================
    // 2) COMPACT HORIZONTAL TELEMETRY ROW (Gear | Speed | B/T | N2O | G / FPS)
    // =========================================================================
    const rowY = 33;

    // A) Gear Box
    ctx.beginPath();
    ctx.roundRect(8, 17, 28, 30, 5);
    ctx.fillStyle = t.gear === 'R' ? 'rgba(201, 56, 43, 0.85)' : 'rgba(255, 255, 255, 0.10)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(220, 228, 238, 0.22)';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 18px "Barlow", "Inter", sans-serif';
    ctx.fillStyle = '#f4f7fa';
    ctx.fillText(t.gear, 22, 32.5);

    // B) Speed Digital Readout
    ctx.textAlign = 'right';
    ctx.font = '700 28px "Barlow", "Inter", sans-serif';
    ctx.fillStyle = '#f4f7fa';
    ctx.fillText(String(Math.round(t.speedKmh)), 92, rowY - 1);

    ctx.textAlign = 'left';
    ctx.font = '600 8px "Inter", sans-serif';
    ctx.fillStyle = 'rgba(195, 204, 216, 0.65)';
    ctx.fillText('KM/H', 95, 38);

    // C) Thin Live Brake & Throttle Micro-Bars
    const drawMicroBar = (x: number, val: number, col: string) => {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
      ctx.fillRect(x, 18, 4, 28);
      const fh = Math.max(0, Math.min(1, val)) * 28;
      if (fh > 0.5) {
        ctx.fillStyle = col;
        ctx.fillRect(x, 18 + (28 - fh), 4, fh);
      }
    };
    drawMicroBar(124, t.brake, '#c9382b');
    drawMicroBar(131, t.throttle, '#e0e6ee');

    // D) Compact N2O Horizontal Bar + Status
    const n2oX = 143;
    ctx.textAlign = 'left';
    ctx.font = '700 8.5px "JetBrains Mono", monospace';
    ctx.fillStyle = t.nitrousActive ? '#eef4fa' : '#6ea8dc';
    ctx.fillText(`N2O ${Math.round(t.nitrousLevel)}%`, n2oX, 23);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.beginPath();
    ctx.roundRect(n2oX, 30, 50, 5, 2);
    ctx.fill();
    const n2oW = Math.max(0, Math.min(1, t.nitrousLevel / 100)) * 50;
    if (n2oW > 0.5) {
      ctx.fillStyle = t.nitrousActive ? '#e4effa' : '#2f7ec7';
      ctx.beginPath();
      ctx.roundRect(n2oX, 30, n2oW, 5, 2);
      ctx.fill();
    }

    // Mini active telltale text below N2O bar (HBK / ABS / Surface)
    ctx.font = '700 7.5px "JetBrains Mono", monospace';
    if (t.handbrake) {
      ctx.fillStyle = '#e05347';
      ctx.fillText('HBK', n2oX, 43);
    } else if (t.absActive) {
      ctx.fillStyle = '#d99926';
      ctx.fillText('ABS', n2oX, 43);
    } else if (t.wheels[2].surface === 'concrete') {
      ctx.fillStyle = '#d99926';
      ctx.fillText('LOW GRIP', n2oX, 43);
    } else if (t.zeroTo100 !== null) {
      ctx.fillStyle = 'rgba(216, 224, 234, 0.78)';
      ctx.fillText(`0-100 ${t.zeroTo100.toFixed(1)}s`, n2oX, 43);
    } else {
      ctx.fillStyle = 'rgba(180, 190, 202, 0.5)';
      ctx.fillText(`${Math.round(t.rpm)} RPM`, n2oX, 43);
    }

    // E) Right Column: Combined G-Force + FPS
    const totalG = Math.hypot(t.latG, t.longG);
    ctx.textAlign = 'right';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = totalG > 0.95 ? '#d99926' : '#dce2ea';
    ctx.fillText(`${totalG.toFixed(1)}G`, W - 9, 25);

    ctx.font = '600 8.5px "JetBrains Mono", monospace';
    ctx.fillStyle = fps >= 50 ? 'rgba(195, 204, 216, 0.68)' : '#d99926';
    ctx.fillText(`${fps} FPS`, W - 9, 41);

    // =========================================================================
    // 3) SYNC N2O PUSH-TO-PASS RING & LIVE DRIFT BANNER
    // =========================================================================
    const n2oFrac = Math.max(0, Math.min(1, t.nitrousLevel / 100));
    const n2oPct = Math.round(t.nitrousLevel);
    this.n2oBtnFill.style.height = `${n2oPct}%`;
    if (this.n2oBtnRing) {
      this.n2oBtnRing.style.strokeDashoffset = `${(this.n2oRingCircumference * (1 - n2oFrac)).toFixed(2)}`;
    }
    this.n2oBtnPct.textContent = `${n2oPct}%`;
    this.n2oBtn.classList.toggle('n2o-active', t.nitrousActive);

    const showDrift = t.isDrifting && t.driftAngleDeg >= 9.5;
    this.driftBanner.classList.toggle('visible', showDrift);
    if (showDrift) {
      this.driftAngleEl.textContent = `${Math.round(t.driftAngleDeg)}°`;
      this.driftDistEl.textContent = `${Math.round(t.driftDistanceM)} M`;
    }
  }
}
