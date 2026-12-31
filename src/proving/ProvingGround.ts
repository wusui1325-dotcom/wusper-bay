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
    sunDir: new THREE.Vector3(0.46, 0.72, 0.52).normalize(),
    sunColor: 0xfff5e4,
    sunIntensity: 3.45,
    hemiSky: 0x9ec0e2,
    hemiGround: 0x2a2c30,
    hemiIntensity: 0.28,
    fogColor: 0xc9d3dd,
    fogNear: 240,
    fogFar: 940,
    exposure: 1.04,
    envIntensity: 0.95,
  },
  {
    id: 'golden',
    label: '午後',
    sunDir: new THREE.Vector3(0.78, 0.26, 0.56).normalize(),
    sunColor: 0xffc78a,
    sunIntensity: 3.25,
    hemiSky: 0x9aa4b8,
    hemiGround: 0x2b2520,
    hemiIntensity: 0.24,
    fogColor: 0xcfc1b2,
    fogNear: 210,
    fogFar: 860,
    exposure: 1.02,
    envIntensity: 0.88,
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

  /**
   * Synthesize a true floating-point HDR Equirectangular IBL from the photographic sky texture:
   * - Real linear-float HDR sun disc + tight solar corona along exact sunDir (crisp automotive clearcoat pinpoints!)
   * - Deep dark-asphalt lower hemisphere (creates authentic dark-to-bright horizon line on doors & fenders,
   *   completely eliminating the washed-out milky plastic glare of clipped SDR environments!)
   */
  private buildHdrEquirectTexture(skyTex: THREE.Texture, spec: LightingSpec): THREE.DataTexture {
    const W = 512;
    const H = 256;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    const img = skyTex.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap;
    ctx.drawImage(img, 0, 0, W, H);
    const pixels = ctx.getImageData(0, 0, W, H).data;

    const floatData = new Float32Array(W * H * 4);
    const sunCol = new THREE.Color(spec.sunColor); // linear RGB
    const isGolden = spec.id === 'golden';
    const sunDir = spec.sunDir;

    // Ground reflection tone: deep realistic charcoal asphalt (NOT bright hazy gray!)
    const gndR = isGolden ? 0.052 : 0.042;
    const gndG = isGolden ? 0.046 : 0.044;
    const gndB = isGolden ? 0.040 : 0.048;

    const horR = isGolden ? 0.16 : 0.12;
    const horG = isGolden ? 0.13 : 0.13;
    const horB = isGolden ? 0.11 : 0.14;

    for (let y = 0; y < H; y++) {
      // Exact inverse of Three.js equirectUv(dir):
      // u = atan(z, x) / (2*PI) + 0.5  => phi = (u - 0.5) * 2*PI, dx = cos(el)*cos(phi), dz = cos(el)*sin(phi)
      // v = asin(y) / PI + 0.5         => el = (v - 0.5) * PI,    dy = sin(el)
      // Canvas row y=0 is top (v=1 -> +Y); DataTexture flipY=false stores v=0 at row 0, so dstRow = H - 1 - y.
      const dstRow = H - 1 - y;
      const vTex = (dstRow + 0.5) / H;
      const el = (vTex - 0.5) * Math.PI;
      const cosEl = Math.cos(el);
      const dy = Math.sin(el);

      for (let x = 0; x < W; x++) {
        const uTex = (x + 0.5) / W;
        const phi = (uTex - 0.5) * Math.PI * 2;
        const dx = cosEl * Math.cos(phi);
        const dz = cosEl * Math.sin(phi);

        const srcIdx = (y * W + x) * 4;
        const sr = Math.pow(pixels[srcIdx] / 255, 2.2);
        const sg = Math.pow(pixels[srcIdx + 1] / 255, 2.2);
        const sb = Math.pow(pixels[srcIdx + 2] / 255, 2.2);

        let r: number;
        let g: number;
        let b: number;

        if (dy >= 0.0) {
          // Photographic upper hemisphere with clean contrast (avoid flat overbright milky dome)
          const lum = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
          const cloudLift = Math.max(0, (lum - 0.52) / 0.48);
          const skyScale = (isGolden ? 0.76 : 0.80) + cloudLift * cloudLift * 0.75;
          r = sr * skyScale;
          g = sg * skyScale;
          b = sb * skyScale;

          // Subtle natural horizon crispness band
          const nearHor = Math.exp(-dy * 16.0);
          r = r * (1.0 - nearHor * 0.18) + horR * nearHor * 0.42;
          g = g * (1.0 - nearHor * 0.18) + horG * nearHor * 0.42;
          b = b * (1.0 - nearHor * 0.18) + horB * nearHor * 0.42;
        } else {
          // Realistic dark asphalt lower hemisphere with crisp horizon falloff
          const downT = Math.min(1.0, Math.pow(-dy, 0.55));
          const subtleVar = 0.88 + 0.24 * (0.3 * sr + 0.5 * sg + 0.2 * sb);
          r = THREE.MathUtils.lerp(horR, gndR, downT) * subtleVar;
          g = THREE.MathUtils.lerp(horG, gndG, downT) * subtleVar;
          b = THREE.MathUtils.lerp(horB, gndB, downT) * subtleVar;
        }

        // True HDR Sun Disc + Tight Mie Corona along exact directional sun vector
        const sDot = dx * sunDir.x + dy * sunDir.y + dz * sunDir.z;
        if (sDot > 0.0 && dy > -0.04) {
          const haloBroad = Math.pow(sDot, 24.0) * (isGolden ? 0.95 : 0.70);
          const haloTight = Math.pow(sDot, 160.0) * (isGolden ? 3.2 : 2.8);
          const disc = sDot > 0.9968 ? (isGolden ? 15.5 : 18.0) * ((sDot - 0.9968) / 0.0032) : 0.0;
          const sunEnergy = haloBroad + haloTight + disc;
          r += sunCol.r * sunEnergy;
          g += sunCol.g * sunEnergy;
          b += sunCol.b * sunEnergy;
        }

        const dstIdx = (dstRow * W + x) * 4;
        floatData[dstIdx] = r;
        floatData[dstIdx + 1] = g;
        floatData[dstIdx + 2] = b;
        floatData[dstIdx + 3] = 1.0;
      }
    }

    const hdrTex = new THREE.DataTexture(floatData, W, H, THREE.RGBAFormat, THREE.FloatType);
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    hdrTex.magFilter = THREE.LinearFilter;
    hdrTex.minFilter = THREE.LinearFilter;
    hdrTex.generateMipmaps = false;
    hdrTex.flipY = false;
    hdrTex.needsUpdate = true;
    return hdrTex;
  }

  public async build(
    physicsWorld: PhysicsWorld,
    onProgress?: (pct: number, label: string) => void
  ): Promise<void> {
    onProgress?.(0.1, '載入測試場地 PBR 表面與真實 HDR 天光...');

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

    onProgress?.(0.45, '合成高動態範圍 HDR 環境反射貼圖...');
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    this.skyTextures.day = skyDay;
    this.skyTextures.golden = skyGolden;

    const hdrDay = this.buildHdrEquirectTexture(skyDay, LIGHTING_PRESETS[0]);
    const hdrGolden = this.buildHdrEquirectTexture(skyGolden, LIGHTING_PRESETS[1]);
    this.envMaps.day = pmrem.fromEquirectangular(hdrDay).texture;
    this.envMaps.golden = pmrem.fromEquirectangular(hdrGolden).texture;
    hdrDay.dispose();
    hdrGolden.dispose();
    pmrem.dispose();

    onProgress?.(0.55, '佈設低反光寫實瀝青測試場、漂移圓環與物理碰撞區...');

    // =========================================================================
    // 1) PHOTOREALISTIC DRY MOTORSPORT ASPHALT (840m x 840m, ZERO plastic glare!)
    // =========================================================================
    const groundMat = new THREE.MeshStandardMaterial({
      map: asphaltAlbedo,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: asphaltRough,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.14,
      color: 0xc2c6cc,
    });
    // Macro world-space breakup eliminates repetitive tiling & adds real rubberized track patina
    groundMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGroundWorldPos;')
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvGroundWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vGroundWorldPos;
          float gHash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }
          float gNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x),
              mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float nMacro = gNoise(vGroundWorldPos.xz * 0.022);
          float nMid = gNoise(vGroundWorldPos.xz * 0.11 + vec2(19.4, 7.1));
          float nFine = gNoise(vGroundWorldPos.xz * 0.65 + vec2(3.7, 41.2));
          float asphaltVar = 0.87 + nMacro * 0.15 + (nMid - 0.5) * 0.08 + (nFine - 0.5) * 0.04;
          // Subtle darkened rubber wear grooves along main runway & concentric drift pad
          float runwayTrack = exp(-pow(abs(vGroundWorldPos.x) - 0.85, 2.0) * 0.65)
            * smoothstep(-68.0, -45.0, vGroundWorldPos.z)
            * (1.0 - smoothstep(310.0, 345.0, vGroundWorldPos.z));
          float padR = length(vGroundWorldPos.xz - vec2(-85.0, 50.0));
          float padWear = (exp(-pow(padR - 23.0, 2.0) * 0.032) + exp(-pow(padR - 37.0, 2.0) * 0.025)) * 0.85;
          float rubberPatina = clamp(runwayTrack * 0.13 + padWear * 0.16, 0.0, 0.22);
          diffuseColor.rgb *= asphaltVar * (1.0 - rubberPatina);`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float rBreak = gNoise(vGroundWorldPos.xz * 0.28 + vec2(11.3, 27.9));
          roughnessFactor = clamp(roughnessFactor * (0.94 + rBreak * 0.08), 0.86, 0.99);`
        );
    };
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
      normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: concreteRough,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.16,
      color: 0xb2b8be,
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
    // 3) LIT WEATHERED PROVING GROUND MARKINGS (Receives shadows & real sunlight!)
    // =========================================================================
    this.buildPaintedMarkings(concreteX, concreteZ, concreteW, concreteL);

    // =========================================================================
    // 4) PERIMETER FIA CONCRETE SAFETY BARRIERS (at +/- 375m)
    // =========================================================================
    const barrierMat = new THREE.MeshStandardMaterial({
      map: barrierAlbedo,
      normalMap: barrierNormal,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: barrierRough,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.18,
    });
    const curbMat = new THREE.MeshStandardMaterial({
      map: curbAlbedo,
      normalMap: curbNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.18,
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

    // A) Angled Concrete Crash / Wall-Scrape Barrier (x = +24, z = +80)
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

    // B) Weathered Industrial Steel Launch Ramp (x = +42, z = +22)
    const rampMat = new THREE.MeshStandardMaterial({
      map: rampAlbedo,
      normalMap: rampNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: rampRough,
      roughness: 0.58,
      metalness: 0.70,
      envMapIntensity: 0.52,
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

    // C) Suspension Washboard / Speed Bumps (x = +42, z = -36 to -10)
    const bumpMat = new THREE.MeshStandardMaterial({
      color: 0xb68728,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 0.16,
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

    // D) Dynamic Knockable Slalom Cones & Barriers
    this.buildDynamicProps(physicsWorld);
  }

  private buildPaintedMarkings(concreteX: number, concreteZ: number, concreteW: number, concreteL: number): void {
    // Lit matte road-paint materials: receive car shadows & golden sunlight naturally (ZERO glowing pasted lines!)
    const paintWhite = new THREE.MeshStandardMaterial({
      color: 0xcbd0d6,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.10,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const paintAmber = new THREE.MeshStandardMaterial({
      color: 0xc08624,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.10,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const paintRed = new THREE.MeshStandardMaterial({
      color: 0xa62e26,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.10,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });

    const addRect = (w: number, l: number, x: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.011, z);
      m.receiveShadow = true;
      this.group.add(m);
    };

    // 1) Main Launch & High-Speed Runway (x = 0, z = -70 to +330 -> 400m measured straight)
    addRect(0.22, 410, -8, 130, paintWhite);
    addRect(0.22, 410, 8, 130, paintWhite);
    addRect(16, 0.45, 0, -56, paintWhite);
    for (let z = -50; z <= 325; z += 12) {
      addRect(0.16, 5.2, 0, z, paintWhite);
    }

    // Distance markers painted onto asphalt (lit matte paint so shadows cast across text!)
    const addGroundLabel = (text: string, x: number, z: number, w = 5.5, h = 2.6, tint = '#cdd2d8') => {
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
        new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.95,
          metalness: 0.0,
          envMapIntensity: 0.10,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
        })
      );
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = Math.PI;
      m.position.set(x, 0.012, z);
      m.receiveShadow = true;
      this.group.add(m);
    };

    addGroundLabel('START', 0, -52.5, 5.6, 2.2);
    for (const dist of [50, 100, 200, 300, 350]) {
      const zPos = -56 + dist;
      addRect(16, 0.35, 0, zPos, dist >= 300 ? paintRed : paintAmber);
      addGroundLabel(`${dist}M`, -4.6, zPos + 2.4, 4.4, 2.0, dist >= 300 ? '#c4463d' : '#cc942d');
      addGroundLabel(`${dist}M`, 4.6, zPos + 2.4, 4.4, 2.0, dist >= 300 ? '#c4463d' : '#cc942d');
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
      ring.position.set(padX, 0.011, padZ);
      ring.receiveShadow = true;
      this.group.add(ring);
    }
    for (let a = 0; a < 4; a++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 92), paintWhite);
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = (a * Math.PI) / 4;
      m.position.set(padX, 0.011, padZ);
      m.receiveShadow = true;
      this.group.add(m);
    }
    const centerDisc = new THREE.Mesh(new THREE.CircleGeometry(3.2, 32), paintAmber);
    centerDisc.rotation.x = -Math.PI / 2;
    centerDisc.position.set(padX, 0.012, padZ);
    centerDisc.receiveShadow = true;
    this.group.add(centerDisc);
    addGroundLabel('DRIFT PAD', padX, padZ - 52, 12, 3.2);

    // 3) Low-Grip Concrete Skidpad border & label
    addRect(concreteW + 0.6, 0.35, concreteX, concreteZ - concreteL / 2, paintAmber);
    addRect(concreteW + 0.6, 0.35, concreteX, concreteZ + concreteL / 2, paintAmber);
    addRect(0.35, concreteL, concreteX - concreteW / 2, concreteZ, paintAmber);
    addRect(0.35, concreteL, concreteX + concreteW / 2, concreteZ, paintAmber);
    addGroundLabel('LOW GRIP', concreteX, concreteZ - concreteL / 2 - 4, 11, 3.0, '#cc942d');
  }

  private buildDynamicProps(physicsWorld: PhysicsWorld): void {
    // Grounded satin/matte motorsport prop materials (ZERO shiny toy-plastic glare!)
    const coneOrangeMat = new THREE.MeshStandardMaterial({
      color: 0xc8431a,
      roughness: 0.72,
      metalness: 0.0,
      envMapIntensity: 0.22,
    });
    const coneStripeMat = new THREE.MeshStandardMaterial({
      color: 0xdce0e4,
      roughness: 0.62,
      metalness: 0.0,
      envMapIntensity: 0.28,
    });
    const coneBaseMat = new THREE.MeshStandardMaterial({
      color: 0x16181c,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });

    const makeConeMesh = (): THREE.Group => {
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 0.42), coneBaseMat);
      base.position.y = -0.35;
      base.castShadow = true;
      base.receiveShadow = true;
      const body = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.72, 12), coneOrangeMat);
      body.position.y = 0.02;
      body.castShadow = true;
      body.receiveShadow = true;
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

    // 3) Knockable Motorsport Crash-Test Barriers (matte weathered HDPE, zero cheap gloss)
    const blockRedMat = new THREE.MeshStandardMaterial({
      color: 0xa62f26,
      roughness: 0.78,
      metalness: 0.0,
      envMapIntensity: 0.20,
    });
    const blockWhiteMat = new THREE.MeshStandardMaterial({
      color: 0xcfd4da,
      roughness: 0.78,
      metalness: 0.0,
      envMapIntensity: 0.20,
    });
    const blockGeo = new THREE.BoxGeometry(1.15, 0.72, 0.72);
    const blockShape = new CANNON.Box(new CANNON.Vec3(0.575, 0.36, 0.36));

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

    // 4) Stacked Rubber Tire Barriers (deep matte vulcanized rubber)
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x17191d,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });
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
