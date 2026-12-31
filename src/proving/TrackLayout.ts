import * as THREE from 'three';

export interface TrackFrame {
  pos: THREE.Vector3;
  tangent: THREE.Vector3; // Unit forward along track
  left: THREE.Vector3;    // Unit left (+Y x tangent)
  dist: number;           // Cumulative arc distance in meters
  halfWidth: number;      // Local half tarmac width (8..9m -> 16..18m wide!)
  curvature: number;      // Signed curvature (+ = curving LEFT, - = curving RIGHT)
}

export interface RectZone {
  cx: number;
  cz: number;
  w: number;
  l: number;
}

export interface CircleZone {
  cx: number;
  cz: number;
  r: number;
}

/**
 * Flowing, organic ~2.1 km Wusper Bay Motorsport Circuit & Infield Proving Park.
 * Zero grid blocks, zero narrow sticky roads: wide 16-18m tarmac, sweeping 90-115m curves,
 * dedicated 340m launch straight, and seamless open infield drift/stunt aprons.
 */
export class TrackLayout {
  public readonly frames: TrackFrame[] = [];
  public readonly totalLength: number;

  // Open infield & paddock paved zones (seamless flat tarmac aprons)
  public readonly pitLaneApron: RectZone = { cx: -16.5, cz: -14, w: 17, l: 256 };
  public readonly northConnector: RectZone = { cx: 48, cz: 92, w: 86, l: 30 };
  public readonly southConnector: RectZone = { cx: 48, cz: -124, w: 86, l: 28 };
  public readonly driftPadCircle: CircleZone = { cx: 142, cz: 112, r: 54 };
  public readonly concreteZone: RectZone = { cx: 142, cz: -18, w: 76, l: 102 };
  public readonly provingApron: RectZone = { cx: 142, cz: -136, w: 116, l: 96 };

  // Major braking-zone FIA gravel runoff beds (placed cleanly outside key apexes!)
  public readonly gravelTraps: {
    cx: number;
    cz: number;
    rx: number;
    rz: number;
    yaw: number;
  }[] = [
    // Turn 1 Bay Sweeper outer gravel trap
    { cx: 92, cz: 332, rx: 82, rz: 24, yaw: -0.14 },
    // Turn 3-4 Coastal Esses outer gravel trap
    { cx: 325, cz: 158, rx: 22, rz: 66, yaw: 0.22 },
    // Turn 6 Sunset Hairpin outer gravel trap
    { cx: 215, cz: -264, rx: 78, rz: 24, yaw: 0.22 },
  ];

  // Building exclusion footprints (Pit Complex & Grandstand) so trees/props never clip structures
  public readonly buildingBoxes: { minX: number; maxX: number; minZ: number; maxZ: number }[] = [
    { minX: -54, maxX: -24, minZ: -115, maxZ: 88 },  // Pit Garage & Control Tower
    { minX: 22, maxX: 46, minZ: -102, maxZ: 34 },    // Covered Tiered Grandstand
  ];

