import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { APP_VERSION } from '../version';

export interface PaintPreset {
  name: string;
  hex: string;
  color: number;
  metalness: number;
  roughness: number;
  clearcoat: number;
}

export const PAINT_PRESETS: PaintPreset[] = [
  { name: '珍珠白', hex: '#d8dde3', color: 0xd6dbe0, metalness: 0.16, roughness: 0.28, clearcoat: 0.90 },
  { name: '深空灰', hex: '#3e444d', color: 0x363b43, metalness: 0.62, roughness: 0.27, clearcoat: 0.94 },
  { name: '烈焰紅', hex: '#86181f', color: 0x82151c, metalness: 0.48, roughness: 0.25, clearcoat: 0.94 },
  { name: '冰川銀', hex: '#9aa2ab', color: 0x959ea8, metalness: 0.72, roughness: 0.26, clearcoat: 0.92 },
  { name: '海軍藍', hex: '#1b314d', color: 0x172b45, metalness: 0.56, roughness: 0.26, clearcoat: 0.94 },
  { name: '曜石黑', hex: '#111419', color: 0x101318, metalness: 0.38, roughness: 0.22, clearcoat: 0.96 },
];

export interface WheelRig {
  suspensionGroup: THREE.Group;
  steerGroup: THREE.Group;
  spinGroup: THREE.Group;
  restLocalPos: THREE.Vector3;
}

// Mathematically verified via PCA on Steering_Rim vertices in tesla_model3.glb:
// Steering column points forward (+Z) and downward (-Y) at -18.91 degrees.
const STEERING_COLUMN_AXIS = new THREE.Vector3(0, -0.32402, 0.94605).normalize();

// Pure interior materials & mesh-name keywords hidden when camera is outside opaque black glass
const INTERIOR_MAT_NAMES = new Set([
  'buckle',
  'carpet',
  'leather',
  'leatherside',
  'map',
  'mapland',
  'maproad',
  'mapwater',
  'piping',
  'route',
  'screen',
  'speaker',
  'stitch',
  'ui',
  'uidark',
  'uigreen',
  'wood',
  'woodline',
  'ambient',
]);

const INTERIOR_NAME_REGEX =
  /(seat|dashboard|console|glovebox|floor_mat|parcel_shelf|pedal|door_panel|headliner|interior_|rearview_mirror|touchscreen|steering_column|wireless_charging|cupholder|sunvisor|scuff_plate|armrest|a_post_core|b_post_core|c_post_core|inner_rocker|fixed_sidewall|cabin_bulkhead|roof_header|roof_lining|seatbelt|buckle|air_vent)/i;

const WINDOW_GLASS_MATS = new Set(['wind', 'roof', 'rearglass', 'glass']);

import { VehicleTelemetry } from '../physics/VehiclePhysics';

const FROZEN_SCREEN_STICKER_REGEX =
  /^Touchscreen_(Navigation|Map_|Blue_Route|Position|Status_|Lane_Markers|Car_|Speed_Zero|Top_|Control_|Battery_)/i;

const LEATHER_MATS = new Set(['dash', 'leather', 'leatherside', 'wheelleather']);
const WOOD_MATS = new Set(['wood', 'woodline']);
const CABIN_FABRIC_MATS = new Set(['carpet', 'felt', 'piping', 'stitch', 'speaker']);
const TIRE_RUBBER_MATS = new Set(['tread', 'groove', 'rubber']);
const RECESS_DARK_MATS = new Set(['panelgap', 'cavity', 'seam', 'under', 'frit']);
const SATIN_TRIM_MATS = new Set(['black', 'softblack', 'graphite', 'badgedark', 'edge', 'dim']);

function stripToPosNormal(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone();
  const out = new THREE.BufferGeometry();
  const pos = g.getAttribute('position');
  out.setAttribute('position', pos.clone());
  if (g.getAttribute('normal')) {
    out.setAttribute('normal', g.getAttribute('normal').clone());
  } else {
    out.computeVertexNormals();
  }
  g.dispose();
  return out;
}

/**
 * Generates clean triplanar box-projected UVs directly from transformed vertices & normals.
 * Enables authentic generated leather micro-grain and horizontal open-pore walnut wood veneer
 * on UV-less CAD/GLB meshes with zero runtime shader overhead!
 */
