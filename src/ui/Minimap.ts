import { LIGHTHOUSE_PLAZA, ROUNDABOUT_CENTER, ROUNDABOUT_OUTER_R, RoadNetwork, WATER_LEVEL, WHARF_APRON } from '../world/RoadNetwork';

export class Minimap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private wrap: HTMLElement;
  private compassEl: HTMLElement;
  private bgCanvas: HTMLCanvasElement;
  private roadNet: RoadNetwork;

  // World bounding window covering the entire handcrafted coastal peninsula
  private minX = -530;
  private maxX = 480;
  private minZ = -540;
  private maxZ = 450;

  constructor(roadNet: RoadNetwork) {
    this.roadNet = roadNet;
    this.canvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.wrap = document.getElementById('minimap-wrap')!;
    this.compassEl = document.getElementById('compass-label')!;

    this.bgCanvas = document.createElement('canvas');
    this.bgCanvas.width = this.canvas.width;
    this.bgCanvas.height = this.canvas.height;
    this.bakeStaticMap();

    this.wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      this.wrap.classList.toggle('expanded');
    });
  }

  private toMap(x: number, z: number): [number, number] {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const pad = 10;
    const nx = (x - this.minX) / (this.maxX - this.minX);
    const nz = (z - this.minZ) / (this.maxZ - this.minZ);
    return [pad + nx * (w - pad * 2), pad + nz * (h - pad * 2)];
  }

  private bakeStaticMap(): void {
    const ctx = this.bgCanvas.getContext('2d')!;
    const w = this.bgCanvas.width;
    const h = this.bgCanvas.height;

    // Sample actual handcrafted peninsula coastline & elevation shading directly onto static minimap cache!
    const img = ctx.createImageData(w, h);
    const pad = 10;
    for (let py = 0; py < h; py++) {
      const nz = (py - pad) / (h - pad * 2);
      const wz = this.minZ + nz * (this.maxZ - this.minZ);
      for (let px = 0; px < w; px++) {
        const nx = (px - pad) / (w - pad * 2);
        const wx = this.minX + nx * (this.maxX - this.minX);
        const elev = this.roadNet.baseTerrainHeight(wx, wz);
        const idx = (py * w + px) * 4;
        if (elev < WATER_LEVEL + 0.1) {
          // Bay water
          img.data[idx] = 22;
          img.data[idx + 1] = 40;
          img.data[idx + 2] = 52;
        } else {
          // Peninsula land with subtle topographic shading
          const shade = Math.min(28, Math.max(0, Math.round(elev * 0.65)));
          img.data[idx] = 42 + shade;
          img.data[idx + 1] = 48 + shade;
          img.data[idx + 2] = 52 + Math.round(shade * 0.85);
        }
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Draw Wharf Drift Apron & Lighthouse Turnaround
    const [ax0, az0] = this.toMap(WHARF_APRON.minX, WHARF_APRON.minZ);
    const [ax1, az1] = this.toMap(WHARF_APRON.maxX, WHARF_APRON.maxZ);
    ctx.fillStyle = '#474f59';
    ctx.fillRect(ax0, az0, ax1 - ax0, az1 - az0);

    const [lx, lz] = this.toMap(LIGHTHOUSE_PLAZA.x, LIGHTHOUSE_PLAZA.z);
    ctx.beginPath();
    ctx.arc(lx, lz, 6, 0, Math.PI * 2);
    ctx.fill();

    // Draw all handcrafted spline roads!
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const route of this.roadNet.routes) {
      const pts = route.points;
      for (let i = 0; i < (route.closed ? pts.length : pts.length - 1); i++) {
        const p0 = pts[i];
        const p1 = pts[(i + 1) % pts.length];
        const [x0, y0] = this.toMap(p0.pos.x, p0.pos.z);
        const [x1, y1] = this.toMap(p1.pos.x, p1.pos.z);
        ctx.strokeStyle = p0.isBridge ? '#aeb9c7' : p0.isTunnel ? '#6f7985' : '#85909d';
        ctx.lineWidth = p0.isBridge ? 3.8 : 3.2;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }

    // Civic Plaza Roundabout ring
    const [rx, ry] = this.toMap(ROUNDABOUT_CENTER.x, ROUNDABOUT_CENTER.z);
    const mapR = (ROUNDABOUT_OUTER_R / (this.maxX - this.minX)) * (w - pad * 2);
    ctx.strokeStyle = '#9aa5b2';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(rx, ry, mapR * 0.78, 0, Math.PI * 2);
    ctx.stroke();
  }

  public render(playerX: number, playerZ: number, heading: number, trafficCoords: { x: number; z: number }[]): void {
    const ctx = this.ctx;
    ctx.drawImage(this.bgCanvas, 0, 0);

    // Traffic dots
    ctx.fillStyle = 'rgba(214, 220, 228, 0.55)';
    for (const tc of trafficCoords) {
      const [tx, ty] = this.toMap(tc.x, tc.z);
      ctx.fillRect(tx - 1.5, ty - 1.5, 3, 3);
    }

    // Player chevron
    const [px, py] = this.toMap(playerX, playerZ);
    const angle = Math.atan2(Math.cos(heading), Math.sin(heading));
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);
    ctx.fillStyle = '#f4f6f8';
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

    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const deg = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    this.compassEl.textContent = dirs[Math.round(deg / 45) % 8];
  }
}
