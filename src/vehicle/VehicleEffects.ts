import * as THREE from 'three';
import { VehicleTelemetry } from '../physics/VehiclePhysics';
import { APP_VERSION } from '../version';

const MAX_RIBBON_QUADS = 460; // Per wheel (~240-340m of continuous unbroken drift tracks per wheel!)
const MAX_SMOKE = 320;
const MAX_MARBLES = 96;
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
  warmMix: number; // 0 = cool burnt-rubber haze, 1 = sunlit dense plume / concrete dust
}

interface DebrisState {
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
 * smooth alpha entry/exit feathering, and automatic asphalt vs concrete tinting.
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
      this.prevAlpha = 0; // Feather cleanly from 0 on first sample!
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

    // Avoid degenerate zero-length quads or giant teleport stretches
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

    // Two counter-clockwise upward-facing triangles
    writeVert(baseVert + 0, this.prevLeft, 0, this.prevV, this.prevR, this.prevG, this.prevB, this.prevAlpha);
    writeVert(baseVert + 1, this.prevRight, 1, this.prevV, this.prevR, this.prevG, this.prevB, this.prevAlpha);
    writeVert(baseVert + 2, this.currRight, 1, nextV, r, g, b, alpha);

    writeVert(baseVert + 3, this.prevLeft, 0, this.prevV, this.prevR, this.prevG, this.prevB, this.prevAlpha);
    writeVert(baseVert + 4, this.currRight, 1, nextV, r, g, b, alpha);
    writeVert(baseVert + 5, this.currLeft, 0, nextV, r, g, b, alpha);

    // Gracefully feather out the oldest 8 quads ahead of the ring cursor so trails never hard-pop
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

  // 2) Multi-layer Volumetric Sun-Lit Tire Smoke (Single Instanced Billboard Draw Call!)
  private readonly smokeMesh: THREE.Mesh;
  private readonly smokeMat: THREE.ShaderMaterial;
  private readonly smokeCenterScaleAttr: THREE.InstancedBufferAttribute;
  private readonly smokeParamsAttr: THREE.InstancedBufferAttribute;
  private readonly smokes: SmokeState[] = [];
  private smokeCursor = 0;
  private smokeCoreTimer = 0;
  private smokeBillowTimer = 0;

  // 3) Flying Rubber Marbles / Tire Shavings (InstancedMesh)
  private readonly marbleInstanced: THREE.InstancedMesh;
  private readonly marbles: DebrisState[] = [];
  private marbleCursor = 0;
  private marbleTimer = 0;

  // 4) Incandescent Cooling Metallic Collision Sparks (InstancedMesh with per-instance thermal color!)
  private readonly sparkInstanced: THREE.InstancedMesh;
  private readonly sparks: DebrisState[] = [];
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

    // Load generated seamless tire-tread rubber texture
    const tireMarkTex = texLoader.load(`./textures/tire_mark.webp?v=${APP_VERSION}`);
    tireMarkTex.colorSpace = THREE.SRGBColorSpace;
    tireMarkTex.wrapS = THREE.ClampToEdgeWrapping;
    tireMarkTex.wrapT = THREE.RepeatWrapping;
    tireMarkTex.anisotropy = 4;

    // Load generated 2x2 volumetric burnt-rubber smoke cloud atlas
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
        uFogNear: { value: 240.0 },
        uFogFar: { value: 940.0 },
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
    // 2) VOLUMETRIC DUAL-TONE SUN-LIT TIRE SMOKE (Single GPU-billboarded Instanced Draw!)
    // =========================================================================
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const smokeGeo = new THREE.InstancedBufferGeometry();
    smokeGeo.index = baseQuad.index;
    smokeGeo.attributes.position = baseQuad.attributes.position;
    smokeGeo.attributes.uv = baseQuad.attributes.uv;
    smokeGeo.instanceCount = MAX_SMOKE;

