import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TextureLibrary } from './TextureLibrary';
import { LIGHTHOUSE_PLAZA, ROUNDABOUT_CENTER, RoadNetwork, WHARF_APRON } from './RoadNetwork';

type MatBucket = Map<string, THREE.BufferGeometry[]>;

/**
 * Helper to create a positioned, rotated non-indexed BufferGeometry with clean world-meter UVs
 */
function xform(g: THREE.BufferGeometry, px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(px, py, pz);
  const ni = g.index ? g.toNonIndexed() : g;
  if (g.index) g.dispose();
  return ni;
}

function boxUV(w: number, h: number, d: number, tile = 8): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const sc = (s: number, fw: number, fh: number) => {
    const ru = Math.max(0.25, fw / tile);
    const rv = Math.max(0.25, fh / tile);
    for (let i = s; i < s + 4; i++) uv.setXY(i, uv.getX(i) * ru, uv.getY(i) * rv);
  };
  sc(0, d, h);
  sc(4, d, h);
  sc(8, w, d);
  sc(12, w, d);
  sc(16, w, h);
  sc(20, w, h);
  return g;
}

/**
 * Local architectural builder operating inside a building's own coordinate space (origin at ground center, rotated by building yaw!)
 */
class ArchAssembler {
  private buckets: MatBucket;
  private mat4: THREE.Matrix4;

  constructor(buckets: MatBucket, wx: number, wy: number, wz: number, yaw: number) {
    this.buckets = buckets;
    this.mat4 = new THREE.Matrix4().compose(
      new THREE.Vector3(wx, wy, wz),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
      new THREE.Vector3(1, 1, 1)
    );
  }

  public addGeom(matKey: string, g: THREE.BufferGeometry): void {
    g.applyMatrix4(this.mat4);
    const ni = g.index ? g.toNonIndexed() : g;
    if (g.index) g.dispose();
    let arr = this.buckets.get(matKey);
    if (!arr) {
      arr = [];
      this.buckets.set(matKey, arr);
    }
    arr.push(ni);
  }

  public box(matKey: string, w: number, h: number, d: number, x: number, y: number, z: number, tile = 8, rx = 0, ry = 0, rz = 0): void {
    const g = boxUV(w, h, d, tile);
    this.addGeom(matKey, xform(g, x, y, z, rx, ry, rz));
  }

  public cyl(matKey: string, rTop: number, rBot: number, h: number, segs: number, x: number, y: number, z: number, rx = 0, rz = 0): void {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, segs);
    this.addGeom(matKey, xform(g, x, y, z, rx, 0, rz));
  }

  public cone(matKey: string, r: number, h: number, segs: number, x: number, y: number, z: number, ry = 0): void {
    const g = new THREE.ConeGeometry(r, h, segs);
    this.addGeom(matKey, xform(g, x, y, z, 0, ry, 0));
  }

  /**
   * Sculpted 3D Recessed Architectural Wall Bay with REAL 3D depth:
   * - Recessed reflective glass plane inset 0.45m behind masonry wall
   * - Real 3D extruded wall piers left & right
   * - Real 3D horizontal spandrel & projecting stone sill + lintel
   * - Real 3D extruded metal window mullions (vertical & horizontal bars)
   * NEVER a flat box+texture!
   */
  public wallWithRecessedWindows(
    wallMat: string,
    trimMat: string,
    glassMat: string,
    mullionMat: string,
    width: number,
    floorH: number,
    floors: number,
    bayCount: number,
    yBase: number,
    zFace: number,
    outDirZ: 1 | -1, // +1 for +Z wall, -1 for -Z wall
    opts: {
      balcony?: boolean;
      awningOnFirst?: boolean;
      recessDepth?: number;
      pierFrac?: number;
    } = {}
  ): void {
    const depth = opts.recessDepth ?? 0.52;
    const pierFrac = opts.pierFrac ?? 0.34;
    const bayW = width / bayCount;
    const pierW = bayW * pierFrac;
    const winW = bayW - pierW;
    const spandrelH = floorH * 0.32;
    const winH = floorH - spandrelH;

    // Continuous recessed glass backing inset behind the 3D masonry piers
    const glassZ = zFace - outDirZ * (depth * 0.72);
    this.box(glassMat, width - 0.6, floorH * floors - 0.4, 0.16, 0, yBase + (floorH * floors) * 0.5, glassZ, 6);

    for (let fl = 0; fl < floors; fl++) {
      const fy = yBase + fl * floorH;
      // Horizontal masonry spandrel band at floor slab
      this.box(wallMat, width, spandrelH, depth, 0, fy + spandrelH * 0.5, zFace - outDirZ * (depth * 0.5), 7);
      // Projecting 3D stone stringcourse ledge along every floor
      this.box(trimMat, width + 0.35, 0.22, 0.28, 0, fy + spandrelH + 0.08, zFace + outDirZ * 0.12, 6);

      // Vertical masonry piers separating each recessed window bay
      for (let b = 0; b <= bayCount; b++) {
        const px = -width * 0.5 + b * bayW;
        const pw = b === 0 || b === bayCount ? pierW * 0.65 : pierW;
        const shift = b === 0 ? pw * 0.5 : b === bayCount ? -pw * 0.5 : 0;
        this.box(wallMat, pw, winH, depth, px + shift, fy + spandrelH + winH * 0.5, zFace - outDirZ * (depth * 0.5), 7);
      }

      // Per-window 3D sills, lintels, mullions, and optional Juliet balconies / awnings!
      for (let b = 0; b < bayCount; b++) {
        const wx = -width * 0.5 + (b + 0.5) * bayW;
        const wy = fy + spandrelH + winH * 0.5;
        // Projecting window lintel & sill
        this.box(trimMat, winW + 0.28, 0.18, 0.24, wx, fy + floorH - 0.09, zFace + outDirZ * 0.1, 4);
        // 3D Center vertical & transom mullions directly in front of glass
        this.box(mullionMat, 0.09, winH, 0.14, wx, wy, glassZ + outDirZ * 0.1, 2);
        this.box(mullionMat, winW, 0.09, 0.14, wx, fy + spandrelH + winH * 0.64, glassZ + outDirZ * 0.1, 2);

        if (opts.balcony && fl > 0) {
          // Real 3D cantilevered balcony slab + iron railing + balusters
          const bDepth = 1.05;
          const bz = zFace + outDirZ * (bDepth * 0.5);
          this.box(trimMat, winW + 0.3, 0.18, bDepth, wx, fy + spandrelH - 0.05, bz, 4);
          // Front top rail
          this.box(mullionMat, winW + 0.22, 0.07, 0.07, wx, fy + spandrelH + 0.92, zFace + outDirZ * (bDepth - 0.06), 2);
          // Side rails
          this.box(mullionMat, 0.07, 0.07, bDepth, wx - winW * 0.5, fy + spandrelH + 0.92, bz, 2);
          this.box(mullionMat, 0.07, 0.07, bDepth, wx + winW * 0.5, fy + spandrelH + 0.92, bz, 2);
          // Vertical wrought-iron balusters
          const posts = 4;
          for (let k = 0; k <= posts; k++) {
            const bx = wx - winW * 0.48 + (k / posts) * (winW * 0.96);
            this.box(mullionMat, 0.05, 0.9, 0.05, bx, fy + spandrelH + 0.46, zFace + outDirZ * (bDepth - 0.06), 2);
          }
        }

        if (opts.awningOnFirst && fl === 0) {
          // Sloped 3D canvas architectural awning protruding over storefront window
          this.box(
            'awning_canvas',
            winW + 0.15,
            0.14,
            1.45,
            wx,
            fy + floorH - 0.45,
            zFace + outDirZ * 0.65,
            4,
            outDirZ * 0.36
          );
        }
      }
    }
  }
}

