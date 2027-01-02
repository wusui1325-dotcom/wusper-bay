import * as THREE from 'three';
import { VehicleTelemetry } from '../physics/VehiclePhysics';
import { APP_VERSION } from '../version';

const MAX_RIBBON_QUADS = 460; // Per wheel (~240-340m of continuous unbroken drift tracks per wheel!)
const MAX_SMOKE = 360;
const MAX_DEBRIS = 144;
const MAX_SPARKS = 128;
const MAX_N2O = 48;

interface SmokeState {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  rot: number;
  rotSpeed: number;
  tile: number;
  baseAlpha: number;
  // True per-particle physical RGB tint (cool white-silver rubber smoke, chalk concrete, grey stone mist, dark turf, brake dust)
  r: number;
  g: number;
  b: number;
  // Vertical thermal acceleration (+ rises for hot tire smoke, - settles for heavy gravel/grass dust!)
  buoyancy: number;
  drag: number;
  contrast: number; // Self-shadow billow depth (higher for dense rubber smoke, softer for thin mist)
}

interface DebrisState {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  spinSpeed: number;
  r: number;
  g: number;
  b: number;
}

interface SparkState {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  scale: number;
}

interface N2OState {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  scale: number;
}

/**
 * Continuous connected tire-track ribbon mesh for a single wheel.
 * Draws seamless curved rubber strips mapped with real tire tread grooves,
 * smooth alpha entry/exit feathering, and automatic per-surface tinting.
 */
class WheelSkidRibbon {
  public readonly mesh: THREE.Mesh;

  private readonly geo: THREE.BufferGeometry;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colAlphaAttr: THREE.BufferAttribute;

  private quadCursor = 0;
  private hasPrev = false;
  private prevCenter = new THREE.Vector3();
  private prevLeft = new THREE.Vector3();
  private prevRight = new THREE.Vector3();
  private prevV = 0;
  private prevAlpha = 0;
  private prevR = 0.06;
  private prevG = 0.065;
  private prevB = 0.075;

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly currLeft = new THREE.Vector3();
  private readonly currRight = new THREE.Vector3();

  constructor(material: THREE.ShaderMaterial) {
    const vertCount = MAX_RIBBON_QUADS * 6;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colAlphas = new Float32Array(vertCount * 4);

    this.geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.uvAttr = new THREE.BufferAttribute(uvs, 2);
    this.colAlphaAttr = new THREE.BufferAttribute(colAlphas, 4);

    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAlphaAttr.setUsage(THREE.DynamicDrawUsage);

    this.geo.setAttribute('position', this.posAttr);
    this.geo.setAttribute('uv', this.uvAttr);
    this.geo.setAttribute('aColorAlpha', this.colAlphaAttr);

    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  public breakStroke(): void {
    this.hasPrev = false;
  }

  public clear(): void {
    this.hasPrev = false;
    this.quadCursor = 0;
    this.prevV = 0;
    (this.colAlphaAttr.array as Float32Array).fill(0);
    (this.posAttr.array as Float32Array).fill(0);
    this.posAttr.needsUpdate = true;
    this.colAlphaAttr.needsUpdate = true;
  }

  public appendPoint(
    contact: THREE.Vector3,
    normal: THREE.Vector3,
    travelDirX: number,
    travelDirZ: number,
    halfWidth: number,
    alpha: number,
    r: number,
    g: number,
    b: number
  ): void {
    const px = contact.x + normal.x * 0.015;
    const py = contact.y + normal.y * 0.015;
    const pz = contact.z + normal.z * 0.015;

    if (!this.hasPrev) {
      this.tmpDir.set(travelDirX, 0, travelDirZ);
      if (this.tmpDir.lengthSq() < 1e-4) return;
      this.tmpDir.normalize();
      this.tmpSide.crossVectors(normal, this.tmpDir).normalize();

      this.prevCenter.set(px, py, pz);
      this.prevLeft.set(px + this.tmpSide.x * halfWidth, py + this.tmpSide.y * halfWidth, pz + this.tmpSide.z * halfWidth);
      this.prevRight.set(px - this.tmpSide.x * halfWidth, py - this.tmpSide.y * halfWidth, pz - this.tmpSide.z * halfWidth);
      this.prevAlpha = 0;
      this.prevR = r;
      this.prevG = g;
      this.prevB = b;
      this.hasPrev = true;
      return;
    }

    const dx = px - this.prevCenter.x;
    const dy = py - this.prevCenter.y;
    const dz = pz - this.prevCenter.z;
    const dist = Math.hypot(dx, dy, dz);

    if (dist < 0.16) return;
    if (dist > 4.5) {
      this.hasPrev = false;
      return;
    }

    this.tmpDir.set(dx / dist, dy / dist, dz / dist);
    this.tmpSide.crossVectors(normal, this.tmpDir);
    if (this.tmpSide.lengthSq() < 1e-5) {
      this.tmpSide.set(1, 0, 0);
    } else {
      this.tmpSide.normalize();
    }

    this.currLeft.set(px + this.tmpSide.x * halfWidth, py + this.tmpSide.y * halfWidth, pz + this.tmpSide.z * halfWidth);
    this.currRight.set(px - this.tmpSide.x * halfWidth, py - this.tmpSide.y * halfWidth, pz - this.tmpSide.z * halfWidth);

    const nextV = this.prevV + dist * 0.62;
    const baseVert = this.quadCursor * 6;
    const pArr = this.posAttr.array as Float32Array;
    const uArr = this.uvAttr.array as Float32Array;
    const cArr = this.colAlphaAttr.array as Float32Array;

    const writeVert = (
      slot: number,
      vPos: THREE.Vector3,
      u: number,
      v: number,
      cr: number,
      cg: number,
      cb: number,
      ca: number
    ) => {
      const p3 = slot * 3;
      pArr[p3] = vPos.x;
      pArr[p3 + 1] = vPos.y;
      pArr[p3 + 2] = vPos.z;
      const u2 = slot * 2;
      uArr[u2] = u;
      uArr[u2 + 1] = v;
      const c4 = slot * 4;
      cArr[c4] = cr;
      cArr[c4 + 1] = cg;
      cArr[c4 + 2] = cb;
      cArr[c4 + 3] = ca;
    };

    writeVert(baseVert + 0, this.prevLeft, 0, this.prevV, this.prevR, this.prevG, this.prevB, this.prevAlpha);
    writeVert(baseVert + 1, this.prevRight, 1, this.prevV, this.prevR, this.prevG, this.prevB, this.prevAlpha);
    writeVert(baseVert + 2, this.currRight, 1, nextV, r, g, b, alpha);

    writeVert(baseVert + 3, this.prevLeft, 0, this.prevV, this.prevR, this.prevG, this.prevB, this.prevAlpha);
    writeVert(baseVert + 4, this.currRight, 1, nextV, r, g, b, alpha);
    writeVert(baseVert + 5, this.currLeft, 0, nextV, r, g, b, alpha);

    for (let k = 1; k <= 8; k++) {
      const fadeIdx = (this.quadCursor + k) % MAX_RIBBON_QUADS;
      const scale = (k - 1) / 8;
      const fv = fadeIdx * 6;
      for (let m = 0; m < 6; m++) {
        cArr[(fv + m) * 4 + 3] *= scale;
      }
    }

    this.quadCursor = (this.quadCursor + 1) % MAX_RIBBON_QUADS;
    this.prevCenter.set(px, py, pz);
    this.prevLeft.copy(this.currLeft);
    this.prevRight.copy(this.currRight);
    this.prevV = nextV;
    this.prevAlpha = alpha;
    this.prevR = r;
    this.prevG = g;
    this.prevB = b;

    this.posAttr.needsUpdate = true;
    this.uvAttr.needsUpdate = true;
    this.colAlphaAttr.needsUpdate = true;
  }
}

export class VehicleEffects {
  public readonly group = new THREE.Group();

