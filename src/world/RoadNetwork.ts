import * as THREE from 'three';

export type RoadTag = 'harbor' | 'bridge' | 'tunnel' | 'cliff' | 'hills' | 'wharf' | 'civic' | 'roundabout' | 'apron' | 'lighthouse';
export type SurfaceKind = 'asphalt' | 'cobble' | 'concrete' | 'dirt';

export interface RoadSamplePoint {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  normal: THREE.Vector3;
  halfWidth: number;
  tag: RoadTag;
  hasGuardrailLeft: boolean;
  hasGuardrailRight: boolean;
  isBridge: boolean;
  isTunnel: boolean;
  distAlong: number;
  routeId: string;
}

export interface RoadRoute {
  id: string;
  closed: boolean;
  points: RoadSamplePoint[];
  totalLength: number;
}

export interface ColliderBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
}

export interface ColliderCyl {
  x: number;
  z: number;
  r: number;
  minY: number;
  maxY: number;
}

export interface SurfaceQuery {
  height: number;
  normal: THREE.Vector3;
  surface: SurfaceKind;
  onRoad: boolean;
  onBridge: boolean;
  inTunnel: boolean;
  nearestRoadDist: number;
  nearestPoint: RoadSamplePoint | null;
}

export interface DistrictInfo {
  en: string;
  zh: string;
}

export const WATER_LEVEL = -1.6;
export const ROUNDABOUT_CENTER = new THREE.Vector3(0, 0.8, 0);
export const ROUNDABOUT_INNER_R = 17.5;
export const ROUNDABOUT_OUTER_R = 36.5;

// Drift Apron / Boatyard Wharf open concrete area
export const WHARF_APRON = {
  minX: 165,
  maxX: 335,
  minZ: 288,
  maxZ: 392,
  height: 0.72,
};

// Lighthouse Turnaround Plaza
export const LIGHTHOUSE_PLAZA = {
  x: 425,
  z: 340,
  radius: 26,
  height: 1.1,
};

interface ControlNode {
  x: number;
  y: number;
  z: number;
  hw: number;
  tag: RoadTag;
  grL?: boolean;
  grR?: boolean;
}

function sampleCurve(id: string, nodes: ControlNode[], closed: boolean, spacing = 2.6): RoadRoute {
  const vecs = nodes.map((n) => new THREE.Vector3(n.x, n.y, n.z));
  const curve = new THREE.CatmullRomCurve3(vecs, closed, 'centripetal', 0.45);
  const totalLen = curve.getLength();
  const count = Math.max(16, Math.round(totalLen / spacing));

  const points: RoadSamplePoint[] = [];
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i <= (closed ? count - 1 : count); i++) {
    const u = i / count;
    const pos = curve.getPointAt(u % 1);
    const tangent = curve.getTangentAt(u % 1).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, up).normalize();
    // Road normal is perpendicular to tangent & right (handles hill climb & bridge ramp slope!)
    const normal = new THREE.Vector3().crossVectors(right, tangent).normalize();

    // Interpolate metadata from nearest segment control nodes
    const segFloat = u * (closed ? nodes.length : nodes.length - 1);
    const i0 = Math.floor(segFloat) % nodes.length;
    const i1 = (i0 + 1) % nodes.length;
    const f = segFloat - Math.floor(segFloat);
    const n0 = nodes[i0];
    const n1 = nodes[closed ? i1 : Math.min(nodes.length - 1, i0 + 1)];

    const hw = THREE.MathUtils.lerp(n0.hw, n1.hw, f);
    const tag = f < 0.5 ? n0.tag : n1.tag;
    const isBridge = tag === 'bridge';
    const isTunnel = tag === 'tunnel';
    const hasGuardrailLeft = isBridge || isTunnel || (f < 0.5 ? !!n0.grL : !!n1.grL);
    const hasGuardrailRight = isBridge || isTunnel || (f < 0.5 ? !!n0.grR : !!n1.grR);

    points.push({
      pos,
      tangent,
      right,
      normal,
      halfWidth: hw,
      tag,
      hasGuardrailLeft,
      hasGuardrailRight,
      isBridge,
      isTunnel,
      distAlong: u * totalLen,
      routeId: id,
    });
  }

  return { id, closed, points, totalLength: totalLen };
}