  constructor() {
    // 14 carefully hand-sculpted FIA circuit waypoints (counter-clockwise around +X infield)
    // Main Pit Straight runs strictly along x = 0 from z = -155 to z = +185 (340m dead straight!)
    const controlPts: [number, number, number][] = [
      // [x, z, halfWidth]
      [0, -155, 9.0],    // Final corner slingshot onto Main Straight
      [0, -60, 9.0],     // Start/Finish Grid & Car Spawn
      [0, 55, 9.0],      // Mid Main Straight
      [0, 182, 9.0],     // End of Main Straight braking zone
      [34, 272, 8.6],    // Turn 1 Bay Sweeper entry
      [128, 314, 8.4],   // Turn 1-2 wide high-speed drift apex
      [238, 282, 8.2],   // Turn 2 exit
      [298, 194, 8.2],   // North-East sweep
      [292, 94, 8.0],    // Turn 3 Coastal Esses entry
      [252, 12, 8.0],    // Turn 4 Esses mid-bend (right-hand S-curve!)
      [298, -76, 8.2],   // Turn 5 South-East drift transition
      [272, -184, 8.6],  // Turn 6 Sunset Hairpin braking zone
      [176, -246, 9.0],  // Turn 6 wide hairpin apex
      [64, -238, 9.0],   // Turn 7 Final Corner onto Main Straight
    ];

    const curvePts = controlPts.map(([x, z]) => new THREE.Vector3(x, 0, z));
    const widthTable = controlPts.map(([, , hw]) => hw);
    const spline = new THREE.CatmullRomCurve3(curvePts, true, 'centripetal', 0.45);

    const SAMPLES = 440;
    const rawPositions: THREE.Vector3[] = [];
    const rawHalfWidths: number[] = [];

    for (let i = 0; i < SAMPLES; i++) {
      const u = i / SAMPLES;
      rawPositions.push(spline.getPointAt(u));
      // Smoothly interpolate half-width across waypoints
      const fIdx = u * widthTable.length;
      const i0 = Math.floor(fIdx) % widthTable.length;
      const i1 = (i0 + 1) % widthTable.length;
      const frac = fIdx - Math.floor(fIdx);
      rawHalfWidths.push(THREE.MathUtils.lerp(widthTable[i0], widthTable[i1], frac));
    }

    // Keep Main Straight (x near 0, z between -145 and +172) laser-straight so grid markings align cleanly
    for (let i = 0; i < SAMPLES; i++) {
      const p = rawPositions[i];
      if (Math.abs(p.x) < 3.5 && p.z > -145 && p.z < 172) {
        const blend = THREE.MathUtils.smoothstep(Math.min(p.z + 145, 172 - p.z), 0, 28);
        p.x = THREE.MathUtils.lerp(p.x, 0, blend);
      }
    }

    let cumDist = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const prev = rawPositions[(i - 1 + SAMPLES) % SAMPLES];
      const curr = rawPositions[i];
      const next = rawPositions[(i + 1) % SAMPLES];

      if (i > 0) cumDist += curr.distanceTo(prev);

      const tPrev = new THREE.Vector3().subVectors(curr, prev).normalize();
      const tNext = new THREE.Vector3().subVectors(next, curr).normalize();
      const tangent = new THREE.Vector3().addVectors(tPrev, tNext).normalize();
      // Left normal in XZ plane (+Y x tangent)
      const left = new THREE.Vector3(tangent.z, 0, -tangent.x).normalize();

      // Signed curvature: positive when curving toward +left (LEFT turn), negative when curving RIGHT
      const crossY = tPrev.z * tNext.x - tPrev.x * tNext.z;
      const segLen = Math.max(0.5, prev.distanceTo(next) * 0.5);
      const curvature = Math.asin(THREE.MathUtils.clamp(crossY, -0.99, 0.99)) / segLen;

      this.frames.push({
        pos: curr.clone(),
        tangent,
        left,
        dist: cumDist,
        halfWidth: rawHalfWidths[i],
        curvature,
      });
    }

    // Smooth curvature over +/- 4 samples so apex curbs & racing-line grooves flow organically
    const smoothCurv = new Float32Array(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) {
      let acc = 0;
      for (let k = -4; k <= 4; k++) {
        acc += this.frames[(i + k + SAMPLES) % SAMPLES].curvature;
      }
      smoothCurv[i] = acc / 9;
    }
    for (let i = 0; i < SAMPLES; i++) {
      this.frames[i].curvature = smoothCurv[i];
    }