  // 1) 4 Continuous Connected Tire-Tread Skid Ribbons (FL, FR, RL, RR)
  private readonly ribbons: [WheelSkidRibbon, WheelSkidRibbon, WheelSkidRibbon, WheelSkidRibbon];
  private readonly ribbonMat: THREE.ShaderMaterial;

  // 2) Multi-Surface Volumetric Tire Smoke / Brake Dust / Stone Mist (Single GPU-billboarded Instanced Draw!)
  private readonly smokeMesh: THREE.Mesh;
  private readonly smokeMat: THREE.ShaderMaterial;
  private readonly smokeCenterScaleAttr: THREE.InstancedBufferAttribute;
  private readonly smokeParamsAttr: THREE.InstancedBufferAttribute;
  private readonly smokeColorAttr: THREE.InstancedBufferAttribute;
  private readonly smokes: SmokeState[] = [];
  private smokeCursor = 0;
  private smokeCoreTimer = 0;
  private smokeBillowTimer = 0;
  private brakeDustTimer = 0;

  // 3) Surface-Aware 3D Debris Pool: Black Rubber Marbles | Crushed Grey Gravel Stones | Shredded Green Grass & Damp Soil
  private readonly debrisInstanced: THREE.InstancedMesh;
  private readonly debris: DebrisState[] = [];
  private debrisCursor = 0;
  private debrisTimer = 0;

  // 4) Incandescent Cooling Metallic Collision Sparks
  private readonly sparkInstanced: THREE.InstancedMesh;
  private readonly sparks: SparkState[] = [];
  private sparkCursor = 0;

  // 5) Grounded High-Temperature N2O Exhaust Plume (Realistic amber-white combustion, ZERO neon)
  private readonly n2oInstanced: THREE.InstancedMesh;
  private readonly n2os: N2OState[] = [];
  private n2oCursor = 0;
  private n2oTimer = 0;

  // Scratch math objects (ZERO per-frame GC!)
  private readonly dummy = new THREE.Object3D();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpLeft = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly zeroScale = new THREE.Vector3(0, 0, 0);