export class RoadNetwork {
  public routes: RoadRoute[] = [];
  public mainCircuit: RoadRoute;
  public civicEast: RoadRoute;
  public civicSouth: RoadRoute;
  public civicWest: RoadRoute;
  public lighthouseSpur: RoadRoute;

  public collidersBox: ColliderBox[] = [];
  public collidersCyl: ColliderCyl[] = [];

  // Spatial hash for O(1) road point queries (cell size 24m)
  private cellSize = 24;
  private grid = new Map<string, RoadSamplePoint[]>();

  constructor() {
    // 1) PRIMARY COASTAL CIRCUIT (~3.0 km organic loop — ZERO grid!)
    // Ordered counter-clockwise from South Harbor Promenade -> North -> Cable-Stayed Bridge -> Tunnel -> Cliff Overlook -> Hairpin -> Hills -> Boatyard
    this.mainCircuit = sampleCurve(
      'coastal_circuit',
      [
        { x: 222, y: 0.8,  z: 215,  hw: 9.5, tag: 'harbor', grR: true },  // Spawn straight along Yacht Harbor!
        { x: 234, y: 0.8,  z: 105,  hw: 9.5, tag: 'harbor', grR: true },  // Harbor sweeping bayfront
        { x: 228, y: 0.8,  z: 12,   hw: 9.5, tag: 'harbor', grR: true },  // Civic Blvd junction
        { x: 212, y: 0.8,  z: -88,  hw: 9.2, tag: 'harbor', grR: true },  // Historic Customs House curve
        { x: 176, y: 4.5,  z: -195, hw: 9.0, tag: 'bridge', grL: true, grR: true }, // Bridge South climb
        { x: 126, y: 15.5, z: -315, hw: 9.2, tag: 'bridge', grL: true, grR: true }, // Cable-Stayed Bridge deck
        { x: 46,  y: 23.5, z: -425, hw: 9.5, tag: 'bridge', grL: true, grR: true }, // Diamond Pylon span
        { x: -85, y: 27.5, z: -472, hw: 9.2, tag: 'bridge', grL: true, grR: true }, // North bridge deck
        { x: -215, y: 29.5, z: -442, hw: 8.6, tag: 'tunnel', grL: true, grR: true }, // Rock Tunnel East Portal
        { x: -328, y: 31.0, z: -368, hw: 8.4, tag: 'tunnel', grL: true, grR: true }, // Inside Headland Tunnel
        { x: -412, y: 32.2, z: -265, hw: 8.6, tag: 'tunnel', grL: true, grR: true }, // Rock Tunnel West Portal
        { x: -458, y: 34.0, z: -130, hw: 8.8, tag: 'cliff',  grL: true, grR: true }, // Panoramic Cliff Overlook
        { x: -446, y: 31.5, z: 12,   hw: 8.6, tag: 'cliff',  grL: true, grR: true }, // Cliffside S-Curve North
        { x: -412, y: 26.5, z: 105,  hw: 8.6, tag: 'cliff',  grL: false, grR: true }, // Civic West Hilltop Junction
        { x: -462, y: 19.5, z: 215,  hw: 8.8, tag: 'cliff',  grL: true, grR: true }, // Wide Sweeping Hairpin Apex!
        { x: -362, y: 13.0, z: 296,  hw: 8.6, tag: 'hills',  grR: true },  // Pacific Heights Terrace Descent
        { x: -225, y: 6.2,  z: 288,  hw: 8.8, tag: 'hills' },               // Villa Avenue Sweeper
        { x: -102, y: 2.0,  z: 268,  hw: 9.0, tag: 'wharf' },               // Lower Wharf Approach
        { x: 18,   y: 1.0,  z: 274,  hw: 9.2, tag: 'wharf' },               // Boatyard Blvd (South Civic Junction)
        { x: 138,  y: 0.8,  z: 278,  hw: 9.5, tag: 'wharf' },               // Boatyard Apron Edge
      ],
      true,
      2.5
    );

    // 2) BRANCH A: Civic Grand Boulevard (Roundabout East -> Yacht Harbor)
    this.civicEast = sampleCurve(
      'civic_east',
      [
        { x: 27,  y: 0.8, z: 2,  hw: 8.8, tag: 'civic' },
        { x: 96,  y: 0.8, z: 14, hw: 9.0, tag: 'civic' },
        { x: 165, y: 0.8, z: 20, hw: 9.0, tag: 'civic' },
        { x: 228, y: 0.8, z: 15, hw: 9.2, tag: 'harbor' },
      ],
      false,
      2.5
    );

    // 3) BRANCH B: Harbor Market Avenue (Roundabout South -> Old Boatyard Blvd)
    this.civicSouth = sampleCurve(
      'civic_south',
      [
        { x: 0,   y: 0.8, z: 27,  hw: 8.5, tag: 'civic' },
        { x: -8,  y: 0.85, z: 110, hw: 8.5, tag: 'civic' },
        { x: 4,   y: 0.95, z: 196, hw: 8.5, tag: 'civic' },
        { x: 18,  y: 1.0, z: 274, hw: 9.0, tag: 'wharf' },
      ],
      false,
      2.5
    );

    // 4) BRANCH C: Pacific Heights Winding Hill Climb (Roundabout West -> Cliffside Overlook Junction!)
    this.civicWest = sampleCurve(
      'civic_west',
      [
        { x: -27,  y: 0.8,  z: 0,   hw: 8.4, tag: 'civic' },
        { x: -115, y: 3.4,  z: -16, hw: 8.4, tag: 'hills' },
        { x: -208, y: 10.5, z: 18,  hw: 8.2, tag: 'hills', grR: true },
        { x: -315, y: 19.2, z: 72,  hw: 8.2, tag: 'hills', grR: true },
        { x: -412, y: 26.5, z: 105, hw: 8.6, tag: 'cliff' },
      ],
      false,
      2.5
    );

    // 5) BRANCH D: Lighthouse Rocky Breakwater Causeway (from Wharf Apron out to Wusper Point Lighthouse!)
    this.lighthouseSpur = sampleCurve(
      'lighthouse_spur',
      [
        { x: 318, y: 0.72, z: 336, hw: 7.5, tag: 'lighthouse' },
        { x: 365, y: 0.9,  z: 344, hw: 7.0, tag: 'lighthouse', grL: true, grR: true },
        { x: 412, y: 1.1,  z: 340, hw: 8.0, tag: 'lighthouse' },
      ],
      false,
      2.5
    );

    this.routes = [
      this.mainCircuit,
      this.civicEast,
      this.civicSouth,
      this.civicWest,
      this.lighthouseSpur,
    ];

    // Populate spatial hash
    for (const route of this.routes) {
      for (const pt of route.points) {
        const cx = Math.floor(pt.pos.x / this.cellSize);
        const cz = Math.floor(pt.pos.z / this.cellSize);
        const key = `${cx},${cz}`;
        let list = this.grid.get(key);
        if (!list) {
          list = [];
          this.grid.set(key, list);
        }
        list.push(pt);
      }
    }

    // Center fountain island collider in the Civic Plaza Roundabout
    this.addCylCollider(ROUNDABOUT_CENTER.x, ROUNDABOUT_CENTER.z, ROUNDABOUT_INNER_R - 0.6, 0, 18);
  }

