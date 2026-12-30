import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TextureLibrary } from './TextureLibrary';
import {
  LIGHTHOUSE_PLAZA,
  ROUNDABOUT_CENTER,
  ROUNDABOUT_INNER_R,
  ROUNDABOUT_OUTER_R,
  RoadNetwork,
  RoadRoute,
  RoadSamplePoint,
  WATER_LEVEL,
  WHARF_APRON,
} from './RoadNetwork';

function makeRibbonGeometry(
  pts: RoadSamplePoint[],
  closed: boolean,
  offsetLeft: (p: RoadSamplePoint) => number,
  offsetRight: (p: RoadSamplePoint) => number,
  yOffset: number,
  uvTileU: number,
  uvTileV: number
): THREE.BufferGeometry {
  const n = pts.length;
  const segCount = closed ? n : n - 1;
  const positions: number[] = [];
  const uvs: number[] = [];

  for (let i = 0; i < segCount; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const l0 = offsetLeft(p0);
    const r0 = offsetRight(p0);
    const l1 = offsetLeft(p1);
    const r1 = offsetRight(p1);

    const a = p0.pos.clone().addScaledVector(p0.right, l0).addScaledVector(p0.normal, yOffset);
    const b = p0.pos.clone().addScaledVector(p0.right, r0).addScaledVector(p0.normal, yOffset);
    const c = p1.pos.clone().addScaledVector(p1.right, l1).addScaledVector(p1.normal, yOffset);
    const d = p1.pos.clone().addScaledVector(p1.right, r1).addScaledVector(p1.normal, yOffset);

    const u0 = (r0 - l0) / uvTileU;
    const u1 = (r1 - l1) / uvTileU;
    const v0 = p0.distAlong / uvTileV;
    const v1 = (i === n - 1 ? p0.distAlong + p0.pos.distanceTo(p1.pos) : p1.distAlong) / uvTileV;

    // Two triangles: a-c-b and b-c-d (upward facing +Y normal)
    positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
    uvs.push(0, v0, 0, v1, u0, v0);

    positions.push(b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z);
    uvs.push(u0, v0, 0, v1, u1, v1);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  return g;
}

function makeExtrudedCrossSection(
  pts: RoadSamplePoint[],
  closed: boolean,
  profile: [number, number][], // [lateralOffset, heightOffset] closed or open polyline
  filter?: (p: RoadSamplePoint) => boolean
): THREE.BufferGeometry {
  const n = pts.length;
  const segCount = closed ? n : n - 1;
  const positions: number[] = [];
  const uvs: number[] = [];

  for (let i = 0; i < segCount; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    if (filter && (!filter(p0) || !filter(p1))) continue;

    const v0 = p0.distAlong / 8;
    const v1 = (i === n - 1 ? p0.distAlong + p0.pos.distanceTo(p1.pos) : p1.distAlong) / 8;

    for (let k = 0; k < profile.length - 1; k++) {
      const [xA, yA] = profile[k];
      const [xB, yB] = profile[k + 1];

      const a0 = p0.pos.clone().addScaledVector(p0.right, xA).addScaledVector(p0.normal, yA);
      const b0 = p0.pos.clone().addScaledVector(p0.right, xB).addScaledVector(p0.normal, yB);
      const a1 = p1.pos.clone().addScaledVector(p1.right, xA).addScaledVector(p1.normal, yA);
      const b1 = p1.pos.clone().addScaledVector(p1.right, xB).addScaledVector(p1.normal, yB);

      const uA = k / (profile.length - 1);
      const uB = (k + 1) / (profile.length - 1);

      positions.push(a0.x, a0.y, a0.z, a1.x, a1.y, a1.z, b0.x, b0.y, b0.z);
      uvs.push(uA, v0, uA, v1, uB, v0);
      positions.push(b0.x, b0.y, b0.z, a1.x, a1.y, a1.z, b1.x, b1.y, b1.z);
      uvs.push(uB, v0, uA, v1, uB, v1);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  return g;
}

function makeWarningSignTexture(topText: string, subText: string, isGreen = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = isGreen ? '#1f4c3a' : '#cfa032';
  ctx.fillRect(0, 0, 512, 192);
  ctx.strokeStyle = isGreen ? '#e6ebe7' : '#1d1e20';
  ctx.lineWidth = 10;
  ctx.strokeRect(12, 12, 488, 168);

  ctx.fillStyle = isGreen ? '#f0f3f1' : '#1a1b1d';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 44px Inter, sans-serif';
  ctx.fillText(topText, 256, 68);
  ctx.font = '600 32px Inter, sans-serif';
  ctx.fillText(subText, 256, 128);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export class PeninsulaBuilder {
  public root = new THREE.Group();
  public streetLightBulbMat: THREE.MeshStandardMaterial;
  public tunnelLightMat: THREE.MeshStandardMaterial;
  public tunnelLights: THREE.PointLight[] = [];

  private texLib: TextureLibrary;
  private roadNet: RoadNetwork;
  private mats = new Map<string, THREE.Material>();

  constructor(texLib: TextureLibrary, roadNet: RoadNetwork) {
    this.texLib = texLib;
    this.roadNet = roadNet;

    this.streetLightBulbMat = new THREE.MeshStandardMaterial({
      color: 0xebe5d9,
      emissive: 0xffd194,
      emissiveIntensity: 0.12,
      roughness: 0.25,
    });
    this.tunnelLightMat = new THREE.MeshStandardMaterial({
      color: 0xfff0d8,
      emissive: 0xffda9e,
      emissiveIntensity: 1.9,
      roughness: 0.2,
    });

    this.initMaterials();
  }

  private initMaterials(): void {
    const t = this.texLib;
    this.mats.set('asphalt', t.createPBRMaterial('asphalt', { roughness: 0.90, metalness: 0.04, normalScale: 1.3, envMapIntensity: 0.65 }));
    this.mats.set('sidewalk', t.createPBRMaterial('sidewalk', { roughness: 0.92, metalness: 0.02, normalScale: 0.95, envMapIntensity: 0.5 }));
    this.mats.set('concrete', t.createPBRMaterial('concrete_wall', { roughness: 0.88, metalness: 0.04, normalScale: 1.05, envMapIntensity: 0.55 }));
    this.mats.set('tunnel_rock', t.createPBRMaterial('concrete_wall', { color: 0x676561, roughness: 0.94, metalness: 0.02, normalScale: 1.35 }));
    this.mats.set('bridge_steel', new THREE.MeshStandardMaterial({ color: 0xd0d4d8, roughness: 0.42, metalness: 0.58, envMapIntensity: 1.15 }));
    this.mats.set('cable_steel', new THREE.MeshStandardMaterial({ color: 0x8a9198, roughness: 0.36, metalness: 0.78 }));
    this.mats.set('guardrail', new THREE.MeshStandardMaterial({ color: 0x8e959b, roughness: 0.48, metalness: 0.66 }));
    this.mats.set('paint_white', new THREE.MeshStandardMaterial({ color: 0xd8dad6, roughness: 0.84 }));
    this.mats.set('paint_yellow', new THREE.MeshStandardMaterial({ color: 0xc9a03b, roughness: 0.84 }));
    this.mats.set('timber_pier', new THREE.MeshStandardMaterial({ color: 0x6e5a47, roughness: 0.88, metalness: 0.02 }));
    this.mats.set('rock_boulder', new THREE.MeshStandardMaterial({ color: 0x6e6a63, roughness: 0.94, metalness: 0.02 }));
    this.mats.set('yacht_hull', new THREE.MeshStandardMaterial({ color: 0xe9ebed, roughness: 0.22, metalness: 0.14, envMapIntensity: 1.4 }));
    this.mats.set('yacht_trim', new THREE.MeshStandardMaterial({ color: 0x25394c, roughness: 0.32, metalness: 0.22 }));
    this.mats.set('yacht_mast', new THREE.MeshStandardMaterial({ color: 0xbac1c7, roughness: 0.34, metalness: 0.76 }));
  }

  public build(): THREE.Group {
    this.buildSculptedCoastalTerrain();
    this.buildSplineRoadsAndPlazas();
    this.buildCableStayedBayBridge();
    this.buildHeadlandRockTunnel();
    this.buildYachtHarborAndMooredBoats();
    this.buildNaturalCaliforniaVegetation();
    this.buildStreetlightsAndSignage();
    return this.root;
  }

  /**
   * High-resolution organic sculpted peninsula terrain with natural slope-based vertex tinting
   * (coastal olive-gold hill grass, exposed grey-tan coastal cliff sandstone, and damp shoreline rock!)
   */
  private buildSculptedCoastalTerrain(): void {
    const sizeX = 1480;
    const sizeZ = 1420;
    const segX = 164;
    const segZ = 158;
    const centerX = -110;
    const centerZ = -20;

    const geom = new THREE.PlaneGeometry(sizeX, sizeZ, segX, segZ);
    geom.rotateX(-Math.PI / 2);

    const pos = geom.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + centerX;
      const wz = pos.getZ(i) + centerZ;
      const h = this.roadNet.getTerrainHeight(wx, wz);
      pos.setY(i, h);
    }
    geom.computeVertexNormals();

    const norm = geom.attributes.normal as THREE.BufferAttribute;
    const col = new THREE.Color();
    const grassTint = new THREE.Color(0xb6b29a); // Subtle multiplier over AI terrain texture
    const cliffTint = new THREE.Color(0x8c877f); // Exposed Marin coastal rock
    const sandTint = new THREE.Color(0xa89f8d);  // Damp shoreline pebble/sand
    const urbanTint = new THREE.Color(0x9f9d96); // Urban stone/gravel ground around plaza

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + centerX;
      const wz = pos.getZ(i) + centerZ;
      const wy = pos.getY(i);
      const ny = norm.getY(i);

      if (wy < 0.2) {
        col.copy(sandTint);
      } else if (ny < 0.84) {
        // Steep cliff rock faces
        col.copy(cliffTint);
      } else if (wx > -85 && wx < 240 && Math.abs(wz) < 250 && wy < 2.2) {
        // Urban town ground plane
        col.copy(urbanTint);
      } else {
        col.copy(grassTint);
      }
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const terrainMat = this.texLib.createPBRMaterial('terrain', {
      roughness: 0.95,
      metalness: 0.0,
      normalScale: 1.3,
      envMapIntensity: 0.35,
      repeatX: 46,
      repeatY: 46,
    });
    terrainMat.vertexColors = true;

    const terrainMesh = new THREE.Mesh(geom, terrainMat);
    terrainMesh.position.set(centerX, 0, centerZ);
    terrainMesh.receiveShadow = true;
    this.root.add(terrainMesh);

    // Distant Marin Headlands & East Bay mountain horizon silhouettes across the ocean
    const ridgeGeom = new THREE.PlaneGeometry(3600, 920, 64, 24);
    ridgeGeom.rotateX(-Math.PI / 2);
    const rPos = ridgeGeom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rPos.count; i++) {
      const lx = rPos.getX(i);
      const lz = rPos.getZ(i);
      const edgeFade = Math.sin(Math.max(0, Math.min(1, (lz + 460) / 920)) * Math.PI);
      const peaks = 80 + Math.sin(lx * 0.004) * 56 + Math.cos(lx * 0.009 + 1.1) * 32 + Math.sin(lx * 0.019) * 14;
      rPos.setY(i, Math.max(-6, peaks * edgeFade - 14));
    }
    ridgeGeom.computeVertexNormals();
    const farMat = this.texLib.createPBRMaterial('terrain', {
      roughness: 0.96,
      metalness: 0.0,
      color: 0x9aa09a,
      repeatX: 30,
      repeatY: 10,
    });

    const northHeadlands = new THREE.Mesh(ridgeGeom, farMat);
    northHeadlands.position.set(220, 0, -1580);
    this.root.add(northHeadlands);

    const eastHeadlands = new THREE.Mesh(ridgeGeom, farMat);
    eastHeadlands.rotation.y = Math.PI / 2;
    eastHeadlands.position.set(1780, 0, -120);
    this.root.add(eastHeadlands);
  }

  /**
   * Extrude all smooth spline road surfaces, markings, guardrails, Civic Roundabout ring,
   * Wharf Drift Apron, and Lighthouse Turnaround Plaza!
   */
  private buildSplineRoadsAndPlazas(): void {
    const asphaltGeoms: THREE.BufferGeometry[] = [];
    const yellowGeoms: THREE.BufferGeometry[] = [];
    const whiteGeoms: THREE.BufferGeometry[] = [];
    const guardrailGeoms: THREE.BufferGeometry[] = [];
    const concreteGeoms: THREE.BufferGeometry[] = [];

    for (const route of this.roadNet.routes) {
      const pts = route.points;
      const closed = route.closed;

      // Main asphalt roadway surface ribbon
      asphaltGeoms.push(
        makeRibbonGeometry(pts, closed, (p) => -p.halfWidth, (p) => p.halfWidth, 0.02, 10, 10)
      );

      // Double yellow centerlines
      yellowGeoms.push(makeRibbonGeometry(pts, closed, () => -0.28, () => -0.11, 0.045, 2, 6));
      yellowGeoms.push(makeRibbonGeometry(pts, closed, () => 0.11, () => 0.28, 0.045, 2, 6));

      // Crisp white outer fog lines
      whiteGeoms.push(makeRibbonGeometry(pts, closed, (p) => -p.halfWidth + 0.65, (p) => -p.halfWidth + 0.85, 0.045, 2, 6));
      whiteGeoms.push(makeRibbonGeometry(pts, closed, (p) => p.halfWidth - 0.85, (p) => p.halfWidth - 0.65, 0.045, 2, 6));

      // Roadway concrete shoulders / curb edges on ground roads
      concreteGeoms.push(
        makeExtrudedCrossSection(
          pts,
          closed,
          [
            [-10.4, -0.45],
            [-9.2, 0.16],
            [-8.8, 0.16],
            [-8.8, 0.0],
          ],
          (p) => !p.isBridge && !p.isTunnel && p.tag !== 'lighthouse'
        )
      );
      concreteGeoms.push(
        makeExtrudedCrossSection(
          pts,
          closed,
          [
            [8.8, 0.0],
            [8.8, 0.16],
            [9.2, 0.16],
            [10.4, -0.45],
          ],
          (p) => !p.isBridge && !p.isTunnel && p.tag !== 'lighthouse'
        )
      );

      // Galvanized W-beam steel highway guardrails along cliffs & harbor edges
      const railProfileR: [number, number][] = [
        [9.0, 0.55],
        [9.18, 0.55],
        [9.18, 0.92],
        [9.0, 0.92],
        [9.0, 0.55],
      ];
      const railProfileL: [number, number][] = [
        [-9.18, 0.55],
        [-9.0, 0.55],
        [-9.0, 0.92],
        [-9.18, 0.92],
        [-9.18, 0.55],
      ];
      guardrailGeoms.push(
        makeExtrudedCrossSection(pts, closed, railProfileR, (p) => p.hasGuardrailRight && !p.isBridge && !p.isTunnel)
      );
      guardrailGeoms.push(
        makeExtrudedCrossSection(pts, closed, railProfileL, (p) => p.hasGuardrailLeft && !p.isBridge && !p.isTunnel)
      );

      // Guardrail vertical steel support posts every 7.5m
      for (let i = 0; i < pts.length; i += 3) {
        const p = pts[i];
        if (p.isBridge || p.isTunnel) continue;
        if (p.hasGuardrailRight) {
          const post = new THREE.BoxGeometry(0.14, 0.95, 0.14);
          const pos = p.pos.clone().addScaledVector(p.right, p.halfWidth - 0.1);
          post.translate(pos.x, pos.y + 0.45, pos.z);
          guardrailGeoms.push(post.toNonIndexed());
          post.dispose();
        }
        if (p.hasGuardrailLeft) {
          const post = new THREE.BoxGeometry(0.14, 0.95, 0.14);
          const pos = p.pos.clone().addScaledVector(p.right, -(p.halfWidth - 0.1));
          post.translate(pos.x, pos.y + 0.45, pos.z);
          guardrailGeoms.push(post.toNonIndexed());
          post.dispose();
        }
      }
    }

    // 1) Civic Plaza Roundabout paved ring & stone plaza surround
    const ringGeom = new THREE.RingGeometry(ROUNDABOUT_INNER_R - 0.4, ROUNDABOUT_OUTER_R + 0.5, 64, 1);
    ringGeom.rotateX(-Math.PI / 2);
    ringGeom.translate(ROUNDABOUT_CENTER.x, ROUNDABOUT_CENTER.y + 0.03, ROUNDABOUT_CENTER.z);
    // Scale ring UVs for crisp paving
    const rUv = ringGeom.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < rUv.count; i++) rUv.setXY(i, rUv.getX(i) * 8, rUv.getY(i) * 8);
    asphaltGeoms.push(ringGeom.toNonIndexed());
    ringGeom.dispose();

    // Dashed lane guide ring around roundabout
    const guideRing = new THREE.RingGeometry(26.8, 27.12, 64, 1);
    guideRing.rotateX(-Math.PI / 2);
    guideRing.translate(ROUNDABOUT_CENTER.x, ROUNDABOUT_CENTER.y + 0.055, ROUNDABOUT_CENTER.z);
    whiteGeoms.push(guideRing.toNonIndexed());
    guideRing.dispose();

    // 2) Boatyard Open Concrete Drift Apron slab + seawall apron foundation
    const apronW = WHARF_APRON.maxX - WHARF_APRON.minX;
    const apronD = WHARF_APRON.maxZ - WHARF_APRON.minZ;
    const apronCx = (WHARF_APRON.minX + WHARF_APRON.maxX) * 0.5;
    const apronCz = (WHARF_APRON.minZ + WHARF_APRON.maxZ) * 0.5;
    const apronTop = new THREE.PlaneGeometry(apronW, apronD);
    apronTop.rotateX(-Math.PI / 2);
    const aUv = apronTop.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < aUv.count; i++) aUv.setXY(i, aUv.getX(i) * (apronW / 10), aUv.getY(i) * (apronD / 10));
    apronTop.translate(apronCx, WHARF_APRON.height + 0.01, apronCz);
    const apronMesh = new THREE.Mesh(apronTop, this.mats.get('sidewalk')!);
    apronMesh.receiveShadow = true;
    this.root.add(apronMesh);

    const apronBase = new THREE.BoxGeometry(apronW, 3.2, apronD);
    apronBase.translate(apronCx, WHARF_APRON.height - 1.62, apronCz);
    concreteGeoms.push(apronBase.toNonIndexed());
    apronBase.dispose();

    // 3) Lighthouse Turnaround Concrete Plaza & Rocky Breakwater Base
    const lhTop = new THREE.CircleGeometry(LIGHTHOUSE_PLAZA.radius, 40);
    lhTop.rotateX(-Math.PI / 2);
    lhTop.translate(LIGHTHOUSE_PLAZA.x, LIGHTHOUSE_PLAZA.height + 0.01, LIGHTHOUSE_PLAZA.z);
    const lhMesh = new THREE.Mesh(lhTop, this.mats.get('sidewalk')!);
    lhMesh.receiveShadow = true;
    this.root.add(lhMesh);

    const lhCyl = new THREE.CylinderGeometry(LIGHTHOUSE_PLAZA.radius + 1.5, LIGHTHOUSE_PLAZA.radius + 6.5, 4.0, 32);
    lhCyl.translate(LIGHTHOUSE_PLAZA.x, LIGHTHOUSE_PLAZA.height - 2.02, LIGHTHOUSE_PLAZA.z);
    concreteGeoms.push(lhCyl.toNonIndexed());
    lhCyl.dispose();

    const addMerged = (list: THREE.BufferGeometry[], matKey: string, castShadow: boolean) => {
      const valid = list.filter((g) => g.attributes.position && g.attributes.position.count > 0);
      if (!valid.length) return;
      const merged = mergeGeometries(valid, false);
      valid.forEach((g) => g.dispose());
      if (!merged) return;
      const m = new THREE.Mesh(merged, this.mats.get(matKey)!);
      m.castShadow = castShadow;
      m.receiveShadow = true;
      this.root.add(m);
    };

    addMerged(asphaltGeoms, 'asphalt', false);
    addMerged(yellowGeoms, 'paint_yellow', false);
    addMerged(whiteGeoms, 'paint_white', false);
    addMerged(guardrailGeoms, 'guardrail', true);
    addMerged(concreteGeoms, 'concrete', true);
  }

  /**
   * Iconic Single-Pylon Asymmetric Cable-Stayed Bay Crossing Bridge!
   * Soars over the sunlit northern bay cove with a 108m tapered diamond concrete-and-steel pylon
   * and 22 pairs of diagonal steel stay cables fanning out to both deck edges!
   */
  private buildCableStayedBayBridge(): void {
    const pts = this.roadNet.mainCircuit.points;
    const bridgePts = pts.filter((p) => p.isBridge);
    if (bridgePts.length < 10) return;

    const concreteGeoms: THREE.BufferGeometry[] = [];
    const steelGeoms: THREE.BufferGeometry[] = [];
    const cableGeoms: THREE.BufferGeometry[] = [];

    // 1) Structural bridge box girder & concrete crash barriers following the curved bridge spline!
    const girderProfile: [number, number][] = [
      [-9.6, 0.0],
      [-9.6, 1.15],
      [-8.95, 1.15],
      [-8.95, 0.0],
      [-9.8, -0.25],
      [-7.4, -2.2],
      [7.4, -2.2],
      [9.8, -0.25],
      [8.95, 0.0],
      [8.95, 1.15],
      [9.6, 1.15],
      [9.6, 0.0],
    ];
    concreteGeoms.push(
      makeExtrudedCrossSection(pts, true, girderProfile, (p) => p.isBridge)
    );

    // 2) Support piers plunging deep into the bay along the approach & main spans
    for (let i = 0; i < bridgePts.length; i += 18) {
      const p = bridgePts[i];
      if (p.pos.y < 3.5) continue;
      const pierH = p.pos.y - WATER_LEVEL + 4.0;
      for (const side of [-5.8, 5.8]) {
        const pos = p.pos.clone().addScaledVector(p.right, side);
        const col = new THREE.CylinderGeometry(1.35, 1.75, pierH, 12);
        col.translate(pos.x, p.pos.y - 2.0 - pierH * 0.5, pos.z);
        concreteGeoms.push(col.toNonIndexed());
        col.dispose();
      }
    }

    // 3) Monumental 108m Tapered Diamond Cable-Stayed Pylon at mid-span!
    const midIdx = Math.floor(bridgePts.length * 0.55);
    const pylonPt = bridgePts[midIdx];
    const pPos = pylonPt.pos;
    const pRight = pylonPt.right;
    const pylonTopY = pPos.y + 82.0;

    // Massive octagonal concrete water caisson footing
    const caisson = new THREE.CylinderGeometry(12.5, 14.5, pPos.y - WATER_LEVEL + 4, 8);
    caisson.translate(pPos.x, (pPos.y + WATER_LEVEL - 4) * 0.5 - 1.5, pPos.z);
    concreteGeoms.push(caisson.toNonIndexed());
    caisson.dispose();

    // Twin inclined diamond-shaped steel-and-concrete legs rising from outer deck edges and converging cleanly at apex!
    const addStrut = (a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, target: THREE.BufferGeometry[], segs = 10) => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = dir.length();
      const cyl = new THREE.CylinderGeometry(r1, r0, len, segs);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      cyl.applyQuaternion(quat);
      const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
      cyl.translate(mid.x, mid.y, mid.z);
      target.push(cyl.toNonIndexed());
      cyl.dispose();
    };

    const baseL = pPos.clone().addScaledVector(pRight, -11.5);
    baseL.y = WATER_LEVEL - 2;
    const baseR = pPos.clone().addScaledVector(pRight, 11.5);
    baseR.y = WATER_LEVEL - 2;

    const kneeL = pPos.clone().addScaledVector(pRight, -13.0);
    kneeL.y = pPos.y + 18;
    const kneeR = pPos.clone().addScaledVector(pRight, 13.0);
    kneeR.y = pPos.y + 18;

    const apex = pPos.clone();
    apex.y = pylonTopY;

    // Lower splay + upper diamond convergence
    addStrut(baseL, kneeL, 2.3, 2.0, steelGeoms, 10);
    addStrut(baseR, kneeR, 2.3, 2.0, steelGeoms, 10);
    addStrut(kneeL, apex, 2.0, 1.35, steelGeoms, 10);
    addStrut(kneeR, apex, 2.0, 1.35, steelGeoms, 10);
    // Horizontal cross-portal struts
    addStrut(kneeL, kneeR, 1.3, 1.3, steelGeoms, 8);
    const upperCrossL = kneeL.clone().lerp(apex, 0.45);
    const upperCrossR = kneeR.clone().lerp(apex, 0.45);
    addStrut(upperCrossL, upperCrossR, 1.0, 1.0, steelGeoms, 8);
    // Crown spire finial
    addStrut(apex, apex.clone().add(new THREE.Vector3(0, 11, 0)), 1.2, 0.25, steelGeoms, 8);

    // 4) Fan-arranged Steel Stay Cables anchoring along both outer edges of the curved bridge deck!
    const cableSpanIndices: number[] = [];
    for (let offset = 6; offset <= 56; offset += 5) {
      if (midIdx - offset >= 4) cableSpanIndices.push(midIdx - offset);
      if (midIdx + offset < bridgePts.length - 4) cableSpanIndices.push(midIdx + offset);
    }

    for (const idx of cableSpanIndices) {
      const distRatio = Math.min(1, Math.abs(idx - midIdx) / 56);
      const anchorTopY = THREE.MathUtils.lerp(pylonTopY - 26, pylonTopY - 3.5, distRatio);
      const anchorTop = new THREE.Vector3(pPos.x, anchorTopY, pPos.z);
      const deckPt = bridgePts[idx];

      for (const side of [-9.3, 9.3]) {
        const deckEdge = deckPt.pos.clone().addScaledVector(deckPt.right, side);
        deckEdge.y += 0.9;
        addStrut(anchorTop, deckEdge, 0.14, 0.14, cableGeoms, 6);
      }
    }

    const flush = (list: THREE.BufferGeometry[], matKey: string) => {
      if (!list.length) return;
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) return;
      const m = new THREE.Mesh(merged, this.mats.get(matKey)!);
      m.castShadow = true;
      m.receiveShadow = true;
      this.root.add(m);
    };

    flush(concreteGeoms, 'concrete');
    flush(steelGeoms, 'bridge_steel');
    flush(cableGeoms, 'cable_steel');
  }

  /**
   * Sculpted 165m Headland Rock Tunnel with Arched Concrete Vault, Stone Portals & Overhead Highway Lighting!
   */
  private buildHeadlandRockTunnel(): void {
    const pts = this.roadNet.mainCircuit.points;
    const tunnelPts = pts.filter((p) => p.isTunnel);
    if (tunnelPts.length < 6) return;

    // Arched vaulted tunnel shell profile (9.4m half-width, 7.6m crown height)
    const archPts: [number, number][] = [];
    const steps = 14;
    for (let i = 0; i <= steps; i++) {
      const a = Math.PI - (i / steps) * Math.PI; // PI (left wall) -> 0 (right wall)
      const x = Math.cos(a) * 9.3;
      const y = 1.6 + Math.sin(a) * 6.2;
      archPts.push([x, y]);
    }
    // Add side walls down to road deck
    const fullProfile: [number, number][] = [
      [-9.3, -0.3],
      ...archPts,
      [9.3, -0.3],
    ];

    const tunnelShell = makeExtrudedCrossSection(pts, true, fullProfile, (p) => p.isTunnel);
    const shellMat = (this.mats.get('tunnel_rock') as THREE.MeshStandardMaterial).clone();
    shellMat.side = THREE.DoubleSide;
    const shellMesh = new THREE.Mesh(tunnelShell, shellMat);
    shellMesh.receiveShadow = true;
    shellMesh.castShadow = true;
    this.root.add(shellMesh);

    // Sculpted Stone Tunnel Portals at East & West entrances + Clearance Signs!
    const portalEnds = [
      { pt: tunnelPts[0], flip: false, label: 'HEADLAND TUNNEL', sub: 'CLEARANCE 5.8 M' },
      { pt: tunnelPts[tunnelPts.length - 1], flip: true, label: 'HEADLAND TUNNEL', sub: 'BAY BRIDGE AHEAD' },
    ];
    for (const pe of portalEnds) {
      const g = new THREE.Group();
      const yaw = Math.atan2(pe.pt.tangent.x, pe.pt.tangent.z) + (pe.flip ? Math.PI : 0);
      g.position.copy(pe.pt.pos);
      g.rotation.y = yaw;

      const mat = this.mats.get('concrete')!;
      // Heavy architectural concrete portal headwall & cheek pillars
      const leftPier = new THREE.Mesh(new THREE.BoxGeometry(3.2, 10.8, 3.6), mat);
      leftPier.position.set(-10.4, 5.2, 0);
      const rightPier = leftPier.clone();
      rightPier.position.x = 10.4;
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(24.2, 3.4, 3.8), mat);
      lintel.position.set(0, 9.2, 0);
      const signMat = new THREE.MeshStandardMaterial({
        map: makeWarningSignTexture(pe.label, pe.sub, true),
        roughness: 0.45,
      });
      const sign = new THREE.Mesh(new THREE.BoxGeometry(9.6, 2.4, 0.25), [mat, mat, mat, mat, signMat, signMat]);
      sign.position.set(0, 9.1, -2.0);

      g.add(leftPier, rightPier, lintel, sign);
      this.root.add(g);
    }

    // Recessed warm-white overhead highway tunnel light strips + subtle point light pools!
    const fixtureGeom = new THREE.BoxGeometry(0.55, 0.16, 2.6);
    for (let i = 3; i < tunnelPts.length - 3; i += 6) {
      const p = tunnelPts[i];
      const yaw = Math.atan2(p.tangent.x, p.tangent.z);
      const strip = new THREE.Mesh(fixtureGeom, this.tunnelLightMat);
      strip.position.set(p.pos.x, p.pos.y + 7.45, p.pos.z);
      strip.rotation.y = yaw;
      this.root.add(strip);

      if (i % 12 === 3) {
        const pl = new THREE.PointLight(0xffdfb0, 26, 38, 1.5);
        pl.position.set(p.pos.x, p.pos.y + 6.4, p.pos.z);
        this.root.add(pl);
        this.tunnelLights.push(pl);
      }
    }
  }

  /**
   * Curved Marina Yacht Harbor: Weathered Timber Piers, Slip Fingers & 9 Handcrafted 3D Sailboats / Yachts!
   */
  private buildYachtHarborAndMooredBoats(): void {
    const timberGeoms: THREE.BufferGeometry[] = [];
    const hullGeoms: THREE.BufferGeometry[] = [];
    const trimGeoms: THREE.BufferGeometry[] = [];
    const mastGeoms: THREE.BufferGeometry[] = [];

    const addBox = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      arr.push(g.toNonIndexed());
      g.dispose();
    };

    // 3 Wooden Marina Boat Piers jutting east into the sheltered yacht cove
    const pierConfigs = [
      { x: 248, z: 185, len: 52 },
      { x: 256, z: 72,  len: 58 },
      { x: 246, z: -22, len: 48 },
    ];

    for (const pc of pierConfigs) {
      addBox(timberGeoms, pc.len, 0.45, 3.6, pc.x + pc.len * 0.5, -0.45, pc.z);
      // Timber support pilings
      for (let ox = 4; ox <= pc.len - 2; ox += 10) {
        const p1 = new THREE.CylinderGeometry(0.22, 0.25, 4.2, 8);
        p1.translate(pc.x + ox, -2.1, pc.z - 1.5);
        timberGeoms.push(p1.toNonIndexed());
        p1.dispose();
        const p2 = new THREE.CylinderGeometry(0.22, 0.25, 4.2, 8);
        p2.translate(pc.x + ox, -2.1, pc.z + 1.5);
        timberGeoms.push(p2.toNonIndexed());
        p2.dispose();
      }

      // Moored Handcrafted 3D Sailboats & Motor Yachts on both sides of each pier!
      for (let b = 0; b < 3; b++) {
        const bx = pc.x + 14 + b * 15;
        const side = b % 2 === 0 ? 1 : -1;
        const bz = pc.z + side * 6.8;
        const yaw = side === 1 ? Math.PI * 0.52 : -Math.PI * 0.48;
        const isSail = (b + Math.round(pc.z)) % 2 === 0;
        const bLen = isSail ? 10.5 : 12.2;

        // Tapered yacht hull (main hull + pointed bow cone)
        addBox(hullGeoms, 3.1, 1.35, bLen * 0.68, bx, WATER_LEVEL + 0.45, bz, yaw);
        const bow = new THREE.ConeGeometry(1.75, 3.8, 4);
        bow.rotateX(Math.PI / 2);
        bow.rotateY(yaw + Math.PI / 4);
        const fx = Math.sin(yaw);
        const fz = Math.cos(yaw);
        bow.translate(bx + fx * (bLen * 0.48), WATER_LEVEL + 0.55, bz + fz * (bLen * 0.48));
        hullGeoms.push(bow.toNonIndexed());
        bow.dispose();

        // Navy hull accent stripe & cabin superstructure
        addBox(trimGeoms, 3.18, 0.28, bLen * 0.64, bx, WATER_LEVEL + 0.85, bz, yaw);
        addBox(hullGeoms, 2.2, 1.15, bLen * 0.36, bx - fx * 0.6, WATER_LEVEL + 1.55, bz - fz * 0.6, yaw);
        addBox(trimGeoms, 2.26, 0.45, bLen * 0.24, bx - fx * 0.2, WATER_LEVEL + 1.65, bz - fz * 0.2, yaw);

        if (isSail) {
          // Tall anodized aluminum sailboat mast & horizontal boom!
          const mast = new THREE.CylinderGeometry(0.08, 0.12, 13.5, 8);
          mast.translate(bx + fx * 0.4, WATER_LEVEL + 8.0, bz + fz * 0.4);
          mastGeoms.push(mast.toNonIndexed());
          mast.dispose();
          addBox(mastGeoms, 0.12, 0.14, 4.4, bx - fx * 1.6, WATER_LEVEL + 3.4, bz - fz * 1.6, yaw);
        }
      }
    }

    const flush = (arr: THREE.BufferGeometry[], key: string) => {
      if (!arr.length) return;
      const m = new THREE.Mesh(mergeGeometries(arr, false)!, this.mats.get(key)!);
      arr.forEach((g) => g.dispose());
      m.castShadow = true;
      m.receiveShadow = true;
      this.root.add(m);
    };
    flush(timberGeoms, 'timber_pier');
    flush(hullGeoms, 'yacht_hull');
    flush(trimGeoms, 'yacht_trim');
    flush(mastGeoms, 'yacht_mast');
  }

  /**
   * Hand-placed California Coastal Vegetation:
   * - Sweeping Monterey Cypresses on the western cliffs & coastal hills
   * - Harbor Date Palms curving along the Marina Yacht Promenade
   * - Granite Coastal Boulders along the Lighthouse breakwater & cliff edges!
   */
  private buildNaturalCaliforniaVegetation(): void {
    const dummy = new THREE.Object3D();

    // 1) Harbor Promenade Date Palms (following the curved Harbor Promenade spline!)
    const palmSpots: THREE.Vector3[] = [];
    for (let i = 0; i < this.roadNet.mainCircuit.points.length; i += 7) {
      const p = this.roadNet.mainCircuit.points[i];
      if (p.tag !== 'harbor') continue;
      // Right (waterfront) side of the curved promenade
      const spot = p.pos.clone().addScaledVector(p.right, p.halfWidth + 2.8);
      if (spot.z < 175 && spot.z > -95) {
        palmSpots.push(spot);
      }
    }
    // Also flank Grand Civic Boulevard approaching the Roundabout!
    for (let i = 6; i < this.roadNet.civicEast.points.length - 6; i += 9) {
      const p = this.roadNet.civicEast.points[i];
      palmSpots.push(p.pos.clone().addScaledVector(p.right, p.halfWidth + 3.2));
      palmSpots.push(p.pos.clone().addScaledVector(p.right, -(p.halfWidth + 3.2)));
    }

    const trunkG = new THREE.CylinderGeometry(0.24, 0.42, 11.2, 8);
    trunkG.translate(0, 5.6, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b5b4c, roughness: 0.94 });
    const palmTrunks = new THREE.InstancedMesh(trunkG, trunkMat, palmSpots.length);
    palmTrunks.castShadow = true;

    const fronds: THREE.BufferGeometry[] = [];
    for (let f = 0; f < 13; f++) {
      const a = (f / 13) * Math.PI * 2;
      const fg = new THREE.ConeGeometry(0.68, 4.3, 4);
      fg.scale(1, 1, 0.16);
      fg.translate(0, 2.15, 0);
      fg.rotateX(f % 2 === 0 ? 0.52 : 0.95);
      fg.rotateY(a);
      fronds.push(fg.toNonIndexed());
      fg.dispose();
    }
    const palmCrownG = mergeGeometries(fronds, false)!;
    fronds.forEach((g) => g.dispose());
    const palmLeafMat = new THREE.MeshStandardMaterial({ color: 0x45583c, roughness: 0.80, side: THREE.DoubleSide });
    const palmCrowns = new THREE.InstancedMesh(palmCrownG, palmLeafMat, palmSpots.length);
    palmCrowns.castShadow = true;

    palmSpots.forEach((pt, i) => {
      const sc = 0.88 + ((i * 37) % 10) * 0.028;
      dummy.position.set(pt.x, pt.y - 0.1, pt.z);
      dummy.rotation.set(0.03 * Math.sin(i), i * 1.4, 0.03 * Math.cos(i));
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      palmTrunks.setMatrixAt(i, dummy.matrix);
      dummy.position.set(pt.x, pt.y + 10.9 * sc, pt.z);
      dummy.updateMatrix();
      palmCrowns.setMatrixAt(i, dummy.matrix);
    });
    this.root.add(palmTrunks, palmCrowns);

    // 2) Windswept Monterey Cypress & Coast Live Oak Trees across the western coastal hills & civic parklands!
    const cypressSpots: THREE.Vector3[] = [];
    // Curated hillside groves (avoiding roads & buildings!)
    const candidates: [number, number][] = [
      // Roundabout inner planters
      [9, 9], [-9, 9], [9, -9], [-9, -9],
      // Cliff Overlook & Pacific Heights hillside groves
      [-375, -145], [-390, -80], [-365, -35], [-380, 28], [-355, 145], [-405, 165],
      [-430, 265], [-390, 340], [-315, 342], [-255, 340], [-185, 328], [-125, 322],
      [-265, 130], [-235, 160], [-290, 175], [-345, 185], [-210, -75], [-255, -110],
      [-295, -150], [-345, -195], [-240, -245], [-195, -205], [-145, -165], [-95, -145],
      [-55, -150], [-180, -115], [-135, -120], [-65, 95], [-75, 145], [-135, 130],
      [-155, 175], [-495, -45], [-490, 55], [-500, 145], [-485, 255], [-265, -325],
      [-325, -430], [-385, -315], [-445, -195], [45, 140], [95, 175], [65, 210],
      [185, 210], [115, 218], [55, -125], [105, -138],
    ];

    for (const [cx, cz] of candidates) {
      const near = this.roadNet.findNearestRoad(cx, cz, false);
      if (near.point && near.dist < near.point.halfWidth + 5.0) continue;
      const h = this.roadNet.getTerrainHeight(cx, cz);
      if (h < 0.3) continue;
      cypressSpots.push(new THREE.Vector3(cx, h, cz));
    }

    // Sculpted Monterey Cypress: slightly leaning forked trunk + flat-topped layered dark coastal foliage!
    const cyTrunk = new THREE.CylinderGeometry(0.22, 0.42, 5.2, 7);
    cyTrunk.rotateZ(0.12);
    cyTrunk.translate(0.25, 2.5, 0);
    const cyTrunks = new THREE.InstancedMesh(cyTrunk, new THREE.MeshStandardMaterial({ color: 0x564c43, roughness: 0.94 }), cypressSpots.length);
    cyTrunks.castShadow = true;

    const canopyParts: THREE.BufferGeometry[] = [];
    const blobs: [number, number, number, number, number][] = [
      [0.4, 5.8, 0.0, 3.2, 0.48],
      [-1.5, 5.1, 1.0, 2.4, 0.44],
      [1.8, 5.4, -0.9, 2.6, 0.46],
      [0.2, 6.7, 0.5, 2.2, 0.42],
    ];
    for (const [ox, oy, oz, r, sy] of blobs) {
      const s = new THREE.IcosahedronGeometry(r, 1);
      s.scale(1.15, sy, 1.05);
      s.translate(ox, oy, oz);
      canopyParts.push(s.toNonIndexed());
      s.dispose();
    }
    const cyCanopyG = mergeGeometries(canopyParts, false)!;
    canopyParts.forEach((g) => g.dispose());
    const cyCanopyMat = new THREE.MeshStandardMaterial({ color: 0x3b4d35, roughness: 0.88 });
    const cyCanopies = new THREE.InstancedMesh(cyCanopyG, cyCanopyMat, cypressSpots.length);
    cyCanopies.castShadow = true;
    cyCanopies.receiveShadow = true;

    const tint = new THREE.Color();
    cypressSpots.forEach((pt, i) => {
      const sc = 0.85 + ((i * 29) % 10) * 0.06;
      dummy.position.set(pt.x, pt.y - 0.15, pt.z);
      dummy.rotation.set(0, i * 2.1, 0);
      dummy.scale.set(sc, sc * (0.9 + (i % 3) * 0.12), sc);
      dummy.updateMatrix();
      cyTrunks.setMatrixAt(i, dummy.matrix);
      cyCanopies.setMatrixAt(i, dummy.matrix);
      tint.setHSL(0.25 + ((i % 5) - 2) * 0.015, 0.22, 0.24 + (i % 4) * 0.025);
      cyCanopies.setColorAt(i, tint);
    });
    if (cyCanopies.instanceColor) cyCanopies.instanceColor.needsUpdate = true;
    this.root.add(cyTrunks, cyCanopies);

    // 3) Sculpted Coastal Granite Boulders along Lighthouse Breakwater & Cliff Shoreline!
    const boulderCoords: [number, number, number][] = [
      [352, 326, 4.2], [374, 325, 3.6], [392, 318, 5.0], [412, 310, 4.6],
      [445, 322, 5.5], [452, 348, 6.0], [435, 368, 4.8], [402, 368, 4.2],
      [365, 362, 3.8], [340, 396, 5.2], [290, 398, 4.5], [220, 396, 4.0],
      [-155, -455, 6.5], [-195, -468, 7.2], [218, -142, 4.8], [202, -165, 5.4],
    ];
    const bGeom = new THREE.DodecahedronGeometry(1.0, 1);
    const boulders = new THREE.InstancedMesh(bGeom, this.mats.get('rock_boulder')!, boulderCoords.length);
    boulders.castShadow = true;
    boulders.receiveShadow = true;
    boulderCoords.forEach(([bx, bz, sc], i) => {
      const h = Math.max(WATER_LEVEL - 0.5, this.roadNet.getTerrainHeight(bx, bz));
      dummy.position.set(bx, h + sc * 0.25, bz);
      dummy.rotation.set(i * 0.8, i * 1.7, i * 0.5);
      dummy.scale.set(sc * 1.25, sc * 0.78, sc);
      dummy.updateMatrix();
      boulders.setMatrixAt(i, dummy.matrix);
    });
    this.root.add(boulders);
  }

  /**
   * Galvanized Steel Streetlights along Roads & Bridge + Authentic California Highway & Curve Signs!
   */
  private buildStreetlightsAndSignage(): void {
    const lamps: { pos: THREE.Vector3; rotY: number }[] = [];
    for (const route of this.roadNet.routes) {
      const step = route.id === 'coastal_circuit' ? 16 : 14;
      for (let i = 4; i < route.points.length - 4; i += step) {
        const p = route.points[i];
        if (p.isTunnel) continue;
        const side = (i / step) % 2 === 0 ? 1 : -1;
        const offset = p.halfWidth + (p.isBridge ? -0.25 : 0.7);
        const pos = p.pos.clone().addScaledVector(p.right, side * offset);
        const rotY = Math.atan2(p.right.x * -side, p.right.z * -side) - Math.PI / 2;
        lamps.push({ pos, rotY });
      }
    }

    const poleV = new THREE.CylinderGeometry(0.10, 0.15, 8.2, 8);
    poleV.translate(0, 4.1, 0);
    const armH = new THREE.CylinderGeometry(0.06, 0.08, 2.3, 6);
    armH.rotateZ(-Math.PI / 2);
    armH.translate(1.1, 8.1, 0);
    const poleG = mergeGeometries([poleV.toNonIndexed(), armH.toNonIndexed()], false)!;
    poleV.dispose();
    armH.dispose();

    const poleMat = new THREE.MeshStandardMaterial({ color: 0x5c6369, roughness: 0.45, metalness: 0.65 });
    const polesInst = new THREE.InstancedMesh(poleG, poleMat, lamps.length);
    const bulbG = new THREE.BoxGeometry(0.7, 0.13, 0.3);
    bulbG.translate(2.05, 8.02, 0);
    const bulbsInst = new THREE.InstancedMesh(bulbG, this.streetLightBulbMat, lamps.length);

    const dummy = new THREE.Object3D();
    lamps.forEach((lp, i) => {
      dummy.position.copy(lp.pos);
      dummy.rotation.set(0, lp.rotY, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      polesInst.setMatrixAt(i, dummy.matrix);
      bulbsInst.setMatrixAt(i, dummy.matrix);
    });
    this.root.add(polesInst, bulbsInst);

    // Hand-placed California Roadside Signs at key decision points!
    const addSign = (x: number, z: number, rotY: number, top: string, sub: string, isGreen: boolean) => {
      const y = this.roadNet.sampleSurface(x, z).height;
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.rotation.y = rotY;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 3.8, 8), poleMat);
      post.position.y = 1.9;
      const sMat = new THREE.MeshStandardMaterial({ map: makeWarningSignTexture(top, sub, isGreen), roughness: 0.45 });
      const board = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.4, 0.12), [poleMat, poleMat, poleMat, poleMat, sMat, sMat]);
      board.position.y = 3.6;
      g.add(post, board);
      this.root.add(g);
    };

    addSign(212, 165, Math.PI, 'MARINA HARBOR', 'CIVIC PLAZA 200M', true);
    addSign(200, -110, Math.PI - 0.3, 'BAY BRIDGE', 'HEADLAND TUNNEL', true);
    addSign(-450, 140, 0.15, 'HAIRPIN AHEAD', 'SLOW 50 KM/H', false);
    addSign(148, 294, Math.PI / 2, 'BOATYARD WHARF', 'LIGHTHOUSE POINT', true);
  }

  public setDuskLights(isDusk: boolean): void {
    this.streetLightBulbMat.emissiveIntensity = isDusk ? 2.6 : 0.08;
    for (const pl of this.tunnelLights) {
      pl.intensity = isDusk ? 38 : 24;
    }
  }
}
