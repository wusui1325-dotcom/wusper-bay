import * as THREE from 'three';

export interface RoadDef {
  axis: 'x' | 'z'; // 'z' = runs N-S at fixed x; 'x' = runs E-W at fixed z
  coord: number;
  width: number;
  min: number;
  max: number;
  nameEn: string;
  nameZh: string;
}

export interface ColliderBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
}

export interface SurfaceSample {
  height: number;
  normal: THREE.Vector3;
  onBridge: boolean;
  onRoad: boolean;
}

export interface DistrictInfo {
  en: string;
  zh: string;
}

// San Francisco Bayfront Urban Grid
export const NS_ROADS: RoadDef[] = [
  { axis: 'z', coord: -410, width: 18, min: -440, max: 440, nameEn: 'PRESIDIO COASTAL DR', nameZh: '普雷西迪奧濱海路' },
  { axis: 'z', coord: -280, width: 22, min: -440, max: 440, nameEn: 'VAN NESS AVENUE', nameZh: '范內斯大道' },
  { axis: 'z', coord: -155, width: 18, min: -440, max: 440, nameEn: 'KEARNY STREET', nameZh: '科尼街' },
  { axis: 'z', coord: -30,  width: 20, min: -440, max: 440, nameEn: 'MONTGOMERY STREET', nameZh: '蒙哥馬利大道' },
  { axis: 'z', coord: 95,   width: 18, min: -440, max: 440, nameEn: 'BATTERY STREET', nameZh: '巴特里街' },
  { axis: 'z', coord: 220,  width: 24, min: -440, max: 440, nameEn: 'THE EMBARCADERO', nameZh: '舊金山濱海大道' },
];

export const EW_ROADS: RoadDef[] = [
  { axis: 'x', coord: -440, width: 20, min: -410, max: 232, nameEn: 'MARINA BOULEVARD', nameZh: '濱海碼頭大道' },
  { axis: 'x', coord: -290, width: 18, min: -410, max: 220, nameEn: 'CHESTNUT STREET', nameZh: '栗樹街' },
  { axis: 'x', coord: -145, width: 18, min: -410, max: 220, nameEn: 'CALIFORNIA STREET', nameZh: '加利福尼亞街' },
  { axis: 'x', coord: 0,    width: 24, min: -410, max: 220, nameEn: 'MARKET STREET', nameZh: '市場大道' },
  { axis: 'x', coord: 145,  width: 18, min: -410, max: 220, nameEn: 'HOWARD STREET', nameZh: '霍華德街' },
  { axis: 'x', coord: 290,  width: 18, min: -410, max: 220, nameEn: 'BRANNAN STREET', nameZh: '布蘭南街' },
  { axis: 'x', coord: 440,  width: 20, min: -410, max: 232, nameEn: 'BAYSHORE EXPRESSWAY', nameZh: '海灣快速路' },
];

// Bridge loop parameters
export const BRIDGE = {
  deckHeight: 22.0,
  deckHalfWidth: 10.0,
  rampStartX: 235.0,
  rampEndX: 445.0,
  straightEndX: 760.0,
  curveRadius: 80.0,
  southZ: 440.0,
  northZ: -440.0,
  eastX: 840.0, // straightEndX + curveRadius
  curveCenterZSouth: 360.0, // southZ - curveRadius
  curveCenterZNorth: -360.0, // northZ + curveRadius
  towerX1: 500.0,
  towerX2: 680.0,
};

export const SEAWALL_X = 258.0;
export const WEST_BOUNDARY_X = -428.0;
export const NORTH_BOUNDARY_Z = -462.0;
export const SOUTH_BOUNDARY_Z = 462.0;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function smoothstepDeriv(edge0: number, edge1: number, x: number): number {
  if (x <= edge0 || x >= edge1) return 0;
  const span = edge1 - edge0;
  const t = (x - edge0) / span;
  return (6 * t * (1 - t)) / span;
}

export function bridgeRampHeight(x: number): number {
  return BRIDGE.deckHeight * smoothstep(BRIDGE.rampStartX, BRIDGE.rampEndX, x);
}

export function bridgeRampSlopeX(x: number): number {
  return BRIDGE.deckHeight * smoothstepDeriv(BRIDGE.rampStartX, BRIDGE.rampEndX, x);
}

export class WorldMap {
  public colliders: ColliderBox[] = [];

  public addCollider(minX: number, maxX: number, minZ: number, maxZ: number, minY = 0, maxY = 120): void {
    this.colliders.push({ minX, maxX, minZ, maxZ, minY, maxY });
  }