  public addBoxCollider(minX: number, maxX: number, minZ: number, maxZ: number, minY = -2, maxY = 120): void {
    this.collidersBox.push({ minX, maxX, minZ, maxZ, minY, maxY });
  }

  public addCylCollider(x: number, z: number, r: number, minY = -2, maxY = 120): void {
    this.collidersCyl.push({ x, z, r, minY, maxY });
  }

  /**
   * Natural coastal peninsula terrain height (BEFORE road carving)
   * East (x > 250) and North-East (bay cove) dip gracefully under the Pacific water;
   * West & Northwest rise organically into dramatic Marin-style coastal headlands!
   */
  public baseTerrainHeight(x: number, z: number): number {
    // Bay shoreline curve: coastline hugs ~X = 248 near harbor, curves northwest into cove near Bridge!
    let coastX = 248;
    if (z < -110) {
      // Northern Bay Cove recedes westward so the Cable-Stayed Bridge spans real open ocean water!
      const t = Math.min(1, (-110 - z) / 260);
      coastX = 248 - t * t * 440;
    } else if (z > 270) {
      // Southern Wharf & rocky point juts out east into the bay
      const t = Math.min(1, (z - 270) / 110);
      coastX = 248 + Math.sin(t * Math.PI) * 105;
    }

    const distInland = coastX - x;

    // Under-water seabed sloping cleanly down
    if (distInland < -22) {
      return Math.max(-14, WATER_LEVEL - 2.5 + (distInland + 22) * 0.08);
    }

    // Coastal lowland town shelf (flat-ish 0.4m - 1.2m around harbor & civic plaza)
    let h = 0.6;
    if (distInland < 0) {
      // Smooth shoreline slope into water
      const u = (distInland + 22) / 22; // 0 at water, 1 at coast
      h = THREE.MathUtils.lerp(WATER_LEVEL - 2.5, 0.55, u * u * (3 - 2 * u));
    }

    // Western & Northwestern Headlands (Marin-style sculpted coastal hills rising smoothly west of X = -110)
    if (x < -80) {
      const wDist = (-80 - x) / 360;
      const hillRise = Math.pow(Math.max(0, wDist), 1.45) * 44;
      const ridgeNoise =
        Math.sin(x * 0.011 + z * 0.009) * 6.5 +
        Math.cos(x * 0.023 - z * 0.017) * 3.8;
      h += hillRise + ridgeNoise * Math.min(1, wDist);
    }

    // Extra granite headland peak right over the Headland Rock Tunnel (x ~ -320, z ~ -370) so tunnel bores THROUGH a real mountain!
    const tdx = (x - (-325)) / 145;
    const tdz = (z - (-375)) / 125;
    const tunnelPeak = Math.exp(-(tdx * tdx + tdz * tdz)) * 42;
    h += tunnelPeak;

    // Southern coastal rolling ridge south of Z = 360
    if (z > 350 && x < 140) {
      const sDist = (z - 350) / 220;
      h += Math.pow(sDist, 1.4) * 32;
    }

    // Gentle flattening near Civic Plaza Roundabout so the town center sits harmoniously
    const rDist = Math.hypot(x - ROUNDABOUT_CENTER.x, z - ROUNDABOUT_CENTER.z);
    if (rDist < 120) {
      const flatBlend = Math.max(0, 1 - rDist / 120);
      h = THREE.MathUtils.lerp(h, 0.65, flatBlend * flatBlend * (3 - 2 * flatBlend));
    }

    return h;
  }

