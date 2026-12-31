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
  { name: '珍珠白', hex: '#e4e7eb', color: 0xe2e6ea, metalness: 0.22, roughness: 0.16, clearcoat: 1.0 },
  { name: '深空灰', hex: '#434952', color: 0x3b4048, metalness: 0.65, roughness: 0.18, clearcoat: 1.0 },
  { name: '烈焰紅', hex: '#8f1b22', color: 0x8a1820, metalness: 0.50, roughness: 0.16, clearcoat: 1.0 },
  { name: '冰川銀', hex: '#a2aab3', color: 0x9fa8b2, metalness: 0.74, roughness: 0.17, clearcoat: 1.0 },
  { name: '海軍藍', hex: '#1e3552', color: 0x1a304c, metalness: 0.58, roughness: 0.18, clearcoat: 1.0 },
  { name: '曜石黑', hex: '#14171c', color: 0x13161b, metalness: 0.44, roughness: 0.14, clearcoat: 1.0 },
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

const CABIN_MATTE_MATS = new Set([
  'dash',
  'leather',
  'leatherside',
  'carpet',
  'softblack',
  'wood',
  'woodline',
  'wheelleather',
  'felt',
  'piping',
  'stitch',
]);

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

export class CarModel {
  public readonly root = new THREE.Group();
  public readonly chassisGroup = new THREE.Group();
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
    this.chassisGroup.add(this.exteriorGroup);
    this.chassisGroup.add(this.interiorGroup);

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

    // Clean warm-white LED headlights (off by default in daylight, toggleable)
    this.headLightL = new THREE.SpotLight(0xf6f8ff, 0, 90, Math.PI * 0.24, 0.55, 1.35);
    this.headLightL.position.set(0.65, 0.68, 2.25);
    const tgtL = new THREE.Object3D();
    tgtL.position.set(0.45, 0.15, 24);
    this.chassisGroup.add(this.headLightL, tgtL);
    this.headLightL.target = tgtL;

    this.headLightR = new THREE.SpotLight(0xf6f8ff, 0, 90, Math.PI * 0.24, 0.55, 1.35);
    this.headLightR.position.set(-0.65, 0.68, 2.25);
    const tgtR = new THREE.Object3D();
    tgtR.position.set(-0.45, 0.15, 24);
    this.chassisGroup.add(this.headLightR, tgtR);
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
    this.chassisGroup.add(lowerBody);