export class HeroArchitecture {
  public root = new THREE.Group();
  public beaconLight: THREE.PointLight | null = null;
  public warmInteriorMat: THREE.MeshStandardMaterial;

  private buckets: MatBucket = new Map();
  private materials = new Map<string, THREE.Material>();
  private texLib: TextureLibrary;
  private roadNet: RoadNetwork;

  constructor(texLib: TextureLibrary, roadNet: RoadNetwork) {
    this.texLib = texLib;
    this.roadNet = roadNet;

    // Subtle warm architectural interior glow visible behind deep recessed windows at dusk (never neon!)
    this.warmInteriorMat = new THREE.MeshStandardMaterial({
      color: 0x262d36,
      roughness: 0.08,
      metalness: 0.72,
      envMapIntensity: 2.1,
      emissive: 0xd9b382,
      emissiveIntensity: 0.03,
    });

    this.initMaterials();
  }

  private initMaterials(): void {
    const t = this.texLib;
    // Real-world desaturated photographic stone, plaster, concrete, brick, and metal materials!
    this.materials.set('limestone', t.createPBRMaterial('concrete_wall', { color: 0xe2dcd0, roughness: 0.88, metalness: 0.03, normalScale: 0.85 }));
    this.materials.set('travertine', t.createPBRMaterial('sidewalk', { color: 0xdad2c3, roughness: 0.84, metalness: 0.04, normalScale: 0.75 }));
    this.materials.set('sandstone', t.createPBRMaterial('concrete_wall', { color: 0xcabaa4, roughness: 0.90, metalness: 0.02, normalScale: 0.95 }));
    this.materials.set('arch_concrete', t.createPBRMaterial('concrete_wall', { color: 0xc8c5be, roughness: 0.86, metalness: 0.04, normalScale: 1.0 }));
    this.materials.set('brick', t.createPBRMaterial('facade_brick', { color: 0xc29f90, roughness: 0.92, metalness: 0.02, normalScale: 1.15 }));
    this.materials.set('stucco_cream', t.createPBRMaterial('concrete_wall', { color: 0xe6dccb, roughness: 0.90, metalness: 0.02, normalScale: 0.55 }));
    this.materials.set('stucco_sage', t.createPBRMaterial('concrete_wall', { color: 0x9ea89e, roughness: 0.88, metalness: 0.02, normalScale: 0.55 }));
    this.materials.set('stucco_slate', t.createPBRMaterial('concrete_wall', { color: 0x8d97a0, roughness: 0.88, metalness: 0.03, normalScale: 0.55 }));
    this.materials.set('stucco_ochre', t.createPBRMaterial('concrete_wall', { color: 0xcfb292, roughness: 0.90, metalness: 0.02, normalScale: 0.55 }));
    this.materials.set('roof_gravel', t.createPBRMaterial('roof', { roughness: 0.94, metalness: 0.02, normalScale: 1.0 }));
    this.materials.set('facade_storefront', t.createPBRMaterial('facade_storefront', { roughness: 0.82, metalness: 0.18, envMapIntensity: 1.25 }));

    // Sculpted architectural trims, roofs, glass, metals
    this.materials.set('granite_dark', new THREE.MeshStandardMaterial({ color: 0x42464b, roughness: 0.62, metalness: 0.14 }));
    this.materials.set('stone_trim', new THREE.MeshStandardMaterial({ color: 0xd7d1c5, roughness: 0.80, metalness: 0.04 }));
    this.materials.set('bronze_mullion', new THREE.MeshStandardMaterial({ color: 0x2c2a28, roughness: 0.42, metalness: 0.68, envMapIntensity: 1.2 }));
    this.materials.set('alum_fin', new THREE.MeshStandardMaterial({ color: 0xb9bfc6, roughness: 0.34, metalness: 0.78, envMapIntensity: 1.45 }));
    this.materials.set('steel_truss', new THREE.MeshStandardMaterial({ color: 0x4c535b, roughness: 0.52, metalness: 0.62 }));
    this.materials.set('corrugated', new THREE.MeshStandardMaterial({ color: 0x798086, roughness: 0.66, metalness: 0.42 }));
    this.materials.set('copper_patina', new THREE.MeshStandardMaterial({ color: 0x5c7c72, roughness: 0.54, metalness: 0.38, envMapIntensity: 0.9 }));
    this.materials.set('terracotta_roof', new THREE.MeshStandardMaterial({ color: 0x8d523d, roughness: 0.86, metalness: 0.02 }));
    this.materials.set('slate_roof', new THREE.MeshStandardMaterial({ color: 0x3b4148, roughness: 0.82, metalness: 0.06 }));
    this.materials.set('warm_timber', new THREE.MeshStandardMaterial({ color: 0x7d5d40, roughness: 0.78, metalness: 0.02 }));
    this.materials.set('awning_canvas', new THREE.MeshStandardMaterial({ color: 0x26313a, roughness: 0.92, metalness: 0.0 }));
    this.materials.set('arch_glass', this.warmInteriorMat);
    this.materials.set('curtain_glass', new THREE.MeshStandardMaterial({
      color: 0x2e4557,
      roughness: 0.06,
      metalness: 0.82,
      envMapIntensity: 2.35,
    }));
    this.materials.set('white_plaster', new THREE.MeshStandardMaterial({ color: 0xe6e4de, roughness: 0.76, metalness: 0.02 }));
    this.materials.set('lighthouse_red', new THREE.MeshStandardMaterial({ color: 0x8f2e26, roughness: 0.62, metalness: 0.08 }));
    this.materials.set('crane_yellow', new THREE.MeshStandardMaterial({ color: 0xb68a38, roughness: 0.62, metalness: 0.32 }));
    this.materials.set('cont_rust', new THREE.MeshStandardMaterial({ color: 0x7c3e32, roughness: 0.76, metalness: 0.24 }));
    this.materials.set('cont_navy', new THREE.MeshStandardMaterial({ color: 0x314556, roughness: 0.76, metalness: 0.24 }));
    this.materials.set('cont_olive', new THREE.MeshStandardMaterial({ color: 0x485643, roughness: 0.78, metalness: 0.22 }));
    this.materials.set('pool_water', new THREE.MeshStandardMaterial({ color: 0x2c5664, roughness: 0.08, metalness: 0.35, envMapIntensity: 1.9 }));
  }

