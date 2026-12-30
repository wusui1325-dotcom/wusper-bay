import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TextureLibrary } from './TextureLibrary';
import {
  BRIDGE,
  EW_ROADS,
  NS_ROADS,
  SEAWALL_X,
  WorldMap,
  bridgeRampHeight,
} from './WorldMap';

// Deterministic PRNG for reproducible, richly varied real-world San Francisco blocks
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Create a BoxGeometry whose wall UVs are scaled in real-world meters (tileU x tileV meters per texture repeat)
 * so architectural facades never stretch or look cartoonish!
 */
function makeArchBox(
  w: number,
  h: number,
  d: number,
  cx: number,
  cy: number,
  cz: number,
  tileW: number,
  tileH: number,
  onlySides = false
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;

  // BoxGeometry face order: +X (0..3), -X (4..7), +Y (8..11), -Y (12..15), +Z (16..19), -Z (20..23)
  const scaleFace = (start: number, fw: number, fh: number) => {
    // Snap horizontal repeat to nearest 0.5 bay for clean window alignment
    const repU = Math.max(0.5, Math.round((fw / tileW) * 2) / 2);
    const repV = Math.max(0.5, Math.round((fh / tileH) * 2) / 2);
    for (let i = start; i < start + 4; i++) {
      uv.setXY(i, uv.getX(i) * repU, uv.getY(i) * repV);
    }
  };

  scaleFace(0, d, h);  // +X
  scaleFace(4, d, h);  // -X
  scaleFace(8, w, d);  // +Y
  scaleFace(12, w, d); // -Y
  scaleFace(16, w, h); // +Z
  scaleFace(20, w, h); // -Z

  if (onlySides) {
    // Keep only side faces (remove top/bottom indices 12..23)
    const idx = g.getIndex()!;
    const kept: number[] = [];
    for (let i = 0; i < idx.count; i++) {
      if (i >= 12 && i < 24) continue;
      kept.push(idx.getX(i));
    }
    g.setIndex(kept);
  }

  g.translate(cx, cy, cz);
  const nonIndexed = g.toNonIndexed();
  g.dispose();
  return nonIndexed;
}

function makePlaneXZ(
  w: number,
  d: number,
  cx: number,
  y: number,
  cz: number,
  tileSize: number
): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const rx = w / tileSize;
  const rz = d / tileSize;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * rz);
  }
  g.translate(cx, y, cz);
  const ni = g.toNonIndexed();
  g.dispose();
  return ni;
}