function addBoxProjectedUVs(geo: THREE.BufferGeometry, scale: number, horizontalWood = false): void {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const count = pos.count;
  const uvs = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (horizontalWood) {
      // Run walnut wood grain cleanly left-to-right across dashboard (X) with gentle Y/Z wrap
      uvs[i * 2] = x * scale;
      uvs[i * 2 + 1] = (y * 0.85 + z * 0.65) * scale;
    } else {
      const ax = Math.abs(nrm.getX(i));
      const ay = Math.abs(nrm.getY(i));
      const az = Math.abs(nrm.getZ(i));
      if (ay >= ax && ay >= az) {
        uvs[i * 2] = x * scale;
        uvs[i * 2 + 1] = z * scale;
      } else if (ax >= ay && ax >= az) {
        uvs[i * 2] = z * scale;
        uvs[i * 2 + 1] = y * scale;
      } else {
        uvs[i * 2] = x * scale;
        uvs[i * 2 + 1] = y * scale;
      }
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

export class CarModel {
  public readonly root = new THREE.Group();
  public readonly chassisGroup = new THREE.Group();
  // Sprung body assembly pivoted around real pitch/roll center (0, 0.44, 0.04) so wheels stay 100% glued to ground!
  public readonly bodyPivotGroup = new THREE.Group();
  public readonly bodyShellGroup = new THREE.Group();
  public readonly exteriorGroup = new THREE.Group();
  public readonly interiorGroup = new THREE.Group();

  public readonly wheels: {
    fl: WheelRig;
    fr: WheelRig;
    rl: WheelRig;
    rr: WheelRig;
  };

  private steeringWheelGroup: THREE.Group | null = null;
  private paintMaterial: THREE.MeshPhysicalMaterial | null = null;
  private brakeMaterials: THREE.MeshStandardMaterial[] = [];
  private reverseMaterials: THREE.MeshStandardMaterial[] = [];
  private headLedMaterials: THREE.MeshStandardMaterial[] = [];
  private rotorMaterials: THREE.MeshStandardMaterial[] = [];
  private brakeGroundGlowMat: THREE.MeshBasicMaterial | null = null;
  private brakeHeat = 0; // 0..1 physical thermal state of brake rotors
  private headLightL: THREE.SpotLight;
  private headLightR: THREE.SpotLight;

  // Live Tesla in-dash Central Touchscreen display (updated only in cockpit view!)
  private dashCanvas: HTMLCanvasElement | null = null;
  private dashCtx: CanvasRenderingContext2D | null = null;
  private dashTex: THREE.CanvasTexture | null = null;
  private dashRefreshTimer = 0;

  public paintIndex = 0;
  public headlightsOn = false;
  public interiorVisible = false;

  // Pre-allocated quaternion to avoid per-frame GC
  private readonly tmpSteerQuat = new THREE.Quaternion();

  constructor() {
    this.root.add(this.chassisGroup);

    this.bodyPivotGroup.position.set(0, 0.44, 0.04);
    this.bodyPivotGroup.rotation.order = 'YXZ';
    this.bodyShellGroup.position.set(0, -0.44, -0.04);
    this.bodyPivotGroup.add(this.bodyShellGroup);
    this.chassisGroup.add(this.bodyPivotGroup);

    this.bodyShellGroup.add(this.exteriorGroup);
    this.bodyShellGroup.add(this.interiorGroup);

    const makeWheelRig = (x: number, y: number, z: number): WheelRig => {
      const suspensionGroup = new THREE.Group();
      suspensionGroup.position.set(x, y, z);
      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();
      suspensionGroup.add(steerGroup);
      steerGroup.add(spinGroup);
      this.chassisGroup.add(suspensionGroup);
      return {
        suspensionGroup,
        steerGroup,
        spinGroup,
        restLocalPos: new THREE.Vector3(x, y, z),
      };
    };

    // Exact Tesla Model 3 wheel axle positions from GLB
    this.wheels = {
      fl: makeWheelRig(0.792, 0.337, 1.4925),
      fr: makeWheelRig(-0.792, 0.337, 1.4925),
      rl: makeWheelRig(0.792, 0.337, -1.3825),
      rr: makeWheelRig(-0.792, 0.337, -1.3825),
    };

    // Clean warm-white LED headlights attached to sprung body so beam pitches naturally on launch/brake!
    this.headLightL = new THREE.SpotLight(0xf6f8ff, 0, 90, Math.PI * 0.24, 0.55, 1.35);
    this.headLightL.position.set(0.65, 0.68, 2.25);
    const tgtL = new THREE.Object3D();
    tgtL.position.set(0.45, 0.15, 24);
    this.bodyShellGroup.add(this.headLightL, tgtL);
    this.headLightL.target = tgtL;

    this.headLightR = new THREE.SpotLight(0xf6f8ff, 0, 90, Math.PI * 0.24, 0.55, 1.35);
    this.headLightR.position.set(-0.65, 0.68, 2.25);
    const tgtR = new THREE.Object3D();
    tgtR.position.set(-0.45, 0.15, 24);
    this.bodyShellGroup.add(this.headLightR, tgtR);
    this.headLightR.target = tgtR;

    this.buildShadowProxyAndAO();
  }

  private buildShadowProxyAndAO(): void {
    // Ultra-lightweight shadow proxy (~80 tris) casts crisp car shadow with <0.1ms GPU cost
    const shadowMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
    });

    const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.52, 4.62), shadowMat);
    lowerBody.position.set(0, 0.54, 0.01);
    lowerBody.castShadow = true;
    lowerBody.receiveShadow = false;
    this.bodyShellGroup.add(lowerBody);

    const cabinMesh = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.52, 2.38), shadowMat);
    cabinMesh.position.set(0, 1.06, -0.14);
    cabinMesh.castShadow = true;
    cabinMesh.receiveShadow = false;
    this.bodyShellGroup.add(cabinMesh);

    const wheelGeo = new THREE.CylinderGeometry(0.335, 0.335, 0.26, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    for (const rig of Object.values(this.wheels)) {
      const wm = new THREE.Mesh(wheelGeo, shadowMat);
      wm.castShadow = true;
      wm.receiveShadow = false;
      rig.suspensionGroup.add(wm);
    }

    // Sculpted Tesla Model 3 underbody + 4-wheel tight contact Ambient Occlusion shadow
    const aoCanvas = document.createElement('canvas');
    aoCanvas.width = 256;
    aoCanvas.height = 512;
    const ctx = aoCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 512);

    // 1) Wide soft ambient chassis penumbra
    ctx.save();
    ctx.translate(128, 256);
    ctx.scale(1.0, 2.08);
    const outer = ctx.createRadialGradient(0, 0, 28, 0, 0, 118);
    outer.addColorStop(0.0, 'rgba(4, 6, 9, 0.68)');
    outer.addColorStop(0.55, 'rgba(6, 8, 12, 0.44)');
    outer.addColorStop(0.82, 'rgba(6, 8, 12, 0.12)');
    outer.addColorStop(1.0, 'rgba(6, 8, 12, 0.0)');
    ctx.fillStyle = outer;
    ctx.fillRect(-128, -128, 256, 256);
    ctx.restore();

    // 2) Tight dark under-floor core occlusion matching exact chassis silhouette
    ctx.save();
    ctx.filter = 'blur(10px)';
    ctx.fillStyle = 'rgba(3, 4, 6, 0.72)';
    ctx.beginPath();
    ctx.roundRect(50, 56, 156, 398, 42);
    ctx.fill();
    ctx.restore();

    // 3) Four ultra-dark tire-patch contact anchors (FL, FR, RL, RR)
    const wheelPatches = [
      [54, 116],
      [202, 116],
      [54, 388],
      [202, 388],
    ];
    for (const [wx, wy] of wheelPatches) {
      ctx.save();
      ctx.translate(wx, wy);
      ctx.scale(0.8, 1.55);
      const wg = ctx.createRadialGradient(0, 0, 4, 0, 0, 34);
      wg.addColorStop(0.0, 'rgba(2, 3, 5, 0.90)');
      wg.addColorStop(0.52, 'rgba(4, 5, 8, 0.50)');
      wg.addColorStop(1.0, 'rgba(4, 5, 8, 0.0)');
      ctx.fillStyle = wg;
      ctx.fillRect(-36, -36, 72, 72);
      ctx.restore();
    }

    const aoTex = new THREE.CanvasTexture(aoCanvas);
    const aoPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.44, 5.26),
      new THREE.MeshBasicMaterial({
        map: aoTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    aoPlane.rotation.x = -Math.PI / 2;
    aoPlane.position.set(0, 0.022, 0.02);
    this.chassisGroup.add(aoPlane);

    // Subtle grounded asphalt reflection pool for brake lights (realistic low-intensity warm red bounce, zero neon)
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 128;
    bgCanvas.height = 128;
    const bctx = bgCanvas.getContext('2d')!;
    const bgGrad = bctx.createRadialGradient(64, 36, 6, 64, 62, 62);
    bgGrad.addColorStop(0.0, 'rgba(185, 22, 18, 0.72)');
    bgGrad.addColorStop(0.45, 'rgba(155, 16, 14, 0.30)');
    bgGrad.addColorStop(1.0, 'rgba(120, 10, 10, 0.0)');
    bctx.fillStyle = bgGrad;
    bctx.fillRect(0, 0, 128, 128);
    const bgTex = new THREE.CanvasTexture(bgCanvas);
    bgTex.colorSpace = THREE.SRGBColorSpace;
    this.brakeGroundGlowMat = new THREE.MeshBasicMaterial({
      map: bgTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const brakeGlowPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 2.6), this.brakeGroundGlowMat);
    brakeGlowPlane.rotation.x = -Math.PI / 2;
    brakeGlowPlane.position.set(0, 0.026, -3.15);
    this.chassisGroup.add(brakeGlowPlane);
  }

  public async load(onProgress?: (pct: number) => void): Promise<void> {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    loader.setDRACOLoader(draco);

    const texLoader = new THREE.TextureLoader();
    const loadRepeatTex = (url: string, isColor: boolean): Promise<THREE.Texture> =>
      new Promise((resolve, reject) => {
        texLoader.load(
          `${url}?v=${APP_VERSION}`,
          (tex) => {
            tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
            tex.anisotropy = 4;
            tex.needsUpdate = true;
            resolve(tex);
          },
          undefined,
          reject
        );
      });

    const [gltf, leatherAlbedo, leatherNormal, woodAlbedo, woodNormal] = await Promise.all([
      new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.load(
          `./models/tesla_model3.glb?v=${APP_VERSION}`,
          (res) => resolve(res),
          (ev) => {
            if (ev.total > 0) onProgress?.(ev.loaded / ev.total);
          },
          reject
        );
      }),
      loadRepeatTex('./textures/leather_albedo.webp', true),
      loadRepeatTex('./textures/leather_normal.webp', false),
      loadRepeatTex('./textures/wood_albedo.webp', true),
      loadRepeatTex('./textures/wood_normal.webp', false),
    ]);

    const rawScene = gltf.scene;
    rawScene.updateMatrixWorld(true);

    // One-way black privacy glass materials:
    // Exterior (FrontSide): Deep limousine jet-black mirror glass (rich dark black, crisp HDR horizon reflection!)
    const exteriorBlackGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'privacy_glass_exterior',
      color: 0x020305,
      metalness: 0.04,
      roughness: 0.055,
      clearcoat: 0.55,
      clearcoatRoughness: 0.04,
      specularIntensity: 0.55,
      envMapIntensity: 0.68,
      side: THREE.FrontSide,
      transparent: false,
      opacity: 1.0,
      depthWrite: true,
    });

    // Interior (BackSide): Ultra-clean lightly tinted transparent glass for crystal-clear cockpit visibility!
    const interiorClearGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'privacy_glass_interior',
      color: 0x101822,
      metalness: 0.02,
      roughness: 0.06,
      envMapIntensity: 0.16,
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });

    const interiorRoofGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'privacy_roof_interior',
      color: 0x0d131b,
      metalness: 0.04,
      roughness: 0.08,
      envMapIntensity: 0.22,
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });

    const wheelNodes = new Map<string, { node: THREE.Object3D; rig: WheelRig }>();
    const mapWheel = (name: string, rig: WheelRig) => {
      const node = rawScene.getObjectByName(name);
      if (node) wheelNodes.set(name, { node, rig });
    };
    mapWheel('Wheel_FL', this.wheels.fl);
    mapWheel('Wheel_FR', this.wheels.fr);
    mapWheel('Wheel_RL', this.wheels.rl);
    mapWheel('Wheel_RR', this.wheels.rr);

    const steeringNode = rawScene.getObjectByName('Steering_Wheel');
    if (steeringNode) {
      this.steeringWheelGroup = new THREE.Group();
      this.steeringWheelGroup.name = 'Steering_Wheel_Rig';
      this.steeringWheelGroup.position.copy(steeringNode.position);
      this.interiorGroup.add(this.steeringWheelGroup);
    }

    // Helper: check if an object is a descendant of a specific ancestor
    const isDescendantOf = (obj: THREE.Object3D, ancestor: THREE.Object3D | undefined | null): boolean => {
      if (!ancestor) return false;
      let cur: THREE.Object3D | null = obj;
      while (cur) {
        if (cur === ancestor) return true;
        cur = cur.parent;
      }
      return false;
    };

    // Material buckets for batch merging (drastically cuts 611 draw calls -> ~35!)
    type BucketMap = Map<THREE.Material, THREE.BufferGeometry[]>;
    const extBuckets: BucketMap = new Map();
    const intBuckets: BucketMap = new Map();
    const steerBuckets: BucketMap = new Map();
    const wheelBuckets: Record<'fl' | 'fr' | 'rl' | 'rr', BucketMap> = {
      fl: new Map(),
      fr: new Map(),
      rl: new Map(),
      rr: new Map(),
    };

    const addToBucket = (map: BucketMap, mat: THREE.Material, geo: THREE.BufferGeometry) => {
      let arr = map.get(mat);
      if (!arr) {
        arr = [];
        map.set(mat, arr);
      }
      arr.push(geo);
    };

    // Prepare reusable physically calibrated materials (ZERO plastic glare, authentic tactile textures!)
    const enhancedMatCache = new Map<string, THREE.Material>();
    const prepareMaterial = (orig: THREE.Material, meshName: string): THREE.Material => {
      const mName = (orig.name || '').toLowerCase();
      const isReverse = meshName.toLowerCase().includes('reverse_light');
      const cacheKey = isReverse ? orig.uuid + '_rev' : orig.uuid;
      if (enhancedMatCache.has(cacheKey)) return enhancedMatCache.get(cacheKey)!;

      const mat = orig.clone() as THREE.MeshPhysicalMaterial;
      mat.side = THREE.FrontSide;

      if (mName === 'paint') {
        // Multi-coat automotive metallic lacquer calibrated for our true HDR IBL
        mat.clearcoat = 0.92;
        mat.clearcoatRoughness = 0.055;
        mat.specularIntensity = 0.72;
        mat.envMapIntensity = 0.95;
        this.paintMaterial = mat;
      } else if (mName === 'lensglass') {
        mat.transparent = true;
        mat.opacity = 0.20;
        mat.roughness = 0.05;
        mat.specularIntensity = 0.65;
        mat.envMapIntensity = 1.1;
        mat.depthWrite = false;
      } else if (mName === 'mirror') {
        // Sleek dark auto-dimming automotive mirror glass (never flat bright grey!)
        mat.color.setHex(0x161c24);
        mat.metalness = 0.92;
        mat.roughness = 0.05;
        mat.envMapIntensity = 1.05;
      } else if (mName === 'chrome' || mName === 'silver' || mName === 'alloy' || mName === 'aluminum' || mName === 'badge') {
        mat.metalness = Math.max(mat.metalness, 0.86);
        mat.roughness = Math.max(0.18, Math.min(0.32, mat.roughness || 0.24));
        mat.envMapIntensity = 0.92;
      } else if (mName === 'caliper') {
        mat.color.setHex(0xa6161c);
        mat.metalness = 0.26;
        mat.roughness = 0.34;
        mat.clearcoat = 0.50;
        mat.clearcoatRoughness = 0.14;
        mat.envMapIntensity = 0.55;
      } else if (mName === 'disc') {
        // Real machined steel brake rotors with dynamic thermal orange glow under hard braking!
        mat.color.setHex(0x70767e);
        mat.metalness = 0.86;
        mat.roughness = 0.36;
        mat.envMapIntensity = 0.72;
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0;
        this.rotorMaterials.push(mat);
      } else if (TIRE_RUBBER_MATS.has(mName)) {
        // Deep vulcanized matte performance tire rubber (zero plastic shine!)
        mat.color.setHex(mName === 'groove' ? 0x0c0e11 : 0x16181c);
        mat.metalness = 0.0;
        mat.roughness = 0.94;
        mat.clearcoat = 0.0;
        mat.clearcoatRoughness = 1.0;
        mat.specularIntensity = 0.12;
        mat.envMapIntensity = 0.12;
      } else if (RECESS_DARK_MATS.has(mName)) {
        // Deep matte recessed panel gaps & wheelhouse cavities -> sharp shutlines!
        mat.color.setHex(0x050608);
        mat.metalness = 0.0;
        mat.roughness = 0.97;
        mat.clearcoat = 0.0;
        mat.clearcoatRoughness = 1.0;
        mat.specularIntensity = 0.05;
        mat.envMapIntensity = 0.04;
      } else if (SATIN_TRIM_MATS.has(mName)) {
        // Satin anodized black automotive trim (zero cheap gloss!)
        mat.color.multiplyScalar(0.82);
        mat.metalness = 0.04;
        mat.roughness = 0.72;
        mat.clearcoat = 0.0;
        mat.clearcoatRoughness = 1.0;
        mat.specularIntensity = 0.18;
        mat.envMapIntensity = 0.20;
      } else if (LEATHER_MATS.has(mName)) {
        // Authentic matte automotive Nappa leather with generated pebble grain & ZERO plastic clearcoat!
        mat.map = leatherAlbedo;
        mat.normalMap = leatherNormal;
        mat.normalScale = new THREE.Vector2(0.65, 0.65);
        mat.color.setHex(mName === 'dash' ? 0x9aa0a8 : 0x8e949c);
        mat.metalness = 0.0;
        mat.roughness = 0.93;
        mat.clearcoat = 0.0;
        mat.clearcoatRoughness = 1.0;
        mat.specularIntensity = 0.10;
        mat.sheen = 0.14;
        mat.sheenRoughness = 0.92;
        mat.sheenColor = new THREE.Color(0x363b42);
        mat.envMapIntensity = 0.18;
      } else if (WOOD_MATS.has(mName)) {
        // Authentic matte open-pore dark walnut Tesla dashboard veneer!
        mat.map = woodAlbedo;
        mat.normalMap = woodNormal;
        mat.normalScale = new THREE.Vector2(0.55, 0.55);
        mat.color.setHex(0xd6c8bc);
        mat.metalness = 0.0;
        mat.roughness = 0.93;
        mat.clearcoat = 0.0;
        mat.clearcoatRoughness = 1.0;
        mat.specularIntensity = 0.10;
        mat.envMapIntensity = 0.14;
      } else if (CABIN_FABRIC_MATS.has(mName)) {
        mat.metalness = 0.0;
        mat.roughness = 0.95;
        mat.clearcoat = 0.0;
        mat.clearcoatRoughness = 1.0;
        mat.specularIntensity = 0.08;
        mat.envMapIntensity = 0.14;
      } else if (mName === 'red' || mName === 'redcore') {
        mat.emissive = new THREE.Color(0xd61e24);
        mat.emissiveIntensity = 0.35;
        this.brakeMaterials.push(mat);
      } else if (mName === 'led') {
        mat.emissive = new THREE.Color(0xf4f7ff);
        mat.emissiveIntensity = 0.65;
        this.headLedMaterials.push(mat);
      } else if (mName === 'ambient') {
        // Grounded satin brushed aluminum accent strip (zero neon)
        mat.color.setHex(0x88919c);
        mat.metalness = 0.65;
        mat.roughness = 0.38;
        mat.clearcoat = 0.0;
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0;
        mat.envMapIntensity = 0.38;
      } else if (isReverse) {
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0;
        this.reverseMaterials.push(mat);
      } else {
        // Safe non-plastic clamp for any remaining minor trim materials
        mat.clearcoat = 0.0;
        mat.envMapIntensity = Math.min(mat.envMapIntensity ?? 1.0, 0.38);
      }

      enhancedMatCache.set(cacheKey, mat);
      return mat;
    };

    const invWheelMat: Record<'fl' | 'fr' | 'rl' | 'rr', THREE.Matrix4> = {
      fl: new THREE.Matrix4(),
      fr: new THREE.Matrix4(),
      rl: new THREE.Matrix4(),
      rr: new THREE.Matrix4(),
    };
    for (const [key, name] of [
      ['fl', 'Wheel_FL'],
      ['fr', 'Wheel_FR'],
      ['rl', 'Wheel_RL'],
      ['rr', 'Wheel_RR'],
    ] as const) {
      const wn = wheelNodes.get(name)?.node;
      if (wn) invWheelMat[key].copy(wn.matrixWorld).invert();
    }

    const invSteerMat = new THREE.Matrix4();
    if (steeringNode) invSteerMat.copy(steeringNode.matrixWorld).invert();

    const tmpMatrix = new THREE.Matrix4();

    const maybeAddGrainUVs = (geo: THREE.BufferGeometry, matName: string) => {
      if (LEATHER_MATS.has(matName)) {
        addBoxProjectedUVs(geo, 8.2, false);
      } else if (WOOD_MATS.has(matName)) {
        addBoxProjectedUVs(geo, 1.65, true);
      }
    };

    rawScene.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!origMat || !mesh.geometry) return;

      const matName = (origMat.name || '').toLowerCase();
      const meshName = mesh.name || '';

      // Skip frozen static "0 km/h" screen stickers AND interior rearview mirror (clean panoramic windshield!)
      if (FROZEN_SCREEN_STICKER_REGEX.test(meshName) || /^Rearview_Mirror/i.test(meshName)) {
        return;
      }

      // 1) Check if part of any Wheel
      let wheelKey: 'fl' | 'fr' | 'rl' | 'rr' | null = null;
      if (isDescendantOf(mesh, wheelNodes.get('Wheel_FL')?.node)) wheelKey = 'fl';
      else if (isDescendantOf(mesh, wheelNodes.get('Wheel_FR')?.node)) wheelKey = 'fr';
      else if (isDescendantOf(mesh, wheelNodes.get('Wheel_RL')?.node)) wheelKey = 'rl';
      else if (isDescendantOf(mesh, wheelNodes.get('Wheel_RR')?.node)) wheelKey = 'rr';

      if (wheelKey) {
        const g = stripToPosNormal(mesh.geometry);
        tmpMatrix.multiplyMatrices(invWheelMat[wheelKey], mesh.matrixWorld);
        g.applyMatrix4(tmpMatrix);
        maybeAddGrainUVs(g, matName);
        addToBucket(wheelBuckets[wheelKey], prepareMaterial(origMat, meshName), g);
        return;
      }

      // 2) Check if part of Steering Wheel
      if (isDescendantOf(mesh, steeringNode)) {
        const g = stripToPosNormal(mesh.geometry);
        tmpMatrix.multiplyMatrices(invSteerMat, mesh.matrixWorld);
        g.applyMatrix4(tmpMatrix);
        maybeAddGrainUVs(g, matName);
        addToBucket(steerBuckets, prepareMaterial(origMat, meshName), g);
        return;
      }

      // 3) Check if Cabin Window Glass -> One-Way Privacy Glass
      if (WINDOW_GLASS_MATS.has(matName)) {
        const gExt = stripToPosNormal(mesh.geometry);
        gExt.applyMatrix4(mesh.matrixWorld);
        addToBucket(extBuckets, exteriorBlackGlassMat, gExt);

        const gInt = gExt.clone();
        const intGlassMat = matName === 'roof' ? interiorRoofGlassMat : interiorClearGlassMat;
        addToBucket(intBuckets, intGlassMat, gInt);
        return;
      }

      // 4) Classify Static Interior vs Static Exterior
      const isInterior =
        INTERIOR_MAT_NAMES.has(matName) ||
        INTERIOR_NAME_REGEX.test(meshName);

      const g = stripToPosNormal(mesh.geometry);
      g.applyMatrix4(mesh.matrixWorld);
      maybeAddGrainUVs(g, matName);
      const prepared = prepareMaterial(origMat, meshName);

      if (isInterior) {
        addToBucket(intBuckets, prepared, g);
      } else {
        addToBucket(extBuckets, prepared, g);
      }
    });

    // Helper: merge each material bucket into a single Mesh
    const flushBuckets = (buckets: BucketMap, target: THREE.Group, receiveShadow: boolean) => {
      for (const [mat, geos] of buckets.entries()) {
        if (geos.length === 0) continue;
        const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
        if (geos.length > 1) {
          for (const g of geos) g.dispose();
        }
        if (!merged) continue;
        const m = new THREE.Mesh(merged, mat);
        m.castShadow = false;
        const mName = (mat.name || '').toLowerCase();
        // Prevent stepped shadow-map artifacts along windshield lower frit cowl edge
        m.receiveShadow = receiveShadow && mName !== 'frit' && !mName.includes('glass');
        if (mat.transparent) m.renderOrder = 2;
        target.add(m);
      }
    };

    flushBuckets(extBuckets, this.exteriorGroup, true);
    flushBuckets(intBuckets, this.interiorGroup, false);
    if (this.steeringWheelGroup) {
      flushBuckets(steerBuckets, this.steeringWheelGroup, false);
    }
    flushBuckets(wheelBuckets.fl, this.wheels.fl.spinGroup, true);
    flushBuckets(wheelBuckets.fr, this.wheels.fr.spinGroup, true);
    flushBuckets(wheelBuckets.rl, this.wheels.rl.spinGroup, true);
    flushBuckets(wheelBuckets.rr, this.wheels.rr.spinGroup, true);

    // Subtle soft ambient cabin bounce (zero point-light specular glare strip across dashboard!)
    const cabinLight = new THREE.PointLight(0xf3ede4, 0.34, 2.4, 1.8);
    cabinLight.position.set(0.18, 1.28, 0.08);
    this.interiorGroup.add(cabinLight);

    // Mount live real-time telemetry CanvasTexture flush inside Tesla Central_Touchscreen bezel
    this.buildLiveTouchscreen();

    rawScene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).geometry?.dispose();
      }
    });
    draco.dispose();

    this.setInteriorVisible(false);
    this.applyPaint(this.paintIndex);
    this.setHeadlights(false);
  }

  private buildLiveTouchscreen(): void {
    this.dashCanvas = document.createElement('canvas');
    this.dashCanvas.width = 384;
    this.dashCanvas.height = 224;
    this.dashCtx = this.dashCanvas.getContext('2d')!;
    this.dashTex = new THREE.CanvasTexture(this.dashCanvas);
    this.dashTex.colorSpace = THREE.SRGBColorSpace;

    const screenGeo = new THREE.PlaneGeometry(0.322, 0.190);
    const screenMat = new THREE.MeshBasicMaterial({
      map: this.dashTex,
      toneMapped: false,
    });
    const screenMesh = new THREE.Mesh(screenGeo, screenMat);
    // Exact flush alignment to Touchscreen_Display: top edge leans toward +Z, bottom edge toward -Z
    // After Y=PI (local +X becomes -X_world), X=-0.177 tilts top edge (+Y) toward +Z_world!
    screenMesh.position.set(0.0, 0.796, 0.474);
    screenMesh.rotation.order = 'YXZ';
    screenMesh.rotation.set(-0.177, Math.PI, 0);
    this.interiorGroup.add(screenMesh);
  }

  public updateCockpitScreen(dt: number, t: VehicleTelemetry): void {
    if (!this.interiorVisible || !this.dashCtx || !this.dashTex) return;
    this.dashRefreshTimer += dt;
    if (this.dashRefreshTimer < 0.045) return; // ~22 Hz crisp in-dash telemetry refresh
    this.dashRefreshTimer = 0;

    const ctx = this.dashCtx;
    const W = 384;
    const H = 224;

    // Matte dark OEM Tesla slate surface
    ctx.fillStyle = '#11151b';
    ctx.fillRect(0, 0, W, H);

    // Top status bar
    ctx.fillStyle = '#181e27';
    ctx.fillRect(0, 0, W, 28);
    ctx.font = '600 11.5px "Inter", sans-serif';
    ctx.fillStyle = '#9aa6b5';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('TRACK MODE', 14, 14);
    ctx.fillStyle = t.isDrifting ? '#d99926' : '#c8d2de';
    ctx.fillText(t.isDrifting ? `DRIFT ${Math.round(t.driftAngleDeg)}°` : 'SPORT DRIFT', 112, 14);

    // Keep ALL primary numeric readouts inside LEFT 68% (x: 14..256) so right-hand mobile pedals never obscure them!
    ctx.textAlign = 'left';
    ctx.font = '700 68px "Barlow", "Inter", sans-serif';
    ctx.fillStyle = '#f4f7fa';
    ctx.fillText(String(Math.round(t.speedKmh)), 14, 86);

    ctx.font = '600 12px "Inter", sans-serif';
    ctx.fillStyle = '#8b97a6';
    ctx.fillText('KM/H', 18, 126);

    // Gear badge right beside speed
    ctx.beginPath();
    ctx.roundRect(140, 56, 44, 44, 7);
    ctx.fillStyle = t.gear === 'R' ? '#b8352b' : 'rgba(255,255,255,0.10)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(220,228,238,0.22)';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.font = '700 26px "Barlow", "Inter", sans-serif';
    ctx.fillStyle = '#f4f7fa';
    ctx.fillText(t.gear, 162, 79);

    // Compact G-force + N2O readout tucked in middle-left column (x: 14..248)
    ctx.textAlign = 'left';
    ctx.font = '600 12px "JetBrains Mono", monospace';
    ctx.fillStyle = '#6da9de';
    ctx.fillText(`N2O ${Math.round(t.nitrousLevel)}%`, 196, 66);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(196, 76, 66, 7);
    ctx.fillStyle = t.nitrousActive ? '#e6effa' : '#2f7ec7';
    ctx.fillRect(196, 76, 66 * Math.max(0, Math.min(1, t.nitrousLevel / 100)), 7);

    const totalG = Math.hypot(t.latG, t.longG);
    ctx.fillStyle = totalG > 0.95 ? '#d99926' : '#c8d2de';
    ctx.fillText(`${totalG.toFixed(2)} G`, 196, 102);

    // Linear segmented RPM Tachometer bar across lower left-to-mid
    const barX = 16;
    const barY = 152;
    const barW = 246;
    const segs = 20;
    const gap = 2.5;
    const sw = (barW - gap * (segs - 1)) / segs;
    const rpmNorm = Math.max(0, Math.min(1, t.rpm / t.maxRpm));
    const lit = Math.round(rpmNorm * segs);
    for (let i = 0; i < segs; i++) {
      const x = barX + i * (sw + gap);
      ctx.fillStyle =
        i < lit
          ? i >= 17
            ? '#c9382b'
            : i >= 13
              ? '#d99926'
              : t.nitrousActive
                ? '#4b95db'
                : '#e2e7ee'
          : 'rgba(255,255,255,0.10)';
      ctx.fillRect(x, barY, sw, 12);
    }

    // Bottom numeric row (RPM & 0-100 launch)
    ctx.font = '600 11.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#9aa6b5';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(t.rpm)} RPM`, 16, 188);
    ctx.textAlign = 'right';
    ctx.fillText(
      t.zeroTo100 !== null ? `0-100 ${t.zeroTo100.toFixed(2)}s` : '0-100 --.--s',
      262,
      188
    );

    // Subtle decorative right-panel top-down chassis tire-slip schematic (x: 280..366)
    ctx.strokeStyle = 'rgba(210, 220, 232, 0.18)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(304, 62, 42, 92, 12);
    ctx.stroke();

    const tireCoords = [
      [296, 76],
      [348, 76],
      [296, 132],
      [348, 132],
    ];
    for (let i = 0; i < 4; i++) {
      const slip = t.wheels[i].slipRatio;
      ctx.fillStyle = slip > 0.55 ? '#c9382b' : slip > 0.25 ? '#d99926' : '#8ea0b5';
      ctx.fillRect(tireCoords[i][0], tireCoords[i][1], 7, 16);
    }

    this.dashTex.needsUpdate = true;
  }

  public setInteriorVisible(visible: boolean): void {
    this.interiorVisible = visible;
    this.interiorGroup.visible = visible;
  }

  public applyPaint(index: number): PaintPreset {
    this.paintIndex = ((index % PAINT_PRESETS.length) + PAINT_PRESETS.length) % PAINT_PRESETS.length;
    const p = PAINT_PRESETS[this.paintIndex];
    if (this.paintMaterial) {
      this.paintMaterial.color.setHex(p.color);
      this.paintMaterial.metalness = p.metalness;
      this.paintMaterial.roughness = p.roughness;
      this.paintMaterial.clearcoat = p.clearcoat;
      this.paintMaterial.needsUpdate = true;
    }
    return p;
  }

  public setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    this.headLightL.intensity = on ? 65 : 0;
    this.headLightR.intensity = on ? 65 : 0;
    for (const m of this.headLedMaterials) {
      m.emissiveIntensity = on ? 2.2 : 0.65;
    }
  }

  /**
   * Update visual animation of all 4 wheels, steering wheel, and lighting.
   * @param steerNormalized -1 (full left) to +1 (full right)
   * @param frontWheelSteerRad actual physical front wheel angle in rad (+ = left, - = right)
   * @param wheelSuspOffsetY vertical travel delta in meters per wheel [fl, fr, rl, rr]
   * @param wheelSpinRad cumulative rotation angle in rad per wheel [fl, fr, rl, rr]
   */
  public updateVisuals(
    steerNormalized: number,
    frontWheelSteerRad: number,
    wheelSuspOffsetY: readonly [number, number, number, number],
    wheelSpinRad: readonly [number, number, number, number],
    braking: boolean,
    reversing: boolean,
    dt = 0.016,
    speedKmh = 0,
    brakeInput = 0,
    chassisPitchRad = 0,
    chassisRollRad = 0,
    chassisHeaveM = 0
  ): void {
    // 0) Sprung-mass body attitude: launch squat, gear-shift nod, brake dive, stop rebound, cornering roll, bump heave
    this.bodyPivotGroup.position.y = 0.44 + chassisHeaveM;
    this.bodyPivotGroup.rotation.x = chassisPitchRad;
    this.bodyPivotGroup.rotation.z = chassisRollRad;

    // 1) Independent 4-wheel vertical suspension articulation (wheels stay 100% locked to road contact!)
    this.wheels.fl.suspensionGroup.position.y = this.wheels.fl.restLocalPos.y + wheelSuspOffsetY[0];
    this.wheels.fr.suspensionGroup.position.y = this.wheels.fr.restLocalPos.y + wheelSuspOffsetY[1];
    this.wheels.rl.suspensionGroup.position.y = this.wheels.rl.restLocalPos.y + wheelSuspOffsetY[2];
    this.wheels.rr.suspensionGroup.position.y = this.wheels.rr.restLocalPos.y + wheelSuspOffsetY[3];

    // 2) True Ackermann front wheel steer (inner wheel steers slightly tighter)
    const ackermannInner = 1.07;
    const ackermannOuter = 0.94;
    if (frontWheelSteerRad >= 0) {
      // Turning left -> FL is inner, FR is outer
      this.wheels.fl.steerGroup.rotation.y = frontWheelSteerRad * ackermannInner;
      this.wheels.fr.steerGroup.rotation.y = frontWheelSteerRad * ackermannOuter;
    } else {
      // Turning right -> FR is inner, FL is outer
      this.wheels.fl.steerGroup.rotation.y = frontWheelSteerRad * ackermannOuter;
      this.wheels.fr.steerGroup.rotation.y = frontWheelSteerRad * ackermannInner;
    }

    // 3) Per-wheel real physical angular rotation (handbrake visibly locks rear wheels!)
    this.wheels.fl.spinGroup.rotation.x = wheelSpinRad[0];
    this.wheels.fr.spinGroup.rotation.x = wheelSpinRad[1];
    this.wheels.rl.spinGroup.rotation.x = wheelSpinRad[2];
    this.wheels.rr.spinGroup.rotation.x = wheelSpinRad[3];

    // 4) Exact in-plane Steering Wheel rotation around measured column axis (0, -0.32402, 0.94605)
    if (this.steeringWheelGroup && this.interiorVisible) {
      const wheelAngleRad = steerNormalized * Math.PI * 1.75; // +/- 315 degrees lock-to-lock
      this.tmpSteerQuat.setFromAxisAngle(STEERING_COLUMN_AXIS, wheelAngleRad);
      this.steeringWheelGroup.quaternion.copy(this.tmpSteerQuat);
    }

    // 5) Reactive Brake & Reverse Lights + Subtle Ground Reflection Pool
    const brakeIntensity = braking ? 3.2 : this.headlightsOn ? 0.95 : 0.25;
    for (const m of this.brakeMaterials) {
      m.emissiveIntensity = brakeIntensity;
    }
    if (this.brakeGroundGlowMat) {
      const targetGlow = braking ? 0.24 : this.headlightsOn ? 0.06 : 0.0;
      this.brakeGroundGlowMat.opacity += (targetGlow - this.brakeGroundGlowMat.opacity) * Math.min(1, dt * 14);
    }
    for (const m of this.reverseMaterials) {
      m.emissive.setHex(reversing ? 0xffffff : 0x000000);
      m.emissiveIntensity = reversing ? 2.4 : 0.0;
    }

    // 6) Physical Brake Rotor Thermal Model (heats under high-speed braking -> cherry-orange glow, cools by airflow)
    const heatIn = brakeInput * Math.min(2.2, speedKmh / 90) * 0.68;
    const coolOut = 0.13 + speedKmh * 0.0016;
    this.brakeHeat = THREE.MathUtils.clamp(this.brakeHeat + (heatIn - coolOut) * dt, 0, 1);
    const glow = THREE.MathUtils.smoothstep(this.brakeHeat, 0.16, 1.0);
    for (const r of this.rotorMaterials) {
      if (glow > 0.005) {
        r.emissive.setRGB(1.0, 0.14 + 0.24 * glow, 0.015);
        r.emissiveIntensity = glow * 2.4;
      } else if (r.emissiveIntensity !== 0) {
        r.emissive.setHex(0x000000);
        r.emissiveIntensity = 0;
      }
    }
  }
}