  public buildAll(): THREE.Group {
    // 1. Center of Civic Plaza Roundabout: Sculpted Multi-Tiered Granite Fountain
    this.buildRoundaboutFountain();

    // 2. Hero Landmark A: Grand Beaux-Arts Bay Palace & Copper Dome (North of Roundabout)
    this.buildBeauxArtsPalace(0, 0.8, -82, 0);

    // 3. Hero Landmark B: Curved Glass & Aluminum Louver Sail Tower (NE of Roundabout)
    this.buildCurvedSailTower(86, 0.8, -46, -0.35);

    // 4. Hero Landmark C: Modernist Cantilevered Coastal Art Museum (SE of Roundabout)
    this.buildModernistArtMuseum(78, 0.8, 78, -0.18);

    // 5. Hero Landmark D: Classic Grand Harbor Hotel with Octagonal Copper Turret (Facing Harbor)
    this.buildGrandHarborHotel(164, 0.8, -38, Math.PI * 0.46);

    // 6. Hero Landmark E: Stepped Art-Deco Fluted Limestone Exchange Tower (Harbor South-Central)
    this.buildArtDecoExchangeTower(146, 0.8, 108, Math.PI * 0.52);

    // 7. Hero Landmark F: Historic Red-Brick Harbor Customs House & Clock Cupola (Marina Cove)
    this.buildHistoricCustomsHouse(150, 0.8, -118, 0.36);

    // 8. Hero Landmark G: Cantilevered Timber & Glass Marina Yacht Club (Waterfront Pier)
    this.buildYachtClubPavilion(254, 0.8, 118, -Math.PI * 0.48);

    // 9. Bespoke Pacific Heights Hillside Villa Ensembles (7 individually designed homes!)
    this.buildPacificHeightsVillas();

    // 10. Drive-Through Steel-Truss Old Boatyard Hangar (On Drift Apron!)
    this.buildDriveThroughBoatyardHangar(242, WHARF_APRON.height, 344, 0.08);

    // 11. Maritime Port Gantry Crane & Container Stack (East Wharf)
    this.buildPortGantryCrane(306, WHARF_APRON.height, 316, -0.12);

    // 12. Wusper Point Coastal Lighthouse & Stone Keeper's Cottage (Breakwater End!)
    this.buildCoastalLighthouse(LIGHTHOUSE_PLAZA.x + 15, LIGHTHOUSE_PLAZA.height, LIGHTHOUSE_PLAZA.z - 2);

    this.flushBuckets();
    return this.root;
  }

