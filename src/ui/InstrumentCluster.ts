import { VehicleTelemetry } from '../physics/VehiclePhysics';

export class InstrumentCluster {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly w = 320;
  private readonly h = 152;
  private readonly dpr: number;

  // Drift overlay elements (lightweight DOM refs updated only when changed)
  private readonly driftBanner: HTMLElement;
  private readonly driftAngleEl: HTMLElement;
  private readonly driftDistEl: HTMLElement;
  private readonly n2oBtnFill: HTMLElement;
  private readonly n2oBtnPct: HTMLElement;
  private readonly n2oBtn: HTMLElement;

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
    this.n2oBtnPct = document.getElementById('n2o-btn-pct')!;
    this.n2oBtn = document.getElementById('btn-nitrous')!;
  }

  public render(t: VehicleTelemetry, fps: number): void {
    const ctx = this.ctx;
    const W = this.w;
    const H = this.h;
    ctx.clearRect(0, 0, W, H);

    // =========================================================================
    // 1) CENTER ANALOG TACHOMETER (0 - 8000 RPM)
    // =========================================================================
    const cx = W * 0.5;
    const cy = H * 0.56;
    const rOuter = 64;
    const rInner = 50;

    // Dial housing background disc
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter + 4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(14, 17, 22, 0.90)';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(210, 218, 228, 0.22)';
    ctx.stroke();

    // Tachometer sweep angles: 140 deg to 400 deg (260 deg sweep)
    const startAng = (140 * Math.PI) / 180;
    const endAng = (400 * Math.PI) / 180;
    const sweep = endAng - startAng;

    const rpmNorm = Math.max(0, Math.min(1, t.rpm / t.maxRpm));
    const redlineStart = 7000 / t.maxRpm;

    // Base recessed track
    ctx.beginPath();
    ctx.arc(cx, cy, (rOuter + rInner) * 0.5, startAng, endAng);
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.stroke();

    // Redline sector track (7k-8k RPM)
    ctx.beginPath();
    ctx.arc(cx, cy, (rOuter + rInner) * 0.5, startAng + sweep * redlineStart, endAng);
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(201, 56, 43, 0.36)';
    ctx.stroke();

    // Active RPM progress arc
    const activeAng = startAng + sweep * rpmNorm;
    ctx.beginPath();
    ctx.arc(cx, cy, (rOuter + rInner) * 0.5, startAng, activeAng);
    ctx.lineWidth = 10;
    ctx.strokeStyle =
      rpmNorm >= redlineStart
        ? '#c9382b'
        : t.nitrousActive
          ? '#3b88d4'
          : '#d6dce4';
    ctx.stroke();

    // Precision tick marks & numerals 0..8
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 16; i++) {
      const frac = i / 16;
      const a = startAng + sweep * frac;
      const isMajor = i % 2 === 0;
      const inRed = frac >= redlineStart;
      const r0 = isMajor ? rInner - 2 : rInner + 3;
      const r1 = rOuter;

      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineWidth = isMajor ? 1.8 : 1.0;
      ctx.strokeStyle = inRed ? '#d4473b' : isMajor ? '#e4e8ee' : 'rgba(220, 226, 234, 0.42)';
      ctx.stroke();

      if (isMajor) {
        const num = i / 2;
        const rn = rInner - 11;
        ctx.font = '600 9.5px "Barlow", "Inter", sans-serif';
        ctx.fillStyle = inRed ? '#e05347' : 'rgba(224, 230, 238, 0.85)';
        ctx.fillText(String(num), cx + Math.cos(a) * rn, cy + Math.sin(a) * rn);
      }
    }

    // Shift-light strip along top arc of cluster (6 solid motorsport LEDs)
    const ledCount = 6;
    for (let i = 0; i < ledCount; i++) {
      const lx = cx - 25 + i * 10;
      const ly = 11;
      const threshold = 0.72 + i * 0.044;
      const lit = rpmNorm >= threshold;
      ctx.beginPath();
      ctx.roundRect(lx - 3.5, ly - 2.2, 7, 4.4, 1.5);
      if (lit) {
        ctx.fillStyle = i >= 4 ? '#c9382b' : i >= 2 ? '#d99926' : '#e6ebf0';
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      }
      ctx.fill();
    }

    // Physical Tachometer Needle
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(activeAng);
    ctx.beginPath();
    ctx.moveTo(16, -1.2);
    ctx.lineTo(rOuter - 1, -0.5);
    ctx.lineTo(rOuter - 1, 0.5);
    ctx.lineTo(16, 1.2);
    ctx.closePath();
    ctx.fillStyle = '#d94032';
    ctx.fill();
    ctx.restore();

    // Digital Speedometer inside center dial
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 28px "Barlow", "Inter", sans-serif';
    ctx.fillStyle = '#f3f5f8';
    ctx.fillText(String(Math.round(t.speedKmh)), cx, cy - 3);

    ctx.font = '600 8.5px "Inter", sans-serif';
    ctx.fillStyle = 'rgba(205, 214, 224, 0.65)';
    ctx.fillText('KM/H', cx, cy + 16);

    // Gear Indicator Box tucked neatly at bottom of center dial
    const gearBoxW = 28;
    const gearBoxH = 22;
    ctx.beginPath();
    ctx.roundRect(cx - gearBoxW / 2, cy + 26, gearBoxW, gearBoxH, 4);
    ctx.fillStyle = t.gear === 'R' ? 'rgba(201, 56, 43, 0.85)' : 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.stroke();

    ctx.font = '700 14px "Barlow", "Inter", sans-serif';
    ctx.fillStyle = '#f6f8fa';
    ctx.fillText(t.gear, cx, cy + 37.5);

    // =========================================================================
    // 2) LEFT WING: 2D G-FORCE FRICTION CIRCLE + PEDAL BARS + TELLTALES
    // =========================================================================
    const gx = 43;
    const gy = 54;
    const gRad = 26;

    // G-Force plot housing
    ctx.beginPath();
    ctx.arc(gx, gy, gRad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(14, 17, 22, 0.86)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(210, 218, 228, 0.2)';
    ctx.stroke();

    // Inner 0.5G ring & crosshairs
    ctx.beginPath();
    ctx.arc(gx, gy, gRad * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(gx - gRad, gy);
    ctx.lineTo(gx + gRad, gy);
    ctx.moveTo(gx, gy - gRad);
    ctx.lineTo(gx, gy + gRad);
    ctx.stroke();

    // G-dot (clamped to 1.6G radius)
    const maxG = 1.6;
    const gDotX = gx + Math.max(-1, Math.min(1, -t.latG / maxG)) * (gRad - 3);
    const gDotY = gy + Math.max(-1, Math.min(1, t.longG / maxG)) * (gRad - 3);
    ctx.beginPath();
    ctx.arc(gDotX, gDotY, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = Math.hypot(t.latG, t.longG) > 0.95 ? '#d99926' : '#e8edf2';
    ctx.fill();

    // Combined G numeric label
    const totalG = Math.hypot(t.latG, t.longG);
    ctx.font = '600 9.5px "JetBrains Mono", "Inter", monospace';
    ctx.fillStyle = 'rgba(220, 226, 234, 0.82)';
    ctx.fillText(`${totalG.toFixed(2)}G`, gx, gy + gRad + 11);

    // Pedal telemetry bars (Brake left, Throttle right)
    const drawMiniBar = (x: number, y: number, bw: number, bh: number, val: number, color: string, lbl: string) => {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(x, y, bw, bh);
      const fillH = Math.max(0, Math.min(1, val)) * bh;
      ctx.fillStyle = color;
      ctx.fillRect(x, y + (bh - fillH), bw, fillH);
      ctx.font = '600 7.5px "Inter", sans-serif';
      ctx.fillStyle = 'rgba(205, 214, 224, 0.65)';
      ctx.fillText(lbl, x + bw / 2, y + bh + 9);
    };
    drawMiniBar(77, 28, 5, 52, t.brake, '#c9382b', 'B');
    drawMiniBar(85, 28, 5, 52, t.throttle, '#dce2e8', 'T');

    // Telltale indicator lamps (ABS / TCS / HBK)
    const drawLamp = (x: number, y: number, label: string, active: boolean, activeBg: string) => {
      ctx.beginPath();
      ctx.roundRect(x, y, 25, 13, 2.5);
      ctx.fillStyle = active ? activeBg : 'rgba(255, 255, 255, 0.08)';
      ctx.fill();
      ctx.font = '700 7.5px "Inter", sans-serif';
      ctx.fillStyle = active ? '#111418' : 'rgba(180, 190, 202, 0.45)';
      ctx.fillText(label, x + 12.5, y + 7);
    };
    drawLamp(14, 118, 'ABS', t.absActive, '#d99926');
    drawLamp(42, 118, 'TCS', t.tcsActive, '#d99926');
    drawLamp(70, 118, 'HBK', t.handbrake, '#c9382b');

    // =========================================================================
    // 3) RIGHT WING: N2O PRESSURE BAR + SURFACE + LAUNCH TIMER + FPS
    // =========================================================================
    const rx = W - 88;

    // N2O Vertical Pressure Gauge
    const n2oX = W - 88;
    const n2oY = 26;
    const n2oW = 10;
    const n2oH = 66;
    ctx.beginPath();
    ctx.roundRect(n2oX, n2oY, n2oW, n2oH, 3);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.fill();

    const n2oFrac = Math.max(0, Math.min(1, t.nitrousLevel / 100));
    const n2oFillH = n2oFrac * n2oH;
    if (n2oFillH > 0.5) {
      ctx.beginPath();
      ctx.roundRect(n2oX, n2oY + (n2oH - n2oFillH), n2oW, n2oFillH, 3);
      ctx.fillStyle = t.nitrousActive ? '#e3edf8' : '#2f7ec7';
      ctx.fill();
    }

    ctx.textAlign = 'left';
    ctx.font = '700 9px "Inter", sans-serif';
    ctx.fillStyle = t.nitrousActive ? '#f0f5fa' : '#6ba8de';
    ctx.fillText('N2O', rx + 16, 33);

    ctx.font = '700 14px "JetBrains Mono", "Inter", monospace';
    ctx.fillStyle = '#eef2f6';
    ctx.fillText(`${Math.round(t.nitrousLevel)}%`, rx + 16, 49);

    // Surface Grip Badge
    const surf = t.wheels[2].surface;
    const surfText = surf === 'concrete' ? 'LOW GRIP' : surf === 'metal' ? 'RAMP' : 'ASPHALT';
    ctx.font = '600 8.5px "Inter", sans-serif';
    ctx.fillStyle = surf === 'concrete' ? '#d99926' : 'rgba(195, 204, 214, 0.72)';
    ctx.fillText(surfText, rx + 16, 68);

    // 0-100 km/h Launch Readout
    const launchText = t.zeroTo100 !== null ? `0-100 ${t.zeroTo100.toFixed(2)}s` : '0-100 --.--s';
    ctx.font = '600 8.5px "JetBrains Mono", "Inter", monospace';
    ctx.fillStyle = t.zeroTo100 !== null ? '#e6ebf0' : 'rgba(180, 190, 202, 0.52)';
    ctx.fillText(launchText, rx + 16, 86);

    // FPS telemetry bottom right
    ctx.font = '600 9px "JetBrains Mono", "Inter", monospace';
    ctx.fillStyle = fps >= 50 ? 'rgba(205, 214, 224, 0.78)' : '#d99926';
    ctx.fillText(`${fps} FPS`, rx + 16, 126);

    // =========================================================================
    // 4) SYNC NITROUS BUTTON FILL & LIVE DRIFT BANNER
    // =========================================================================
    const n2oPct = Math.round(t.nitrousLevel);
    this.n2oBtnFill.style.height = `${n2oPct}%`;
    this.n2oBtnPct.textContent = `${n2oPct}%`;
    this.n2oBtn.classList.toggle('n2o-active', t.nitrousActive);

    const showDrift = t.isDrifting && t.driftAngleDeg >= 12;
    this.driftBanner.classList.toggle('visible', showDrift);
    if (showDrift) {
      this.driftAngleEl.textContent = `${Math.round(t.driftAngleDeg)}°`;
      this.driftDistEl.textContent = `${Math.round(t.driftDistanceM)} M`;
    }
  }
}
