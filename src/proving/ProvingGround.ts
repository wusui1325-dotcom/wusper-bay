import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { APP_VERSION } from '../version';

export type LightingId = 'day' | 'golden';

export interface LightingSpec {
  id: LightingId;
  label: string;
  sunDir: THREE.Vector3;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogNear: number;
  fogFar: number;
  exposure: number;
  envIntensity: number;
}

export const LIGHTING_PRESETS: LightingSpec[] = [
  {
    id: 'day',
    label: '晴晝',
    sunDir: new THREE.Vector3(0.42, 0.78, 0.46).normalize(),
    sunColor: 0xfff8ed,
    sunIntensity: 3.1,
    hemiSky: 0xbad2ea,
    hemiGround: 0x5c5b58,
    hemiIntensity: 1.05,
    fogColor: 0xd0d9e2,
    fogNear: 260,
    fogFar: 980,
    exposure: 1.02,
    envIntensity: 1.15,
  },
  {
    id: 'golden',
    label: '午後',
    sunDir: new THREE.Vector3(0.76, 0.30, 0.58).normalize(),
    sunColor: 0xffd7a6,
    sunIntensity: 2.85,
    hemiSky: 0xb2b8c4,
    hemiGround: 0x594f45,
    hemiIntensity: 0.88,
    fogColor: 0xd5cbc0,
    fogNear: 240,
    fogFar: 920,
    exposure: 1.0,
    envIntensity: 1.05,
  },
];