  /**
   * Check whether (x, z) lies on the elevated Bay Bridge loop and return deck height + normal
   */
  public sampleBridge(x: number, z: number): { onDeck: boolean; height: number; normal: THREE.Vector3 } {
    const hw = BRIDGE.deckHalfWidth + 0.8;

    // South straight span + ramp: Z near +440, X in [232, 760]
    if (x >= 232 && x <= BRIDGE.straightEndX && Math.abs(z - BRIDGE.southZ) <= hw) {
      const h = bridgeRampHeight(x);
      const sx = bridgeRampSlopeX(x);
      const normal = new THREE.Vector3(-sx, 1, 0).normalize();
      return { onDeck: true, height: h, normal };
    }

    // North straight span + ramp: Z near -440, X in [232, 760]
    if (x >= 232 && x <= BRIDGE.straightEndX && Math.abs(z - BRIDGE.northZ) <= hw) {
      const h = bridgeRampHeight(x);
      const sx = bridgeRampSlopeX(x);
      const normal = new THREE.Vector3(-sx, 1, 0).normalize();
      return { onDeck: true, height: h, normal };
    }

    // East causeway straight: X near 840, Z in [-360, +360]
    if (z >= BRIDGE.curveCenterZNorth && z <= BRIDGE.curveCenterZSouth && Math.abs(x - BRIDGE.eastX) <= hw) {
      return { onDeck: true, height: BRIDGE.deckHeight, normal: new THREE.Vector3(0, 1, 0) };
    }

    // Southeast 90-degree curve: center (760, 360), x >= 760, z >= 360
    if (x >= BRIDGE.straightEndX && z >= BRIDGE.curveCenterZSouth) {
      const dx = x - BRIDGE.straightEndX;
      const dz = z - BRIDGE.curveCenterZSouth;
      const r = Math.hypot(dx, dz);
      if (Math.abs(r - BRIDGE.curveRadius) <= hw) {
        return { onDeck: true, height: BRIDGE.deckHeight, normal: new THREE.Vector3(0, 1, 0) };
      }
    }

    // Northeast 90-degree curve: center (760, -360), x >= 760, z <= -360
    if (x >= BRIDGE.straightEndX && z <= BRIDGE.curveCenterZNorth) {
      const dx = x - BRIDGE.straightEndX;
      const dz = z - BRIDGE.curveCenterZNorth;
      const r = Math.hypot(dx, dz);
      if (Math.abs(r - BRIDGE.curveRadius) <= hw) {
        return { onDeck: true, height: BRIDGE.deckHeight, normal: new THREE.Vector3(0, 1, 0) };
      }
    }

    return { onDeck: false, height: 0, normal: new THREE.Vector3(0, 1, 0) };
  }

  public isOnCityRoad(x: number, z: number): boolean {
    for (const r of NS_ROADS) {
      if (Math.abs(x - r.coord) <= r.width * 0.5 && z >= r.min - 12 && z <= r.max + 12) {
        return true;
      }
    }
    for (const r of EW_ROADS) {
      if (Math.abs(z - r.coord) <= r.width * 0.5 && x >= r.min - 12 && x <= r.max + 12) {
        return true;
      }
    }
    return false;
  }

  public sampleSurface(x: number, z: number): SurfaceSample {
    const br = this.sampleBridge(x, z);
    if (br.onDeck) {
      return { height: br.height, normal: br.normal, onBridge: true, onRoad: true };
    }
    const onRoad = this.isOnCityRoad(x, z);
    // Sidewalks are gently raised 0.14m above asphalt roads
    const height = onRoad ? 0.0 : 0.12;
    return { height, normal: new THREE.Vector3(0, 1, 0), onBridge: false, onRoad };
  }