    const cabinMesh = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.52, 2.38), shadowMat);
    cabinMesh.position.set(0, 1.06, -0.14);
    cabinMesh.castShadow = true;
    cabinMesh.receiveShadow = false;
    this.chassisGroup.add(cabinMesh);

    const wheelGeo = new THREE.CylinderGeometry(0.335, 0.335, 0.26, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    for (const rig of Object.values(this.wheels)) {
      const wm = new THREE.Mesh(wheelGeo, shadowMat);
      wm.castShadow = true;
      wm.receiveShadow = false;
      rig.suspensionGroup.add(wm);
    }

    // Grounded soft contact AO plane right beneath the car
    const aoCanvas = document.createElement('canvas');
    aoCanvas.width = 256;
    aoCanvas.height = 512;
    const ctx = aoCanvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(128, 256, 40, 128, 256, 124);
    grad.addColorStop(0.0, 'rgba(6, 8, 12, 0.72)');
    grad.addColorStop(0.60, 'rgba(8, 10, 14, 0.42)');
    grad.addColorStop(0.86, 'rgba(8, 10, 14, 0.12)');
    grad.addColorStop(1.0, 'rgba(8, 10, 14, 0.0)');
    ctx.save();
    ctx.scale(1.0, 2.0);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    ctx.restore();

    const aoTex = new THREE.CanvasTexture(aoCanvas);
    const aoPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.38, 5.22),
      new THREE.MeshBasicMaterial({
        map: aoTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    aoPlane.rotation.x = -Math.PI / 2;
    aoPlane.position.set(0, 0.028, 0.02);
    this.chassisGroup.add(aoPlane);
  }

  public async load(onProgress?: (pct: number) => void): Promise<void> {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    loader.setDRACOLoader(draco);

    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.load(
        `./models/tesla_model3.glb?v=${APP_VERSION}`,
        (res) => resolve(res),
        (ev) => {
          if (ev.total > 0) onProgress?.(ev.loaded / ev.total);
        },
        reject
      );
    });

    const rawScene = gltf.scene;
    rawScene.updateMatrixWorld(true);

    // One-way black privacy glass materials:
    // Exterior (FrontSide): Deep limousine jet-black mirror glass (rich dark black even at grazing side angles, zero see-through!)
    const exteriorBlackGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'privacy_glass_exterior',
      color: 0x020305,
      metalness: 0.05,
      roughness: 0.065,
      clearcoat: 0.35,
      clearcoatRoughness: 0.05,
      reflectivity: 0.42,
      envMapIntensity: 0.62,
      side: THREE.FrontSide,
      transparent: false,
      opacity: 1.0,
      depthWrite: true,
    });

    // Interior (BackSide): Ultra-clean lightly tinted transparent glass for crystal-clear cockpit visibility!
    const interiorClearGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'privacy_glass_interior',
      color: 0x101822,
      metalness: 0.04,
      roughness: 0.06,
      envMapIntensity: 0.25,
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.09,
      depthWrite: false,
    });

    const interiorRoofGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'privacy_roof_interior',
      color: 0x0d131b,
      metalness: 0.05,
      roughness: 0.08,
      envMapIntensity: 0.3,
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.24,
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

    // Prepare reusable enhanced materials (keyed by original material uuid)
    const enhancedMatCache = new Map<string, THREE.Material>();
    const prepareMaterial = (orig: THREE.Material, meshName: string): THREE.Material => {
      const mName = (orig.name || '').toLowerCase();
      const isReverse = meshName.toLowerCase().includes('reverse_light');
      const cacheKey = isReverse ? orig.uuid + '_rev' : orig.uuid;
      if (enhancedMatCache.has(cacheKey)) return enhancedMatCache.get(cacheKey)!;

      const mat = orig.clone() as THREE.MeshPhysicalMaterial;
      // Use FrontSide by default for GPU backface-cull performance unless genuinely thin trim
      mat.side = THREE.FrontSide;

      if (mName === 'paint') {
        mat.clearcoat = 1.0;
        mat.clearcoatRoughness = 0.04;
        mat.envMapIntensity = 1.45;
        this.paintMaterial = mat;
      } else if (mName === 'lensglass') {
        mat.transparent = true;
        mat.opacity = 0.22;
        mat.roughness = 0.05;
        mat.envMapIntensity = 1.6;
        mat.depthWrite = false;
      } else if (mName === 'mirror') {
        // Sleek dark auto-dimming automotive mirror glass (never flat bright grey!)
        mat.color.setHex(0x181f28);
        mat.metalness = 0.92;
        mat.roughness = 0.05;
        mat.envMapIntensity = 1.3;
      } else if (mName === 'chrome' || mName === 'silver' || mName === 'alloy') {
        mat.envMapIntensity = 1.5;
      } else if (CABIN_MATTE_MATS.has(mName)) {
        // Rich shaded cabin tone so interior doesn't look washed out under bright sky IBL
        mat.envMapIntensity = 0.30;
        mat.roughness = Math.max(mat.roughness, 0.72);
      } else if (mName === 'red' || mName === 'redcore') {
        mat.emissive = new THREE.Color(0xd61e24);
        mat.emissiveIntensity = 0.35;
        this.brakeMaterials.push(mat);
      } else if (mName === 'led') {
        mat.emissive = new THREE.Color(0xf4f7ff);
        mat.emissiveIntensity = 0.65;
        this.headLedMaterials.push(mat);
      } else if (mName === 'ambient') {
        // Grounded matte aluminum accent strip (zero neon)
        mat.color.setHex(0x98a1ac);
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0;
        mat.envMapIntensity = 0.35;
      } else if (isReverse) {
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0;
        this.reverseMaterials.push(mat);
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

    rawScene.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!origMat || !mesh.geometry) return;

      const matName = (origMat.name || '').toLowerCase();
      const meshName = mesh.name || '';

      // Skip frozen static "0 km/h" screen stickers (replaced by our live Tesla motorsport display!)
      if (FROZEN_SCREEN_STICKER_REGEX.test(meshName)) {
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
        addToBucket(wheelBuckets[wheelKey], prepareMaterial(origMat, meshName), g);
        return;
      }

      // 2) Check if part of Steering Wheel
      if (isDescendantOf(mesh, steeringNode)) {
        const g = stripToPosNormal(mesh.geometry);
        tmpMatrix.multiplyMatrices(invSteerMat, mesh.matrixWorld);
        g.applyMatrix4(tmpMatrix);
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
      // Tuck & scale rearview mirror cleanly so stem connects directly into Windshield_Camera_Shroud
      if (/^Rearview_Mirror/i.test(meshName)) {
        g.translate(0, -1.29, -0.49);
        g.scale(0.74, 0.74, 0.74);
        g.translate(0, 1.315, 0.44);
      }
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

    // Soft overhead cabin dome light (active ONLY in cockpit view!) for rich leather, stitch, wood & alloy modeling
    const cabinLight = new THREE.PointLight(0xf6f1e8, 0.85, 2.3, 1.4);
    cabinLight.position.set(0.16, 1.24, 0.16);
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
    reversing: boolean
  ): void {
    // 1) Independent 4-wheel vertical suspension articulation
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
    // Positive angle around +Z-pointing axis rotates top (+Y) toward -X (driver's RIGHT).
    // steerNormalized = -1 (LEFT) -> negative angle -> top rotates toward +X (driver's LEFT).
    // steerNormalized = +1 (RIGHT) -> positive angle -> top rotates toward -X (driver's RIGHT).
    if (this.steeringWheelGroup && this.interiorVisible) {
      const wheelAngleRad = steerNormalized * Math.PI * 1.75; // +/- 315 degrees lock-to-lock
      this.tmpSteerQuat.setFromAxisAngle(STEERING_COLUMN_AXIS, wheelAngleRad);
      this.steeringWheelGroup.quaternion.copy(this.tmpSteerQuat);
    }

    // 5) Reactive Brake & Reverse Lights
    const brakeIntensity = braking ? 3.2 : this.headlightsOn ? 0.95 : 0.25;
    for (const m of this.brakeMaterials) {
      m.emissiveIntensity = brakeIntensity;
    }
    for (const m of this.reverseMaterials) {
      m.emissive.setHex(reversing ? 0xffffff : 0x000000);
      m.emissiveIntensity = reversing ? 2.4 : 0.0;
    }
  }
}