    this.totalLength = cumDist + rawPositions[0].distanceTo(rawPositions[SAMPLES - 1]);
  }

  /**
   * Returns closest distance from (x, z) to the circuit centerline, plus signed lateral offset and frame index.
   * Signed offset > 0 means on the LEFT (infield) side of track; < 0 means on the RIGHT (outer) side.
   */
  public nearestCenterline(x: number, z: number): {
    dist: number;
    signedOffset: number;
    frameIndex: number;
    halfWidth: number;
  } {
    let bestD2 = Infinity;
    let bestIdx = 0;
    const n = this.frames.length;
    // Coarse stride 4 then refine locally (ultra fast!)
    for (let i = 0; i < n; i += 4) {
      const p = this.frames[i].pos;
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    let refinedIdx = bestIdx;
    for (let k = -4; k <= 4; k++) {
      const idx = (bestIdx + k + n) % n;
      const p = this.frames[idx].pos;
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        refinedIdx = idx;
      }
    }
    const f = this.frames[refinedIdx];
    const dx = x - f.pos.x;
    const dz = z - f.pos.z;
    const signedOffset = dx * f.left.x + dz * f.left.z;
    return {
      dist: Math.sqrt(bestD2),
      signedOffset,
      frameIndex: refinedIdx,
      halfWidth: f.halfWidth,
    };
  }

  private inRect(x: number, z: number, r: RectZone, pad = 0): boolean {
    return (
      Math.abs(x - r.cx) <= r.w * 0.5 + pad &&
      Math.abs(z - r.cz) <= r.l * 0.5 + pad
    );
  }

  public isInGravelTrap(x: number, z: number): boolean {
    for (const g of this.gravelTraps) {
      const dx = x - g.cx;
      const dz = z - g.cz;
      const c = Math.cos(-g.yaw);
      const s = Math.sin(-g.yaw);
      const lx = (dx * c - dz * s) / g.rx;
      const lz = (dx * s + dz * c) / g.rz;
      if (lx * lx + lz * lz <= 1.0) return true;
    }
    return false;
  }

  public isInConcretePad(x: number, z: number): boolean {
    return this.inRect(x, z, this.concreteZone, 0);
  }

  public isOnPavedSurface(x: number, z: number, margin = 0): boolean {
    const near = this.nearestCenterline(x, z);
    if (near.dist <= near.halfWidth + margin) return true;
    if (this.inRect(x, z, this.pitLaneApron, margin)) return true;
    if (this.inRect(x, z, this.northConnector, margin)) return true;
    if (this.inRect(x, z, this.southConnector, margin)) return true;
    if (this.inRect(x, z, this.concreteZone, margin)) return true;
    if (this.inRect(x, z, this.provingApron, margin)) return true;
    const dPad = Math.hypot(x - this.driftPadCircle.cx, z - this.driftPadCircle.cz);
    if (dPad <= this.driftPadCircle.r + margin) return true;
    return false;
  }

  public isInsideBuilding(x: number, z: number, pad = 4): boolean {
    for (const b of this.buildingBoxes) {
      if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
        return true;
      }
    }
    return false;
  }

  /**
   * Computes surrounding coastal valley elevation height for any world point (x, z).
   * Strictly 0.0 inside the entire drivable motorsport park basin, rising organically outside
   * into craggy, multi-ridge coastal mountain ranges (55-128m tall) framing every vista!
   */
  public sampleValleyHeight(x: number, z: number): number {
    const bx = (x - 110) / 285;
    const bz = (z - 22) / 345;
    const ellipR = Math.hypot(bx, bz);

    // Guarantee completely flat basin across the entire drivable circuit, paddock, and gravel traps
    if (ellipR <= 1.06) return 0;

    const footHills = THREE.MathUtils.smoothstep(ellipR, 1.06, 1.54);
    const highRidges = THREE.MathUtils.smoothstep(ellipR, 1.22, 2.20);

    // Multi-octave craggy coastal mountain ridges (sharp ridged-multifractal crests, zero smooth camel lumps!)
    const w1 = 1.0 - Math.abs(Math.sin(x * 0.0052 + z * 0.0038 + 0.6));
    const w2 = 1.0 - Math.abs(Math.sin(x * 0.0115 - z * 0.0094 + 1.9));
    const w3 = 1.0 - Math.abs(Math.sin(x * 0.0235 + z * 0.0195 - 0.8));
    const ang = Math.atan2(z - 22, x - 110);
    const macroPeak = 0.58 + 0.42 * Math.pow(0.5 + 0.5 * Math.sin(ang * 3.0 + 0.9), 1.4);
    const subPeak = 0.65 + 0.35 * Math.sin(ang * 7.0 - 1.7);

    // Hero layered coastal ranges to the North & West-North
    const northBoost = 1.0 + 0.46 * THREE.MathUtils.smoothstep(z, -40, 460);
    const ridgeProfile = w1 * w1 * 0.48 + w2 * w2 * 0.32 + w3 * 0.20;
    const h = (footHills * 38 + highRidges * 94) * (0.34 + ridgeProfile * 0.88) * macroPeak * subPeak * northBoost;
    return Math.max(0, h);
  }
}