  /**
   * Resolve vehicle sphere/circle collision against buildings, seawall, city perimeter, and bridge Jersey barriers.
   * Returns corrected (x, z) and collision normal (nx, nz) + impact flag.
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

    const br = this.sampleBridge(cx, cz);
    const inBridgeEntrySouth = cx > 232 && Math.abs(cz - BRIDGE.southZ) <= BRIDGE.deckHalfWidth + 6;
    const inBridgeEntryNorth = cx > 232 && Math.abs(cz - BRIDGE.northZ) <= BRIDGE.deckHalfWidth + 6;

    // If on or entering bridge loop, enforce concrete Jersey barriers smoothly
    if (cx > 246 || br.onDeck || inBridgeEntrySouth || inBridgeEntryNorth) {
      const innerLimit = BRIDGE.deckHalfWidth - 0.85 - radius;

      if (cx >= 232 && cx <= BRIDGE.straightEndX && cz > 0) {
        // South straight deck barriers
        const dz = cz - BRIDGE.southZ;
        if (dz > innerLimit) {
          cz = BRIDGE.southZ + innerLimit;
          hit = true;
          nz = -1;
        } else if (dz < -innerLimit) {
          cz = BRIDGE.southZ - innerLimit;
          hit = true;
          nz = 1;
        }
      } else if (cx >= 232 && cx <= BRIDGE.straightEndX && cz < 0) {
        // North straight deck barriers
        const dz = cz - BRIDGE.northZ;
        if (dz > innerLimit) {
          cz = BRIDGE.northZ + innerLimit;
          hit = true;
          nz = -1;
        } else if (dz < -innerLimit) {
          cz = BRIDGE.northZ - innerLimit;
          hit = true;
          nz = 1;
        }
      } else if (cx > BRIDGE.straightEndX && cz > BRIDGE.curveCenterZSouth) {
        // SE curve radial barriers
        const dx = cx - BRIDGE.straightEndX;
        const dz = cz - BRIDGE.curveCenterZSouth;
        const r = Math.hypot(dx, dz) || 1;
        const rMin = BRIDGE.curveRadius - innerLimit;
        const rMax = BRIDGE.curveRadius + innerLimit;
        if (r < rMin) {
          cx = BRIDGE.straightEndX + (dx / r) * rMin;
          cz = BRIDGE.curveCenterZSouth + (dz / r) * rMin;
          hit = true;
          nx = dx / r;
          nz = dz / r;
        } else if (r > rMax) {
          cx = BRIDGE.straightEndX + (dx / r) * rMax;
          cz = BRIDGE.curveCenterZSouth + (dz / r) * rMax;
          hit = true;
          nx = -dx / r;
          nz = -dz / r;
        }
      } else if (cx > BRIDGE.straightEndX && cz < BRIDGE.curveCenterZNorth) {
        // NE curve radial barriers
        const dx = cx - BRIDGE.straightEndX;
        const dz = cz - BRIDGE.curveCenterZNorth;
        const r = Math.hypot(dx, dz) || 1;
        const rMin = BRIDGE.curveRadius - innerLimit;
        const rMax = BRIDGE.curveRadius + innerLimit;
        if (r < rMin) {
          cx = BRIDGE.straightEndX + (dx / r) * rMin;
          cz = BRIDGE.curveCenterZNorth + (dz / r) * rMin;
          hit = true;
          nx = dx / r;
          nz = dz / r;
        } else if (r > rMax) {
          cx = BRIDGE.straightEndX + (dx / r) * rMax;
          cz = BRIDGE.curveCenterZNorth + (dz / r) * rMax;
          hit = true;
          nx = -dx / r;
          nz = -dz / r;
        }
      } else if (cx > 600 && cz >= BRIDGE.curveCenterZNorth && cz <= BRIDGE.curveCenterZSouth) {
        // East straight causeway barriers
        const dx = cx - BRIDGE.eastX;
        if (dx > innerLimit) {
          cx = BRIDGE.eastX + innerLimit;
          hit = true;
          nx = -1;
        } else if (dx < -innerLimit) {
          cx = BRIDGE.eastX - innerLimit;
          hit = true;
          nx = 1;
        }
      }
      return { x: cx, z: cz, hit, nx, nz };
    }

    // City outer perimeter walls (seawall promenade edge, coastal hill edge, north/south edges)
    if (cx > SEAWALL_X - 2.2 - radius) {
      cx = SEAWALL_X - 2.2 - radius;
      hit = true;
      nx = -1;
    }
    if (cx < WEST_BOUNDARY_X + radius) {
      cx = WEST_BOUNDARY_X + radius;
      hit = true;
      nx = 1;
    }
    if (cz < NORTH_BOUNDARY_Z + radius) {
      cz = NORTH_BOUNDARY_Z + radius;
      hit = true;
      nz = 1;
    }
    if (cz > SOUTH_BOUNDARY_Z - radius) {
      cz = SOUTH_BOUNDARY_Z - radius;
      hit = true;
      nz = -1;
    }

    // Building & landmark AABB collisions (circle vs AABB)
    for (let i = 0; i < this.colliders.length; i++) {
      const b = this.colliders[i];
      if (y + 1.5 < b.minY || y > b.maxY) continue;
      const closestX = Math.max(b.minX, Math.min(cx, b.maxX));
      const closestZ = Math.max(b.minZ, Math.min(cz, b.maxZ));
      const dx = cx - closestX;
      const dz = cz - closestZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < radius * radius) {
        const dist = Math.sqrt(distSq);
        if (dist > 0.0001) {
          const push = radius - dist;
          const pnx = dx / dist;
          const pnz = dz / dist;
          cx += pnx * push;
          cz += pnz * push;
          nx = pnx;
          nz = pnz;
        } else {
          // Inside box fallback: push out along shortest axis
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
    if (x > 255) {
      if (x > 740) return { en: 'BAY OVERLOOK CAUSEWAY', zh: '海灣全景高架道' };
      if (z > 0) return { en: 'WUSPER BAY BRIDGE · SOUTH SPAN', zh: '跨灣懸索大橋 · 南跨' };
      return { en: 'WUSPER BAY BRIDGE · NORTH SPAN', zh: '跨灣懸索大橋 · 北跨' };
    }
    if (x > 185) {
      if (Math.abs(z) < 60) return { en: 'FERRY BUILDING PLAZA', zh: '渡輪大廈廣場' };
      return { en: 'THE EMBARCADERO', zh: '舊金山濱海大道' };
    }
    if (z < -200) {
      return { en: 'MARINA & PACIFIC HEIGHTS', zh: '濱海住宅區' };
    }
    if (z > 200) {
      return { en: 'SOMA & PIER WATERFRONT', zh: '南市場碼頭倉庫區' };
    }
    if (x < -215) {
      return { en: 'PRESIDIO HILLSIDE', zh: '普雷西迪奧山丘' };
    }
    return { en: 'FINANCIAL DISTRICT', zh: '舊金山金融中心' };
  }
}