  /**
   * Find closest road sample point within search radius using spatial hash
   */
  public findNearestRoad(x: number, z: number, preferNonBridge = false): { point: RoadSamplePoint | null; dist: number } {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    let best: RoadSamplePoint | null = null;
    let bestDistSq = Infinity;

    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const list = this.grid.get(`${cx + dx},${cz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          if (preferNonBridge && (p.isBridge || p.isTunnel)) continue;
          const dSq = (p.pos.x - x) * (p.pos.x - x) + (p.pos.z - z) * (p.pos.z - z);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            best = p;
          }
        }
      }
    }

    return { point: best, dist: Math.sqrt(bestDistSq) };
  }

  /**
   * Compute sculpted terrain height INCLUDING smooth cut-and-fill blending into all ground roads, roundabout, and wharf apron!
   * (Bridge spans & underground tunnel bores do NOT pull the ground terrain up/down to them!)
   */
  public getTerrainHeight(x: number, z: number): number {
    let h = this.baseTerrainHeight(x, z);

    // 1) Civic Plaza Roundabout & surrounding stone plaza
    const rDist = Math.hypot(x - ROUNDABOUT_CENTER.x, z - ROUNDABOUT_CENTER.z);
    if (rDist < ROUNDABOUT_OUTER_R + 24) {
      const t = Math.max(0, Math.min(1, (ROUNDABOUT_OUTER_R + 24 - rDist) / 24));
      h = THREE.MathUtils.lerp(h, 0.78, t * t * (3 - 2 * t));
    }

    // 2) Boatyard Open Concrete Drift Apron
    const ax = Math.max(WHARF_APRON.minX, Math.min(x, WHARF_APRON.maxX));
    const az = Math.max(WHARF_APRON.minZ, Math.min(z, WHARF_APRON.maxZ));
    const aDist = Math.hypot(x - ax, z - az);
    if (aDist < 20) {
      const t = Math.max(0, Math.min(1, (20 - aDist) / 20));
      h = THREE.MathUtils.lerp(h, WHARF_APRON.height - 0.05, t * t * (3 - 2 * t));
    }

    // 3) Lighthouse rocky point
    const lhDist = Math.hypot(x - LIGHTHOUSE_PLAZA.x, z - LIGHTHOUSE_PLAZA.z);
    if (lhDist < LIGHTHOUSE_PLAZA.radius + 18) {
      const t = Math.max(0, Math.min(1, (LIGHTHOUSE_PLAZA.radius + 18 - lhDist) / 18));
      h = THREE.MathUtils.lerp(h, LIGHTHOUSE_PLAZA.height - 0.05, t * t * (3 - 2 * t));
    }

    // 4) Ground roads carve smooth embankments & roadbeds into coastal hillsides!
    const near = this.findNearestRoad(x, z, true);
    if (near.point) {
      const p = near.point;
      const shoulder = p.halfWidth + 2.2;
      const blendSpan = 19.0;
      if (near.dist < shoulder + blendSpan) {
        const u = Math.max(0, Math.min(1, (shoulder + blendSpan - near.dist) / blendSpan));
        const smooth = u * u * (3 - 2 * u);
        // Keep terrain slightly below asphalt road slab (-0.08m) so asphalt never z-fights!
        h = THREE.MathUtils.lerp(h, p.pos.y - 0.08, smooth);
      }
    }

    return h;
  }

  /**
   * Authoritative drivable surface query for vehicle physics (handles roads, roundabout, bridge deck, tunnel floor, wharf apron, and off-road terrain!)
   */
  public sampleSurface(x: number, z: number): SurfaceQuery {
    // 1) Civic Plaza Roundabout ring
    const rDist = Math.hypot(x - ROUNDABOUT_CENTER.x, z - ROUNDABOUT_CENTER.z);
    if (rDist >= ROUNDABOUT_INNER_R - 0.5 && rDist <= ROUNDABOUT_OUTER_R + 1.5) {
      return {
        height: ROUNDABOUT_CENTER.y,
        normal: new THREE.Vector3(0, 1, 0),
        surface: 'cobble',
        onRoad: true,
        onBridge: false,
        inTunnel: false,
        nearestRoadDist: 0,
        nearestPoint: null,
      };
    }

    // 2) Boatyard Open Drift Apron
    if (
      x >= WHARF_APRON.minX - 2 &&
      x <= WHARF_APRON.maxX + 2 &&
      z >= WHARF_APRON.minZ - 2 &&
      z <= WHARF_APRON.maxZ + 2
    ) {
      return {
        height: WHARF_APRON.height,
        normal: new THREE.Vector3(0, 1, 0),
        surface: 'concrete',
        onRoad: true,
        onBridge: false,
        inTunnel: false,
        nearestRoadDist: 0,
        nearestPoint: null,
      };
    }

    // 3) Lighthouse Turnaround Plaza
    const lhDist = Math.hypot(x - LIGHTHOUSE_PLAZA.x, z - LIGHTHOUSE_PLAZA.z);
    if (lhDist <= LIGHTHOUSE_PLAZA.radius + 1.5) {
      return {
        height: LIGHTHOUSE_PLAZA.height,
        normal: new THREE.Vector3(0, 1, 0),
        surface: 'concrete',
        onRoad: true,
        onBridge: false,
        inTunnel: false,
        nearestRoadDist: 0,
        nearestPoint: null,
      };
    }

    // 4) Closest road spline point (including elevated bridge & rock tunnel!)
    const near = this.findNearestRoad(x, z, false);
    if (near.point && near.dist <= near.point.halfWidth + 1.4) {
      const p = near.point;
      return {
        height: p.pos.y,
        normal: p.normal.clone(),
        surface: 'asphalt',
        onRoad: true,
        onBridge: p.isBridge,
        inTunnel: p.isTunnel,
        nearestRoadDist: near.dist,
        nearestPoint: p,
      };
    }

    // 5) Off-road sculpted coastal terrain
    const eps = 1.2;
    const hC = this.getTerrainHeight(x, z);
    const hX = this.getTerrainHeight(x + eps, z);
    const hZ = this.getTerrainHeight(x, z + eps);
    const normal = new THREE.Vector3(-(hX - hC) / eps, 1, -(hZ - hC) / eps).normalize();

    return {
      height: Math.max(WATER_LEVEL + 0.1, hC),
      normal,
      surface: hC < 1.2 && x > 140 ? 'concrete' : 'dirt',
      onRoad: false,
      onBridge: false,
      inTunnel: false,
      nearestRoadDist: near.dist,
      nearestPoint: near.point,
    };
  }

  /**
   * Resolve vehicle collision smoothly against guardrails (bridge, tunnel, cliffs, seawall),
   * handcrafted hero buildings, lighthouse, and roundabout fountain island!
   */
  public resolveCollision(
    x: number,
    z: number,
    y: number,
    radius: number
  ): { x: number; z: number; hit: boolean; nx: number; nz: number } {
    let cx = x;
    let cz = z;
    let hit = false;
    let nx = 0;
    let nz = 0;

    // 1) Guardrails on Bridge, Rock Tunnel, Coastal Cliff Drop-offs, and Harbor Seawall!
    const near = this.findNearestRoad(cx, cz, false);
    if (near.point) {
      const p = near.point;
      const dx = cx - p.pos.x;
      const dz = cz - p.pos.z;
      // Signed lateral distance along p.right (+ is right side of travel, - is left side)
      const lat = dx * p.right.x + dz * p.right.z;
      const limit = p.halfWidth - 0.55 - radius;

      // Check if we're within road corridor & hitting an active guardrail
      const inWharf =
        cx >= WHARF_APRON.minX - 6 &&
        cx <= WHARF_APRON.maxX + 6 &&
        cz >= WHARF_APRON.minZ - 6 &&
        cz <= WHARF_APRON.maxZ + 6;
      const inLighthouse = Math.hypot(cx - LIGHTHOUSE_PLAZA.x, cz - LIGHTHOUSE_PLAZA.z) < LIGHTHOUSE_PLAZA.radius + 4;
      const inRoundabout = Math.hypot(cx - ROUNDABOUT_CENTER.x, cz - ROUNDABOUT_CENTER.z) < ROUNDABOUT_OUTER_R + 4;

      if (!inWharf && !inLighthouse && !inRoundabout && Math.abs(lat) < p.halfWidth + 8) {
        if (p.hasGuardrailRight && lat > limit) {
          const push = lat - limit;
          cx -= p.right.x * push;
          cz -= p.right.z * push;
          nx = -p.right.x;
          nz = -p.right.z;
          hit = true;
        } else if (p.hasGuardrailLeft && lat < -limit) {
          const push = -limit - lat;
          cx += p.right.x * push;
          cz += p.right.z * push;
          nx = p.right.x;
          nz = p.right.z;
          hit = true;
        }
      }
    }

    // 2) Prevent driving into deep ocean water off the Wharf Apron or Lighthouse Point
    const surfH = this.getTerrainHeight(cx, cz);
    const onBridgeOrTunnel = near.point && (near.point.isBridge || near.point.isTunnel) && near.dist < near.point.halfWidth + 2;
    if (!onBridgeOrTunnel && surfH < WATER_LEVEL + 0.55) {
      // Gently push inland toward center of peninsula
      const toCenterX = -cx;
      const toCenterZ = 80 - cz;
      const len = Math.hypot(toCenterX, toCenterZ) || 1;
      cx += (toCenterX / len) * 1.6;
      cz += (toCenterZ / len) * 1.6;
      nx = toCenterX / len;
      nz = toCenterZ / len;
      hit = true;
    }

    // 3) Outer peninsula cliff bounds
    if (cx < -515) { cx = -515; nx = 1; hit = true; }
    if (cx > 465) { cx = 465; nx = -1; hit = true; }
    if (cz < -525) { cz = -525; nz = 1; hit = true; }
    if (cz > 425) { cz = 425; nz = -1; hit = true; }

    // 4) Cylindrical colliders (Roundabout fountain, Lighthouse tower, Bridge pylon caissons)
    for (let i = 0; i < this.collidersCyl.length; i++) {
      const c = this.collidersCyl[i];
      if (y + 1.5 < c.minY || y > c.maxY) continue;
      const dx = cx - c.x;
      const dz = cz - c.z;
      const minD = c.r + radius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minD * minD) {
        const d = Math.sqrt(dSq) || 0.001;
        const pnx = dx / d;
        const pnz = dz / d;
        cx = c.x + pnx * minD;
        cz = c.z + pnz * minD;
        nx = pnx;
        nz = pnz;
        hit = true;
      }
    }

    // 5) Handcrafted Building AABB colliders
    for (let i = 0; i < this.collidersBox.length; i++) {
      const b = this.collidersBox[i];
      if (y + 1.5 < b.minY || y > b.maxY) continue;
      const clX = Math.max(b.minX, Math.min(cx, b.maxX));
      const clZ = Math.max(b.minZ, Math.min(cz, b.maxZ));
      const dx = cx - clX;
      const dz = cz - clZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < radius * radius) {
        const d = Math.sqrt(dSq);
        if (d > 0.0001) {
          const push = radius - d;
          nx = dx / d;
          nz = dz / d;
          cx += nx * push;
          cz += nz * push;
        } else {
          const dl = Math.abs(cx - b.minX);
          const dr = Math.abs(b.maxX - cx);
          const dt = Math.abs(cz - b.minZ);
          const db = Math.abs(b.maxZ - cz);
          const m = Math.min(dl, dr, dt, db);
          if (m === dl) { cx = b.minX - radius; nx = -1; }
          else if (m === dr) { cx = b.maxX + radius; nx = 1; }
          else if (m === dt) { cz = b.minZ - radius; nz = -1; }
          else { cz = b.maxZ + radius; nz = 1; }
        }
        hit = true;
      }
    }

    return { x: cx, z: cz, hit, nx, nz };
  }

  public getDistrictAt(x: number, z: number): DistrictInfo {
    const rDist = Math.hypot(x - ROUNDABOUT_CENTER.x, z - ROUNDABOUT_CENTER.z);
    if (rDist < 72) return { en: 'CIVIC PLAZA ROUNDABOUT', zh: '海灣市政圓環廣場' };

    if (Math.hypot(x - LIGHTHOUSE_PLAZA.x, z - LIGHTHOUSE_PLAZA.z) < 90) {
      return { en: 'WUSPER POINT LIGHTHOUSE', zh: '灣角海岸燈塔' };
    }
    if (x > 140 && z > 255) {
      return { en: 'OLD BOATYARD & MARITIME WHARF', zh: '老船塢碼頭廣場' };
    }

    const near = this.findNearestRoad(x, z, false);
    if (near.point && near.dist < 30) {
      switch (near.point.tag) {
        case 'bridge':
          return { en: 'BAY CROSSING CABLE-STAYED BRIDGE', zh: '跨灣斜張大橋' };
        case 'tunnel':
          return { en: 'HEADLAND ROCK TUNNEL', zh: '岬角穿山隧道' };
        case 'cliff':
          return { en: 'COASTAL CLIFFSIDE OVERLOOK', zh: '海岸懸崖盤山公路' };
        case 'hills':
          return { en: 'PACIFIC HEIGHTS TERRACE', zh: '太平洋高地別墅坡道' };
        case 'harbor':
          return { en: 'MARINA YACHT PROMENADE', zh: '遊艇碼頭海濱大道' };
        case 'civic':
          return { en: 'GRAND BAYFRONT BOULEVARD', zh: '海灣大道建築群' };
        case 'wharf':
          return { en: 'MARITIME WHARF DRIVE', zh: '港務碼頭大道' };
      }
    }
    return { en: 'WUSPER BAY PENINSULA', zh: '舊金山海岸半島' };
  }
}