export class ProvingGround {
  public readonly group = new THREE.Group();
  public skyTextures: Record<LightingId, THREE.Texture> = {} as Record<LightingId, THREE.Texture>;
  public envMaps: Record<LightingId, THREE.Texture> = {} as Record<LightingId, THREE.Texture>;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly loader = new THREE.TextureLoader();

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
  }

  private loadTex(url: string, isColor: boolean, repeatX = 1, repeatY = 1): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => {
      this.loader.load(
        `${url}?v=${APP_VERSION}`,
        (tex) => {
          tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.repeat.set(repeatX, repeatY);
          tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        reject
      );
    });
  }

  private loadSky(url: string): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => {
      this.loader.load(
        `${url}?v=${APP_VERSION}`,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.mapping = THREE.EquirectangularReflectionMapping;
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        reject
      );
    });
  }

  public async build(
    physicsWorld: PhysicsWorld,
    onProgress?: (pct: number, label: string) => void
  ): Promise<void> {
    onProgress?.(0.1, '載入測試場地 PBR 表面與自然天光...');

    const [
      asphaltAlbedo,
      asphaltNormal,
      asphaltRough,
      concreteAlbedo,
      concreteNormal,
      concreteRough,
      barrierAlbedo,
      barrierNormal,
      barrierRough,
      curbAlbedo,
      curbNormal,
      rampAlbedo,
      rampNormal,
      rampRough,
      skyDay,
      skyGolden,
    ] = await Promise.all([
      this.loadTex('./textures/asphalt_albedo.webp', true, 160, 160),
      this.loadTex('./textures/asphalt_normal.webp', false, 160, 160),
      this.loadTex('./textures/asphalt_roughness.webp', false, 160, 160),
      this.loadTex('./textures/concrete_albedo.webp', true, 24, 28),
      this.loadTex('./textures/concrete_normal.webp', false, 24, 28),
      this.loadTex('./textures/concrete_roughness.webp', false, 24, 28),
      this.loadTex('./textures/barrier_albedo.webp', true, 6, 1),
      this.loadTex('./textures/barrier_normal.webp', false, 6, 1),
      this.loadTex('./textures/barrier_roughness.webp', false, 6, 1),
      this.loadTex('./textures/curb_albedo.webp', true, 1, 14),
      this.loadTex('./textures/curb_normal.webp', false, 1, 14),
      this.loadTex('./textures/ramp_metal_albedo.webp', true, 3, 6),
      this.loadTex('./textures/ramp_metal_normal.webp', false, 3, 6),
      this.loadTex('./textures/ramp_metal_roughness.webp', false, 3, 6),
      this.loadSky('./textures/sky_day.webp'),
      this.loadSky('./textures/sky_golden.webp'),
    ]);

    onProgress?.(0.45, '建構環境反射光照貼圖...');
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    this.skyTextures.day = skyDay;
    this.skyTextures.golden = skyGolden;
    this.envMaps.day = pmrem.fromEquirectangular(skyDay).texture;
    this.envMaps.golden = pmrem.fromEquirectangular(skyGolden).texture;
    pmrem.dispose();

    onProgress?.(0.55, '佈設平坦駕駛測試場、漂移圓環與物理碰撞區...');

    // =========================================================================
    // 1) CLEAN VAST FLAT PROVING GROUND ASPHALT (840m x 840m)
    // =========================================================================
    const groundMat = new THREE.MeshStandardMaterial({
      map: asphaltAlbedo,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: asphaltRough,
      roughness: 0.92,
      metalness: 0.04,
      color: 0xd5d8dc,
    });
    const groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(840, 840), groundMat);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.receiveShadow = true;
    this.group.add(groundMesh);

    // =========================================================================
    // 2) POLISHED CONCRETE LOW-GRIP DRIFT SKIDPAD (Right side: x=+95, z=+65)
    // =========================================================================
    const concreteMat = new THREE.MeshStandardMaterial({
      map: concreteAlbedo,
      normalMap: concreteNormal,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: concreteRough,
      roughness: 0.68,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const concreteW = 96;
    const concreteL = 128;
    const concreteX = 95;
    const concreteZ = 65;
    const concreteSlab = new THREE.Mesh(new THREE.PlaneGeometry(concreteW, concreteL), concreteMat);
    concreteSlab.rotation.x = -Math.PI / 2;
    concreteSlab.position.set(concreteX, 0.008, concreteZ);
    concreteSlab.receiveShadow = true;
    this.group.add(concreteSlab);

    // Register lower friction (mu = 0.72) on the polished concrete skidpad
    physicsWorld.addSurfaceZone({
      minX: concreteX - concreteW / 2,
      maxX: concreteX + concreteW / 2,
      minZ: concreteZ - concreteL / 2,
      maxZ: concreteZ + concreteL / 2,
      type: 'concrete',
      mu: 0.72,
    });

    // =========================================================================
    // 3) CLEAN PAINTED PROVING GROUND MARKINGS (Runway + Concentric Drift Pad)
    // =========================================================================
    this.buildPaintedMarkings(concreteX, concreteZ, concreteW, concreteL);

    // =========================================================================
    // 4) PERIMETER FIA CONCRETE SAFETY BARRIERS (at +/- 380m)
    // =========================================================================
    const barrierMat = new THREE.MeshStandardMaterial({
      map: barrierAlbedo,
      normalMap: barrierNormal,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughnessMap: barrierRough,
      roughness: 0.9,
      metalness: 0.04,
    });
    const curbMat = new THREE.MeshStandardMaterial({
      map: curbAlbedo,
      normalMap: curbNormal,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughness: 0.82,
      metalness: 0.04,
    });

    const bound = 375;
    const wallH = 1.35;
    const wallT = 1.2;
    const addPerimeterWall = (w: number, d: number, x: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), barrierMat);
      m.position.set(x, wallH / 2, z);
      m.receiveShadow = true;
      this.group.add(m);
      physicsWorld.addStaticBox(w / 2, wallH / 2, d / 2, x, wallH / 2, z, undefined, false);
    };
    addPerimeterWall(bound * 2, wallT, 0, bound);
    addPerimeterWall(bound * 2, wallT, 0, -bound);
    addPerimeterWall(wallT, bound * 2, bound, 0);
    addPerimeterWall(wallT, bound * 2, -bound, 0);

    // =========================================================================
    // 5) PHYSICS & COLLISION TEST ZONE (Cleanly organized off to sides)
    // =========================================================================

    // A) Angled Concrete Crash / Wall-Scrape Barrier (x = +22, z = +70)
    const testWallLen = 24;
    const testWallQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.26, 0));
    const testWallGeo = new THREE.BoxGeometry(0.9, 1.2, testWallLen);
    const testWallMesh = new THREE.Mesh(testWallGeo, barrierMat);
    testWallMesh.position.set(24, 0.6, 80);
    testWallMesh.quaternion.copy(testWallQuat);
    testWallMesh.castShadow = true;
    testWallMesh.receiveShadow = true;
    this.group.add(testWallMesh);

    // Red-white FIA safety cap stripe along top of test wall
    const wallCap = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.14, testWallLen), curbMat);
    wallCap.position.set(0, 0.64, 0);
    testWallMesh.add(wallCap);
    physicsWorld.addStaticBox(0.45, 0.65, testWallLen / 2, 24, 0.65, 80, testWallQuat, false);

    // B) Smooth Industrial Steel Launch Ramp (x = +42, z = +20)
    const rampMat = new THREE.MeshStandardMaterial({
      map: rampAlbedo,
      normalMap: rampNormal,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: rampRough,
      roughness: 0.48,
      metalness: 0.58,
    });
    const rampW = 7.2;
    const rampLen = 12.0;
    const rampAngle = 0.185; // ~10.6 deg smooth track ramp
    const rampThick = 0.45;
    const rampX = 42;
    const rampZ = 22;
    const rampCenterY = Math.sin(rampAngle) * (rampLen * 0.5) - Math.cos(rampAngle) * (rampThick * 0.5);
    const rampQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-rampAngle, 0, 0));

    const rampMesh = new THREE.Mesh(new THREE.BoxGeometry(rampW, rampThick, rampLen), rampMat);
    rampMesh.position.set(rampX, rampCenterY, rampZ);
    rampMesh.quaternion.copy(rampQuat);
    rampMesh.castShadow = true;
    rampMesh.receiveShadow = true;
    this.group.add(rampMesh);

    // Clean structural side skirts under ramp
    const rampPeakH = Math.sin(rampAngle) * rampLen;
    const rampBackSupport = new THREE.Mesh(
      new THREE.BoxGeometry(rampW - 0.1, rampPeakH, 0.6),
      barrierMat
    );
    rampBackSupport.position.set(rampX, rampPeakH * 0.5, rampZ + Math.cos(rampAngle) * (rampLen * 0.5) - 0.3);
    rampBackSupport.castShadow = true;
    rampBackSupport.receiveShadow = true;
    this.group.add(rampBackSupport);

    physicsWorld.addStaticBox(rampW / 2, rampThick / 2, rampLen / 2, rampX, rampCenterY, rampZ, rampQuat, true);
    physicsWorld.addStaticBox(
      rampW / 2,
      rampPeakH / 2,
      0.3,
      rampX,
      rampPeakH * 0.5,
      rampZ + Math.cos(rampAngle) * (rampLen * 0.5) - 0.3,
      undefined,
      false
    );
    physicsWorld.addSurfaceZone({
      minX: rampX - rampW / 2,
      maxX: rampX + rampW / 2,
      minZ: rampZ - rampLen / 2,
      maxZ: rampZ + rampLen / 2,
      type: 'metal',
      mu: 0.96,
    });

    // C) Suspension Washboard / Speed Bumps (x = +42, z = -34 to -10)
    const bumpMat = new THREE.MeshStandardMaterial({
      color: 0xc2932e,
      roughness: 0.65,
      metalness: 0.08,
    });
    for (let i = 0; i < 5; i++) {
      const bz = -36 + i * 6.5;
      const bw = 7.4;
      const bLen = 1.4;
      const bH = 0.13;
      const bump = new THREE.Mesh(new THREE.BoxGeometry(bw, bH, bLen), bumpMat);
      bump.position.set(rampX, bH * 0.5, bz);
      bump.castShadow = true;
      bump.receiveShadow = true;
      this.group.add(bump);
      physicsWorld.addStaticBox(bw / 2, bH / 2, bLen / 2, rampX, bH / 2, bz, undefined, true);
    }

    // D) Dynamic Knockable Slalom Cones (x = -18, z = -15 to +165)
    this.buildDynamicProps(physicsWorld);
  }

  private buildPaintedMarkings(concreteX: number, concreteZ: number, concreteW: number, concreteL: number): void {
    const paintWhite = new THREE.MeshBasicMaterial({
      color: 0xe6e8eb,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const paintAmber = new THREE.MeshBasicMaterial({
      color: 0xd19428,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const paintRed = new THREE.MeshBasicMaterial({
      color: 0xb8352b,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });

    const addRect = (w: number, l: number, x: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.014, z);
      this.group.add(m);
    };

    // 1) Main Launch & High-Speed Runway (x = 0, z = -70 to +330 -> 400m measured straight)
    // Edge lines (+/- 8m wide)
    addRect(0.22, 410, -8, 130, paintWhite);
    addRect(0.22, 410, 8, 130, paintWhite);
    // Start line at z = -60 (car spawns right behind it!)
    addRect(16, 0.45, 0, -56, paintWhite);
    // Center dashed reference strip
    for (let z = -50; z <= 325; z += 12) {
      addRect(0.16, 5.2, 0, z, paintWhite);
    }

    // Distance markers painted onto asphalt (50m, 100m, 200m, 300m, 400m)
    const addGroundLabel = (text: string, x: number, z: number, w = 5.5, h = 2.6, tint = '#e8eaed') => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 128;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, 256, 128);
      ctx.fillStyle = tint;
      ctx.font = '700 66px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, 66);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
        })
      );
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = Math.PI; // Readable while driving toward +Z!
      m.position.set(x, 0.016, z);
      this.group.add(m);
    };

    addGroundLabel('START', 0, -52.5, 5.6, 2.2);
    for (const dist of [50, 100, 200, 300, 350]) {
      const zPos = -56 + dist;
      addRect(16, 0.35, 0, zPos, dist >= 300 ? paintRed : paintAmber);
      addGroundLabel(`${dist}M`, -4.6, zPos + 2.4, 4.4, 2.0, dist >= 300 ? '#d95348' : '#e0a534');
      addGroundLabel(`${dist}M`, 4.6, zPos + 2.4, 4.4, 2.0, dist >= 300 ? '#d95348' : '#e0a534');
    }

    // 2) Concentric Motorsport Drift Skidpad Circle (left side: x = -85, z = +50)
    const padX = -85;
    const padZ = 50;
    const radii = [16, 30, 46];
    for (let idx = 0; idx < radii.length; idx++) {
      const r = radii[idx];
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.16, r + 0.16, 96),
        idx === 0 ? paintRed : paintWhite
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(padX, 0.015, padZ);
      this.group.add(ring);
    }
    // Crosshair angle guides every 45 deg
    for (let a = 0; a < 4; a++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 92), paintWhite);
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = (a * Math.PI) / 4;
      m.position.set(padX, 0.014, padZ);
      this.group.add(m);
    }
    // Solid center drift apex island marker (visual only, flat low curb)
    const centerDisc = new THREE.Mesh(new THREE.CircleGeometry(3.2, 32), paintAmber);
    centerDisc.rotation.x = -Math.PI / 2;
    centerDisc.position.set(padX, 0.016, padZ);
    this.group.add(centerDisc);
    addGroundLabel('DRIFT PAD', padX, padZ - 52, 12, 3.2);

    // 3) Low-Grip Concrete Skidpad border & label
    addRect(concreteW + 0.6, 0.35, concreteX, concreteZ - concreteL / 2, paintAmber);
    addRect(concreteW + 0.6, 0.35, concreteX, concreteZ + concreteL / 2, paintAmber);
    addRect(0.35, concreteL, concreteX - concreteW / 2, concreteZ, paintAmber);
    addRect(0.35, concreteL, concreteX + concreteW / 2, concreteZ, paintAmber);
    addGroundLabel('LOW GRIP', concreteX, concreteZ - concreteL / 2 - 4, 11, 3.0, '#e0a534');
  }

  private buildDynamicProps(physicsWorld: PhysicsWorld): void {
    // Shared materials & geometries for minimal draw overhead
    const coneOrangeMat = new THREE.MeshStandardMaterial({ color: 0xd94b1e, roughness: 0.45, metalness: 0.04 });
    const coneStripeMat = new THREE.MeshStandardMaterial({ color: 0xf0f2f4, roughness: 0.38, metalness: 0.04 });
    const coneBaseMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.85, metalness: 0.04 });

    const makeConeMesh = (): THREE.Group => {
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 0.42), coneBaseMat);
      base.position.y = -0.35;
      base.castShadow = true;
      const body = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.72, 12), coneOrangeMat);
      body.position.y = 0.02;
      body.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.115, 0.14, 12), coneStripeMat);
      stripe.position.y = 0.09;
      g.add(base, body, stripe);
      return g;
    };

    const coneShape = new CANNON.Cylinder(0.08, 0.21, 0.76, 8);

    // 1) Slalom Cone Line (left of runway: x = -18, every 22m)
    for (let i = 0; i < 9; i++) {
      const mesh = makeConeMesh();
      this.group.add(mesh);
      physicsWorld.addDynamicProp(coneShape, 4.0, mesh, -18, 0.38, -20 + i * 22, 'cone');
    }

    // 2) Drift Pad Entry Gate Cones (marking the 30m drift circle)
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const cx = -85 + Math.cos(ang) * 30;
      const cz = 50 + Math.sin(ang) * 30;
      const mesh = makeConeMesh();
      this.group.add(mesh);
      physicsWorld.addDynamicProp(coneShape, 4.0, mesh, cx, 0.38, cz, 'cone');
    }

    // 3) Knockable Motorsport Crash-Test Foam/Plastic Block Pyramid (x = +14, z = +12)
    const blockRedMat = new THREE.MeshStandardMaterial({ color: 0xb8352b, roughness: 0.55, metalness: 0.06 });
    const blockWhiteMat = new THREE.MeshStandardMaterial({ color: 0xe3e6ea, roughness: 0.55, metalness: 0.06 });
    const blockGeo = new THREE.BoxGeometry(1.15, 0.72, 0.72);
    const blockShape = new CANNON.Box(new CANNON.Vec3(0.575, 0.36, 0.36));

    // 3-tier pyramid (4 + 3 + 2 = 9 blocks)
    const layers = [
      { count: 4, y: 0.36 },
      { count: 3, y: 1.09 },
      { count: 2, y: 1.82 },
    ];
    for (let l = 0; l < layers.length; l++) {
      const { count, y } = layers[l];
      for (let k = 0; k < count; k++) {
        const bx = 18 + (k - (count - 1) * 0.5) * 1.24;
        const bz = 14;
        const m = new THREE.Mesh(blockGeo, (l + k) % 2 === 0 ? blockRedMat : blockWhiteMat);
        m.castShadow = true;
        m.receiveShadow = true;
        this.group.add(m);
        physicsWorld.addDynamicProp(blockShape, 24, m, bx, y, bz, 'block');
      }
    }

    // 4) Stacked Rubber Tire Barriers (x = -32, z = +42)
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.88, metalness: 0.05 });
    const tireGeo = new THREE.TorusGeometry(0.32, 0.14, 10, 18);
    tireGeo.rotateX(Math.PI / 2);
    const tireShape = new CANNON.Cylinder(0.45, 0.45, 0.28, 10);

    for (let stack = 0; stack < 3; stack++) {
      const sx = -32 - stack * 1.05;
      const sz = 42;
      for (let h = 0; h < 3; h++) {
        const tm = new THREE.Mesh(tireGeo, tireMat);
        tm.castShadow = true;
        tm.receiveShadow = true;
        this.group.add(tm);
        physicsWorld.addDynamicProp(tireShape, 16, tm, sx, 0.14 + h * 0.285, sz, 'tire');
      }
    }
  }
}