function makeTextCanvasSign(lines: string[], bgColor = '#1e4b38', borderColor = '#e6eae6'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, 512, 192);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 8;
  ctx.strokeRect(12, 12, 488, 168);

  ctx.fillStyle = '#f2f4f2';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (lines.length === 1) {
    ctx.font = '700 48px Inter, sans-serif';
    ctx.fillText(lines[0], 256, 98);
  } else {
    ctx.font = '700 42px Inter, sans-serif';
    ctx.fillText(lines[0], 256, 68);
    ctx.font = '600 32px Inter, sans-serif';
    ctx.fillStyle = '#dfe6df';
    ctx.fillText(lines[1], 256, 126);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeClockFaceTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ebe6da';
  ctx.beginPath();
  ctx.arc(128, 128, 120, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3c3a36';
  ctx.lineWidth = 10;
  ctx.stroke();

  ctx.fillStyle = '#252422';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const x1 = 128 + Math.sin(a) * 90;
    const y1 = 128 - Math.cos(a) * 90;
    const x2 = 128 + Math.sin(a) * 108;
    const y2 = 128 - Math.cos(a) * 108;
    ctx.lineWidth = i % 3 === 0 ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  // Hands at 4:40 (classic golden afternoon)
  ctx.strokeStyle = '#1b1a18';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(128, 128);
  ctx.lineTo(128 + Math.sin(2.4) * 62, 128 - Math.cos(2.4) * 62);
  ctx.stroke();
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(128, 128);
  ctx.lineTo(128 + Math.sin(4.18) * 86, 128 - Math.cos(4.18) * 86);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class CityBuilder {
  public root = new THREE.Group();
  public streetLightBulbs: THREE.MeshStandardMaterial;
  public streetLightSpots: THREE.PointLight[] = [];

  private texLib: TextureLibrary;
  private worldMap: WorldMap;
  private buckets = new Map<string, THREE.BufferGeometry[]>();
  private materials = new Map<string, THREE.Material>();

  constructor(texLib: TextureLibrary, worldMap: WorldMap) {
    this.texLib = texLib;
    this.worldMap = worldMap;

    // Warm tungsten/LED street lamp head material (turns on cleanly at dusk, never neon)
    this.streetLightBulbs = new THREE.MeshStandardMaterial({
      color: 0xe6e0d4,
      emissive: 0xffd296,
      emissiveIntensity: 0.15,
      roughness: 0.25,
      metalness: 0.1,
    });

    this.initMaterials();
  }

  private initMaterials(): void {
    const t = this.texLib;
    // Surfaces
    this.materials.set('asphalt', t.createPBRMaterial('asphalt', { roughness: 0.92, metalness: 0.04, normalScale: 1.25, envMapIntensity: 0.65 }));
    this.materials.set('sidewalk', t.createPBRMaterial('sidewalk', { roughness: 0.94, metalness: 0.02, normalScale: 0.9, envMapIntensity: 0.5 }));
    this.materials.set('concrete', t.createPBRMaterial('concrete_wall', { roughness: 0.9, metalness: 0.04, normalScale: 1.0, envMapIntensity: 0.55 }));
    this.materials.set('roof', t.createPBRMaterial('roof', { roughness: 0.94, metalness: 0.02, normalScale: 1.0, envMapIntensity: 0.45 }));
    this.materials.set('terrain', t.createPBRMaterial('terrain', { roughness: 0.96, metalness: 0.0, normalScale: 1.2, envMapIntensity: 0.4, repeatX: 38, repeatY: 38 }));

    // Photorealistic AI-generated architectural facades with calibrated reflectivity
    this.materials.set('facade_glass', t.createPBRMaterial('facade_glass', { roughness: 0.82, metalness: 0.38, normalScale: 0.9, envMapIntensity: 1.65 }));
    this.materials.set('facade_dark_glass', t.createPBRMaterial('facade_dark_glass', { roughness: 0.78, metalness: 0.42, normalScale: 0.9, envMapIntensity: 1.75 }));
    this.materials.set('facade_limestone', t.createPBRMaterial('facade_limestone', { roughness: 0.92, metalness: 0.08, normalScale: 1.15, envMapIntensity: 0.85 }));
    this.materials.set('facade_sandstone', t.createPBRMaterial('facade_sandstone', { roughness: 0.92, metalness: 0.08, normalScale: 1.15, envMapIntensity: 0.85 }));
    this.materials.set('facade_brick', t.createPBRMaterial('facade_brick', { roughness: 0.94, metalness: 0.06, normalScale: 1.25, envMapIntensity: 0.75 }));
    this.materials.set('facade_marina', t.createPBRMaterial('facade_marina', { roughness: 0.90, metalness: 0.06, normalScale: 1.05, envMapIntensity: 0.8 }));
    this.materials.set('facade_marina_sage', t.createPBRMaterial('facade_marina_sage', { roughness: 0.90, metalness: 0.06, normalScale: 1.05, envMapIntensity: 0.8 }));
    this.materials.set('facade_modern_concrete', t.createPBRMaterial('facade_modern_concrete', { roughness: 0.86, metalness: 0.16, normalScale: 1.05, envMapIntensity: 1.05 }));
    this.materials.set('facade_storefront', t.createPBRMaterial('facade_storefront', { roughness: 0.82, metalness: 0.22, normalScale: 1.05, envMapIntensity: 1.2 }));

    // Architectural trim & infrastructure materials (authentic desaturated real-world tones)
    this.materials.set('stone_trim', new THREE.MeshStandardMaterial({ color: 0xc2bcb0, roughness: 0.82, metalness: 0.05 }));
    this.materials.set('dark_trim', new THREE.MeshStandardMaterial({ color: 0x35393e, roughness: 0.55, metalness: 0.45 }));
    this.materials.set('bridge_steel', new THREE.MeshStandardMaterial({ color: 0xb5bbc0, roughness: 0.46, metalness: 0.62, envMapIntensity: 1.1 }));
    this.materials.set('bridge_cable', new THREE.MeshStandardMaterial({ color: 0x7b8289, roughness: 0.42, metalness: 0.75 }));
    this.materials.set('hvac_metal', new THREE.MeshStandardMaterial({ color: 0x8e9399, roughness: 0.58, metalness: 0.48 }));
    this.materials.set('awning_fabric', new THREE.MeshStandardMaterial({ color: 0x2a3138, roughness: 0.88, metalness: 0.02 }));
    this.materials.set('paint_white', new THREE.MeshStandardMaterial({ color: 0xd8dad6, roughness: 0.85, metalness: 0.02 }));
    this.materials.set('paint_yellow', new THREE.MeshStandardMaterial({ color: 0xc9a03d, roughness: 0.84, metalness: 0.02 }));
    this.materials.set('container_rust', new THREE.MeshStandardMaterial({ color: 0x7e3e33, roughness: 0.72, metalness: 0.28 }));
    this.materials.set('container_slate', new THREE.MeshStandardMaterial({ color: 0x384b59, roughness: 0.72, metalness: 0.28 }));
    this.materials.set('container_olive', new THREE.MeshStandardMaterial({ color: 0x4b5642, roughness: 0.74, metalness: 0.24 }));
    this.materials.set('ferry_stone', t.createPBRMaterial('facade_limestone', { roughness: 0.88, metalness: 0.05, color: 0xe6e1d7, normalScale: 1.0 }));
  }

  private push(matKey: string, geom: THREE.BufferGeometry): void {
    let arr = this.buckets.get(matKey);
    if (!arr) {
      arr = [];
      this.buckets.set(matKey, arr);
    }
    arr.push(geom);
  }

  public build(): THREE.Group {
    this.buildGroundAndRoads();
    this.buildEmbarcaderoSeawallAndPiers();
    this.buildFerryBuildingLandmark();
    this.buildCityBlocks();
    this.buildBayBridgeLoop();
    this.buildCoastalHillsBackdrop();
    this.flushMergedBuckets();
    this.buildInstancedVegetation();
    this.buildStreetFurnitureAndSignals();
    return this.root;
  }

  private buildGroundAndRoads(): void {
    // Base city sidewalk platform (X in [-430, 258], Z in [-465, 465])
    this.push('sidewalk', makePlaneXZ(688, 930, -86, 0.12, 0, 8));

    // Underneath seawall concrete foundation so edges never show gaps
    this.push('concrete', makeArchBox(688, 3.0, 930, -86, -1.42, 0, 12, 3));

    // Asphalt roadways slightly recessed below sidewalks (y = 0.0 vs sidewalk y = 0.12)
    // Add crisp asphalt road beds + curb edges + realistic road markings
    for (const r of NS_ROADS) {
      const len = r.max - r.min + 26;
      const cz = (r.min + r.max) * 0.5;
      this.push('asphalt', makePlaneXZ(r.width, len, r.coord, 0.005, cz, 10));

      // Double yellow center divider lines (skipping intersections)
      for (let z = r.min; z < r.max; z += 10) {
        if (this.nearEWIntersection(z, 13)) continue;
        this.push('paint_yellow', makePlaneXZ(0.16, 9.2, r.coord - 0.22, 0.025, z + 5, 4));
        this.push('paint_yellow', makePlaneXZ(0.16, 9.2, r.coord + 0.22, 0.025, z + 5, 4));
        // Dashed lane dividers for 4-lane roads
        if (Math.floor((z + 500) / 10) % 2 === 0) {
          this.push('paint_white', makePlaneXZ(0.14, 4.2, r.coord - r.width * 0.24, 0.025, z + 5, 4));
          this.push('paint_white', makePlaneXZ(0.14, 4.2, r.coord + r.width * 0.24, 0.025, z + 5, 4));
        }
      }
    }

    for (const r of EW_ROADS) {
      const len = r.max - r.min + 26;
      const cx = (r.min + r.max) * 0.5;
      this.push('asphalt', makePlaneXZ(len, r.width, cx, 0.008, r.coord, 10));

      for (let x = r.min; x < r.max; x += 10) {
        if (this.nearNSIntersection(x, 14)) continue;
        this.push('paint_yellow', makePlaneXZ(9.2, 0.16, x + 5, 0.028, r.coord - 0.22, 4));
        this.push('paint_yellow', makePlaneXZ(9.2, 0.16, x + 5, 0.028, r.coord + 0.22, 4));
        if (Math.floor((x + 500) / 10) % 2 === 0) {
          this.push('paint_white', makePlaneXZ(4.2, 0.14, x + 5, 0.028, r.coord - r.width * 0.24, 4));
          this.push('paint_white', makePlaneXZ(4.2, 0.14, x + 5, 0.028, r.coord + r.width * 0.24, 4));
        }
      }
    }

    // Crisp zebra crosswalks at every intersection
    for (const ns of NS_ROADS) {
      for (const ew of EW_ROADS) {
        const hwNS = ns.width * 0.5;
        const hwEW = ew.width * 0.5;
        // N and S crosswalks
        for (let s = -hwNS + 1.8; s <= hwNS - 1.8; s += 2.0) {
          this.push('paint_white', makePlaneXZ(0.72, 2.8, ns.coord + s, 0.032, ew.coord - hwEW - 2.2, 2));
          this.push('paint_white', makePlaneXZ(0.72, 2.8, ns.coord + s, 0.032, ew.coord + hwEW + 2.2, 2));
        }
        // E and W crosswalks
        for (let s = -hwEW + 1.8; s <= hwEW - 1.8; s += 2.0) {
          this.push('paint_white', makePlaneXZ(2.8, 0.72, ns.coord - hwNS - 2.2, 0.032, ew.coord + s, 2));
          if (ns.coord < 210) {
            this.push('paint_white', makePlaneXZ(2.8, 0.72, ns.coord + hwNS + 2.2, 0.032, ew.coord + s, 2));
          }
        }
      }
    }
  }

  private nearNSIntersection(x: number, pad: number): boolean {
    for (const r of NS_ROADS) {
      if (Math.abs(x - r.coord) < r.width * 0.5 + pad) return true;
    }
    return false;
  }

  private nearEWIntersection(z: number, pad: number): boolean {
    for (const r of EW_ROADS) {
      if (Math.abs(z - r.coord) < r.width * 0.5 + pad) return true;
    }
    return false;
  }

  private buildEmbarcaderoSeawallAndPiers(): void {
    // Granite seawall coping along X = SEAWALL_X (258)
    this.push('stone_trim', makeArchBox(1.8, 0.65, 930, SEAWALL_X - 0.9, 0.44, 0, 6, 1));
    // Seawall vertical concrete wall dropping into the bay
    this.push('concrete', makeArchBox(2.4, 5.0, 930, SEAWALL_X + 0.3, -2.0, 0, 12, 5));

    // Scenic Waterfront Piers jutting into the San Francisco Bay (Pier 15, Pier 27, Pier 35)
    const pierZs = [-280, -145, 165, 295];
    for (const pz of pierZs) {
      const pLen = 78;
      const pWid = 24;
      const px = SEAWALL_X + pLen * 0.5;
      // Pier deck
      this.push('concrete', makeArchBox(pLen, 1.4, pWid, px, -0.35, pz, 12, 2));
      // Support pilings
      for (let ix = SEAWALL_X + 10; ix <= SEAWALL_X + pLen - 4; ix += 14) {
        this.push('dark_trim', makeArchBox(1.2, 6.0, 1.2, ix, -3.5, pz - pWid * 0.42, 2, 6));
        this.push('dark_trim', makeArchBox(1.2, 6.0, 1.2, ix, -3.5, pz + pWid * 0.42, 2, 6));
      }
      // Classic SF waterfront pier shed warehouse (brick + arched front + pitched roof)
      const shedW = 48;
      const shedD = 15;
      const shedH = 8.5;
      const sx = SEAWALL_X + 34;
      this.push('facade_brick', makeArchBox(shedW, shedH, shedD, sx, 0.35 + shedH * 0.5, pz, 12, 8.5, true));
      this.push('roof', makeArchBox(shedW + 0.6, 0.7, shedD + 0.6, sx, 0.35 + shedH + 0.35, pz, 10, 10));
      this.push('stone_trim', makeArchBox(shedW + 1.0, 0.55, shedD + 1.0, sx, 0.35 + shedH + 0.85, pz, 10, 1));
    }

    // Port shipping containers near southern piers (Pier 35 / Brannan waterfront) for realistic maritime texture
    const containerMats = ['container_rust', 'container_slate', 'container_olive'];
    const rng = mulberry32(3501);
    const stacks = [
      { x: SEAWALL_X + 24, z: 295, rows: 3 },
      { x: SEAWALL_X + 44, z: 295, rows: 2 },
      { x: SEAWALL_X + 58, z: 165, rows: 2 },
    ];
    for (const st of stacks) {
      for (let tier = 0; tier < st.rows; tier++) {
        const mat = containerMats[Math.floor(rng() * containerMats.length)];
        this.push(mat, makeArchBox(12.0, 2.7, 2.5, st.x, 0.35 + 1.35 + tier * 2.72, st.z - 6.8, 12, 3));
        const mat2 = containerMats[Math.floor(rng() * containerMats.length)];
        this.push(mat2, makeArchBox(12.0, 2.7, 2.5, st.x, 0.35 + 1.35 + tier * 2.72, st.z + 6.8, 12, 3));
      }
    }
  }

  /**
   * Iconic San Francisco Ferry Building & Beaux-Arts Clock Tower at the foot of Market Street (X=246, Z=0)
   */
  private buildFerryBuildingLandmark(): void {
    const fx = 247.5;
    const fz = 0;
    // Main long colonnaded wing (14m deep x 136m wide x 14m tall)
    this.push('facade_storefront', makeArchBox(14, 6.2, 134, fx, 3.22, fz, 12, 6.2, true));
    this.push('stone_trim', makeArchBox(14.8, 0.65, 135, fx, 6.55, fz, 12, 1));
    this.push('ferry_stone', makeArchBox(13.6, 8.2, 132, fx, 10.9, fz, 14, 8.2, true));
    this.push('stone_trim', makeArchBox(14.8, 0.9, 134.6, fx, 15.3, fz, 12, 1));
    this.push('roof', makeArchBox(13.6, 0.6, 132, fx, 15.9, fz, 12, 12));
    // Central grand arched pediment
    this.push('ferry_stone', makeArchBox(15.2, 18.0, 24, fx, 9.1, fz, 12, 12));
    this.push('stone_trim', makeArchBox(16.0, 1.1, 25.4, fx, 18.5, fz, 10, 1));

    // Iconic 74m Beaux-Arts Clock Tower rising above Market Street axis!
    this.push('ferry_stone', makeArchBox(10.8, 36.0, 10.8, fx, 36.5, fz, 10.8, 12));
    this.push('stone_trim', makeArchBox(12.2, 1.2, 12.2, fx, 54.8, fz, 10, 1));
    // Clock housing tier
    this.push('ferry_stone', makeArchBox(11.2, 9.0, 11.2, fx, 59.8, fz, 11.2, 9));
    this.push('stone_trim', makeArchBox(12.8, 1.1, 12.8, fx, 64.6, fz, 10, 1));
    // Observation lantern & belfry cupola
    this.push('ferry_stone', makeArchBox(7.4, 8.5, 7.4, fx, 69.2, fz, 7.4, 8.5));
    this.push('stone_trim', makeArchBox(8.6, 0.9, 8.6, fx, 73.7, fz, 8, 1));
    this.push('dark_trim', makeArchBox(4.2, 4.5, 4.2, fx, 76.2, fz, 4, 4));
    this.push('bridge_steel', makeArchBox(0.35, 11.0, 0.35, fx, 83.5, fz, 1, 11));

    // 4 real analog clock faces on the Ferry Building tower!
    const clockMat = new THREE.MeshStandardMaterial({
      map: makeClockFaceTexture(),
      roughness: 0.45,
      metalness: 0.08,
    });
    const clockGeom = new THREE.CircleGeometry(3.3, 32);
    const dirs: [number, number, number, number][] = [
      [fx - 5.66, 59.8, fz, -Math.PI / 2],
      [fx + 5.66, 59.8, fz, Math.PI / 2],
      [fx, 59.8, fz + 5.66, 0],
      [fx, 59.8, fz - 5.66, Math.PI],
    ];
    for (const [cx, cy, cz, ry] of dirs) {
      const m = new THREE.Mesh(clockGeom, clockMat);
      m.position.set(cx, cy, cz);
      m.rotation.y = ry;
      this.root.add(m);
    }

    this.worldMap.addCollider(fx - 7.5, fx + 7.5, fz - 67.5, fz + 67.5, 0, 80);
  }

  /**
   * Build all urban city blocks with rich multi-tiered 3D San Francisco architecture
   */
  private buildCityBlocks(): void {
    const rng = mulberry32(4152026);

    for (let ix = 0; ix < NS_ROADS.length - 1; ix++) {
      const rL = NS_ROADS[ix];
      const rR = NS_ROADS[ix + 1];
      const bxMin = rL.coord + rL.width * 0.5 + 4.8; // 4.8m wide sidewalks!
      const bxMax = rR.coord - rR.width * 0.5 - 4.8;

      for (let iz = 0; iz < EW_ROADS.length - 1; iz++) {
        const rT = EW_ROADS[iz];
        const rB = EW_ROADS[iz + 1];
        const bzMin = rT.coord + rT.width * 0.5 + 4.8;
        const bzMax = rB.coord - rB.width * 0.5 - 4.8;

        const blockW = bxMax - bxMin;
        const blockD = bzMax - bzMin;
        const bcx = (bxMin + bxMax) * 0.5;
        const bcz = (bzMin + bzMax) * 0.5;

        // Place iconic Transamerica-inspired Tapered Pyramid Spire at Financial District showcase block!
        if (ix === 3 && iz === 2) {
          this.buildTransamericaSpireBlock(bxMin, bxMax, bzMin, bzMax);
          continue;
        }

        // Leave one open landscaped civic waterfront plaza near Embarcadero & Market (Justin Herman Plaza!)
        if (ix === 4 && iz === 2) {
          this.buildCivicPlaza(bxMin, bxMax, bzMin, bzMax);
          continue;
        }

        // Determine architectural district style
        const isFinancial = bcx > -155 && Math.abs(bcz) < 155;
        const isWaterfrontDowntown = bcx > 95 && Math.abs(bcz) < 280;
        const isMarina = bcz < -150 || bcx < -160;
        const isPierSoMa = bcz > 150 && bcx > -160;

        // Subdivide each city block into 2x2 or 3x2 distinct urban parcels with realistic alleys & variation
        const cols = isFinancial ? 2 : 3;
        const rows = isFinancial ? 2 : 2;
        const gap = isFinancial ? 6.5 : 3.2;
        const cellW = (blockW - gap * (cols - 1)) / cols;
        const cellD = (blockD - gap * (rows - 1)) / rows;

        for (let c = 0; c < cols; c++) {
          for (let r = 0; r < rows; r++) {
            const px0 = bxMin + c * (cellW + gap);
            const pz0 = bzMin + r * (cellD + gap);
            const padX = rng() * 1.4;
            const padZ = rng() * 1.4;
            const w = cellW - padX * 2;
            const d = cellD - padZ * 2;
            const cx = px0 + cellW * 0.5;
            const cz = pz0 + cellD * 0.5;

            if (isFinancial || isWaterfrontDowntown) {
              this.buildSkyscraperParcel(cx, cz, w, d, rng, isFinancial);
            } else if (isPierSoMa) {
              this.buildSoMaLoftParcel(cx, cz, w, d, rng);
            } else if (isMarina) {
              this.buildMarinaResidentialParcel(cx, cz, w, d, rng);
            }
          }
        }
      }
    }
  }

  /**
   * Iconic San Francisco Transamerica-inspired Tapered Spire Tower + granite podium plaza
   */
  private buildTransamericaSpireBlock(x0: number, x1: number, z0: number, z1: number): void {
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const baseW = 46;

    // Granite plaza steps
    this.push('stone_trim', makeArchBox(baseW + 18, 0.7, baseW + 18, cx, 0.45, cz, 12, 1));
    // Colonaded ground podium
    this.push('facade_storefront', makeArchBox(baseW, 9.5, baseW, cx, 5.1, cz, 14, 9.5, true));
    this.push('stone_trim', makeArchBox(baseW + 1.6, 1.4, baseW + 1.6, cx, 10.2, cz, 12, 1));

    // 9 gracefully stepped tapering pyramid tiers reaching 175m!
    const tiers = 9;
    let curY = 10.9;
    for (let i = 0; i < tiers; i++) {
      const frac = i / tiers;
      const tw = baseW * (1 - frac * 0.78);
      const th = 16.5;
      this.push('facade_modern_concrete', makeArchBox(tw, th, tw, cx, curY + th * 0.5, cz, 14, 14, true));
      this.push('stone_trim', makeArchBox(tw + 0.8, 0.6, tw + 0.8, cx, curY + th + 0.3, cz, 10, 1));
      curY += th + 0.6;
    }

    // Elevator wing fins (iconic side wings of the SF pyramid!)
    this.push('facade_limestone', makeArchBox(8.5, 92, 11.5, cx - baseW * 0.42, 56, cz, 10, 14));
    this.push('facade_limestone', makeArchBox(8.5, 92, 11.5, cx + baseW * 0.42, 56, cz, 10, 14));

    // Tapered metallic aluminum crown spire
    const cone = new THREE.ConeGeometry(5.6, 32, 4);
    cone.rotateY(Math.PI / 4);
    cone.translate(cx, curY + 16, cz);
    this.push('bridge_steel', cone.toNonIndexed());
    cone.dispose();

    this.worldMap.addCollider(cx - baseW * 0.5 - 1, cx + baseW * 0.5 + 1, cz - baseW * 0.5 - 1, cz + baseW * 0.5 + 1, 0, 180);
  }

  /**
   * Embarcadero Civic Plaza with sculpted granite fountain terrace & shaded seating
   */
  private buildCivicPlaza(x0: number, x1: number, z0: number, z1: number): void {
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const w = x1 - x0;
    const d = z1 - z0;
    // Raised travertine plaza terrace
    this.push('stone_trim', makeArchBox(w - 8, 0.42, d - 8, cx, 0.32, cz, 12, 1));
    // Sculptural modernist architectural pavilion & granite plinths
    this.push('concrete', makeArchBox(20, 1.4, 20, cx, 1.2, cz, 8, 2));
    this.push('bridge_steel', makeArchBox(2.2, 14, 2.2, cx - 5, 8.5, cz, 2, 14));
    this.push('bridge_steel', makeArchBox(2.2, 18, 2.2, cx + 4, 10.5, cz - 3, 2, 18));
    this.push('bridge_steel', makeArchBox(14, 2.0, 2.2, cx - 0.5, 13.5, cz - 1.5, 14, 2));

    this.worldMap.addCollider(cx - 10.5, cx + 10.5, cz - 10.5, cz + 10.5, 0, 20);
  }

  /**
   * Multi-tiered Financial District High-Rise (Granite Storefront Podium + Setback Shaft + Cornices + Crown + Rooftop HVAC)
   */
  private buildSkyscraperParcel(
    cx: number,
    cz: number,
    w: number,
    d: number,
    rng: () => number,
    coreDistrict: boolean
  ): void {
    const styles = ['facade_glass', 'facade_dark_glass', 'facade_limestone', 'facade_modern_concrete', 'facade_sandstone'];
    const matKey = styles[Math.floor(rng() * styles.length)];
    const isGlass = matKey === 'facade_glass' || matKey === 'facade_dark_glass';
    const trimKey = isGlass ? 'dark_trim' : 'stone_trim';

    const podiumH = 6.2 + rng() * 2.2;
    const baseH = (coreDistrict ? 56 : 36) + rng() * (coreDistrict ? 72 : 42);

    // 1) Street-level retail/lobby colonnade podium with AI storefront texture
    this.push('facade_storefront', makeArchBox(w, podiumH, d, cx, 0.12 + podiumH * 0.5, cz, 12, podiumH, true));
    // Projecting architectural podium cornice & canopy
    this.push(trimKey, makeArchBox(w + 0.9, 0.75, d + 0.9, cx, 0.12 + podiumH + 0.37, cz, 12, 1));
    this.push('roof', makePlaneXZ(w, d, cx, 0.12 + podiumH + 0.76, cz, 12));

    // 2) Main lower tower shaft (slightly recessed from podium!)
    const s1W = w * (0.86 + rng() * 0.08);
    const s1D = d * (0.86 + rng() * 0.08);
    const hasSetback = baseH > 50;
    const s1H = hasSetback ? baseH * (0.62 + rng() * 0.14) : baseH;
    const y1Start = 0.12 + podiumH + 0.75;

    this.push(matKey, makeArchBox(s1W, s1H, s1D, cx, y1Start + s1H * 0.5, cz, 15, 15, true));
    // Structural corner pilasters (real 3D depth on building corners!)
    const pil = 0.95;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        this.push(
          trimKey,
          makeArchBox(pil, s1H, pil, cx + sx * (s1W * 0.5 - pil * 0.25), y1Start + s1H * 0.5, cz + sz * (s1D * 0.5 - pil * 0.25), 2, 12)
        );
      }
    }
    // Mid-height architectural belt course
    if (s1H > 34) {
      this.push(trimKey, makeArchBox(s1W + 0.7, 0.75, s1D + 0.7, cx, y1Start + s1H * 0.5, cz, 12, 1));
    }

    let topW = s1W;
    let topD = s1D;
    let topY = y1Start + s1H;

    // 3) Stepped architectural setback upper tier
    if (hasSetback) {
      this.push(trimKey, makeArchBox(s1W + 0.85, 0.8, s1D + 0.85, cx, topY + 0.4, cz, 12, 1));
      this.push('roof', makePlaneXZ(s1W, s1D, cx, topY + 0.82, cz, 10));

      const s2W = s1W * (0.72 + rng() * 0.12);
      const s2D = s1D * (0.72 + rng() * 0.12);
      const s2H = baseH - s1H;
      this.push(matKey, makeArchBox(s2W, s2H, s2D, cx, topY + 0.8 + s2H * 0.5, cz, 15, 15, true));

      topW = s2W;
      topD = s2D;
      topY = topY + 0.8 + s2H;
    }

    // 4) Parapet crown, gravel roof, and realistic rooftop mechanical penthouse + HVAC chillers
    this.addDetailedRooftop(cx, cz, topW, topD, topY, trimKey, rng, true);

    this.worldMap.addCollider(cx - w * 0.5, cx + w * 0.5, cz - d * 0.5, cz + d * 0.5, 0, topY + 8);
  }

  /**
   * Authentic San Francisco Marina & Pacific Heights Residential Building
   * Features protruding 3D bay windows, classical roof cornices, and muted California plaster/Edwardian palettes
   */
  private buildMarinaResidentialParcel(
    cx: number,
    cz: number,
    w: number,
    d: number,
    rng: () => number
  ): void {
    const styles = ['facade_marina', 'facade_marina_sage', 'facade_modern_concrete', 'facade_sandstone'];
    const matKey = styles[Math.floor(rng() * styles.length)];
    const podiumH = 4.6 + rng() * 1.0;
    const upperH = 12.0 + Math.floor(rng() * 4) * 3.8; // 4 to 7 stories

    // Ground floor entry / garage / neighborhood cafe base
    this.push('facade_storefront', makeArchBox(w, podiumH, d, cx, 0.12 + podiumH * 0.5, cz, 11, podiumH, true));
    this.push('stone_trim', makeArchBox(w + 0.65, 0.5, d + 0.65, cx, 0.12 + podiumH + 0.25, cz, 10, 1));

    const yStart = 0.12 + podiumH + 0.5;
    this.push(matKey, makeArchBox(w, upperH, d, cx, yStart + upperH * 0.5, cz, 13, 13, true));

    // Real 3D protruding San Francisco Bay Window volumes on front & back facades!
    const bayCount = Math.max(1, Math.floor(w / 10.5));
    const baySpan = w / bayCount;
    for (let b = 0; b < bayCount; b++) {
      const bx = cx - w * 0.5 + (b + 0.5) * baySpan;
      const bw = Math.min(4.6, baySpan * 0.52);
      // North & South protruding bays
      this.push(matKey, makeArchBox(bw, upperH - 0.6, 0.95, bx, yStart + upperH * 0.5, cz + d * 0.5 + 0.45, 13, 13));
      this.push(matKey, makeArchBox(bw, upperH - 0.6, 0.95, bx, yStart + upperH * 0.5, cz - d * 0.5 - 0.45, 13, 13));
    }

    // Overhanging classical Edwardian cornice + rooftop
    this.addDetailedRooftop(cx, cz, w + 0.4, d + 0.4, yStart + upperH, 'stone_trim', rng, false);

    this.worldMap.addCollider(cx - w * 0.5 - 0.5, cx + w * 0.5 + 0.5, cz - d * 0.5 - 0.5, cz + d * 0.5 + 0.5, 0, yStart + upperH + 4);
  }

  /**
   * Historic SoMa & Waterfront Brick Loft / Industrial Warehouse Building
   */
  private buildSoMaLoftParcel(
    cx: number,
    cz: number,
    w: number,
    d: number,
    rng: () => number
  ): void {
    const matKey = rng() < 0.68 ? 'facade_brick' : 'facade_modern_concrete';
    const podiumH = 5.4;
    const upperH = 12.0 + rng() * 18.0;

    this.push('facade_storefront', makeArchBox(w, podiumH, d, cx, 0.12 + podiumH * 0.5, cz, 12, podiumH, true));
    // Dark metal loading awning / cornice
    this.push('awning_fabric', makeArchBox(w + 1.1, 0.45, d + 1.1, cx, 0.12 + podiumH + 0.22, cz, 8, 1));

    const yStart = 0.12 + podiumH + 0.45;
    this.push(matKey, makeArchBox(w, upperH, d, cx, yStart + upperH * 0.5, cz, 13, 13, true));
    this.addDetailedRooftop(cx, cz, w, d, yStart + upperH, 'dark_trim', rng, upperH > 20);

    this.worldMap.addCollider(cx - w * 0.5, cx + w * 0.5, cz - d * 0.5, cz + d * 0.5, 0, yStart + upperH + 5);
  }

  private addDetailedRooftop(
    cx: number,
    cz: number,
    w: number,
    d: number,
    topY: number,
    trimKey: string,
    rng: () => number,
    tallBuilding: boolean
  ): void {
    // Cornice overhang
    this.push(trimKey, makeArchBox(w + 0.9, 0.75, d + 0.9, cx, topY + 0.37, cz, 12, 1));
    // Gravel / bitumen roof surface
    this.push('roof', makePlaneXZ(w - 0.8, d - 0.8, cx, topY + 0.78, cz, 10));

    // Perimeter parapet walls (4 sides)
    const pH = 1.15;
    const pT = 0.55;
    this.push(trimKey, makeArchBox(w, pH, pT, cx, topY + 0.75 + pH * 0.5, cz + d * 0.5 - pT * 0.5, 10, 1));
    this.push(trimKey, makeArchBox(w, pH, pT, cx, topY + 0.75 + pH * 0.5, cz - d * 0.5 + pT * 0.5, 10, 1));
    this.push(trimKey, makeArchBox(pT, pH, d - pT * 2, cx + w * 0.5 - pT * 0.5, topY + 0.75 + pH * 0.5, cz, 10, 1));
    this.push(trimKey, makeArchBox(pT, pH, d - pT * 2, cx - w * 0.5 + pT * 0.5, topY + 0.75 + pH * 0.5, cz, 10, 1));

    // Mechanical penthouse / elevator core
    const mhW = w * (0.28 + rng() * 0.16);
    const mhD = d * (0.28 + rng() * 0.16);
    const mhH = tallBuilding ? 4.2 + rng() * 3.8 : 2.2 + rng() * 1.4;
    const mx = cx + (rng() - 0.5) * w * 0.22;
    const mz = cz + (rng() - 0.5) * d * 0.22;
    this.push('concrete', makeArchBox(mhW, mhH, mhD, mx, topY + 0.78 + mhH * 0.5, mz, 8, 4));
    this.push('hvac_metal', makeArchBox(mhW + 0.3, 0.35, mhD + 0.3, mx, topY + 0.78 + mhH + 0.18, mz, 6, 1));

    // Rooftop HVAC chiller boxes
    for (let u = 0; u < 2; u++) {
      const ux = cx + (rng() - 0.5) * (w * 0.55);
      const uz = cz + (rng() - 0.5) * (d * 0.55);
      this.push('hvac_metal', makeArchBox(2.4, 1.4, 1.8, ux, topY + 0.78 + 0.7, uz, 4, 2));
    }

    // Subtle communication mast on tall downtown towers
    if (tallBuilding && rng() < 0.38) {
      this.push('bridge_steel', makeArchBox(0.28, 13.0, 0.28, mx, topY + 0.78 + mhH + 6.5, mz, 1, 13));
    }
  }

  /**
   * Build the entire drivable 2.6 km Elevated Wusper Bay Suspension Bridge Loop!
   * South Span + Ramp (Z=+440) -> SE Curve -> East Bay Causeway (X=840) -> NE Curve -> North Span + Ramp (Z=-440)
   */
  private buildBayBridgeLoop(): void {
    const hw = BRIDGE.deckHalfWidth; // 10m half-width -> 20m wide 4-lane highway

    // 1) South & North Straight Spans + Smooth Hermite Ramps
    for (const spanZ of [BRIDGE.southZ, BRIDGE.northZ]) {
      const segs = 56;
      const xStart = BRIDGE.rampStartX - 8;
      const xEnd = BRIDGE.straightEndX;
      const dx = (xEnd - xStart) / segs;

      for (let i = 0; i < segs; i++) {
        const x0 = xStart + i * dx;
        const x1 = x0 + dx;
        const y0 = bridgeRampHeight(x0);
        const y1 = bridgeRampHeight(x1);
        const segLen = Math.hypot(x1 - x0, y1 - y0);
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const midX = (x0 + x1) * 0.5;
        const midY = (y0 + y1) * 0.5;

        // Road surface slab
        const deck = makePlaneXZ(segLen + 0.15, hw * 2, 0, 0.015, 0, 10);
        deck.rotateZ(angle);
        deck.translate(midX, midY, spanZ);
        this.push('asphalt', deck);

        // Structural concrete box girder underneath
        const girder = makeArchBox(segLen + 0.15, 1.8, hw * 2 + 1.2, 0, -0.92, 0, 12, 2);
        girder.rotateZ(angle);
        girder.translate(midX, midY, spanZ);
        this.push('concrete', girder);

        // Concrete Jersey barriers on both edges (height 1.15m)
        for (const side of [-1, 1]) {
          const bar = makeArchBox(segLen + 0.15, 1.15, 0.72, 0, 0.58, side * (hw - 0.36), 10, 1.2);
          bar.rotateZ(angle);
          bar.translate(midX, midY, spanZ);
          this.push('concrete', bar);
        }

        // Center double yellow & dashed white highway markings
        const cy1 = makePlaneXZ(segLen + 0.05, 0.16, 0, 0.04, -0.22, 4);
        cy1.rotateZ(angle);
        cy1.translate(midX, midY, spanZ);
        this.push('paint_yellow', cy1);

        const cy2 = makePlaneXZ(segLen + 0.05, 0.16, 0, 0.04, 0.22, 4);
        cy2.rotateZ(angle);
        cy2.translate(midX, midY, spanZ);
        this.push('paint_yellow', cy2);

        if (i % 2 === 0) {
          for (const side of [-1, 1]) {
            const dash = makePlaneXZ(segLen * 0.55, 0.15, 0, 0.04, side * 4.8, 4);
            dash.rotateZ(angle);
            dash.translate(midX, midY, spanZ);
            this.push('paint_white', dash);
          }
        }
      }

      // Concrete bridge support piers plunging into the bay water
      for (let px = 310; px <= 740; px += 52) {
        if (Math.abs(px - BRIDGE.towerX1) < 22 || Math.abs(px - BRIDGE.towerX2) < 22) continue;
        const py = bridgeRampHeight(px);
        if (py < 3.5) continue;
        const pierH = py + 4.5;
        this.push('concrete', makeArchBox(3.4, pierH, 3.2, px, py - pierH * 0.5 - 1.5, spanZ - 6.5, 6, 12));
        this.push('concrete', makeArchBox(3.4, pierH, 3.2, px, py - pierH * 0.5 - 1.5, spanZ + 6.5, 6, 12));
        this.push('concrete', makeArchBox(3.6, 2.2, 18.0, px, py - 2.4, spanZ, 12, 2));
      }

      // Twin Iconic 92m Painted-Steel Suspension Bridge Towers + Catenary Main Cables + Suspenders!
      this.buildSuspensionTower(BRIDGE.towerX1, spanZ);
      this.buildSuspensionTower(BRIDGE.towerX2, spanZ);
      this.buildSuspensionCables(spanZ);
    }

    // 2) Sweeping 90-degree SE and NE Curves (radius 80m at Y = 22m)
    const buildCurve = (cx: number, cz: number, aStart: number, aEnd: number) => {
      const steps = 22;
      const dA = (aEnd - aStart) / steps;
      const R = BRIDGE.curveRadius;
      for (let i = 0; i < steps; i++) {
        const aMid = aStart + (i + 0.5) * dA;
        const arcLen = Math.abs(R * dA) + 0.65;
        const px = cx + Math.cos(aMid) * R;
        const pz = cz + Math.sin(aMid) * R;
        const yaw = -aMid;

        const deck = makePlaneXZ(hw * 2, arcLen, 0, 0.015, 0, 10);
        deck.rotateY(yaw);
        deck.translate(px, BRIDGE.deckHeight, pz);
        this.push('asphalt', deck);

        const girder = makeArchBox(hw * 2 + 1.2, 1.8, arcLen, 0, -0.92, 0, 12, 2);
        girder.rotateY(yaw);
        girder.translate(px, BRIDGE.deckHeight, pz);
        this.push('concrete', girder);

        for (const side of [-1, 1]) {
          const bar = makeArchBox(0.72, 1.15, arcLen + 0.25, side * (hw - 0.36), 0.58, 0, 10, 1.2);
          bar.rotateY(yaw);
          bar.translate(px, BRIDGE.deckHeight, pz);
          this.push('concrete', bar);
        }

        const cLine = makePlaneXZ(0.32, arcLen, 0, 0.04, 0, 4);
        cLine.rotateY(yaw);
        cLine.translate(px, BRIDGE.deckHeight, pz);
        this.push('paint_yellow', cLine);

        if (i % 4 === 2) {
          const pierH = BRIDGE.deckHeight + 5;
          const p = makeArchBox(4.0, pierH, 4.0, 0, BRIDGE.deckHeight - pierH * 0.5 - 1.5, 0, 6, 12);
          p.rotateY(yaw);
          p.translate(px, 0, pz);
          this.push('concrete', p);
        }
      }
    };

    // SE curve: angle PI/2 (0, +R) -> 0 (+R, 0)
    buildCurve(BRIDGE.straightEndX, BRIDGE.curveCenterZSouth, Math.PI / 2, 0);
    // NE curve: angle 0 (+R, 0) -> -PI/2 (0, -R)
    buildCurve(BRIDGE.straightEndX, BRIDGE.curveCenterZNorth, 0, -Math.PI / 2);

    // 3) Eastern Bay Panoramic Causeway (X = 840, Z in [-360, +360], Y = 22m)
    const eastLen = BRIDGE.curveCenterZSouth - BRIDGE.curveCenterZNorth + 2;
    this.push('asphalt', makePlaneXZ(hw * 2, eastLen, BRIDGE.eastX, BRIDGE.deckHeight + 0.015, 0, 10));
    this.push('concrete', makeArchBox(hw * 2 + 1.2, 1.8, eastLen, BRIDGE.eastX, BRIDGE.deckHeight - 0.92, 0, 12, 2));
    for (const side of [-1, 1]) {
      this.push('concrete', makeArchBox(0.72, 1.15, eastLen, BRIDGE.eastX + side * (hw - 0.36), BRIDGE.deckHeight + 0.58, 0, 10, 1.2));
    }
    this.push('paint_yellow', makePlaneXZ(0.16, eastLen, BRIDGE.eastX - 0.22, BRIDGE.deckHeight + 0.04, 0, 4));
    this.push('paint_yellow', makePlaneXZ(0.16, eastLen, BRIDGE.eastX + 0.22, BRIDGE.deckHeight + 0.04, 0, 4));
    for (let z = -350; z <= 350; z += 16) {
      this.push('paint_white', makePlaneXZ(0.15, 7.0, BRIDGE.eastX - 4.8, BRIDGE.deckHeight + 0.04, z, 4));
      this.push('paint_white', makePlaneXZ(0.15, 7.0, BRIDGE.eastX + 4.8, BRIDGE.deckHeight + 0.04, z, 4));
    }
    for (let z = -320; z <= 320; z += 64) {
      const pierH = BRIDGE.deckHeight + 5;
      this.push('concrete', makeArchBox(3.4, pierH, 3.4, BRIDGE.eastX - 6.5, BRIDGE.deckHeight - pierH * 0.5 - 1.5, z, 6, 12));
      this.push('concrete', makeArchBox(3.4, pierH, 3.4, BRIDGE.eastX + 6.5, BRIDGE.deckHeight - pierH * 0.5 - 1.5, z, 6, 12));
      this.push('concrete', makeArchBox(18.0, 2.2, 3.6, BRIDGE.eastX, BRIDGE.deckHeight - 2.4, z, 12, 2));
    }

    // Highway Overhead Steel Gantry Signs at bridge entries!
    this.addOverheadGantry(262, 0.9, BRIDGE.southZ, ['WUSPER BAY BRIDGE', 'EAST PANORAMIC LOOP'], Math.PI / 2);
    this.addOverheadGantry(262, 0.9, BRIDGE.northZ, ['MARINA BOULEVARD', 'EMBARCADERO EXIT'], -Math.PI / 2);
    this.addOverheadGantry(220, 0, -52, ['FERRY BUILDING', 'MARKET STREET'], 0);
  }

  private buildSuspensionTower(tx: number, tz: number): void {
    const towerTop = 94.0;
    const legOffset = BRIDGE.deckHalfWidth + 1.8;
    // Concrete caisson footing rising out of the bay
    this.push('concrete', makeArchBox(12, 10, legOffset * 2 + 8, tx, 2.5, tz, 10, 6));

    // Twin steel legs
    for (const side of [-1, 1]) {
      this.push('bridge_steel', makeArchBox(4.2, towerTop, 3.6, tx, towerTop * 0.5, tz + side * legOffset, 4, 24));
    }
    // Horizontal structural cross-struts & Art Deco portal beams
    for (const sy of [19.5, 44.0, 68.0, 89.5]) {
      this.push('bridge_steel', makeArchBox(3.0, 3.4, legOffset * 2, tx, sy, tz, 12, 3));
    }
    // Diagonal X-bracing between struts above roadway
    const addBrace = (y0: number, y1: number) => {
      const h = y1 - y0;
      const w = legOffset * 2 - 2.0;
      const len = Math.hypot(w, h);
      const ang = Math.atan2(h, w);
      for (const dir of [-1, 1]) {
        const b = makeArchBox(1.2, 1.2, len, 0, 0, 0, 4, 1);
        b.rotateX(dir * ang);
        b.translate(tx, (y0 + y1) * 0.5, tz);
        this.push('bridge_steel', b);
      }
    };
    addBrace(46, 66);
    addBrace(70, 88);
  }

  private buildSuspensionCables(tz: number): void {
    const legOffset = BRIDGE.deckHalfWidth + 1.8;
    const t1 = BRIDGE.towerX1;
    const t2 = BRIDGE.towerX2;
    const topY = 91.5;
    const midSagY = BRIDGE.deckHeight + 5.0;

    // Parabolic main catenary cable function across main span and side spans
    const cableY = (x: number): number => {
      if (x >= t1 && x <= t2) {
        const mid = (t1 + t2) * 0.5;
        const half = (t2 - t1) * 0.5;
        const u = (x - mid) / half;
        return midSagY + (topY - midSagY) * u * u;
      } else if (x < t1) {
        const anchorX = 390;
        const anchorY = bridgeRampHeight(anchorX) + 1.0;
        const u = Math.max(0, (x - anchorX) / (t1 - anchorX));
        return anchorY + (topY - anchorY) * u * u;
      } else {
        const anchorX = 760;
        const anchorY = BRIDGE.deckHeight + 1.2;
        const u = Math.max(0, (anchorX - x) / (anchorX - t2));
        return anchorY + (topY - anchorY) * u * u;
      }
    };

    const step = 10;
    for (const side of [-1, 1]) {
      const cz = tz + side * legOffset;
      for (let x = 390; x < 760; x += step) {
        const y0 = cableY(x);
        const y1 = cableY(x + step);
        const len = Math.hypot(step, y1 - y0);
        const ang = Math.atan2(y1 - y0, step);
        const seg = makeArchBox(len + 0.25, 0.72, 0.72, 0, 0, 0, 4, 1);
        seg.rotateZ(ang);
        seg.translate(x + step * 0.5, (y0 + y1) * 0.5, cz);
        this.push('bridge_cable', seg);

        // Vertical steel suspender cables down to bridge deck
        if (x % 20 === 0 && Math.abs(x - t1) > 8 && Math.abs(x - t2) > 8) {
          const deckY = bridgeRampHeight(x);
          const susH = y0 - deckY;
          if (susH > 2.5) {
            this.push('bridge_cable', makeArchBox(0.22, susH, 0.22, x, deckY + susH * 0.5, cz, 1, susH));
          }
        }
      }
    }
  }

  private addOverheadGantry(x: number, y: number, z: number, lines: string[], rotY: number): void {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;

    const steelMat = this.materials.get('bridge_steel')!;
    const leftPost = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 8.8, 10), steelMat);
    leftPost.position.set(-11.2, 4.4, 0);
    const rightPost = leftPost.clone();
    rightPost.position.x = 11.2;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(23.2, 0.55, 0.55), steelMat);
    beam.position.set(0, 8.5, 0);

    const signMat = new THREE.MeshStandardMaterial({
      map: makeTextCanvasSign(lines),
      roughness: 0.5,
      metalness: 0.1,
    });
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(9.6, 3.2, 0.24), [
      steelMat, steelMat, steelMat, steelMat, signMat, signMat,
    ]);
    signBoard.position.set(0, 8.3, 0);

    g.add(leftPost, rightPost, beam, signBoard);
    this.root.add(g);
  }

  /**
   * Sculpted Marin Headlands & Presidio Western Coastal Hills using AI-generated California hillside texture
   */
  private buildCoastalHillsBackdrop(): void {
    // 1) Presidio / Twin Peaks hillside rising smoothly west of X = -430
    const hillGeom = new THREE.PlaneGeometry(760, 1650, 48, 64);
    hillGeom.rotateX(-Math.PI / 2);
    const pos = hillGeom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i); // -380 to +380
      const lz = pos.getZ(i);
      const wx = -808 + lx; // eastern edge at -428
      const distWest = Math.max(0, -428 - wx);
      const rise = Math.pow(distWest / 420, 1.35) * 145;
      const undul =
        Math.sin(wx * 0.012 + lz * 0.008) * 18 +
        Math.cos(wx * 0.025 - lz * 0.019) * 11 +
        Math.sin(lz * 0.005) * 16;
      const fade = Math.min(1, distWest / 75);
      pos.setY(i, Math.max(-0.5, (rise + undul * fade) * fade));
    }
    hillGeom.computeVertexNormals();
    const westHill = new THREE.Mesh(hillGeom, this.materials.get('terrain')!);
    westHill.position.set(-808, 0, 0);
    westHill.receiveShadow = true;
    this.root.add(westHill);

    // 2) Distant Marin Headlands & East Bay mountain ridge silhouettes across the San Francisco Bay
    const ridgeGeom = new THREE.PlaneGeometry(3600, 900, 64, 24);
    ridgeGeom.rotateX(-Math.PI / 2);
    const rPos = ridgeGeom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rPos.count; i++) {
      const lx = rPos.getX(i);
      const lz = rPos.getZ(i);
      const edgeFade = Math.sin(Math.max(0, Math.min(1, (lz + 450) / 900)) * Math.PI);
      const peaks =
        75 +
        Math.sin(lx * 0.0042) * 58 +
        Math.cos(lx * 0.0095 + 1.2) * 34 +
        Math.sin(lx * 0.021) * 16;
      rPos.setY(i, Math.max(-6, peaks * edgeFade - 14));
    }
    ridgeGeom.computeVertexNormals();

    // Northern Marin Headlands across the bay
    const marinNorth = new THREE.Mesh(ridgeGeom, this.materials.get('terrain')!);
    marinNorth.position.set(450, 0, -1480);
    this.root.add(marinNorth);

    // Eastern Oakland/Berkeley Hills across the bay
    const eastHills = new THREE.Mesh(ridgeGeom, this.materials.get('terrain')!);
    eastHills.rotation.y = Math.PI / 2;
    eastHills.position.set(1920, 0, 0);
    this.root.add(eastHills);
  }

  private flushMergedBuckets(): void {
    for (const [matKey, list] of this.buckets.entries()) {
      if (!list.length) continue;
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      const mat = this.materials.get(matKey)!;
      const mesh = new THREE.Mesh(merged, mat);
      const isGround = matKey === 'asphalt' || matKey === 'sidewalk' || matKey === 'paint_white' || matKey === 'paint_yellow';
      mesh.castShadow = !isGround;
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }
    this.buckets.clear();
  }

  /**
   * Realistic California Date Palms along The Embarcadero & Street Oaks/Cypresses in Marina & Financial Plazas
   */
  private buildInstancedVegetation(): void {
    const rng = mulberry32(8842);

    // --- 1) Embarcadero Canary Island Palm Trees ---
    const palmPositions: THREE.Vector3[] = [];
    for (let z = -415; z <= 415; z += 22) {
      if (Math.abs(z) < 62) continue; // clear view of Ferry Building plaza
      if (this.nearEWIntersection(z, 12)) continue;
      // Waterfront promenade side
      palmPositions.push(new THREE.Vector3(236.5, 0.12, z));
      // West curb of Embarcadero
      palmPositions.push(new THREE.Vector3(204.5, 0.12, z + 6));
    }

    const trunkGeom = new THREE.CylinderGeometry(0.26, 0.44, 11.5, 8);
    trunkGeom.translate(0, 5.75, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b5c4d, roughness: 0.94, metalness: 0.0 });
    const palmTrunks = new THREE.InstancedMesh(trunkGeom, trunkMat, palmPositions.length);
    palmTrunks.castShadow = true;
    palmTrunks.receiveShadow = true;

    // Multi-frond arched palm crown merged geometry
    const frondGeoms: THREE.BufferGeometry[] = [];
    const frondCount = 12;
    for (let f = 0; f < frondCount; f++) {
      const ang = (f / frondCount) * Math.PI * 2;
      const tilt = f % 2 === 0 ? 0.55 : 0.92;
      const fg = new THREE.ConeGeometry(0.72, 4.4, 4);
      fg.scale(1.0, 1.0, 0.18);
      fg.translate(0, 2.2, 0);
      fg.rotateX(tilt);
      fg.rotateY(ang);
      frondGeoms.push(fg.toNonIndexed());
      fg.dispose();
    }
    const crownMerged = mergeGeometries(frondGeoms, false)!;
    frondGeoms.forEach((g) => g.dispose());
    // Authentic muted California olive-palm green (NOT plastic lime!)
    const palmLeafMat = new THREE.MeshStandardMaterial({ color: 0x45583c, roughness: 0.78, metalness: 0.02, side: THREE.DoubleSide });
    const palmCrowns = new THREE.InstancedMesh(crownMerged, palmLeafMat, palmPositions.length);
    palmCrowns.castShadow = true;

    const dummy = new THREE.Object3D();
    palmPositions.forEach((p, i) => {
      const sc = 0.88 + rng() * 0.28;
      const rot = rng() * Math.PI * 2;
      dummy.position.copy(p);
      dummy.rotation.set((rng() - 0.5) * 0.05, rot, (rng() - 0.5) * 0.05);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      palmTrunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(p.x, p.y + 11.2 * sc, p.z);
      dummy.updateMatrix();
      palmCrowns.setMatrixAt(i, dummy.matrix);
    });
    this.root.add(palmTrunks, palmCrowns);

    // --- 2) Urban Street Trees (London Plane / Coast Live Oak) along avenues ---
    const treePositions: THREE.Vector3[] = [];
    for (const ns of NS_ROADS) {
      if (ns.coord >= 210) continue; // Embarcadero has palms
      for (let z = -410; z <= 410; z += 36) {
        if (this.nearEWIntersection(z, 15)) continue;
        treePositions.push(new THREE.Vector3(ns.coord - ns.width * 0.5 - 2.3, 0.12, z));
        treePositions.push(new THREE.Vector3(ns.coord + ns.width * 0.5 + 2.3, 0.12, z + 14));
      }
    }

    const oakTrunkGeom = new THREE.CylinderGeometry(0.18, 0.28, 3.6, 7);
    oakTrunkGeom.translate(0, 1.8, 0);
    const oakTrunkMat = new THREE.MeshStandardMaterial({ color: 0x574c43, roughness: 0.94 });
    const oakTrunks = new THREE.InstancedMesh(oakTrunkGeom, oakTrunkMat, treePositions.length);
    oakTrunks.castShadow = true;

    // Multi-lobe organic foliage canopy (icosahedron clusters, desaturated natural Mediterranean oak olive-green)
    const lobes: THREE.BufferGeometry[] = [];
    const offsets: [number, number, number, number][] = [
      [0, 4.9, 0, 2.35],
      [-1.3, 4.4, 0.9, 1.75],
      [1.35, 4.5, -0.75, 1.85],
      [0.4, 5.7, 0.6, 1.65],
      [-0.8, 5.3, -1.1, 1.6],
    ];
    for (const [ox, oy, oz, r] of offsets) {
      const s = new THREE.IcosahedronGeometry(r, 1);
      s.translate(ox, oy, oz);
      lobes.push(s.toNonIndexed());
      s.dispose();
    }
    const oakCanopyGeom = mergeGeometries(lobes, false)!;
    lobes.forEach((g) => g.dispose());
    const oakLeafMat = new THREE.MeshStandardMaterial({ color: 0x47593d, roughness: 0.86, metalness: 0.0 });
    const oakCanopies = new THREE.InstancedMesh(oakCanopyGeom, oakLeafMat, treePositions.length);
    oakCanopies.castShadow = true;
    oakCanopies.receiveShadow = true;

    const tintColor = new THREE.Color();
    treePositions.forEach((p, i) => {
      const sc = 0.82 + rng() * 0.42;
      dummy.position.copy(p);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(sc, sc * (0.9 + rng() * 0.2), sc);
      dummy.updateMatrix();
      oakTrunks.setMatrixAt(i, dummy.matrix);
      oakCanopies.setMatrixAt(i, dummy.matrix);

      // Subtle natural foliage color variation across trees
      tintColor.setHSL(0.24 + (rng() - 0.5) * 0.04, 0.20 + rng() * 0.07, 0.26 + rng() * 0.07);
      oakCanopies.setColorAt(i, tintColor);
    });
    if (oakCanopies.instanceColor) oakCanopies.instanceColor.needsUpdate = true;
    this.root.add(oakTrunks, oakCanopies);
  }

  /**
   * Galvanized Steel Streetlights, Seawall Bollards, and Intersection Traffic Signal Gantries
   */
  private buildStreetFurnitureAndSignals(): void {
    const lampPosts: { pos: THREE.Vector3; rotY: number }[] = [];

    // City avenue streetlights
    for (const ns of NS_ROADS) {
      for (let z = -410; z <= 410; z += 48) {
        if (this.nearEWIntersection(z, 13)) continue;
        lampPosts.push({ pos: new THREE.Vector3(ns.coord - ns.width * 0.5 - 1.1, 0.12, z), rotY: 0 });
        lampPosts.push({ pos: new THREE.Vector3(ns.coord + ns.width * 0.5 + 1.1, 0.12, z + 24), rotY: Math.PI });
      }
    }
    // Bridge deck streetlights
    for (const sz of [BRIDGE.southZ, BRIDGE.northZ]) {
      for (let x = 270; x <= 740; x += 44) {
        const y = bridgeRampHeight(x);
        lampPosts.push({ pos: new THREE.Vector3(x, y, sz - BRIDGE.deckHalfWidth + 0.45), rotY: -Math.PI / 2 });
        lampPosts.push({ pos: new THREE.Vector3(x, y, sz + BRIDGE.deckHalfWidth - 0.45), rotY: Math.PI / 2 });
      }
    }
    for (let z = -340; z <= 340; z += 48) {
      lampPosts.push({ pos: new THREE.Vector3(BRIDGE.eastX - BRIDGE.deckHalfWidth + 0.45, BRIDGE.deckHeight, z), rotY: 0 });
      lampPosts.push({ pos: new THREE.Vector3(BRIDGE.eastX + BRIDGE.deckHalfWidth - 0.45, BRIDGE.deckHeight, z), rotY: Math.PI });
    }

    // Build single pole + cantilever arm geometry
    const poleVert = new THREE.CylinderGeometry(0.11, 0.16, 8.6, 8);
    poleVert.translate(0, 4.3, 0);
    const armHoriz = new THREE.CylinderGeometry(0.07, 0.09, 2.4, 6);
    armHoriz.rotateZ(-Math.PI / 2);
    armHoriz.translate(1.15, 8.5, 0);
    const lampGeom = mergeGeometries([poleVert.toNonIndexed(), armHoriz.toNonIndexed()], false)!;
    poleVert.dispose();
    armHoriz.dispose();

    const poleMat = new THREE.MeshStandardMaterial({ color: 0x5c6268, roughness: 0.45, metalness: 0.65 });
    const polesInst = new THREE.InstancedMesh(lampGeom, poleMat, lampPosts.length);

    const bulbGeom = new THREE.BoxGeometry(0.75, 0.14, 0.32);
    bulbGeom.translate(2.1, 8.42, 0);
    const bulbsInst = new THREE.InstancedMesh(bulbGeom, this.streetLightBulbs, lampPosts.length);

    const dummy = new THREE.Object3D();
    lampPosts.forEach((lp, i) => {
      dummy.position.copy(lp.pos);
      dummy.rotation.set(0, lp.rotY, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      polesInst.setMatrixAt(i, dummy.matrix);
      bulbsInst.setMatrixAt(i, dummy.matrix);
    });
    this.root.add(polesInst, bulbsInst);

    // Embarcadero cast-iron waterfront bollards along seawall
    const bollardCount = Math.floor(900 / 8);
    const bollardGeom = new THREE.CylinderGeometry(0.16, 0.21, 1.05, 8);
    bollardGeom.translate(0, 0.52, 0);
    const bollardMat = new THREE.MeshStandardMaterial({ color: 0x2c3035, roughness: 0.52, metalness: 0.55 });
    const bollards = new THREE.InstancedMesh(bollardGeom, bollardMat, bollardCount);
    for (let i = 0; i < bollardCount; i++) {
      dummy.position.set(SEAWALL_X - 1.6, 0.12, -445 + i * 8);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      bollards.setMatrixAt(i, dummy.matrix);
    }
    this.root.add(bollards);
  }

  public setDuskLights(isDusk: boolean): void {
    this.streetLightBulbs.emissiveIntensity = isDusk ? 2.4 : 0.08;
  }
}
