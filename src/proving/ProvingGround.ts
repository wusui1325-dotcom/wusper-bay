import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { APP_VERSION } from '../version';
import { TrackLayout } from './TrackLayout';
import { buildTrackArchitecture } from './TrackArchitecture';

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
    fogNear: 420,
    fogFar: 1480,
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
    fogNear: 360,
    fogFar: 1320,
    exposure: 1.02,
    envIntensity: 0.88,
  },
];

export class ProvingGround {
  public readonly group = new THREE.Group();
  public readonly layout = new TrackLayout();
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
          tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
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
   * - Deep dark-asphalt lower hemisphere (creates authentic dark-to-bright horizon line on doors & fenders!)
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
    const sunCol = new THREE.Color(spec.sunColor);
    const isGolden = spec.id === 'golden';
    const sunDir = spec.sunDir;

    const gndR = isGolden ? 0.052 : 0.042;
    const gndG = isGolden ? 0.046 : 0.044;
    const gndB = isGolden ? 0.040 : 0.048;

    const horR = isGolden ? 0.16 : 0.12;
    const horG = isGolden ? 0.13 : 0.13;
    const horB = isGolden ? 0.11 : 0.14;

    for (let y = 0; y < H; y++) {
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
          const lum = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
          const cloudLift = Math.max(0, (lum - 0.52) / 0.48);
          const skyScale = (isGolden ? 0.76 : 0.80) + cloudLift * cloudLift * 0.75;
          r = sr * skyScale;
          g = sg * skyScale;
          b = sb * skyScale;

          const nearHor = Math.exp(-dy * 16.0);
          r = r * (1.0 - nearHor * 0.18) + horR * nearHor * 0.42;
          g = g * (1.0 - nearHor * 0.18) + horG * nearHor * 0.42;
          b = b * (1.0 - nearHor * 0.18) + horB * nearHor * 0.42;
        } else {
          const downT = Math.min(1.0, Math.pow(-dy, 0.55));
          const subtleVar = 0.88 + 0.24 * (0.3 * sr + 0.5 * sg + 0.2 * sb);
          r = THREE.MathUtils.lerp(horR, gndR, downT) * subtleVar;
          g = THREE.MathUtils.lerp(horG, gndG, downT) * subtleVar;
          b = THREE.MathUtils.lerp(horB, gndB, downT) * subtleVar;
        }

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
    onProgress?.(0.08, '載入濱海賽道山谷地貌與 PBR 材質...');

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
      grassAlbedo,
      grassNormal,
      rockAlbedo,
      rockNormal,
      gravelAlbedo,
      gravelNormal,
      foliageAtlas,
      skyDay,
      skyGolden,
    ] = await Promise.all([
      this.loadTex('./textures/asphalt_albedo.webp', true, 1, 1),
      this.loadTex('./textures/asphalt_normal.webp', false, 1, 1),
      this.loadTex('./textures/asphalt_roughness.webp', false, 1, 1),
      this.loadTex('./textures/concrete_albedo.webp', true, 18, 24),
      this.loadTex('./textures/concrete_normal.webp', false, 18, 24),
      this.loadTex('./textures/concrete_roughness.webp', false, 18, 24),
      this.loadTex('./textures/barrier_albedo.webp', true, 4, 2),
      this.loadTex('./textures/barrier_normal.webp', false, 4, 2),
      this.loadTex('./textures/barrier_roughness.webp', false, 4, 2),
      this.loadTex('./textures/curb_albedo.webp', true, 1, 1),
      this.loadTex('./textures/curb_normal.webp', false, 1, 1),
      this.loadTex('./textures/ramp_metal_albedo.webp', true, 3, 6),
      this.loadTex('./textures/ramp_metal_normal.webp', false, 3, 6),
      this.loadTex('./textures/ramp_metal_roughness.webp', false, 3, 6),
      this.loadTex('./textures/grass_albedo.webp', true, 1, 1),
      this.loadTex('./textures/grass_normal.webp', false, 1, 1),
      this.loadTex('./textures/rock_albedo.webp', true, 1, 1),
      this.loadTex('./textures/rock_normal.webp', false, 1, 1),
      this.loadTex('./textures/gravel_albedo.webp', true, 14, 14),
      this.loadTex('./textures/gravel_normal.webp', false, 14, 14),
      this.loadTex('./textures/foliage_cluster.webp', true, 1, 1),
      this.loadSky('./textures/sky_day.webp'),
      this.loadSky('./textures/sky_golden.webp'),
    ]);

    foliageAtlas.wrapS = THREE.ClampToEdgeWrapping;
    foliageAtlas.wrapT = THREE.ClampToEdgeWrapping;

    onProgress?.(0.38, '合成高動態範圍 HDR 環境反射貼圖...');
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

    // Wire TrackLayout surface physics resolver (asphalt / concrete / gravel / grass!)
    physicsWorld.setSurfaceResolver((x, z) => {
      if (this.layout.isInConcretePad(x, z)) return { type: 'concrete', mu: 0.72 };
      if (this.layout.isOnPavedSurface(x, z, 1.4)) return { type: 'asphalt', mu: 1.14 };
      if (this.layout.isInGravelTrap(x, z)) return { type: 'gravel', mu: 0.62 };
      return { type: 'grass', mu: 0.80 };
    });

    onProgress?.(0.52, '雕琢濱海山谷地貌、無重複賽道與 FIA 路肩...');

    // =========================================================================
    // 1) SCULPTED COASTAL VALLEY & MOUNTAIN RIM TERRAIN (1560m x 1560m, Slope-Blended!)
    // =========================================================================
    this.buildValleyTerrain(grassAlbedo, grassNormal, rockAlbedo, rockNormal);

    // =========================================================================
    // 2) CONTINUOUS ANTI-TILED FLOWING CIRCUIT RIBBON + 3D FIA RUMBLE CURBS
    // =========================================================================
    this.buildCircuitRibbonAndCurbs(asphaltAlbedo, asphaltNormal, asphaltRough, curbAlbedo, curbNormal);

    // =========================================================================
    // 3) SEAMLESS ANTI-TILED INFIELD APRONS, DRIFT SKIDPAD, CONCRETE & GRAVEL TRAPS
    // =========================================================================
    this.buildApronsAndGravelTraps(
      asphaltAlbedo,
      asphaltNormal,
      asphaltRough,
      concreteAlbedo,
      concreteNormal,
      concreteRough,
      gravelAlbedo,
      gravelNormal
    );

    // =========================================================================
    // 4) LIT MOTORSPORT GRID, CHECKERED LINE & SKIDPAD MARKINGS
    // =========================================================================
    this.buildCircuitMarkings();

    // =========================================================================
    // 5) ARCHITECTURAL PIT COMPLEX, CONTROL TOWER, GRANDSTAND, GANTRY, ARMCO & TREES
    // =========================================================================
    onProgress?.(0.75, '建構立體維修站、看台、護欄與濱海松柏林...');
    buildTrackArchitecture(this.group, this.layout, physicsWorld, {
      barrierAlbedo,
      barrierNormal,
      barrierRough,
      rampAlbedo,
      rampNormal,
      foliageAtlas,
    });

    // =========================================================================
    // 6) INFIELD PROVING STUNT STRIP (Ramp, Washboard Bumps, Crash Wall & Dynamic Props)
    // =========================================================================
    this.buildInfieldProvingZone(physicsWorld, barrierAlbedo, barrierNormal, barrierRough, curbAlbedo, curbNormal, rampAlbedo, rampNormal, rampRough);
  }

  /**
   * 1,560m x 1,560m coastal valley basin: strictly y=0 across the entire drivable motorsport park,
   * rising organically outside into 60-125m mountain ridges with zero-tiling grass/rock slope blending.
   */
  private buildValleyTerrain(
    grassAlbedo: THREE.Texture,
    grassNormal: THREE.Texture,
    rockAlbedo: THREE.Texture,
    rockNormal: THREE.Texture
  ): void {
    const size = 1560;
    const segs = 88;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const cx = 110;
    const cz = 22;
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + cx;
      const wz = pos.getZ(i) + cz;
      const h = this.layout.sampleValleyHeight(wx, wz);
      pos.setXYZ(i, wx, h > 0.001 ? h : -0.018, wz);
    }
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      map: grassAlbedo,
      normalMap: grassNormal,
      normalScale: new THREE.Vector2(0.80, 0.80),
      roughness: 0.97,
      metalness: 0.0,
      envMapIntensity: 0.14,
      color: 0xd0d4cc,
    });

    // Fast mobile-friendly dual-scale anti-tiling + conditional rock cliff blending!
    terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.uRockMap = { value: rockAlbedo };
      shader.uniforms.uRockNormal = { value: rockNormal };

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTerWorldPos;\nvarying vec3 vTerWorldNorm;')
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vTerWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vTerWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
          #ifdef USE_NORMALMAP
            vNormalMapUv = vTerWorldPos.xz * 0.085;
          #endif`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uRockMap;
          uniform sampler2D uRockNormal;
          varying vec3 vTerWorldPos;
          varying vec3 vTerWorldNorm;
          float tHash(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }
          float tNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(tHash(i), tHash(i + vec2(1.0, 0.0)), f.x),
              mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }`
        )
        .replace(
          '#include <map_fragment>',
          `
          vec2 wp = vTerWorldPos.xz;
          mat2 rotM = mat2(0.80, -0.60, 0.60, 0.80);
          vec3 gNear = texture2D(map, wp * 0.085).rgb;
          vec3 gFar = texture2D(map, (rotM * wp) * 0.023 + vec2(17.3, 9.1)).rgb;
          float nMacro = tNoise(wp * 0.014 + vec2(4.2, 13.7));
          vec3 finalTer = mix(gNear, gFar, 0.42 + nMacro * 0.25) * (0.86 + nMacro * 0.22);

          // Only sample rock texture on hills/cliffs (skips texture fetch completely across flat basin!)
          float slope = 1.0 - clamp(vTerWorldNorm.y, 0.0, 1.0);
          float rockMask = clamp(
            smoothstep(0.055, 0.22, slope) * 0.95 + smoothstep(26.0, 74.0, vTerWorldPos.y) * 0.72,
            0.0,
            1.0
          );
          if (rockMask > 0.02) {
            vec3 rockNear = texture2D(uRockMap, wp * 0.032).rgb;
            vec3 rockFar = texture2D(uRockMap, (rotM * wp) * 0.010 + vec2(3.7, 11.2)).rgb;
            float strata = 0.88 + 0.24 * tNoise(vec2(wp.x * 0.012 + wp.y * 0.008, vTerWorldPos.y * 0.14));
            vec3 rockCol = mix(rockNear, rockFar, 0.45) * strata;
            finalTer = mix(finalTer, rockCol, rockMask);
          }
          float ridgeCool = smoothstep(32.0, 118.0, vTerWorldPos.y) * 0.16;
          finalTer = mix(finalTer, vec3(0.45, 0.49, 0.54), ridgeCool);
          diffuseColor.rgb *= finalTer;
          `
        );
    };

    const terrainMesh = new THREE.Mesh(geo, terrainMat);
    terrainMesh.receiveShadow = true;
    this.group.add(terrainMesh);
  }

  /**
   * Builds the continuous 440-segment closed circuit tarmac ribbon (100% opaque for full Early-Z!)
   * with dual-scale anti-tiling, curvature-aware darkened rubber racing-line grooves,
   * weathered FIA white edge lines, and continuous 3D beveled red-white FIA rumble curbs!
   */
  private buildCircuitRibbonAndCurbs(
    asphaltAlbedo: THREE.Texture,
    asphaltNormal: THREE.Texture,
    asphaltRough: THREE.Texture,
    curbAlbedo: THREE.Texture,
    curbNormal: THREE.Texture
  ): void {
    const frames = this.layout.frames;
    const n = frames.length;

    const positions = new Float32Array((n + 1) * 2 * 3);
    const normals = new Float32Array((n + 1) * 2 * 3);
    const uvs = new Float32Array((n + 1) * 2 * 2);
    const curvatures = new Float32Array((n + 1) * 2);
    const indices: number[] = [];

    for (let i = 0; i <= n; i++) {
      const f = frames[i % n];
      const dist = i === n ? this.layout.totalLength : f.dist;
      const hw = f.halfWidth + 0.35;

      const v0 = i * 2;
      const v1 = v0 + 1;

      positions[v0 * 3] = f.pos.x + f.left.x * hw;
      positions[v0 * 3 + 1] = 0.005;
      positions[v0 * 3 + 2] = f.pos.z + f.left.z * hw;

      positions[v1 * 3] = f.pos.x - f.left.x * hw;
      positions[v1 * 3 + 1] = 0.005;
      positions[v1 * 3 + 2] = f.pos.z - f.left.z * hw;

      normals[v0 * 3] = 0;
      normals[v0 * 3 + 1] = 1;
      normals[v0 * 3 + 2] = 0;
      normals[v1 * 3] = 0;
      normals[v1 * 3 + 1] = 1;
      normals[v1 * 3 + 2] = 0;

      uvs[v0 * 2] = 0;
      uvs[v0 * 2 + 1] = dist;
      uvs[v1 * 2] = 1;
      uvs[v1 * 2 + 1] = dist;

      curvatures[v0] = f.curvature;
      curvatures[v1] = f.curvature;

      if (i < n) {
        const a = v0;
        const b = v1;
        const c = (i + 1) * 2;
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }

    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    roadGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    roadGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    roadGeo.setAttribute('aCurvature', new THREE.BufferAttribute(curvatures, 1));
    roadGeo.setIndex(indices);

    // 100% OPAQUE road material enables full GPU Early-Z rejection of terrain beneath the track!
    const roadMat = new THREE.MeshStandardMaterial({
      map: asphaltAlbedo,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: asphaltRough,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.14,
      color: 0xc2c6cc,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    roadMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float aCurvature;\nvarying vec3 vRoadWorldPos;\nvarying vec2 vTrackUv;\nvarying float vCurv;'
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vRoadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vTrackUv = uv;
          vCurv = aCurvature;
          #ifdef USE_NORMALMAP
            vNormalMapUv = vRoadWorldPos.xz * 0.21;
          #endif
          #ifdef USE_ROUGHNESSMAP
            vRoughnessMapUv = vRoadWorldPos.xz * 0.21;
          #endif`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRoadWorldPos;
          varying vec2 vTrackUv;
          varying float vCurv;
          float rHash(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }
          float rNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(rHash(i), rHash(i + vec2(1.0, 0.0)), f.x),
              mix(rHash(i + vec2(0.0, 1.0)), rHash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }`
        )
        .replace(
          '#include <map_fragment>',
          `
          vec2 wp = vRoadWorldPos.xz;
          mat2 rMat = mat2(0.84, -0.54, 0.54, 0.84);
          vec3 aNear = texture2D(map, wp * 0.21).rgb;
          vec3 aFar = texture2D(map, (rMat * wp) * 0.058 + vec2(11.7, 23.4)).rgb;
          float nMac = rNoise(wp * 0.022);
          vec3 tarmac = mix(aNear, aFar, 0.38 + nMac * 0.26) * (0.87 + nMac * 0.18);

          // Curvature-aware darkened twin racing-line tire rubber grooves!
          float u = vTrackUv.x;
          float apexShift = clamp(-vCurv * 24.0, -0.26, 0.26);
          float lineCenter = 0.5 + apexShift;
          float dL = (u - (lineCenter - 0.07)) / 0.075;
          float dR = (u - (lineCenter + 0.07)) / 0.075;
          float rubberDark = clamp((exp(-dL * dL) + exp(-dR * dR)) * (0.14 + abs(vCurv) * 6.5), 0.0, 0.26);
          tarmac *= (1.0 - rubberDark);

          // Subtle dusty aggregate lightening near outer shoulders
          float shoulderDust = smoothstep(0.36, 0.50, abs(u - 0.5)) * 0.12;
          tarmac = mix(tarmac, tarmac * vec3(1.12, 1.10, 1.04), shoulderDust);

          // Weathered FIA painted white track-limit edge stripes (open cleanly at Pit & Infield junctions!)
          float nearMainX = 1.0 - smoothstep(10.0, 14.0, abs(wp.x));
          float openInfieldL = nearMainX * max(
            step(76.0, wp.y) * step(wp.y, 108.0),
            step(-139.0, wp.y) * step(wp.y, -109.0)
          );
          float openPitR = nearMainX * max(
            step(-144.0, wp.y) * step(wp.y, -88.0),
            step(62.0, wp.y) * step(wp.y, 118.0)
          );
          float lineMaskL = smoothstep(0.028, 0.036, u) * (1.0 - smoothstep(0.046, 0.054, u)) * (1.0 - openInfieldL);
          float lineMaskR = smoothstep(0.946, 0.954, u) * (1.0 - smoothstep(0.964, 0.972, u)) * (1.0 - openPitR);
          float whiteLine = clamp((lineMaskL + lineMaskR) * (0.72 + 0.28 * nMac), 0.0, 0.84);
          tarmac = mix(tarmac, vec3(0.76, 0.78, 0.80), whiteLine);

          // Opaque earth/verge edge blend at very rim (u < 0.015 / u > 0.985) so zero hard polygon step!
          float vergeBlend = smoothstep(0.0, 0.018, u) * (1.0 - smoothstep(0.982, 1.0, u));
          float keepRoad = max(vergeBlend, max(openInfieldL, openPitR));
          tarmac = mix(vec3(0.24, 0.23, 0.18), tarmac, keepRoad);
          diffuseColor.rgb *= tarmac;
          `
        );
    };

    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    roadMesh.renderOrder = -2;
    this.group.add(roadMesh);

    // 2) Continuous 3D Beveled FIA Red-White Rumble Curbs along corner apexes & exits!
    const curbPos: number[] = [];
    const curbNorm: number[] = [];
    const curbUv: number[] = [];
    const curbIdx: number[] = [];
    let cVert = 0;

    const addCurbStrip = (startIdx: number, endIdx: number, sideSign: 1 | -1) => {
      // sideSign = +1 -> LEFT (+left) edge; -1 -> RIGHT (-left) edge
      const curbW = 1.65;
      const curbH = 0.072;
      let arc = 0;
      const count = endIdx - startIdx;
      if (count < 3) return;

      for (let k = 0; k <= count; k++) {
        const f = frames[(startIdx + k) % n];
        const prevF = frames[(startIdx + Math.max(0, k - 1)) % n];
        if (k > 0) arc += f.pos.distanceTo(prevF.pos);

        // Smooth ramp-up / ramp-down height at ends of curb strip
        const endT = Math.min(k / 3, (count - k) / 3, 1);
        const h = curbH * endT;

        const innerOff = f.halfWidth - 0.15;
        const outerOff = innerOff + curbW;
        const dirX = f.left.x * sideSign;
        const dirZ = f.left.z * sideSign;

        const ix = f.pos.x + dirX * innerOff;
        const iz = f.pos.z + dirZ * innerOff;
        const ox = f.pos.x + dirX * outerOff;
        const oz = f.pos.z + dirZ * outerOff;

        // 3 cross-section vertices: inner tarmac edge (y=0.008), crest top (y=h), outer grass drop (y=0.005)
        const mx = (ix + ox) * 0.5;
        const mz = (iz + oz) * 0.5;
        const vCoord = arc * 0.28;

        curbPos.push(ix, 0.008, iz, mx, 0.008 + h, mz, ox, 0.005, oz);
        curbNorm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        curbUv.push(0, vCoord, 0.5, vCoord, 1, vCoord);

        if (k < count) {
          const b = cVert + k * 3;
          const nx = b + 3;
          if (sideSign > 0) {
            curbIdx.push(b, nx, b + 1, b + 1, nx, nx + 1);
            curbIdx.push(b + 1, nx + 1, b + 2, b + 2, nx + 1, nx + 2);
          } else {
            curbIdx.push(b, b + 1, nx, b + 1, nx + 1, nx);
            curbIdx.push(b + 1, b + 2, nx + 1, b + 2, nx + 2, nx + 1);
          }
        }
      }
      cVert += (count + 1) * 3;
    };

    // Detect every curved zone automatically and place authentic FIA apex & exit curbs!
    const curvThresh = 0.0050;
    for (const sideSign of [1, -1] as const) {
      let runStart = -1;
      for (let i = 0; i < n; i++) {
        const f = frames[i];
        // Place curbs on inside apex (curvature * sideSign > thresh) OR sharp outside exit!
        const wantsCurb =
          f.curvature * sideSign > curvThresh ||
          Math.abs(f.curvature) > 0.0115;
        // Skip curb right across Pit Entry/Exit & Infield Connectors
        const nearJunction =
          (Math.abs(f.pos.x) < 12 && f.pos.z > -150 && f.pos.z < 120);
        if (wantsCurb && !nearJunction) {
          if (runStart < 0) runStart = i;
        } else if (runStart >= 0) {
          addCurbStrip(runStart, i, sideSign);
          runStart = -1;
        }
      }
      if (runStart >= 0) addCurbStrip(runStart, n - 1, sideSign);
    }

    if (curbPos.length > 0) {
      const curbGeo = new THREE.BufferGeometry();
      curbGeo.setAttribute('position', new THREE.Float32BufferAttribute(curbPos, 3));
      curbGeo.setAttribute('normal', new THREE.Float32BufferAttribute(curbNorm, 3));
      curbGeo.setAttribute('uv', new THREE.Float32BufferAttribute(curbUv, 2));
      curbGeo.setIndex(curbIdx);
      curbGeo.computeVertexNormals();

      const curbMat = new THREE.MeshStandardMaterial({
        map: curbAlbedo,
        normalMap: curbNormal,
        normalScale: new THREE.Vector2(0.65, 0.65),
        roughness: 0.90,
        metalness: 0.0,
        envMapIntensity: 0.16,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      });
      const curbMesh = new THREE.Mesh(curbGeo, curbMat);
      curbMesh.receiveShadow = true;
      this.group.add(curbMesh);
    }
  }

  /**
   * Builds anti-tiled tarmac aprons (Pit Lane, Infield Connectors, Drift Skidpad, Proving Pad),
   * the low-grip polished concrete skidpad, and 3 FIA raked pea-gravel runoff traps.
   */
  private buildApronsAndGravelTraps(
    asphaltAlbedo: THREE.Texture,
    asphaltNormal: THREE.Texture,
    asphaltRough: THREE.Texture,
    concreteAlbedo: THREE.Texture,
    concreteNormal: THREE.Texture,
    concreteRough: THREE.Texture,
    gravelAlbedo: THREE.Texture,
    gravelNormal: THREE.Texture
  ): void {
    // Shared anti-tiled flat tarmac apron material (world-space dual-scale sampling -> zero tiling!)
    const apronMat = new THREE.MeshStandardMaterial({
      map: asphaltAlbedo,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.82, 0.82),
      roughnessMap: asphaltRough,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.14,
      color: 0xc2c6cc,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    apronMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vApronWPos;')
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vApronWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          #ifdef USE_NORMALMAP
            vNormalMapUv = vApronWPos.xz * 0.21;
          #endif
          #ifdef USE_ROUGHNESSMAP
            vRoughnessMapUv = vApronWPos.xz * 0.21;
          #endif`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vApronWPos;
          float aHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
          float aNoise(vec2 p) {
            vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
            return mix(mix(aHash(i), aHash(i+vec2(1,0)), f.x), mix(aHash(i+vec2(0,1)), aHash(i+vec2(1,1)), f.x), f.y);
          }`
        )
        .replace(
          '#include <map_fragment>',
          `
          vec2 wp = vApronWPos.xz;
          mat2 rMat = mat2(0.84, -0.54, 0.54, 0.84);
          vec3 aNear = texture2D(map, wp * 0.21).rgb;
          vec3 aFar = texture2D(map, (rMat * wp) * 0.058 + vec2(11.7, 23.4)).rgb;
          vec3 col = mix(aNear, aFar, 0.40 + aNoise(wp * 0.04) * 0.25);
          col *= (0.88 + aNoise(wp * 0.024) * 0.16);
          // Subtle rubber patina circles inside the circular Drift Skidpad (142, 112)
          float padR = length(wp - vec2(142.0, 112.0));
          float padWear = (exp(-pow(padR - 23.0, 2.0) * 0.03) + exp(-pow(padR - 37.0, 2.0) * 0.022)) * 0.17;
          diffuseColor.rgb *= col * (1.0 - padWear);
          `
        );
    };

    const addTarmacRect = (r: { cx: number; cz: number; w: number; l: number }) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(r.w, r.l), apronMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(r.cx, 0.002, r.cz);
      m.receiveShadow = true;
      this.group.add(m);
    };

    addTarmacRect(this.layout.pitLaneApron);
    addTarmacRect(this.layout.northConnector);
    addTarmacRect(this.layout.southConnector);
    addTarmacRect(this.layout.provingApron);

    // Connecting paved bridge strip between Drift Pad, Concrete Pad, and Proving Apron
    addTarmacRect({ cx: 142, cz: 45, w: 72, l: 74 });
    addTarmacRect({ cx: 142, cz: -82, w: 76, l: 38 });

    // Circular Open Drift Skidpad Tarmac (x = 142, z = 112, r = 54m)
    const padMesh = new THREE.Mesh(
      new THREE.CircleGeometry(this.layout.driftPadCircle.r, 72),
      apronMat
    );
    padMesh.rotation.x = -Math.PI / 2;
    padMesh.position.set(this.layout.driftPadCircle.cx, 0.003, this.layout.driftPadCircle.cz);
    padMesh.receiveShadow = true;
    this.group.add(padMesh);

    // Low-Grip Polished Concrete Skidpad (x = 142, z = -18, 76m x 102m)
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
      polygonOffsetFactor: -2,
    });
    const cz = this.layout.concreteZone;
    const concreteMesh = new THREE.Mesh(new THREE.PlaneGeometry(cz.w, cz.l), concreteMat);
    concreteMesh.rotation.x = -Math.PI / 2;
    concreteMesh.position.set(cz.cx, 0.007, cz.cz);
    concreteMesh.receiveShadow = true;
    this.group.add(concreteMesh);

    // 3 Authentic FIA Raked Pea-Gravel Runoff Traps (100% opaque for Early-Z!)
    const gravelMat = new THREE.MeshStandardMaterial({
      map: gravelAlbedo,
      normalMap: gravelNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.97,
      metalness: 0.0,
      envMapIntensity: 0.12,
      color: 0xc5bfb6,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    for (const g of this.layout.gravelTraps) {
      const gGeo = new THREE.CircleGeometry(1, 36);
      gGeo.scale(g.rx, g.rz, 1);
      gGeo.rotateX(-Math.PI / 2);
      const gm = new THREE.Mesh(gGeo, gravelMat);
      gm.position.set(g.cx, 0.001, g.cz);
      gm.rotation.y = g.yaw;
      gm.receiveShadow = true;
      this.group.add(gm);
    }
  }

  /**
   * Lit weathered motorsport markings: FIA checkered Start/Finish line, staggered F1/GT starting grid slots,
   * pit lane guide line, concentric Drift Skidpad rings, and Low-Grip Concrete border.
   */
  private buildCircuitMarkings(): void {
    const paintWhite = new THREE.MeshStandardMaterial({
      color: 0xcad0d6,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.10,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    const paintAmber = new THREE.MeshStandardMaterial({
      color: 0xc08624,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.10,
      transparent: true,
      opacity: 0.80,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    const paintRed = new THREE.MeshStandardMaterial({
      color: 0xa62e26,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.10,
      transparent: true,
      opacity: 0.80,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });

    const addRect = (w: number, l: number, x: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.011, z);
      m.receiveShadow = true;
      this.group.add(m);
    };

    const addGroundLabel = (text: string, x: number, z: number, w = 5.8, h = 2.4, tint = '#cbd0d6', rotZ = Math.PI) => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 128;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, 256, 128);
      ctx.fillStyle = tint;
      ctx.font = '700 62px Inter, system-ui, sans-serif';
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
          opacity: 0.76,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -4,
        })
      );
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = rotZ;
      m.position.set(x, 0.013, z);
      m.receiveShadow = true;
      this.group.add(m);
    };

    // 1) FIA Checkered Start/Finish Line directly beneath the Timing Gantry (z = -42)
    const chkCanvas = document.createElement('canvas');
    chkCanvas.width = 512;
    chkCanvas.height = 128;
    const cctx = chkCanvas.getContext('2d')!;
    const sqX = 32;
    const sqY = 64;
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 16; col++) {
        cctx.fillStyle = (row + col) % 2 === 0 ? '#cfd4da' : '#1b1e23';
        cctx.fillRect(col * sqX, row * sqY, sqX, sqY);
      }
    }
    const chkTex = new THREE.CanvasTexture(chkCanvas);
    chkTex.colorSpace = THREE.SRGBColorSpace;
    chkTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const chkLine = new THREE.Mesh(
      new THREE.PlaneGeometry(17.2, 2.1),
      new THREE.MeshStandardMaterial({
        map: chkTex,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.10,
        transparent: true,
        opacity: 0.84,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
      })
    );
    chkLine.rotation.x = -Math.PI / 2;
    chkLine.position.set(0, 0.012, -42);
    chkLine.receiveShadow = true;
    this.group.add(chkLine);

    // Staggered GT Starting Grid Boxes behind Start Line (z = -56..-106)
    for (let slot = 0; slot < 6; slot++) {
      const sx = slot % 2 === 0 ? 3.4 : -3.4;
      const sz = -56 - slot * 8.5;
      addRect(2.6, 0.24, sx, sz + 2.4, paintWhite);
      addRect(0.22, 1.4, sx - 1.2, sz + 1.8, paintWhite);
      addRect(0.22, 1.4, sx + 1.2, sz + 1.8, paintWhite);
    }

    // Main Straight Center Reference Dashes + Pit Lane Amber Guide Line
    for (let z = -30; z <= 165; z += 14) {
      addRect(0.14, 4.6, 0, z, paintWhite);
    }
    addRect(0.24, 210, -16.5, -14, paintAmber);
    addGroundLabel('START', 0, -49.5, 5.4, 2.0);
    addGroundLabel('INFIELD ->', 5.2, 76, 7.2, 2.1, '#d19830');

    // 2) Concentric Motorsport Drift Skidpad Circle (x = 142, z = 112)
    const padX = this.layout.driftPadCircle.cx;
    const padZ = this.layout.driftPadCircle.cz;
    const radii = [16, 30, 46];
    for (let idx = 0; idx < radii.length; idx++) {
      const r = radii[idx];
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.16, r + 0.16, 96),
        idx === 0 ? paintRed : paintWhite
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(padX, 0.012, padZ);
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
    addGroundLabel('DRIFT PAD', padX, padZ - 49, 12, 3.0);

    // 3) Low-Grip Concrete Skidpad Border (x = 142, z = -18)
    const cz = this.layout.concreteZone;
    addRect(cz.w + 0.5, 0.32, cz.cx, cz.cz - cz.l / 2, paintAmber);
    addRect(cz.w + 0.5, 0.32, cz.cx, cz.cz + cz.l / 2, paintAmber);
    addRect(0.32, cz.l, cz.cx - cz.w / 2, cz.cz, paintAmber);
    addRect(0.32, cz.l, cz.cx + cz.w / 2, cz.cz, paintAmber);
    addGroundLabel('LOW GRIP', cz.cx, cz.cz + cz.l / 2 - 5, 11, 2.8, '#cc942d');
  }

  /**
   * Builds the Infield Proving Stunt Zone (Steel Launch Ramp, Suspension Washboard Bumps,
   * Angled Wall-Tap Drift Barrier, Slalom Cones, Crash-Test Blocks & Tire Stacks).
   */
  private buildInfieldProvingZone(
    physicsWorld: PhysicsWorld,
    barrierAlbedo: THREE.Texture,
    barrierNormal: THREE.Texture,
    barrierRough: THREE.Texture,
    curbAlbedo: THREE.Texture,
    curbNormal: THREE.Texture,
    rampAlbedo: THREE.Texture,
    rampNormal: THREE.Texture,
    rampRough: THREE.Texture
  ): void {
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
    const rampMat = new THREE.MeshStandardMaterial({
      map: rampAlbedo,
      normalMap: rampNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: rampRough,
      roughness: 0.58,
      metalness: 0.70,
      envMapIntensity: 0.52,
    });

    // A) Angled Concrete Wall-Tap Drift Barrier (Infield Proving Apron: x = 186, z = -124)
    const testWallLen = 22;
    const testWallQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.26, 0));
    const testWallMesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.2, testWallLen), barrierMat);
    testWallMesh.position.set(186, 0.6, -124);
    testWallMesh.quaternion.copy(testWallQuat);
    testWallMesh.castShadow = true;
    testWallMesh.receiveShadow = true;
    this.group.add(testWallMesh);

    const wallCap = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.14, testWallLen), curbMat);
    wallCap.position.set(0, 0.64, 0);
    testWallMesh.add(wallCap);
    physicsWorld.addStaticBox(0.45, 0.65, testWallLen / 2, 186, 0.65, -124, testWallQuat, false);

    // B) Weathered Industrial Steel Launch Ramp (Infield Proving Apron: x = 114, z = -124)
    const rampW = 7.2;
    const rampLen = 12.0;
    const rampAngle = 0.185;
    const rampThick = 0.45;
    const rampX = 114;
    const rampZ = -124;
    const rampCenterY = Math.sin(rampAngle) * (rampLen * 0.5) - Math.cos(rampAngle) * (rampThick * 0.5);
    const rampQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-rampAngle, 0, 0));

    const rampMesh = new THREE.Mesh(new THREE.BoxGeometry(rampW, rampThick, rampLen), rampMat);
    rampMesh.position.set(rampX, rampCenterY, rampZ);
    rampMesh.quaternion.copy(rampQuat);
    rampMesh.castShadow = true;
    rampMesh.receiveShadow = true;
    this.group.add(rampMesh);

    const rampPeakH = Math.sin(rampAngle) * rampLen;
    const rampBackSupport = new THREE.Mesh(new THREE.BoxGeometry(rampW - 0.1, rampPeakH, 0.6), barrierMat);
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

    // C) Suspension Washboard / Speed Bumps (leading into ramp: x = 114, z = -170 to -144)
    const bumpMat = new THREE.MeshStandardMaterial({
      color: 0xb68728,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 0.16,
    });
    for (let i = 0; i < 5; i++) {
      const bz = -170 + i * 6.5;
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

    // D) Dynamic Knockable Props (Drift Pad Cones, Slalom Cones, Crash Pyramid, Tire Stacks)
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

    // 1) Drift Pad 30m Ring Gate Cones (x = 142, z = 112)
    const padX = this.layout.driftPadCircle.cx;
    const padZ = this.layout.driftPadCircle.cz;
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const cx = padX + Math.cos(ang) * 30;
      const cz = padZ + Math.sin(ang) * 30;
      const mesh = makeConeMesh();
      this.group.add(mesh);
      physicsWorld.addDynamicProp(coneShape, 4.0, mesh, cx, 0.38, cz, 'cone');
    }

    // 2) Low-Grip Concrete Slalom Line (x = 142, z = -56 to +22)
    for (let i = 0; i < 6; i++) {
      const mesh = makeConeMesh();
      this.group.add(mesh);
      physicsWorld.addDynamicProp(coneShape, 4.0, mesh, 142, 0.38, -54 + i * 15, 'cone');
    }

    // 3) Knockable Motorsport Crash-Test Block Pyramid (x = 158, z = -126)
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
        const bx = 158 + (k - (count - 1) * 0.5) * 1.24;
        const bz = -126;
        const m = new THREE.Mesh(blockGeo, (l + k) % 2 === 0 ? blockRedMat : blockWhiteMat);
        m.castShadow = true;
        m.receiveShadow = true;
        this.group.add(m);
        physicsWorld.addDynamicProp(blockShape, 24, m, bx, y, bz, 'block');
      }
    }

    // 4) Stacked Rubber Tire Barriers (Infield corner & proving pad: x = 154, z = -152)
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
      const sx = 150 + stack * 1.05;
      const sz = -152;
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