  constructor() {
    const texLoader = new THREE.TextureLoader();

    const tireMarkTex = texLoader.load(`./textures/tire_mark.webp?v=${APP_VERSION}`);
    tireMarkTex.colorSpace = THREE.SRGBColorSpace;
    tireMarkTex.wrapS = THREE.ClampToEdgeWrapping;
    tireMarkTex.wrapT = THREE.RepeatWrapping;
    tireMarkTex.anisotropy = 4;

    const smokeAtlasTex = texLoader.load(`./textures/smoke_atlas.webp?v=${APP_VERSION}`);
    smokeAtlasTex.colorSpace = THREE.SRGBColorSpace;
    smokeAtlasTex.wrapS = THREE.ClampToEdgeWrapping;
    smokeAtlasTex.wrapT = THREE.ClampToEdgeWrapping;

    // =========================================================================
    // 1) CONTINUOUS TIRE TREAD RIBBONS (4 wheels)
    // =========================================================================
    this.ribbonMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: tireMarkTex },
        uFogColor: { value: new THREE.Color(0xc9d3dd) },
        uFogNear: { value: 420.0 },
        uFogFar: { value: 1480.0 },
      },
      vertexShader: `
        attribute vec4 aColorAlpha;
        varying vec2 vUv;
        varying vec4 vColAlpha;
        varying float vDepth;
        void main() {
          vUv = uv;
          vColAlpha = aColorAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vDepth = -mvPos.z;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying vec2 vUv;
        varying vec4 vColAlpha;
        varying float vDepth;
        void main() {
          if (vColAlpha.a < 0.004) discard;
          vec4 tex = texture2D(uMap, vUv);
          float a = tex.a * vColAlpha.a;
          if (a < 0.008) discard;
          vec3 col = mix(vColAlpha.rgb, vColAlpha.rgb * (0.72 + 0.55 * tex.rgb), 0.55);
          float fogFactor = smoothstep(uFogNear, uFogFar, vDepth);
          col = mix(col, uFogColor, fogFactor * 0.85);
          gl_FragColor = vec4(col, a * (1.0 - fogFactor * 0.7));
        }
      `,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -2,
    });

    this.ribbons = [
      new WheelSkidRibbon(this.ribbonMat),
      new WheelSkidRibbon(this.ribbonMat),
      new WheelSkidRibbon(this.ribbonMat),
      new WheelSkidRibbon(this.ribbonMat),
    ];
    for (const r of this.ribbons) this.group.add(r.mesh);

    // =========================================================================
    // 2) TRUE PER-SURFACE VOLUMETRIC TIRE SMOKE & MIST (Single GPU Instanced Draw!)
    //    Asphalt = dense cool white-silver rubber smoke (ZERO yellow sand!)
    //    Concrete = chalky grey-white smoke | Gravel = low mineral stone mist | Grass = subtle dark turf mist
    // =========================================================================
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const smokeGeo = new THREE.InstancedBufferGeometry();
    smokeGeo.index = baseQuad.index;
    smokeGeo.attributes.position = baseQuad.attributes.position;
    smokeGeo.attributes.uv = baseQuad.attributes.uv;
    smokeGeo.instanceCount = MAX_SMOKE;

    const csArr = new Float32Array(MAX_SMOKE * 4);
    const prArr = new Float32Array(MAX_SMOKE * 4);
    const colArr = new Float32Array(MAX_SMOKE * 4);
    this.smokeCenterScaleAttr = new THREE.InstancedBufferAttribute(csArr, 4);
    this.smokeParamsAttr = new THREE.InstancedBufferAttribute(prArr, 4);
    this.smokeColorAttr = new THREE.InstancedBufferAttribute(colArr, 4);
    this.smokeCenterScaleAttr.setUsage(THREE.DynamicDrawUsage);
    this.smokeParamsAttr.setUsage(THREE.DynamicDrawUsage);
    this.smokeColorAttr.setUsage(THREE.DynamicDrawUsage);
    smokeGeo.setAttribute('iCenterScale', this.smokeCenterScaleAttr);
    smokeGeo.setAttribute('iParams', this.smokeParamsAttr);
    smokeGeo.setAttribute('iColor', this.smokeColorAttr);

    this.smokeMat = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: smokeAtlasTex },
        uSunTint: { value: new THREE.Color(0xf8fafd) },
        uSkyShadow: { value: new THREE.Color(0x6d798b) },
        uFogColor: { value: new THREE.Color(0xc9d3dd) },
        uFogNear: { value: 420.0 },
        uFogFar: { value: 1480.0 },
      },
      vertexShader: `
        attribute vec4 iCenterScale;
        attribute vec4 iParams;
        attribute vec4 iColor;
        varying vec2 vUv;
        varying vec2 vLocalUv;
        varying float vAlpha;
        varying vec4 vTint;
        varying float vDepth;

        void main() {
          float scale = iCenterScale.w;
          float alpha = iParams.y;
          if (scale <= 0.001 || alpha <= 0.002) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            vUv = vec2(0.0);
            vLocalUv = vec2(0.5);
            vTint = vec4(1.0);
            vDepth = 0.0;
            return;
          }

          float rot = iParams.x;
          float c = cos(rot);
          float s = sin(rot);
          vec2 rotated = vec2(
            position.x * c - position.y * s,
            position.x * s + position.y * c
          ) * scale;

          vec4 mvCenter = modelViewMatrix * vec4(iCenterScale.xyz, 1.0);
          mvCenter.xy += rotated;
          vDepth = -mvCenter.z;
          gl_Position = projectionMatrix * mvCenter;

          float tile = floor(iParams.z + 0.5);
          float col = mod(tile, 2.0);
          float row = floor(tile * 0.5);
          vUv = vec2((col + uv.x) * 0.5, (row + uv.y) * 0.5);
          vLocalUv = uv;
          vAlpha = alpha;
          vTint = iColor;
        }
      `,
      fragmentShader: `
        uniform sampler2D uAtlas;
        uniform vec3 uSunTint;
        uniform vec3 uSkyShadow;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;

        varying vec2 vUv;
        varying vec2 vLocalUv;
        varying float vAlpha;
        varying vec4 vTint;
        varying float vDepth;

        void main() {
          if (vAlpha <= 0.003) discard;
          vec4 samp = texture2D(uAtlas, vUv);
          // Enhance wispy billowing definition along cloud curls
          float density = smoothstep(0.04, 0.88, samp.a);
          float a = density * vAlpha;
          if (a <= 0.006) discard;

          // Physical two-tone volumetric self-shading: bright sun-lit crown vs cool ambient core underside
          float contrast = vTint.w;
          float billowFold = clamp((samp.r - 0.52) * 1.35 + vLocalUv.y * 0.68, 0.0, 1.0);
          vec3 shadowCol = vTint.rgb * mix(vec3(0.76), uSkyShadow * 0.92, contrast);
          vec3 litCol = vTint.rgb * uSunTint;
          vec3 shaded = mix(shadowCol, litCol, billowFold);

          float fogFactor = smoothstep(uFogNear, uFogFar, vDepth);
          vec3 finalCol = mix(shaded, uFogColor, fogFactor * 0.72);
          // Soft near-camera fade so cockpit/chase camera never clips harshly through a quad
          float nearFade = smoothstep(1.1, 2.8, vDepth);
          gl_FragColor = vec4(finalCol, a * nearFade * (1.0 - fogFactor * 0.65));
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.smokeMesh = new THREE.Mesh(smokeGeo, this.smokeMat);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.renderOrder = 3;
    this.group.add(this.smokeMesh);

    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokes.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        startScale: 1,
        endScale: 2,
        rot: 0,
        rotSpeed: 0,
        tile: i & 3,
        baseAlpha: 0.5,
        r: 0.94,
        g: 0.96,
        b: 0.99,
        buoyancy: 0.35,
        drag: 1.55,
        contrast: 0.8,
      });
    }

    // =========================================================================
    // 3) MULTI-SURFACE 3D DEBRIS (Black Rubber Marbles | Grey Gravel Stones | Green Grass & Dark Soil)
    // =========================================================================
    const debrisGeo = new THREE.DodecahedronGeometry(0.014, 0);
    const debrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.16,
    });
    this.debrisInstanced = new THREE.InstancedMesh(debrisGeo, debrisMat, MAX_DEBRIS);
    this.debrisInstanced.frustumCulled = false;
    this.dummy.scale.copy(this.zeroScale);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisInstanced.setMatrixAt(i, this.dummy.matrix);
      this.debrisInstanced.setColorAt(i, this.tmpColor.setHex(0x181a1e));
      this.debris.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.35,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        spinSpeed: 10,
        r: 0.1,
        g: 0.1,
        b: 0.12,
      });
    }
    this.debrisInstanced.instanceMatrix.needsUpdate = true;
    if (this.debrisInstanced.instanceColor) this.debrisInstanced.instanceColor.needsUpdate = true;
    this.group.add(this.debrisInstanced);

    // =========================================================================
    // 4) MULTI-STAGE INCANDESCENT METALLIC COLLISION SPARKS
    // =========================================================================
    const sparkGeo = new THREE.BoxGeometry(0.026, 0.026, 0.28);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sparkInstanced = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    this.sparkInstanced.frustumCulled = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
      this.sparkInstanced.setColorAt(i, this.tmpColor.setHex(0xffd27a));
      this.sparks.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.4,
        scale: 1,
      });
    }
    this.sparkInstanced.instanceMatrix.needsUpdate = true;
    if (this.sparkInstanced.instanceColor) this.sparkInstanced.instanceColor.needsUpdate = true;
    this.group.add(this.sparkInstanced);

    // =========================================================================
    // 5) REALISTIC HIGH-TEMP N2O COMBUSTION PLUME (Warm white-amber, ZERO neon!)
    // =========================================================================
    const n2oGeo = new THREE.ConeGeometry(0.085, 0.46, 8);
    n2oGeo.rotateX(-Math.PI / 2);
    const n2oMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.n2oInstanced = new THREE.InstancedMesh(n2oGeo, n2oMat, MAX_N2O);
    this.n2oInstanced.frustumCulled = false;
    for (let i = 0; i < MAX_N2O; i++) {
      this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
      this.n2oInstanced.setColorAt(i, this.tmpColor.setHex(0xffe7c2));
      this.n2os.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.12,
        scale: 1,
      });
    }
    this.n2oInstanced.instanceMatrix.needsUpdate = true;
    if (this.n2oInstanced.instanceColor) this.n2oInstanced.instanceColor.needsUpdate = true;
    this.group.add(this.n2oInstanced);
  }

  /**
   * Synchronize atmospheric light tinting while keeping asphalt rubber smoke crisp cool-white (never muddy yellow!).
   */
  public setLighting(sunColorHex: number, fogColorHex: number, fogNear: number, fogFar: number, isGolden: boolean): void {
    const sunCol = new THREE.Color(sunColorHex);
    // Keep daylight smoke clean silver-white; even in Golden Hour only impart a delicate natural rim warmth
    const litTint = isGolden
      ? new THREE.Color(0xfaf4eb).lerp(sunCol, 0.22)
      : new THREE.Color(0xf8fafd);
    const skyShadow = isGolden ? new THREE.Color(0x7c7b82) : new THREE.Color(0x6d798b);

    this.smokeMat.uniforms.uSunTint.value.copy(litTint);
    this.smokeMat.uniforms.uSkyShadow.value.copy(skyShadow);
    this.smokeMat.uniforms.uFogColor.value.setHex(fogColorHex);
    this.smokeMat.uniforms.uFogNear.value = fogNear;
    this.smokeMat.uniforms.uFogFar.value = fogFar;

    this.ribbonMat.uniforms.uFogColor.value.setHex(fogColorHex);
    this.ribbonMat.uniforms.uFogNear.value = fogNear;
    this.ribbonMat.uniforms.uFogFar.value = fogFar;
  }

  private spawnSmoke(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    startScale: number,
    endScale: number,
    baseAlpha: number,
    r: number,
    g: number,
    b: number,
    buoyancy: number,
    drag: number,
    contrast: number
  ): void {
    const p = this.smokes[this.smokeCursor];
    this.smokeCursor = (this.smokeCursor + 1) % MAX_SMOKE;
    p.active = true;
    p.pos.set(px, py, pz);
    p.vel.set(vx, vy, vz);
    p.age = 0;
    p.maxAge = maxAge;
    p.startScale = startScale;
    p.endScale = endScale;
    p.rot = Math.random() * Math.PI * 2;
    p.rotSpeed = (Math.random() - 0.5) * 1.55;
    p.tile = Math.floor(Math.random() * 4);
    p.baseAlpha = baseAlpha;
    p.r = r;
    p.g = g;
    p.b = b;
    p.buoyancy = buoyancy;
    p.drag = drag;
    p.contrast = contrast;
  }

  private spawnDebris(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    scaleX: number,
    scaleY: number,
    scaleZ: number,
    r: number,
    g: number,
    b: number,
    maxAge: number
  ): void {
    const d = this.debris[this.debrisCursor];
    this.debrisCursor = (this.debrisCursor + 1) % MAX_DEBRIS;
    d.active = true;
    d.pos.set(px, py, pz);
    d.vel.set(vx, vy, vz);
    d.age = 0;
    d.maxAge = maxAge;
    d.scaleX = scaleX;
    d.scaleY = scaleY;
    d.scaleZ = scaleZ;
    d.spinSpeed = 7 + Math.random() * 14;
    d.r = r;
    d.g = g;
    d.b = b;
  }

  public emitCollisionSparks(point: THREE.Vector3, normal: THREE.Vector3, speed: number): void {
    const count = Math.min(34, Math.max(10, Math.round(speed * 2.0)));
    for (let i = 0; i < count; i++) {
      const s = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
      const spread = 6.5;
      s.active = true;
      s.pos.set(
        point.x + (Math.random() - 0.5) * 0.14,
        Math.max(0.05, point.y + (Math.random() - 0.5) * 0.12),
        point.z + (Math.random() - 0.5) * 0.14
      );
      s.vel.set(
        normal.x * (3.5 + Math.random() * 6.5) + (Math.random() - 0.5) * spread,
        Math.abs(normal.y) * 2.2 + 1.8 + Math.random() * 5.2,
        normal.z * (3.5 + Math.random() * 6.5) + (Math.random() - 0.5) * spread
      );
      s.age = 0;
      s.maxAge = 0.24 + Math.random() * 0.36;
      s.scale = 0.65 + Math.random() * 0.85;
    }
  }

  public clearAll(): void {
    for (const r of this.ribbons) r.clear();

    const csArr = this.smokeCenterScaleAttr.array as Float32Array;
    const prArr = this.smokeParamsAttr.array as Float32Array;
    const colArr = this.smokeColorAttr.array as Float32Array;
    csArr.fill(0);
    prArr.fill(0);
    colArr.fill(0);
    for (const s of this.smokes) s.active = false;
    this.smokeCenterScaleAttr.needsUpdate = true;
    this.smokeParamsAttr.needsUpdate = true;
    this.smokeColorAttr.needsUpdate = true;

    this.dummy.scale.copy(this.zeroScale);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris[i].active = false;
      this.debrisInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.debrisInstanced.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks[i].active = false;
      this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.sparkInstanced.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_N2O; i++) {
      this.n2os[i].active = false;
      this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.n2oInstanced.instanceMatrix.needsUpdate = true;
  }

  public update(
    dt: number,
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    carVelX: number,
    carVelZ: number,
    telemetry: VehicleTelemetry,
    _cameraQuat: THREE.Quaternion
  ): void {
    this.smokeCoreTimer += dt;
    this.smokeBillowTimer += dt;
    this.brakeDustTimer += dt;
    this.debrisTimer += dt;
    this.n2oTimer += dt;

    this.tmpFwd.set(0, 0, 1).applyQuaternion(carQuat);
    this.tmpLeft.set(1, 0, 0).applyQuaternion(carQuat);
    this.tmpUp.set(0, 1, 0).applyQuaternion(carQuat);

    const velSpeed = Math.hypot(carVelX, carVelZ);
    const travelX = velSpeed > 0.8 ? carVelX / velSpeed : this.tmpFwd.x;
    const travelZ = velSpeed > 0.8 ? carVelZ / velSpeed : this.tmpFwd.z;
    const latLoadBoost = Math.max(0, (Math.abs(telemetry.latG) - 0.85) * 0.25);

    // =========================================================================
    // 1) CONTINUOUS TIRE TREAD RIBBONS (All 4 wheels: asphalt rubber, concrete scuff, dirt/gravel ruts!)
    // =========================================================================
    for (let i = 0; i < 4; i++) {
      const w = telemetry.wheels[i];
      const ribbon = this.ribbons[i];
      const onLoose = w.surface === 'grass' || w.surface === 'gravel';
      const effectiveSlip = w.slipRatio + (i >= 2 ? latLoadBoost * 0.65 : latLoadBoost * 0.45);
      const isRear = i >= 2;
      const threshold = onLoose ? 0.08 : isRear ? 0.24 : 0.30;

      if (w.grounded && telemetry.speedKmh > 4 && (onLoose || effectiveSlip > threshold)) {
        const intensity = onLoose
          ? THREE.MathUtils.clamp(0.45 + effectiveSlip * 0.55, 0.35, 1)
          : THREE.MathUtils.clamp((effectiveSlip - threshold) / 0.58, 0, 1);
        const onConcrete = w.surface === 'concrete';
        const alpha = (w.surface === 'gravel' ? 0.52 : w.surface === 'grass' ? 0.54 : onConcrete ? 0.48 : 0.86) * Math.pow(intensity, 0.82);
        const halfW = (isRear ? 0.138 : 0.125) + intensity * 0.026;
        // Surface-accurate trail pigment: deep vulcanized charcoal on asphalt, cool grey scuff on concrete, dark loam on grass, stone rut on gravel
        const r = w.surface === 'grass' ? 0.14 : w.surface === 'gravel' ? 0.26 : onConcrete ? 0.22 : 0.055;
        const g = w.surface === 'grass' ? 0.12 : w.surface === 'gravel' ? 0.25 : onConcrete ? 0.23 : 0.058;
        const b = w.surface === 'grass' ? 0.08 : w.surface === 'gravel' ? 0.24 : onConcrete ? 0.24 : 0.068;
        ribbon.appendPoint(w.contactPoint, w.contactNormal, travelX, travelZ, halfW, alpha, r, g, b);
      } else {
        ribbon.breakStroke();
      }
    }

    // =========================================================================
    // 2) PER-SURFACE VOLUMETRIC SMOKE & MIST (ZERO UNIFORM YELLOW SAND!)
    //    - Asphalt: bright cool-white / pale silver-blue hot vulcanized rubber plumes rising thermally
    //    - Concrete: crisp chalky cement-white rubber plumes
    //    - Gravel: low-hugging crushed cool-grey mineral stone mist settling rapidly by gravity
    //    - Grass: subtle low-hugging dark earthy-olive turf mist (NO yellow sandstorm!)
    // =========================================================================
    const speedFactor = THREE.MathUtils.clamp(telemetry.speedKmh / 140, 0.35, 1.35);
    const coreInterval = telemetry.isDrifting ? 0.016 : 0.028;
    if (this.smokeCoreTimer >= coreInterval && telemetry.speedKmh > 4) {
      let spawned = false;
      for (let i = 0; i < 4; i++) {
        const w = telemetry.wheels[i];
        const isRear = i >= 2;
        const surf = w.surface;
        const onLoose = surf === 'gravel' || surf === 'grass';
        const slipGate = onLoose ? 0.0 : isRear ? 0.26 : 0.50;
        if (!w.grounded || (!onLoose && w.slipRatio <= slipGate)) continue;
        if (onLoose && telemetry.speedKmh < 16) continue;

        const sideSign = i % 2 === 0 ? 1 : -1;

        if (surf === 'asphalt' || surf === 'concrete') {
          const intensity = THREE.MathUtils.clamp((w.slipRatio - slipGate) / 0.65, 0, 1);
          const ejectBack = isRear ? 2.6 + intensity * 4.2 : 1.0 + intensity * 1.8;
          // Crisp cool white-silver rubber smoke on asphalt vs clean chalky light-grey on concrete
          const sr = surf === 'asphalt' ? 0.93 : 0.87;
          const sg = surf === 'asphalt' ? 0.96 : 0.89;
          const sb = surf === 'asphalt' ? 1.00 : 0.92;
          this.spawnSmoke(
            w.contactPoint.x - this.tmpFwd.x * 0.14 + (Math.random() - 0.5) * 0.14,
            w.contactPoint.y + 0.15 + Math.random() * 0.09,
            w.contactPoint.z - this.tmpFwd.z * 0.14 + (Math.random() - 0.5) * 0.14,
            carVelX * 0.34 - this.tmpFwd.x * ejectBack + this.tmpLeft.x * sideSign * (0.45 + Math.random() * 0.85),
            0.70 + Math.random() * 0.85 + intensity * 0.65,
            carVelZ * 0.34 - this.tmpFwd.z * ejectBack + this.tmpLeft.z * sideSign * (0.45 + Math.random() * 0.85),
            0.65 + Math.random() * 0.45,
            0.38 + intensity * 0.22,
            1.65 + intensity * 1.25 * speedFactor,
            (0.38 + intensity * 0.38) * (isRear ? 1.0 : 0.58),
            sr,
            sg,
            sb,
            0.52, // Hot rubber smoke rises thermally!
            1.65,
            0.85
          );
          spawned = true;
        } else if (surf === 'gravel') {
          // Cool crushed-limestone mineral mist: stays LOW to the gravel trap and settles under gravity!
          const intensity = THREE.MathUtils.clamp(telemetry.speedKmh / 100 + w.slipRatio * 0.45, 0.22, 1);
          const ejectBack = isRear ? 2.2 + intensity * 3.0 : 1.0 + intensity * 1.4;
          this.spawnSmoke(
            w.contactPoint.x - this.tmpFwd.x * 0.18 + (Math.random() - 0.5) * 0.22,
            w.contactPoint.y + 0.12 + Math.random() * 0.08,
            w.contactPoint.z - this.tmpFwd.z * 0.18 + (Math.random() - 0.5) * 0.22,
            carVelX * 0.24 - this.tmpFwd.x * ejectBack + this.tmpLeft.x * sideSign * (0.5 + Math.random() * 0.9),
            0.38 + Math.random() * 0.48,
            carVelZ * 0.24 - this.tmpFwd.z * ejectBack + this.tmpLeft.z * sideSign * (0.5 + Math.random() * 0.9),
            0.58 + Math.random() * 0.35,
            0.36 + intensity * 0.16,
            1.35 + intensity * 0.78,
            (0.22 + intensity * 0.22) * (isRear ? 1.0 : 0.65),
            0.75,
            0.74,
            0.71, // Pale neutral limestone grey, NOT yellow sand!
            -0.82, // Heavy mineral dust settles downward!
            2.15,
            0.55
          );
          spawned = true;
        } else if (surf === 'grass') {
          // Grass: subtle, low-hugging dark earthy-olive turf spray (very restrained alpha; real detail comes from flying grass blades & soil clods!)
          if (Math.random() > 0.55) continue;
          const intensity = THREE.MathUtils.clamp(telemetry.speedKmh / 120 + w.slipRatio * 0.4, 0.18, 0.9);
          this.spawnSmoke(
            w.contactPoint.x - this.tmpFwd.x * 0.18 + (Math.random() - 0.5) * 0.20,
            w.contactPoint.y + 0.10 + Math.random() * 0.06,
            w.contactPoint.z - this.tmpFwd.z * 0.18 + (Math.random() - 0.5) * 0.20,
            carVelX * 0.20 - this.tmpFwd.x * (1.8 + intensity * 2.2) + this.tmpLeft.x * sideSign * (0.4 + Math.random() * 0.7),
            0.28 + Math.random() * 0.34,
            carVelZ * 0.20 - this.tmpFwd.z * (1.8 + intensity * 2.2) + this.tmpLeft.z * sideSign * (0.4 + Math.random() * 0.7),
            0.46 + Math.random() * 0.26,
            0.30 + intensity * 0.14,
            1.05 + intensity * 0.55,
            (0.14 + intensity * 0.14) * (isRear ? 1.0 : 0.60),
            0.38,
            0.42,
            0.30, // Dark damp turf-olive mist, ZERO yellow sand!
            -1.05, // Settles straight back down onto grass!
            2.40,
            0.45
          );
          spawned = true;
        }
      }
      if (spawned) this.smokeCoreTimer = 0;
    }

    // Lingering wide billowing white-silver tire smoke clouds (STRICTLY on paved Asphalt & Concrete — never yellow dust!)
    if (this.smokeBillowTimer >= 0.044 && telemetry.speedKmh > 12) {
      let spawned = false;
      for (let i = 2; i < 4; i++) {
        const w = telemetry.wheels[i];
        if (!w.grounded || w.slipRatio <= 0.34) continue;
        if (w.surface !== 'asphalt' && w.surface !== 'concrete') continue;

        const intensity = THREE.MathUtils.clamp((w.slipRatio - 0.34) / 0.58, 0, 1);
        const onAsphalt = w.surface === 'asphalt';
        this.spawnSmoke(
          w.contactPoint.x - this.tmpFwd.x * 0.32 + (Math.random() - 0.5) * 0.26,
          w.contactPoint.y + 0.34 + Math.random() * 0.18,
          w.contactPoint.z - this.tmpFwd.z * 0.32 + (Math.random() - 0.5) * 0.26,
          carVelX * 0.14 + (Math.random() - 0.5) * 1.5 + 0.38,
          0.46 + Math.random() * 0.58,
          carVelZ * 0.14 + (Math.random() - 0.5) * 1.5,
          1.45 + Math.random() * 0.95,
          0.74 + intensity * 0.34,
          3.35 + intensity * 1.90 * speedFactor,
          0.26 + intensity * 0.32,
          onAsphalt ? 0.92 : 0.86,
          onAsphalt ? 0.95 : 0.88,
          onAsphalt ? 0.99 : 0.90,
          0.34, // Rises smoothly in wake vortex
          1.35,
          0.88
        );
        spawned = true;
      }
      if (spawned) this.smokeBillowTimer = 0;
    }

    // Threshold Hard-Braking Dark Graphite Brake-Pad Dust Wisps around front wheels!
    if (
      this.brakeDustTimer >= 0.045 &&
      telemetry.brake > 0.65 &&
      telemetry.speedKmh > 55 &&
      telemetry.forwardSpeed > 12
    ) {
      this.brakeDustTimer = 0;
      for (let i = 0; i < 2; i++) {
        const w = telemetry.wheels[i];
        if (!w.grounded) continue;
        const sideSign = i === 0 ? 1 : -1;
        this.spawnSmoke(
          w.contactPoint.x + this.tmpLeft.x * sideSign * 0.12,
          w.contactPoint.y + 0.28 + Math.random() * 0.08,
          w.contactPoint.z + this.tmpLeft.z * sideSign * 0.12,
          carVelX * 0.45 + this.tmpLeft.x * sideSign * (0.8 + Math.random() * 0.8),
          0.18 + Math.random() * 0.25,
          carVelZ * 0.45 + this.tmpLeft.z * sideSign * (0.8 + Math.random() * 0.8),
          0.36 + Math.random() * 0.20,
          0.22,
          0.82,
          0.22,
          0.34,
          0.37,
          0.42, // Cool dark charcoal brake pad dust!
          -0.25,
          2.2,
          0.35
        );
      }
    }

    // =========================================================================
    // 3) SURFACE-AWARE 3D DEBRIS SPRAY:
    //    - Asphalt / Concrete: dark vulcanized black rubber marbles during heavy drifts
    //    - Gravel: tumbling angular grey limestone pebbles spraying up & bouncing on the gravel bed
    //    - Grass: shredded dark-green grass blades + rich dark topsoil clods!
    // =========================================================================
    if (this.debrisTimer >= 0.022 && telemetry.speedKmh > 14) {
      let kicked = false;
      for (let i = 0; i < 4; i++) {
        const w = telemetry.wheels[i];
        if (!w.grounded) continue;
        const isRear = i >= 2;
        const surf = w.surface;
        const speedKick = Math.min(15, velSpeed * 0.42);
        const sideSign = i % 2 === 0 ? 1 : -1;

        if ((surf === 'asphalt' || surf === 'concrete') && isRear && w.slipRatio >= 0.46 && telemetry.speedKmh > 24) {
          // Fine dark vulcanized rubber marbles
          const sc = 0.55 + Math.random() * 0.55;
          this.spawnDebris(
            w.contactPoint.x + (Math.random() - 0.5) * 0.20,
            w.contactPoint.y + 0.08,
            w.contactPoint.z + (Math.random() - 0.5) * 0.20,
            carVelX * 0.55 - this.tmpFwd.x * speedKick + (Math.random() - 0.5) * 3.4,
            1.6 + Math.random() * 2.6,
            carVelZ * 0.55 - this.tmpFwd.z * speedKick + (Math.random() - 0.5) * 3.4,
            sc,
            sc,
            sc,
            0.09,
            0.10,
            0.12,
            0.24 + Math.random() * 0.18
          );
          kicked = true;
        } else if (surf === 'gravel' && (isRear || telemetry.speedKmh > 35)) {
          // Tumbling angular pale-grey crushed limestone pebbles (2 stones per tick on gravel!)
          const count = isRear ? 2 : 1;
          for (let k = 0; k < count; k++) {
            const tone = 0.48 + Math.random() * 0.26;
            const sc = 1.15 + Math.random() * 1.45;
            this.spawnDebris(
              w.contactPoint.x + (Math.random() - 0.5) * 0.24,
              w.contactPoint.y + 0.06,
              w.contactPoint.z + (Math.random() - 0.5) * 0.24,
              carVelX * 0.42 - this.tmpFwd.x * (speedKick * 0.9 + 2.5) + this.tmpLeft.x * sideSign * (1.2 + Math.random() * 2.4) + (Math.random() - 0.5) * 2.2,
              2.2 + Math.random() * 3.8,
              carVelZ * 0.42 - this.tmpFwd.z * (speedKick * 0.9 + 2.5) + this.tmpLeft.z * sideSign * (1.2 + Math.random() * 2.4) + (Math.random() - 0.5) * 2.2,
              sc,
              sc * (0.65 + Math.random() * 0.4),
              sc * (0.8 + Math.random() * 0.5),
              tone,
              tone * 0.98,
              tone * 0.93,
              0.38 + Math.random() * 0.26
            );
          }
          kicked = true;
        } else if (surf === 'grass' && (isRear || telemetry.speedKmh > 40)) {
          // Shredded green grass blades mixed with dark damp loam clods!
          const isBlade = Math.random() < 0.65;
          const sc = isBlade ? 0.9 + Math.random() * 0.8 : 1.0 + Math.random() * 1.1;
          this.spawnDebris(
            w.contactPoint.x + (Math.random() - 0.5) * 0.22,
            w.contactPoint.y + 0.07,
            w.contactPoint.z + (Math.random() - 0.5) * 0.22,
            carVelX * 0.40 - this.tmpFwd.x * (speedKick * 0.85 + 2.0) + this.tmpLeft.x * sideSign * (0.8 + Math.random() * 2.0) + (Math.random() - 0.5) * 2.4,
            1.8 + Math.random() * 3.1,
            carVelZ * 0.40 - this.tmpFwd.z * (speedKick * 0.85 + 2.0) + this.tmpLeft.z * sideSign * (0.8 + Math.random() * 2.0) + (Math.random() - 0.5) * 2.4,
            isBlade ? sc * 0.42 : sc,
            isBlade ? sc * 0.28 : sc * 0.8,
            isBlade ? sc * 3.2 : sc,
            isBlade ? 0.19 + Math.random() * 0.10 : 0.20 + Math.random() * 0.06,
            isBlade ? 0.32 + Math.random() * 0.12 : 0.16 + Math.random() * 0.05,
            isBlade ? 0.12 + Math.random() * 0.05 : 0.11 + Math.random() * 0.04,
            0.34 + Math.random() * 0.24
          );
          kicked = true;
        }
      }
      if (kicked) this.debrisTimer = 0;
    }

    // =========================================================================
    // 4) REALISTIC HIGH-TEMP N2O COMBUSTION PLUME (Amber-white, ZERO neon!)
    // =========================================================================
    if (telemetry.nitrousActive && this.n2oTimer >= 0.015) {
      this.n2oTimer = 0;
      for (const side of [-0.52, 0.52]) {
        const n = this.n2os[this.n2oCursor];
        this.n2oCursor = (this.n2oCursor + 1) % MAX_N2O;
        this.tmpPos
          .copy(carPos)
          .addScaledVector(this.tmpFwd, -2.36)
          .addScaledVector(this.tmpUp, -0.18)
          .addScaledVector(this.tmpLeft, side);
        n.active = true;
        n.pos.copy(this.tmpPos);
        n.vel.set(
          carVelX - this.tmpFwd.x * 18 + (Math.random() - 0.5) * 0.5,
          -this.tmpFwd.y * 18 + (Math.random() - 0.5) * 0.4,
          carVelZ - this.tmpFwd.z * 18 + (Math.random() - 0.5) * 0.5
        );
        n.age = 0;
        n.maxAge = 0.075 + Math.random() * 0.04;
        n.scale = 0.72 + Math.random() * 0.35;
      }
    }

    // =========================================================================
    // 5) INTEGRATE & UPLOAD GPU BUFFERS (Zero GC!)
    // =========================================================================
    const csArr = this.smokeCenterScaleAttr.array as Float32Array;
    const prArr = this.smokeParamsAttr.array as Float32Array;
    const colArr = this.smokeColorAttr.array as Float32Array;
    let smokeDirty = false;

    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokes[i];
      const i4 = i * 4;
      if (!p.active) {
        if (csArr[i4 + 3] !== 0) {
          csArr[i4 + 3] = 0;
          prArr[i4 + 1] = 0;
          smokeDirty = true;
        }
        continue;
      }

      smokeDirty = true;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        csArr[i4 + 3] = 0;
        prArr[i4 + 1] = 0;
        continue;
      }

      const t = p.age / p.maxAge;
      const damp = Math.exp(-p.drag * dt);
      p.vel.x *= damp;
      p.vel.z *= damp;
      p.vel.y = p.vel.y * Math.exp(-1.05 * dt) + p.buoyancy * dt;
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < 0.08) {
        p.pos.y = 0.08;
        if (p.vel.y < 0) p.vel.y = 0;
      }
      p.rot += p.rotSpeed * dt * (1.0 - t * 0.52);

      const growT = 1.0 - Math.pow(1.0 - t, 1.85);
      const scale = THREE.MathUtils.lerp(p.startScale, p.endScale, growT);
      const fadeIn = THREE.MathUtils.smoothstep(t, 0.0, 0.12);
      const fadeOut = Math.pow(1.0 - t, 1.42);
      const alpha = p.baseAlpha * fadeIn * fadeOut;

      csArr[i4] = p.pos.x;
      csArr[i4 + 1] = p.pos.y;
      csArr[i4 + 2] = p.pos.z;
      csArr[i4 + 3] = scale;

      prArr[i4] = p.rot;
      prArr[i4 + 1] = alpha;
      prArr[i4 + 2] = p.tile;
      prArr[i4 + 3] = 0;

      colArr[i4] = p.r;
      colArr[i4 + 1] = p.g;
      colArr[i4 + 2] = p.b;
      colArr[i4 + 3] = p.contrast;
    }
    if (smokeDirty) {
      this.smokeCenterScaleAttr.needsUpdate = true;
      this.smokeParamsAttr.needsUpdate = true;
      this.smokeColorAttr.needsUpdate = true;
    }

    // Integrate 3D multi-surface debris (rubber marbles / gravel pebbles / shredded grass & soil)
    let debrisDirty = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      if (!d.active) continue;
      debrisDirty = true;
      d.age += dt;
      if (d.age >= d.maxAge) {
        d.active = false;
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.debrisInstanced.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      d.vel.y -= 14.8 * dt;
      d.pos.addScaledVector(d.vel, dt);
      if (d.pos.y < 0.025) {
        d.pos.y = 0.025;
        d.vel.y = Math.abs(d.vel.y) * 0.34;
        d.vel.x *= 0.68;
        d.vel.z *= 0.68;
      }
      const fade = 1.0 - (d.age / d.maxAge) * 0.55;
      this.dummy.position.copy(d.pos);
      this.dummy.rotation.set(d.age * d.spinSpeed, d.age * d.spinSpeed * 0.72, d.age * 4.5);
      this.dummy.scale.set(d.scaleX * fade, d.scaleY * fade, d.scaleZ * fade);
      this.dummy.updateMatrix();
      this.debrisInstanced.setMatrixAt(i, this.dummy.matrix);
      this.tmpColor.setRGB(d.r, d.g, d.b);
      this.debrisInstanced.setColorAt(i, this.tmpColor);
    }
    if (debrisDirty) {
      this.debrisInstanced.instanceMatrix.needsUpdate = true;
      if (this.debrisInstanced.instanceColor) this.debrisInstanced.instanceColor.needsUpdate = true;
    }

    // Integrate cooling incandescent sparks
    let sparkDirty = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      sparkDirty = true;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      const t = s.age / s.maxAge;
      s.vel.y -= 16.5 * dt;
      s.pos.addScaledVector(s.vel, dt);
      if (s.pos.y < 0.025) {
        s.pos.y = 0.025;
        s.vel.y = Math.abs(s.vel.y) * 0.36;
        s.vel.x *= 0.78;
        s.vel.z *= 0.78;
      }
      const spd = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
      const streak = THREE.MathUtils.clamp(spd * 0.14, 0.5, 2.2) * (1.0 - t * 0.6);
      this.dummy.position.copy(s.pos);
      this.dummy.rotation.set(
        -Math.atan2(s.vel.y, Math.max(0.1, Math.hypot(s.vel.x, s.vel.z))),
        Math.atan2(s.vel.x, s.vel.z),
        0
      );
      this.dummy.scale.set(s.scale * (1 - t * 0.5), s.scale * (1 - t * 0.5), s.scale * streak);
      this.dummy.updateMatrix();
      this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);

      this.tmpColor.setRGB(
        1.0,
        THREE.MathUtils.lerp(0.92, 0.24, t),
        THREE.MathUtils.lerp(0.68, 0.03, Math.min(1, t * 1.6))
      );
      this.sparkInstanced.setColorAt(i, this.tmpColor);
    }
    if (sparkDirty) {
      this.sparkInstanced.instanceMatrix.needsUpdate = true;
      if (this.sparkInstanced.instanceColor) this.sparkInstanced.instanceColor.needsUpdate = true;
    }

    // Integrate grounded high-temp N2O combustion flames
    let n2oDirty = false;
    for (let i = 0; i < MAX_N2O; i++) {
      const n = this.n2os[i];
      if (!n.active) continue;
      n2oDirty = true;
      n.age += dt;
      if (n.age >= n.maxAge) {
        n.active = false;
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      const t = n.age / n.maxAge;
      n.pos.addScaledVector(n.vel, dt);
      const sc = n.scale * (1.0 - t * 0.82);
      this.dummy.position.copy(n.pos);
      this.dummy.quaternion.copy(carQuat);
      this.dummy.scale.set(sc, sc, sc * (1.2 + t * 0.9));
      this.dummy.updateMatrix();
      this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);

      this.tmpColor.setRGB(
        1.0,
        THREE.MathUtils.lerp(0.94, 0.48, t),
        THREE.MathUtils.lerp(0.84, 0.14, t)
      );
      this.n2oInstanced.setColorAt(i, this.tmpColor);
    }
    if (n2oDirty) {
      this.n2oInstanced.instanceMatrix.needsUpdate = true;
      if (this.n2oInstanced.instanceColor) this.n2oInstanced.instanceColor.needsUpdate = true;
    }
  }
}