    const csArr = new Float32Array(MAX_SMOKE * 4);
    const prArr = new Float32Array(MAX_SMOKE * 4);
    this.smokeCenterScaleAttr = new THREE.InstancedBufferAttribute(csArr, 4);
    this.smokeParamsAttr = new THREE.InstancedBufferAttribute(prArr, 4);
    this.smokeCenterScaleAttr.setUsage(THREE.DynamicDrawUsage);
    this.smokeParamsAttr.setUsage(THREE.DynamicDrawUsage);
    smokeGeo.setAttribute('iCenterScale', this.smokeCenterScaleAttr);
    smokeGeo.setAttribute('iParams', this.smokeParamsAttr);

    this.smokeMat = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: smokeAtlasTex },
        uSunColor: { value: new THREE.Color(0xf6efe4) },
        uShadowColor: { value: new THREE.Color(0x8c97a6) },
        uFogColor: { value: new THREE.Color(0xc9d3dd) },
        uFogNear: { value: 240.0 },
        uFogFar: { value: 940.0 },
      },
      vertexShader: `
        attribute vec4 iCenterScale;
        attribute vec4 iParams;
        varying vec2 vUv;
        varying vec2 vLocalUv;
        varying float vAlpha;
        varying float vWarmMix;
        varying float vDepth;

        void main() {
          float scale = iCenterScale.w;
          float alpha = iParams.y;
          if (scale <= 0.001 || alpha <= 0.002) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            vUv = vec2(0.0);
            vLocalUv = vec2(0.5);
            vWarmMix = 0.0;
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

          // True camera-facing billboard in view space
          vec4 mvCenter = modelViewMatrix * vec4(iCenterScale.xyz, 1.0);
          mvCenter.xy += rotated;
          vDepth = -mvCenter.z;
          gl_Position = projectionMatrix * mvCenter;

          // 2x2 Atlas quadrant UV lookup
          float tile = floor(iParams.z + 0.5);
          float col = mod(tile, 2.0);
          float row = floor(tile * 0.5);
          vUv = vec2((col + uv.x) * 0.5, (row + uv.y) * 0.5);
          vLocalUv = uv;
          vAlpha = alpha;
          vWarmMix = iParams.w;
        }
      `,
      fragmentShader: `
        uniform sampler2D uAtlas;
        uniform vec3 uSunColor;
        uniform vec3 uShadowColor;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;

        varying vec2 vUv;
        varying vec2 vLocalUv;
        varying float vAlpha;
        varying float vWarmMix;
        varying float vDepth;

        void main() {
          if (vAlpha <= 0.003) discard;
          vec4 samp = texture2D(uAtlas, vUv);
          float a = samp.a * vAlpha;
          if (a <= 0.006) discard;

          // Soft vertical + billow-fold dual-tone daylight lighting (warm sunlit top, cool shaded core)
          float topLight = clamp(vLocalUv.y * 0.72 + (samp.r - 0.55) * 0.95, 0.0, 1.0);
          vec3 litSmoke = mix(uShadowColor, uSunColor, topLight);
          // Slight warm beige shift when kicking up concrete dust vs cool burnt rubber smoke
          vec3 dustTint = mix(litSmoke, litSmoke * vec3(1.03, 0.99, 0.92), vWarmMix * 0.55);

          float fogFactor = smoothstep(uFogNear, uFogFar, vDepth);
          vec3 finalCol = mix(dustTint, uFogColor, fogFactor * 0.75);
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
        warmMix: 0,
      });
    }

    // =========================================================================
    // 3) FLYING RUBBER MARBLES / FINE TIRE SHAVINGS
    // =========================================================================
    const marbleGeo = new THREE.DodecahedronGeometry(0.0085, 0);
    const marbleMat = new THREE.MeshStandardMaterial({
      color: 0x181a1e,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.12,
    });
    this.marbleInstanced = new THREE.InstancedMesh(marbleGeo, marbleMat, MAX_MARBLES);
    this.marbleInstanced.frustumCulled = false;
    this.dummy.scale.copy(this.zeroScale);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_MARBLES; i++) {
      this.marbleInstanced.setMatrixAt(i, this.dummy.matrix);
      this.marbles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.32,
        scale: 1,
      });
    }
    this.marbleInstanced.instanceMatrix.needsUpdate = true;
    this.group.add(this.marbleInstanced);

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
   * Synchronize volumetric smoke and tire-ribbon atmospheric shading with active lighting preset.
   */
  public setLighting(sunColorHex: number, fogColorHex: number, fogNear: number, fogFar: number, isGolden: boolean): void {
    const sunCol = new THREE.Color(sunColorHex);
    const litSmoke = isGolden
      ? sunCol.clone().lerp(new THREE.Color(0xf2d9be), 0.35)
      : sunCol.clone().lerp(new THREE.Color(0xeef2f6), 0.45);
    const shadowSmoke = isGolden ? new THREE.Color(0x887a70) : new THREE.Color(0x8a95a3);

    this.smokeMat.uniforms.uSunColor.value.copy(litSmoke);
    this.smokeMat.uniforms.uShadowColor.value.copy(shadowSmoke);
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
    warmMix: number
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
    p.rotSpeed = (Math.random() - 0.5) * 1.45;
    p.tile = Math.floor(Math.random() * 4);
    p.baseAlpha = baseAlpha;
    p.warmMix = warmMix;
  }

  private spawnMarble(px: number, py: number, pz: number, vx: number, vy: number, vz: number): void {
    const m = this.marbles[this.marbleCursor];
    this.marbleCursor = (this.marbleCursor + 1) % MAX_MARBLES;
    m.active = true;
    m.pos.set(px, py, pz);
    m.vel.set(vx, vy, vz);
    m.age = 0;
    m.maxAge = 0.22 + Math.random() * 0.18;
    m.scale = 0.65 + Math.random() * 0.85;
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
    csArr.fill(0);
    prArr.fill(0);
    for (const s of this.smokes) s.active = false;
    this.smokeCenterScaleAttr.needsUpdate = true;
    this.smokeParamsAttr.needsUpdate = true;

    this.dummy.scale.copy(this.zeroScale);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_MARBLES; i++) {
      this.marbles[i].active = false;
      this.marbleInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.marbleInstanced.instanceMatrix.needsUpdate = true;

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
    this.marbleTimer += dt;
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

      if (w.grounded && telemetry.speedKmh > 6 && (onLoose || effectiveSlip > threshold)) {
        const intensity = onLoose
          ? THREE.MathUtils.clamp(0.45 + effectiveSlip * 0.55, 0.35, 1)
          : THREE.MathUtils.clamp((effectiveSlip - threshold) / 0.58, 0, 1);
        const onConcrete = w.surface === 'concrete';
        const alpha = (w.surface === 'gravel' ? 0.55 : w.surface === 'grass' ? 0.52 : onConcrete ? 0.48 : 0.86) * Math.pow(intensity, 0.82);
        // Realistic Michelin PS4S contact width (0.245m -> 0.30m under heavy lateral scrub)
        const halfW = (isRear ? 0.138 : 0.125) + intensity * 0.026;
        // Surface-accurate trail pigment: burnt charcoal on asphalt, light scuff on concrete, warm earth on grass/gravel!
        const r = w.surface === 'grass' ? 0.16 : w.surface === 'gravel' ? 0.28 : onConcrete ? 0.25 : 0.055;
        const g = w.surface === 'grass' ? 0.13 : w.surface === 'gravel' ? 0.25 : onConcrete ? 0.24 : 0.058;
        const b = w.surface === 'grass' ? 0.09 : w.surface === 'gravel' ? 0.21 : onConcrete ? 0.22 : 0.066;
        ribbon.appendPoint(w.contactPoint, w.contactNormal, travelX, travelZ, halfW, alpha, r, g, b);
      } else {
        ribbon.breakStroke();
      }
    }

    // =========================================================================
    // 2) TWO-LAYER VOLUMETRIC TIRE SMOKE & OFF-TRACK GRAVEL/GRASS DUST
    // =========================================================================
    const speedFactor = THREE.MathUtils.clamp(telemetry.speedKmh / 140, 0.35, 1.35);
    const coreInterval = telemetry.isDrifting ? 0.018 : 0.032;
    if (this.smokeCoreTimer >= coreInterval && telemetry.speedKmh > 10) {
      let spawned = false;
      for (let i = 0; i < 4; i++) {
        const w = telemetry.wheels[i];
        const isRear = i >= 2;
        const onLoose = w.surface === 'gravel' || w.surface === 'grass';
        const slipGate = onLoose ? 0.0 : isRear ? 0.32 : 0.52;
        if (!w.grounded || (!onLoose && w.slipRatio <= slipGate)) continue;
        if (onLoose && telemetry.speedKmh < 18) continue;

        const intensity = onLoose
          ? THREE.MathUtils.clamp(telemetry.speedKmh / 110 + w.slipRatio * 0.6, 0.25, 1)
          : THREE.MathUtils.clamp((w.slipRatio - slipGate) / 0.65, 0, 1);
        const isWarmDust = w.surface === 'concrete' || onLoose;
        const sideSign = i % 2 === 0 ? 1 : -1;
        const ejectBack = isRear ? 2.4 + intensity * 3.8 : 1.0 + intensity * 1.8;
        this.spawnSmoke(
          w.contactPoint.x - this.tmpFwd.x * 0.16 + (Math.random() - 0.5) * 0.16,
          w.contactPoint.y + 0.16 + Math.random() * 0.10,
          w.contactPoint.z - this.tmpFwd.z * 0.16 + (Math.random() - 0.5) * 0.16,
          carVelX * 0.32 - this.tmpFwd.x * ejectBack + this.tmpLeft.x * sideSign * (0.4 + Math.random() * 0.8),
          0.65 + Math.random() * 0.85 + intensity * 0.55,
          carVelZ * 0.32 - this.tmpFwd.z * ejectBack + this.tmpLeft.z * sideSign * (0.4 + Math.random() * 0.8),
          0.62 + Math.random() * 0.42,
          0.46 + intensity * 0.20,
          1.75 + intensity * 1.15 * speedFactor,
          (onLoose ? 0.24 + intensity * 0.24 : 0.32 + intensity * 0.34) * (isRear ? 1.0 : 0.62),
          w.surface === 'gravel' ? 1.0 : isWarmDust ? 0.88 : 0.15
        );
        spawned = true;
      }
      if (spawned) this.smokeCoreTimer = 0;
    }

    // Lingering wide atmospheric drift billows that hang dramatically across the track
    if (this.smokeBillowTimer >= 0.052 && telemetry.speedKmh > 16) {
      let spawned = false;
      for (let i = 2; i < 4; i++) {
        const w = telemetry.wheels[i];
        if (!w.grounded || w.slipRatio <= 0.40) continue;

        const intensity = THREE.MathUtils.clamp((w.slipRatio - 0.40) / 0.58, 0, 1);
        const onConcrete = w.surface === 'concrete';
        this.spawnSmoke(
          w.contactPoint.x - this.tmpFwd.x * 0.32 + (Math.random() - 0.5) * 0.28,
          w.contactPoint.y + 0.34 + Math.random() * 0.18,
          w.contactPoint.z - this.tmpFwd.z * 0.32 + (Math.random() - 0.5) * 0.28,
          carVelX * 0.14 + (Math.random() - 0.5) * 1.6 + 0.45, // subtle ambient crosswind drift
          0.42 + Math.random() * 0.55,
          carVelZ * 0.14 + (Math.random() - 0.5) * 1.6,
          1.35 + Math.random() * 0.95,
          0.85 + intensity * 0.32,
          3.4 + intensity * 1.85 * speedFactor,
          0.22 + intensity * 0.28,
          onConcrete ? 0.85 : 0.05
        );
        spawned = true;
      }
      if (spawned) this.smokeBillowTimer = 0;
    }

    // =========================================================================
    // 3) FLYING RUBBER MARBLES / TIRE SHAVINGS DURING HEAVY DRIFTS
    // =========================================================================
    if (this.marbleTimer >= 0.026 && telemetry.speedKmh > 28) {
      let kicked = false;
      for (let i = 2; i < 4; i++) {
        const w = telemetry.wheels[i];
        if (!w.grounded || w.slipRatio < 0.52) continue;
        const speedKick = Math.min(14, velSpeed * 0.38);
        this.spawnMarble(
          w.contactPoint.x + (Math.random() - 0.5) * 0.20,
          w.contactPoint.y + 0.08,
          w.contactPoint.z + (Math.random() - 0.5) * 0.20,
          carVelX * 0.55 - this.tmpFwd.x * speedKick + (Math.random() - 0.5) * 3.5,
          1.6 + Math.random() * 2.8,
          carVelZ * 0.55 - this.tmpFwd.z * speedKick + (Math.random() - 0.5) * 3.5
        );
        kicked = true;
      }
      if (kicked) this.marbleTimer = 0;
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
    const smokeDrag = Math.exp(-1.55 * dt);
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
      // Air drag slows initial launch into billowing hover + gentle thermal buoyancy
      p.vel.x *= smokeDrag;
      p.vel.z *= smokeDrag;
      p.vel.y = p.vel.y * Math.exp(-0.9 * dt) + 0.22 * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.rot += p.rotSpeed * dt * (1.0 - t * 0.55);

      // Ease-out billowing expansion & smooth cubic fade-in / long atmospheric fade-out
      const growT = 1.0 - Math.pow(1.0 - t, 1.85);
      const scale = THREE.MathUtils.lerp(p.startScale, p.endScale, growT);
      const fadeIn = THREE.MathUtils.smoothstep(t, 0.0, 0.14);
      const fadeOut = Math.pow(1.0 - t, 1.45);
      const alpha = p.baseAlpha * fadeIn * fadeOut;

      csArr[i4] = p.pos.x;
      csArr[i4 + 1] = p.pos.y;
      csArr[i4 + 2] = p.pos.z;
      csArr[i4 + 3] = scale;

      prArr[i4] = p.rot;
      prArr[i4 + 1] = alpha;
      prArr[i4 + 2] = p.tile;
      prArr[i4 + 3] = p.warmMix;
    }
    if (smokeDirty) {
      this.smokeCenterScaleAttr.needsUpdate = true;
      this.smokeParamsAttr.needsUpdate = true;
    }

    // Integrate rubber marbles
    let marbleDirty = false;
    for (let i = 0; i < MAX_MARBLES; i++) {
      const m = this.marbles[i];
      if (!m.active) continue;
      marbleDirty = true;
      m.age += dt;
      if (m.age >= m.maxAge) {
        m.active = false;
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.marbleInstanced.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      m.vel.y -= 13.5 * dt;
      m.pos.addScaledVector(m.vel, dt);
      if (m.pos.y < 0.02) {
        m.pos.y = 0.02;
        m.vel.y = Math.abs(m.vel.y) * 0.28;
        m.vel.x *= 0.65;
        m.vel.z *= 0.65;
      }
      const s = m.scale * (1.0 - (m.age / m.maxAge) * 0.65);
      this.dummy.position.copy(m.pos);
      this.dummy.rotation.set(m.age * 11, m.age * 8, 0);
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.marbleInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    if (marbleDirty) this.marbleInstanced.instanceMatrix.needsUpdate = true;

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

      // Realistic blackbody cooling curve: white-gold -> bright amber -> deep ember red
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

      // Pale incandescent combustion core -> warm natural exhaust amber tip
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
