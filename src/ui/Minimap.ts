import { BRIDGE, EW_ROADS, NS_ROADS, SEAWALL_X } from '../world/WorldMap';

export class Minimap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private wrap: HTMLElement;
  private compassEl: HTMLElement;

  // Map spans world X in [-470, +900], Z in [-520, +520]
  private minX = -470;
  private maxX = 900;
  private minZ = -540;
  private maxZ = 540;

  constructor() {
    this.canvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.wrap = document.getElementById('minimap-wrap')!;
    this.compassEl = document.getElementById('compass-label')!;

    this.wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      this.wrap.classList.toggle('expanded');
    });
  }

  private toMap(x: number, z: number): [number, number] {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const pad = 12;
    const nx = (x - this.minX) / (this.maxX - this.minX);
    const nz = (z - this.minZ) / (this.maxZ - this.minZ);
    return [pad + nx * (w - pad * 2), pad + nz * (h - pad * 2)];
  }

  public render(playerX: number, playerZ: number, heading: number, trafficCoords: { x: number; z: number }[]): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Bay water background
    ctx.fillStyle = '#182936';
    ctx.fillRect(0, 0, w, h);

    // City landmass
    const [lx0, lz0] = this.toMap(-470, -470);
    const [lx1, lz1] = this.toMap(SEAWALL_X, 470);
    ctx.fillStyle = '#2a3037';
    ctx.fillRect(lx0, lz0, lx1 - lx0, lz1 - lz0);

    // City avenues
    ctx.strokeStyle = '#5c6570';
    ctx.lineCap = 'round';
    for (const r of NS_ROADS) {
      const [x0, y0] = this.toMap(r.coord, r.min);
      const [x1, y1] = this.toMap(r.coord, r.max);
      ctx.lineWidth = r.width > 20 ? 3.2 : 2.2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    for (const r of EW_ROADS) {
      const [x0, y0] = this.toMap(r.min, r.coord);
      const [x1, y1] = this.toMap(r.max, r.coord);
      ctx.lineWidth = r.width > 20 ? 3.2 : 2.2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Elevated Bay Bridge Loop
    ctx.strokeStyle = '#9aa5b2';
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    const [bs0x, bs0y] = this.toMap(BRIDGE.rampStartX, BRIDGE.southZ);
    const [bs1x, bs1y] = this.toMap(BRIDGE.straightEndX, BRIDGE.southZ);
    const [be0x, be0y] = this.toMap(BRIDGE.eastX, BRIDGE.curveCenterZSouth);
    const [be1x, be1y] = this.toMap(BRIDGE.eastX, BRIDGE.curveCenterZNorth);
    const [bn1x, bn1y] = this.toMap(BRIDGE.straightEndX, BRIDGE.northZ);
    const [bn0x, bn0y] = this.toMap(BRIDGE.rampStartX, BRIDGE.northZ);
    ctx.moveTo(bs0x, bs0y);
    ctx.lineTo(bs1x, bs1y);
    ctx.quadraticCurveTo(be0x, bs1y, be0x, be0y);
    ctx.lineTo(be1x, be1y);
    ctx.quadraticCurveTo(be1x, bn1y, bn1x, bn1y);
    ctx.lineTo(bn0x, bn0y);
    ctx.stroke();

    // Traffic dots
    ctx.fillStyle = 'rgba(210, 216, 224, 0.45)';
    for (const tc of trafficCoords) {
      const [tx, ty] = this.toMap(tc.x, tc.z);
      ctx.fillRect(tx - 1.5, ty - 1.5, 3, 3);
    }

    // Player chevron
    const [px, py] = this.toMap(playerX, playerZ);
    // In canvas, +X is right, +Y is down (+Z). Car forward vector is (sin(h), cos(h)).
    const angle = Math.atan2(Math.cos(heading), Math.sin(heading));
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);
    ctx.fillStyle = '#f2f4f7';
    ctx.strokeStyle = '#12161c';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(7.5, 0);
    ctx.lineTo(-5.2, -4.8);
    ctx.lineTo(-2.6, 0);
    ctx.lineTo(-5.2, 4.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Compass heading label (0 = S, PI = N, PI/2 = E, -PI/2 = W)
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const deg = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    this.compassEl.textContent = dirs[Math.round(deg / 45) % 8];
  }
}