  private buildRoundaboutFountain(): void {
    const a = new ArchAssembler(this.buckets, ROUNDABOUT_CENTER.x, ROUNDABOUT_CENTER.y, ROUNDABOUT_CENTER.z, 0);
    // Stepped circular granite island curb & paving
    a.cyl('stone_trim', 17.5, 17.7, 0.38, 48, 0, 0.19, 0);
    a.cyl('travertine', 16.4, 16.6, 0.28, 48, 0, 0.52, 0);
    // Outer stone fountain basin wall (ring approximated via stepped basin + reflective water pool)
    a.cyl('limestone', 9.2, 9.6, 1.1, 32, 0, 1.2, 0);
    a.cyl('pool_water', 8.5, 8.5, 0.15, 32, 0, 1.72, 0);
    // Sculpted central classical tier pedestal & water bowls
    a.cyl('stone_trim', 2.4, 3.2, 2.2, 16, 0, 2.6, 0);
    a.cyl('limestone', 4.6, 2.1, 0.65, 24, 0, 3.9, 0);
    a.cyl('pool_water', 4.2, 4.2, 0.12, 24, 0, 4.25, 0);
    a.cyl('stone_trim', 1.35, 1.85, 2.4, 16, 0, 5.4, 0);
    a.cyl('limestone', 2.8, 1.2, 0.52, 20, 0, 6.7, 0);
    a.cyl('bronze_mullion', 0.45, 0.85, 2.2, 12, 0, 8.0, 0);
    // 8 surrounding carved stone bollards & planter plinths around island perimeter
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      a.box('limestone', 2.4, 0.9, 1.6, Math.cos(ang) * 13.6, 1.05, Math.sin(ang) * 13.6, 4, 0, -ang);
    }
  }

  /**
   * HERO A: Grand Beaux-Arts Bay Palace & Ribbed Copper Dome Conservatory
   * Full 3D fluted colonnade, deeply recessed arched bays, copper mansard roof, octagonal drum & dome
   */
  private buildBeauxArtsPalace(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);
    const W = 68;
    const D = 34;

    // Granite grand staircase & raised podium plinth
    a.box('granite_dark', W + 4, 1.8, D + 8, 0, 0.9, 1.5, 8);
    a.box('stone_trim', 24, 0.45, 5.5, 0, 0.22, D * 0.5 + 5.8, 6);
    a.box('stone_trim', 22, 0.9, 4.2, 0, 0.65, D * 0.5 + 4.9, 6);
    a.box('stone_trim', 20, 1.35, 3.0, 0, 1.12, D * 0.5 + 4.1, 6);

    // Core inner masonry box (inset behind sculpted 3D facade piers)
    a.box('limestone', W - 1.2, 18.5, D - 1.2, 0, 1.8 + 9.25, 0, 8);

    // 3D Recessed Front (+Z) & Rear (-Z) Classical Windows (3 stories, 9 bays!)
    a.wallWithRecessedWindows('limestone', 'stone_trim', 'arch_glass', 'bronze_mullion', W, 5.6, 3, 9, 1.8, D * 0.5, 1, {
      recessDepth: 0.78,
      pierFrac: 0.38,
    });
    a.wallWithRecessedWindows('limestone', 'stone_trim', 'arch_glass', 'bronze_mullion', W, 5.6, 3, 9, 1.8, -D * 0.5, -1, {
      recessDepth: 0.72,
      pierFrac: 0.38,
    });

    // Grand Projecting 8-Column Classical Portico on South (+Z) facing Civic Roundabout!
    const portZ = D * 0.5 + 3.4;
    for (let i = 0; i < 8; i++) {
      const cx = -14 + i * 4.0;
      a.box('stone_trim', 1.35, 0.75, 1.35, cx, 2.18, portZ, 2);
      a.cyl('limestone', 0.48, 0.56, 14.8, 14, cx, 9.95, portZ);
      a.box('stone_trim', 1.45, 0.7, 1.45, cx, 17.65, portZ, 2);
    }
    // Portico Entablature & Triangular Classical Pediment!
    a.box('stone_trim', 32.5, 2.2, 6.2, 0, 19.1, D * 0.5 + 1.6, 6);
    a.box('limestone', 30.0, 1.4, 5.2, 0, 20.9, D * 0.5 + 1.4, 6);
    // Sloped triangular pediment cheeks
    a.box('stone_trim', 17.2, 0.9, 5.6, -7.8, 22.8, D * 0.5 + 1.6, 6, 0, 0, 0.24);
    a.box('stone_trim', 17.2, 0.9, 5.6, 7.8, 22.8, D * 0.5 + 1.6, 6, 0, 0, -0.24);

    // Grand Main Cornice & Sculpted Copper-Patina Mansard Roof Wings
    a.box('stone_trim', W + 2.2, 1.3, D + 2.2, 0, 19.4, 0, 8);
    // Sloped mansard skirts (left & right wings)
    for (const sx of [-21, 21]) {
      a.box('copper_patina', 24, 5.5, D - 2.5, sx, 22.6, 0, 8);
      a.box('stone_trim', 24.4, 0.55, D - 2.0, sx, 25.5, 0, 6);
      // 3D sculpted rooftop dormers along mansard edge
      for (const dx of [-7, 0, 7]) {
        a.box('stone_trim', 2.6, 3.0, 1.8, sx + dx, 22.0, D * 0.5 - 0.8, 3);
        a.box('arch_glass', 1.7, 2.1, 0.3, sx + dx, 21.9, D * 0.5 + 0.05, 2);
        a.cone('copper_patina', 1.9, 1.4, 4, sx + dx, 24.1, D * 0.5 - 0.8, Math.PI / 4);
      }
    }

    // Central Octagonal Stone Drum, Classical Dome & Cupola Lantern!
    a.cyl('limestone', 11.2, 11.8, 8.5, 16, 0, 24.2, 0);
    // Colonnette pillars ringing the dome drum
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      a.cyl('stone_trim', 0.32, 0.36, 7.6, 8, Math.cos(ang) * 11.9, 24.2, Math.sin(ang) * 11.9);
    }
    a.cyl('stone_trim', 12.6, 12.6, 0.9, 16, 0, 28.8, 0);
    // Sculpted weathered-copper hemisphere dome
    const dome = new THREE.SphereGeometry(11.0, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.52);
    a.addGeom('copper_patina', xform(dome, 0, 29.0, 0));
    // Cupola lantern & finial
    a.cyl('stone_trim', 2.6, 2.9, 4.5, 12, 0, 41.6, 0);
    a.cone('copper_patina', 3.0, 4.2, 12, 0, 45.8, 0);
    a.cyl('bronze_mullion', 0.14, 0.2, 5.5, 6, 0, 49.5, 0);

    this.roadNet.addBoxCollider(wx - W * 0.5 - 2, wx + W * 0.5 + 2, wz - D * 0.5 - 2, wz + D * 0.5 + 5.5, 0, 55);
  }

  /**
   * HERO B: Curved Architectural Sail Tower (Curved Glass + Overhanging Concrete Floor Slabs + 3D Aluminum Louver Fins!)
   */
  private buildCurvedSailTower(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);

    // Sculpted Granite & Glass Double-Height Atrium Podium
    a.cyl('granite_dark', 22.5, 23.0, 1.0, 24, 0, 0.5, 0);
    a.cyl('curtain_glass', 20.5, 20.5, 8.2, 24, 0, 5.1, 0);
    // Perimeter architectural steel podium columns
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2;
      a.cyl('alum_fin', 0.42, 0.48, 8.4, 8, Math.cos(ang) * 21.8, 5.2, Math.sin(ang) * 21.8);
    }
    a.cyl('arch_concrete', 23.2, 22.4, 1.3, 24, 0, 9.8, 0);

    // 16-Floor Elliptical Sculpted Glass Tower with Real Overhanging Floor Slabs & Vertical Sun-Shading Fins!
    const floors = 16;
    const flH = 4.4;
    const baseY = 10.4;
    const totalH = floors * flH;

    // Inner reflective elliptical glass core (stretched cylinder scaled along Z -> genuine curved sail silhouette!)
    const coreG = new THREE.CylinderGeometry(13.2, 16.0, totalH, 28);
    coreG.scale(1.38, 1.0, 0.72);
    a.addGeom('curtain_glass', xform(coreG, 0, baseY + totalH * 0.5, 0));

    // Overhanging 3D architectural white-concrete floor slabs + terraced sky-gardens every floor!
    for (let f = 0; f <= floors; f++) {
      const frac = f / floors;
      const r = THREE.MathUtils.lerp(16.9, 14.0, frac);
      const slab = new THREE.CylinderGeometry(r, r, 0.48, 28);
      slab.scale(1.38, 1.0, 0.72);
      // Slight architectural twist & terraced setback at floor 11
      const y = baseY + f * flH;
      a.addGeom('arch_concrete', xform(slab, 0, y, 0));
    }

    // 32 Real 3D Vertical Anodized Aluminum Louver Fins wrapping the curved glass facade!
    const finCount = 32;
    for (let i = 0; i < finCount; i++) {
      const ang = (i / finCount) * Math.PI * 2;
      const rMid = 15.2;
      const fx = Math.cos(ang) * rMid * 1.38;
      const fz = Math.sin(ang) * rMid * 0.72;
      const finH = totalH - (i % 4 === 0 ? 0 : 4.4);
      a.box('alum_fin', 0.22, finH, 0.95, fx, baseY + finH * 0.5, fz, 4, 0, -ang + Math.PI / 2);
    }

    // Angled Sculpted Architectural Mechanical Crown & Helipad/Skylight Rim
    const crown = new THREE.CylinderGeometry(11.5, 13.5, 9.5, 24);
    crown.scale(1.35, 1.0, 0.68);
    a.addGeom('alum_fin', xform(crown, 0, baseY + totalH + 4.5, 0));
    a.cyl('bronze_mullion', 0.22, 0.4, 18, 8, 2.5, baseY + totalH + 17, 0);

    this.roadNet.addCylCollider(wx, wz, 22.8, 0, 105);
  }

  /**
   * HERO C: Modernist Cantilevered Coastal Art Museum (Interlocking Travertine Volumes + Reflection Pool + Sawtooth Skylights)
   */
  private buildModernistArtMuseum(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);

    // Granite terraced plaza & shallow outdoor reflection pool
    a.box('granite_dark', 58, 0.6, 46, 0, 0.3, 0, 10);
    a.box('pool_water', 24, 0.14, 14, -14, 0.66, 13, 6);
    a.box('stone_trim', 25, 0.35, 0.5, -14, 0.72, 20.1, 4);
    a.box('stone_trim', 0.5, 0.35, 15, -26.2, 0.72, 13, 4);

    // Ground-floor recessed glass atrium lobby & travertine core wing
    a.box('travertine', 26, 11.5, 30, 13, 6.35, -3, 8);
    a.box('curtain_glass', 26, 7.2, 14, -11, 4.2, -7, 6);
    // Deep structural steel columns framing the open sculpture court
    for (const sx of [-22, -14, -6]) {
      a.cyl('bronze_mullion', 0.36, 0.36, 7.4, 10, sx, 4.3, 0.5);
      a.cyl('bronze_mullion', 0.36, 0.36, 7.4, 10, sx, 4.3, -13.5);
    }

    // Dramatic 18m Cantilevered Upper Gallery Wing hovering right over the reflection pool!
    a.box('travertine', 46, 8.2, 18, -3, 12.2, 6, 8);
    // Recessed horizontal ribbon window gallery slit carved along the cantilevered wing
    a.box('curtain_glass', 42, 3.2, 18.2, -3, 12.2, 6, 6);
    for (let x = -22; x <= 16; x += 3.8) {
      a.box('bronze_mullion', 0.14, 3.3, 18.5, x, 12.2, 6, 2);
    }
    // Overhanging shadow soffit cornice
    a.box('arch_concrete', 47.4, 0.85, 19.2, -3, 16.6, 6, 8);

    // Sculpted Sawtooth North-Light Museum Skylights across the roof!
    for (let i = 0; i < 6; i++) {
      const sx = -20 + i * 7.0;
      a.box('arch_concrete', 4.6, 2.4, 15.5, sx, 18.0, 6, 5, 0, 0, -0.45);
      a.box('curtain_glass', 2.4, 2.2, 15.0, sx + 2.4, 18.0, 6, 4, 0, 0, 0.2);
    }

    // Secondary Vertical Sculpture Gallery Tower on East Wing
    a.box('arch_concrete', 18, 22, 18, 16, 11.6, -9, 7);
    a.box('stone_trim', 19, 0.8, 19, 16, 22.9, -9, 6);

    this.roadNet.addBoxCollider(wx - 28, wx + 28, wz - 22, wz + 22, 0, 30);
  }

  /**
   * HERO D: Classic California Grand Harbor Hotel (L-Shaped, 3D Arched Arcade, Canvas Awnings, Balconies & Corner Copper Turret!)
   */
  private buildGrandHarborHotel(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);
    const W = 44;
    const D = 20;

    // Ground floor granite arcade podium
    a.box('granite_dark', W, 5.4, D, 0, 2.7, 0, 7);
    a.wallWithRecessedWindows('sandstone', 'stone_trim', 'arch_glass', 'bronze_mullion', W, 5.4, 1, 7, 0, D * 0.5, 1, {
      awningOnFirst: true,
      recessDepth: 0.9,
      pierFrac: 0.36,
    });

    // Upper 5 guest-room floors with REAL 3D balconies & railings on front (+Z) & back (-Z)!
    const flH = 3.9;
    const upperFloors = 5;
    a.box('stucco_cream', W - 1.0, flH * upperFloors, D - 1.0, 0, 5.4 + (flH * upperFloors) * 0.5, 0, 7);
    a.wallWithRecessedWindows('stucco_cream', 'stone_trim', 'arch_glass', 'bronze_mullion', W, flH, upperFloors, 7, 5.4, D * 0.5, 1, {
      balcony: true,
      recessDepth: 0.55,
      pierFrac: 0.34,
    });
    a.wallWithRecessedWindows('stucco_cream', 'stone_trim', 'arch_glass', 'bronze_mullion', W, flH, upperFloors, 7, 5.4, -D * 0.5, -1, {
      balcony: false,
      recessDepth: 0.5,
      pierFrac: 0.36,
    });

    const topY = 5.4 + flH * upperFloors;
    // Deep classical bracketed eaves & pitched terracotta clay tile hip roof!
    a.box('stone_trim', W + 1.8, 0.95, D + 1.8, 0, topY + 0.45, 0, 6);
    a.box('terracotta_roof', W + 0.8, 0.65, 12.2, 0, topY + 2.8, 5.0, 6, 0.42);
    a.box('terracotta_roof', W + 0.8, 0.65, 12.2, 0, topY + 2.8, -5.0, 6, -0.42);
    a.box('stucco_cream', W - 0.6, 4.4, D - 2.0, 0, topY + 2.8, 0, 6);
    a.box('terracotta_roof', W + 1.0, 0.6, 2.2, 0, topY + 5.1, 0, 6);

    // Iconic Corner Octagonal Turret with Conical Patinated Copper Roof!
    const tx = -W * 0.5 + 1.2;
    const tz = D * 0.5 - 1.2;
    a.cyl('sandstone', 5.2, 5.5, topY + 3.5, 8, tx, (topY + 3.5) * 0.5, tz);
    a.cyl('stone_trim', 5.9, 5.7, 0.85, 8, tx, topY + 3.8, tz);
    a.cone('copper_patina', 5.8, 9.2, 8, tx, topY + 8.8, tz);
    a.cyl('bronze_mullion', 0.12, 0.18, 3.6, 6, tx, topY + 14.2, tz);

    // L-Wing extending back
    a.box('stucco_cream', 16, topY, 22, W * 0.5 - 8, topY * 0.5, -D * 0.5 - 10, 7);
    a.box('stone_trim', 17.2, 0.85, 23.2, W * 0.5 - 8, topY + 0.4, -D * 0.5 - 10, 6);
    a.box('roof_gravel', 15.4, 0.4, 21.4, W * 0.5 - 8, topY + 0.9, -D * 0.5 - 10, 8);

    this.roadNet.addBoxCollider(wx - 24, wx + 24, wz - 24, wz + 24, 0, 42);
  }

  /**
   * HERO E: Art-Deco Fluted Limestone Exchange Tower (Deep 3D Vertical Piers + 3-Stage Stepped Setbacks!)
   */
  private buildArtDecoExchangeTower(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);

    // Tier 1: Wide Granite & Bronze Lobby Podium (36m x 30m x 9m)
    a.box('granite_dark', 36, 9.0, 30, 0, 4.5, 0, 8);
    a.wallWithRecessedWindows('granite_dark', 'stone_trim', 'arch_glass', 'bronze_mullion', 36, 8.6, 1, 5, 0.2, 15.0, 1, {
      recessDepth: 1.0,
      pierFrac: 0.35,
    });
    a.box('stone_trim', 37.4, 1.1, 31.4, 0, 9.4, 0, 8);

    // Helper for deeply fluted Art-Deco stepped shaft with protruding 3D vertical limestone fins!
    const buildFlutedTier = (w: number, d: number, y0: number, h: number, baysX: number, baysZ: number) => {
      // Recessed dark bronze-and-glass inner structural curtain
      a.box('arch_glass', w - 1.4, h, d - 1.4, 0, y0 + h * 0.5, 0, 6);
      // Horizontal dark bronze spandrel bands every 4.2m floor
      for (let fy = y0 + 4.2; fy < y0 + h - 1; fy += 4.2) {
        a.box('bronze_mullion', w - 0.6, 0.72, d - 0.6, 0, fy, 0, 4);
      }
      // Deeply projecting 3D vertical limestone piers along all 4 sides!
      for (let i = 0; i <= baysX; i++) {
        const px = -w * 0.5 + (i / baysX) * w;
        const pw = i === 0 || i === baysX ? 1.8 : 1.05;
        a.box('limestone', pw, h + 0.6, 1.25, px, y0 + h * 0.5, d * 0.5 - 0.3, 6);
        a.box('limestone', pw, h + 0.6, 1.25, px, y0 + h * 0.5, -d * 0.5 + 0.3, 6);
      }
      for (let i = 1; i < baysZ; i++) {
        const pz = -d * 0.5 + (i / baysZ) * d;
        a.box('limestone', 1.25, h + 0.6, 1.05, w * 0.5 - 0.3, y0 + h * 0.5, pz, 6);
        a.box('limestone', 1.25, h + 0.6, 1.05, -w * 0.5 + 0.3, y0 + h * 0.5, pz, 6);
      }
      // Stepped crown parapet
      a.box('stone_trim', w + 0.9, 1.1, d + 0.9, 0, y0 + h + 0.5, 0, 8);
      a.box('roof_gravel', w - 0.5, 0.3, d - 0.5, 0, y0 + h + 1.1, 0, 8);
    };

    buildFlutedTier(33, 27, 9.8, 36, 7, 5);
    buildFlutedTier(25, 21, 46.8, 28, 5, 4);
    buildFlutedTier(16, 14, 75.8, 19, 3, 3);

    // Sculpted Art-Deco Finial Lantern & Mast
    a.box('limestone', 9.5, 7.5, 8.5, 0, 99.5, 0, 6);
    a.cone('copper_patina', 6.4, 9.0, 4, 0, 107.8, 0, Math.PI / 4);
    a.cyl('alum_fin', 0.18, 0.32, 14, 8, 0, 117.5, 0);

    this.roadNet.addBoxCollider(wx - 19, wx + 19, wz - 17, wz + 17, 0, 120);
  }

  /**
   * HERO F: Historic Red-Brick Harbor Customs House (Brick Quoins, Arched Windows, Pitched Slate Roof, Dormers & Clock Cupola)
   */
  private buildHistoricCustomsHouse(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);
    const W = 38;
    const D = 20;

    a.box('granite_dark', W + 1.4, 1.4, D + 1.4, 0, 0.7, 0, 6);
    a.box('brick', W - 1.0, 12.6, D - 1.0, 0, 1.4 + 6.3, 0, 6);
    a.wallWithRecessedWindows('brick', 'stone_trim', 'arch_glass', 'bronze_mullion', W, 4.2, 3, 6, 1.4, D * 0.5, 1, {
      recessDepth: 0.65,
      pierFrac: 0.38,
    });
    a.wallWithRecessedWindows('brick', 'stone_trim', 'arch_glass', 'bronze_mullion', W, 4.2, 3, 6, 1.4, -D * 0.5, -1, {
      recessDepth: 0.65,
      pierFrac: 0.38,
    });

    // Carved Limestone Corner Quoins
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        for (let qy = 2.0; qy < 13.5; qy += 1.4) {
          a.box('stone_trim', 1.35, 0.65, 1.35, sx * (W * 0.5 - 0.3), qy, sz * (D * 0.5 - 0.3), 2);
        }
      }
    }

    // Pitched Slate Gable Roof + 4 Dormers + Central Clock Cupola
    a.box('stone_trim', W + 1.6, 0.75, D + 1.6, 0, 14.3, 0, 6);
    a.box('slate_roof', W + 1.2, 0.55, 12.8, 0, 17.2, 5.2, 6, 0.48);
    a.box('slate_roof', W + 1.2, 0.55, 12.8, 0, 17.2, -5.2, 6, -0.48);
    a.box('brick', W - 0.6, 4.6, D - 4.0, 0, 16.9, 0, 6);
    a.box('stone_trim', W + 1.4, 0.55, 1.4, 0, 20.1, 0, 6);

    // Central Historic Harbor Clock Belfry Cupola
    a.box('white_plaster', 5.6, 5.2, 5.6, 0, 22.8, 0, 4);
    a.cyl('copper_patina', 3.4, 3.6, 0.5, 8, 0, 25.6, 0);
    a.cone('copper_patina', 3.3, 5.2, 8, 0, 28.4, 0);

    this.roadNet.addBoxCollider(wx - 21, wx + 21, wz - 15, wz + 15, 0, 32);
  }

  /**
   * HERO G: Timber & Glass Marina Yacht Club Pavilion (Cantilevered Sweeping Roof + Sun Terrace overlooking Yachts!)
   */
  private buildYachtClubPavilion(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);
    // Raised hardwood waterfront terrace deck
    a.box('warm_timber', 42, 0.9, 22, 0, 0.45, 0, 6);
    // Recessed floor-to-ceiling panoramic harbor glass lounge
    a.box('curtain_glass', 30, 5.2, 13, -1, 3.5, -1, 6);
    for (let x = -15; x <= 13; x += 3.5) {
      a.box('bronze_mullion', 0.14, 5.4, 13.3, x, 3.5, -1, 2);
    }
    // Exposed timber glulam structural columns
    for (const sx of [-18, -9, 0, 9, 18]) {
      a.box('warm_timber', 0.42, 5.8, 0.42, sx, 3.8, 8.6, 2);
    }
    // Sculpted gently angled cantilevered timber-and-zinc coastal wing roof!
    a.box('warm_timber', 46, 0.55, 25, 0, 7.1, 0.5, 8, -0.09);
    a.box('alum_fin', 46.4, 0.25, 25.4, 0, 7.42, 0.5, 8, -0.09);

    // Outdoor glass deck railing facing the moored yachts
    a.box('bronze_mullion', 42, 0.08, 0.08, 0, 2.0, 10.6, 4);
    for (let x = -20; x <= 20; x += 4) {
      a.box('bronze_mullion', 0.08, 1.1, 0.08, x, 1.45, 10.6, 2);
    }

    this.roadNet.addBoxCollider(wx - 13, wx + 13, wz - 22, wz + 22, 0, 12);
  }

  /**
   * 7 Individually Crafted Pacific Heights Hillside Villas & Bay-Windowed Coastal Homes!
   * Each sits at its exact sculpted hillside terrain elevation, with stone garden retaining wall,
   * protruding 3D bay windows, pitched clay-tile / slate roofs, balconies, and brick chimneys!
   */
  private buildPacificHeightsVillas(): void {
    const villas: {
      x: number;
      z: number;
      yaw: number;
      w: number;
      d: number;
      floors: number;
      wallMat: string;
      roofMat: string;
    }[] = [
      { x: -92,  z: -62, yaw: 0.24,  w: 18, d: 14, floors: 3, wallMat: 'stucco_cream', roofMat: 'terracotta_roof' },
      { x: -124, z: -68, yaw: 0.16,  w: 15, d: 13, floors: 2, wallMat: 'stucco_sage',  roofMat: 'slate_roof' },
      { x: -162, z: -48, yaw: -0.22, w: 20, d: 14, floors: 3, wallMat: 'stucco_ochre', roofMat: 'terracotta_roof' },
      { x: -115, z: 58,  yaw: 0.12,  w: 19, d: 15, floors: 3, wallMat: 'stucco_slate', roofMat: 'slate_roof' },
      { x: -182, z: 86,  yaw: -0.42, w: 17, d: 14, floors: 2, wallMat: 'stucco_cream', roofMat: 'terracotta_roof' },
      { x: -242, z: 235, yaw: 0.18,  w: 22, d: 15, floors: 3, wallMat: 'stucco_ochre', roofMat: 'terracotta_roof' },
      { x: -315, z: 236, yaw: 0.45,  w: 18, d: 14, floors: 2, wallMat: 'stucco_sage',  roofMat: 'slate_roof' },
      { x: -84,  z: 208, yaw: -0.15, w: 21, d: 14, floors: 3, wallMat: 'brick',        roofMat: 'slate_roof' },
    ];

    for (const v of villas) {
      const groundY = this.roadNet.getTerrainHeight(v.x, v.z);
      const a = new ArchAssembler(this.buckets, v.x, groundY, v.z, v.yaw);
      const flH = 3.5;
      const bodyH = v.floors * flH;

      // Deep stone hillside foundation retaining plinth (extends 5m underground so hillside slope NEVER leaves floating corners!)
      a.box('sandstone', v.w + 1.6, 6.2, v.d + 1.6, 0, -2.5, 0, 6);
      a.box('stone_trim', v.w + 2.0, 0.45, v.d + 2.0, 0, 0.72, 0, 6);

      // Core residence walls + 3D recessed window bays
      a.box(v.wallMat, v.w - 0.8, bodyH, v.d - 0.8, 0, 0.9 + bodyH * 0.5, 0, 6);
      a.wallWithRecessedWindows(v.wallMat, 'white_plaster', 'arch_glass', 'bronze_mullion', v.w, flH, v.floors, 3, 0.9, v.d * 0.5, 1, {
        balcony: v.floors >= 3,
        recessDepth: 0.46,
        pierFrac: 0.36,
      });
      a.wallWithRecessedWindows(v.wallMat, 'white_plaster', 'arch_glass', 'bronze_mullion', v.w, flH, v.floors, 3, 0.9, -v.d * 0.5, -1, {
        recessDepth: 0.46,
        pierFrac: 0.36,
      });

      // Signature 3D San Francisco Protruding Bay Window Turret on Front Facade!
      const bayW = 5.4;
      const bayD = 1.8;
      a.box(v.wallMat, bayW, bodyH - 0.4, bayD, -v.w * 0.24, 0.9 + bodyH * 0.5, v.d * 0.5 + bayD * 0.45, 5);
      for (let f = 0; f < v.floors; f++) {
        const wy = 0.9 + f * flH + flH * 0.58;
        a.box('arch_glass', bayW - 1.0, flH * 0.56, 0.18, -v.w * 0.24, wy, v.d * 0.5 + bayD - 0.05, 3);
        a.box('white_plaster', bayW + 0.35, 0.22, bayD + 0.35, -v.w * 0.24, 0.9 + (f + 1) * flH, v.d * 0.5 + bayD * 0.45, 4);
      }

      // Overhanging eaves & real pitched coastal clay-tile / slate roof + brick chimney!
      const topY = 0.9 + bodyH;
      a.box('white_plaster', v.w + 1.5, 0.45, v.d + 1.5, 0, topY + 0.22, 0, 5);
      const halfSpan = v.d * 0.5 + 1.2;
      const slopeLen = Math.hypot(halfSpan, 3.6);
      const slopeAng = Math.atan2(3.6, halfSpan);
      a.box(v.roofMat, v.w + 1.8, 0.42, slopeLen, 0, topY + 2.1, halfSpan * 0.48, 5, slopeAng);
      a.box(v.roofMat, v.w + 1.8, 0.42, slopeLen, 0, topY + 2.1, -halfSpan * 0.48, 5, -slopeAng);
      // Gable end fill walls
      a.box(v.wallMat, v.w - 0.4, 3.2, v.d * 0.45, 0, topY + 1.7, 0, 5);
      // Brick chimney rising cleanly through roof
      a.box('brick', 1.4, 5.2, 1.4, v.w * 0.28, topY + 3.2, -1.6, 3);
      a.box('stone_trim', 1.7, 0.28, 1.7, v.w * 0.28, topY + 5.85, -1.6, 2);

      const rad = Math.max(v.w, v.d) * 0.55;
      this.roadNet.addBoxCollider(v.x - rad, v.x + rad, v.z - rad, v.z + rad, groundY - 4, groundY + topY + 8);
    }
  }

  /**
   * HERO 10: Drive-Through Steel-Truss Old Boatyard Hangar!
   * You can literally drive straight through the 18m-wide open sliding doors under exposed 3D arched steel roof trusses!
   */
  private buildDriveThroughBoatyardHangar(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);
    const L = 48; // Along local X (drive-through axis!)
    const W = 28; // Along local Z (side wall to side wall!)
    const wallH = 10.5;

    // Two heavy side walls (Z = +W/2 and Z = -W/2) with industrial clerestory glass windows
    for (const side of [-1, 1]) {
      const sz = side * (W * 0.5);
      a.box('arch_concrete', L, 3.6, 0.9, 0, 1.8, sz, 7);
      a.box('corrugated', L, 4.4, 0.7, 0, 5.8, sz, 7);
      // High clerestory ribbon windows along top of side walls
      a.box('arch_glass', L - 2, 2.3, 0.25, 0, 9.15, sz, 5);
      // Heavy steel H-columns every 8m
      for (let x = -L * 0.5; x <= L * 0.5; x += 8) {
        a.box('steel_truss', 0.65, wallH + 0.8, 1.25, x, (wallH + 0.8) * 0.5, sz, 4);
      }
      // Side wall colliders ONLY (leaving the middle 24m wide open to drive straight through!)
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cwx = wx + sz * sinY;
      const cwz = wz + sz * cosY;
      this.roadNet.addBoxCollider(cwx - 24, cwx + 24, cwz - 1.4, cwz + 1.4, wy, wy + 16);
    }

    // Open Sliding Hangar Door Jambs on Both Ends (18m clear opening!)
    for (const end of [-1, 1]) {
      const ex = end * (L * 0.5);
      a.box('corrugated', 0.7, wallH, 5.0, ex, wallH * 0.5, -(W * 0.5 - 2.5), 6);
      a.box('corrugated', 0.7, wallH, 5.0, ex, wallH * 0.5, +(W * 0.5 - 2.5), 6);
      // Massive overhead steel door header beam
      a.box('steel_truss', 1.1, 2.2, W + 0.8, ex, wallH + 0.2, 0, 8);
    }

    // Exposed 3D Pitched Steel Roof Trusses + Corrugated Roof Deck!
    const halfW = W * 0.5 + 1.2;
    const roofAng = 0.28;
    const roofSlope = halfW / Math.cos(roofAng);
    a.box('corrugated', L + 2.0, 0.35, roofSlope, 0, wallH + 2.4, halfW * 0.48, 8, roofAng);
    a.box('corrugated', L + 2.0, 0.35, roofSlope, 0, wallH + 2.4, -halfW * 0.48, 8, -roofAng);
    // Ridge skylight monitor
    a.box('curtain_glass', L - 4, 1.4, 3.6, 0, wallH + 4.4, 0, 6);
    a.box('steel_truss', L - 3.6, 0.3, 4.2, 0, wallH + 5.2, 0, 6);

    // Interior 3D steel trusses every 8m
    for (let x = -L * 0.5; x <= L * 0.5; x += 8) {
      a.box('steel_truss', 0.35, 0.45, W, x, wallH + 0.2, 0, 6);
      a.box('steel_truss', 0.3, 0.35, roofSlope - 1.5, x, wallH + 2.1, halfW * 0.46, 6, roofAng);
      a.box('steel_truss', 0.3, 0.35, roofSlope - 1.5, x, wallH + 2.1, -halfW * 0.46, 6, -roofAng);
      a.box('steel_truss', 0.28, 3.6, 0.28, x, wallH + 2.0, 0, 2);
    }
  }

  /**
   * HERO 11: Articulated Port Gantry Crane & Weathered Maritime Container Yard
   */
  private buildPortGantryCrane(wx: number, wy: number, wz: number, yaw: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, yaw);
    // 4 A-frame gantry legs
    for (const lx of [-6.5, 6.5]) {
      for (const lz of [-7.5, 7.5]) {
        a.box('crane_yellow', 1.1, 24, 1.1, lx, 12, lz, 6);
      }
      a.box('crane_yellow', 0.9, 1.2, 16, lx, 22, 0, 6);
      a.box('crane_yellow', 0.8, 0.9, 16, lx, 9.5, 0, 6);
    }
    // High horizontal boom arm reaching out over harbor water
    a.box('crane_yellow', 38, 1.8, 2.2, 8, 24.5, 0, 8);
    a.box('steel_truss', 24, 0.45, 0.45, 4, 29.5, 0, 6, 0, 0, -0.32);
    a.box('crane_yellow', 4.5, 3.2, 3.2, 6, 22.0, 0, 4);

    // Stacked weathered shipping containers nearby
    a.box('cont_rust', 12.2, 2.7, 2.6, -12, 1.35, -12, 6);
    a.box('cont_navy', 12.2, 2.7, 2.6, -12, 1.35, -15.2, 6);
    a.box('cont_olive', 12.2, 2.7, 2.6, -12, 4.08, -13.6, 6);

    this.roadNet.addBoxCollider(wx - 19, wx - 5, wz - 17, wz - 10, wy, wy + 8);
    this.roadNet.addCylCollider(wx - 6.5, wz - 7.5, 1.4, wy, wy + 24);
    this.roadNet.addCylCollider(wx + 6.5, wz - 7.5, 1.4, wy, wy + 24);
    this.roadNet.addCylCollider(wx - 6.5, wz + 7.5, 1.4, wy, wy + 24);
    this.roadNet.addCylCollider(wx + 6.5, wz + 7.5, 1.4, wy, wy + 24);
  }

  /**
   * HERO 12: Wusper Point Coastal Lighthouse & Stone Keeper's Cottage
   */
  private buildCoastalLighthouse(wx: number, wy: number, wz: number): void {
    const a = new ArchAssembler(this.buckets, wx, wy, wz, 0);
    // Octagonal stone base plinth
    a.cyl('granite_dark', 6.4, 7.2, 2.2, 8, 0, 1.1, 0);
    // Tapered cylindrical white lighthouse tower with red maritime daymark band
    a.cyl('white_plaster', 3.4, 4.9, 14.0, 20, 0, 9.2, 0);
    a.cyl('lighthouse_red', 3.05, 3.4, 4.5, 20, 0, 18.4, 0);
    a.cyl('white_plaster', 2.75, 3.05, 5.5, 20, 0, 23.4, 0);
    // Cantilevered iron observation gallery deck & railing
    a.cyl('granite_dark', 4.3, 3.4, 0.75, 20, 0, 26.4, 0);
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      a.cyl('bronze_mullion', 0.06, 0.06, 1.15, 6, Math.cos(ang) * 4.1, 27.3, Math.sin(ang) * 4.1);
    }
    // Glass Fresnel Lantern Room & Red Cupola Cap
    a.cyl('curtain_glass', 2.35, 2.35, 3.6, 16, 0, 28.6, 0);
    a.cone('lighthouse_red', 2.8, 3.2, 16, 0, 32.0, 0);
    a.cyl('bronze_mullion', 0.08, 0.14, 2.6, 6, 0, 34.4, 0);

    // Adjacent Stone Lighthouse Keeper's Cottage
    a.box('limestone', 11.5, 5.2, 8.2, -10.5, 2.6, 7.5, 5);
    a.box('terracotta_roof', 12.6, 0.4, 5.4, -10.5, 6.2, 9.7, 5, 0.45);
    a.box('terracotta_roof', 12.6, 0.4, 5.4, -10.5, 6.2, 5.3, 5, -0.45);
    a.box('brick', 1.1, 3.8, 1.1, -13.5, 7.2, 7.5, 2);

    // Warm Lighthouse Beacon PointLight (illuminates softly at dusk!)
    this.beaconLight = new THREE.PointLight(0xffe0a8, 0, 140, 1.2);
    this.beaconLight.position.set(wx, wy + 28.6, wz);
    this.root.add(this.beaconLight);

    this.roadNet.addCylCollider(wx, wz, 7.2, wy - 2, wy + 36);
    this.roadNet.addBoxCollider(wx - 17, wx - 4, wz + 2.5, wz + 12.5, wy - 2, wy + 12);
  }

  private flushBuckets(): void {
    for (const [matKey, list] of this.buckets.entries()) {
      if (!list.length) continue;
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      const mat = this.materials.get(matKey)!;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = matKey !== 'pool_water';
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }
    this.buckets.clear();
  }

  public setDuskState(isDusk: boolean): void {
    // Warm architectural interior window glow & coastal lighthouse beacon at dusk (zero neon!)
    this.warmInteriorMat.emissiveIntensity = isDusk ? 0.34 : 0.02;
    if (this.beaconLight) {
      this.beaconLight.intensity = isDusk ? 180 : 0;
    }
  }
}
