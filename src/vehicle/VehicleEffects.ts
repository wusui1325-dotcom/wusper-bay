import * as THREE from 'three';
import { VehicleTelemetry } from '../physics/VehiclePhysics';

interface SmokeParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  kind: 'smoke' | 'n2o' | 'spark';
}

const MAX_SKIDS = 520;
const MAX_PARTICLES = 140;

export class VehicleEffects {
  public readonly group = new THREE.Group();

  // Instanced tire skidmarks (1 draw call total, zero GC!)
  private readonly skidInstanced: THREE.InstancedMesh;
  private skidCursor = 0;
  private skidTimer = 0;
  private readonly dummy = new THREE.Object3D();

  // Instanced pooled particles for tire smoke, N2O exhaust heat plume, and barrier sparks
  private readonly smokeInstanced: THREE.InstancedMesh;
  private readonly sparkInstanced: THREE.InstancedMesh;
  private readonly n2oInstanced: THREE.InstancedMesh;
  private readonly particles: SmokeParticle[] = [];
  private smokeTimer = 0;
  private n2oTimer = 0;

  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpLeft = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly zeroScale = new THREE.Vector3(0, 0, 0);

  constructor() {
    // 1) Skidmarks InstancedMesh
    const skidGeo = new THREE.PlaneGeometry(0.28, 0.92);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0x101215,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    this.skidInstanced = new THREE.InstancedMesh(skidGeo, skidMat, MAX_SKIDS);
    this.skidInstanced.frustumCulled = false;
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_SKIDS; i++) {
      this.skidInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.skidInstanced.instanceMatrix.needsUpdate = true;
    this.group.add(this.skidInstanced);

    // 2) Tire Smoke InstancedMesh (soft wispy radial-gradient rubber smoke billboard — zero hard sphere edges!)
    const smokeCanvas = document.createElement('canvas');
    smokeCanvas.width = 128;
    smokeCanvas.height = 128;
    const sctx = smokeCanvas.getContext('2d')!;
    const sgrad = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
    sgrad.addColorStop(0.0, 'rgba(222, 226, 232, 0.55)');
    sgrad.addColorStop(0.45, 'rgba(206, 212, 220, 0.28)');
    sgrad.addColorStop(0.80, 'rgba(196, 202, 210, 0.08)');
    sgrad.addColorStop(1.0, 'rgba(196, 202, 210, 0.0)');
    sctx.fillStyle = sgrad;
    sctx.fillRect(0, 0, 128, 128);
    const smokeTex = new THREE.CanvasTexture(smokeCanvas);
    smokeTex.colorSpace = THREE.SRGBColorSpace;

    const smokeGeo = new THREE.PlaneGeometry(0.95, 0.95);
    const smokeMat = new THREE.MeshBasicMaterial({
      map: smokeTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.smokeInstanced = new THREE.InstancedMesh(smokeGeo, smokeMat, MAX_PARTICLES);
    this.smokeInstanced.frustumCulled = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.smokeInstanced.instanceMatrix.needsUpdate = true;
    this.group.add(this.smokeInstanced);

    // 3) N2O Heat Exhaust Plume (realistic white-amber combustion jet, zero neon)
    const n2oGeo = new THREE.ConeGeometry(0.11, 0.55, 8);
    n2oGeo.rotateX(-Math.PI / 2);
    const n2oMat = new THREE.MeshBasicMaterial({
      color: 0xe6effc,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.n2oInstanced = new THREE.InstancedMesh(n2oGeo, n2oMat, MAX_PARTICLES);
    this.n2oInstanced.frustumCulled = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.n2oInstanced.instanceMatrix.needsUpdate = true;
    this.group.add(this.n2oInstanced);

    // 4) Metallic Collision Sparks
    const sparkGeo = new THREE.BoxGeometry(0.035, 0.035, 0.24);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xf4c36a,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.sparkInstanced = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_PARTICLES);
    this.sparkInstanced.frustumCulled = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.sparkInstanced.instanceMatrix.needsUpdate = true;
    this.group.add(this.sparkInstanced);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        startScale: 1,
        endScale: 2,
        kind: 'smoke',
      });
    }
  }

  private spawnParticle(
    kind: SmokeParticle['kind'],
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    startScale: number,
    endScale: number
  ): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) {
        p.active = true;
        p.kind = kind;
        p.pos.set(px, py, pz);
        p.vel.set(vx, vy, vz);
        p.age = 0;
        p.maxAge = maxAge;
        p.startScale = startScale;
        p.endScale = endScale;
        return;
      }
    }
  }

  public emitCollisionSparks(point: THREE.Vector3, normal: THREE.Vector3, speed: number): void {
    const count = Math.min(20, Math.max(6, Math.round(speed * 1.4)));
    for (let i = 0; i < count; i++) {
      const spread = 5.5;
      const vx = normal.x * (3 + Math.random() * 5) + (Math.random() - 0.5) * spread;
      const vy = Math.abs(normal.y) * 2 + 1.5 + Math.random() * 4.5;
      const vz = normal.z * (3 + Math.random() * 5) + (Math.random() - 0.5) * spread;
      this.spawnParticle('spark', point.x, point.y, point.z, vx, vy, vz, 0.25 + Math.random() * 0.25, 1.0, 0.2);
    }
  }

  public clearAll(): void {
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_SKIDS; i++) {
      this.skidInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.skidInstanced.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.particles.length; i++) {
      this.particles[i].active = false;
      this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
      this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
      this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    this.smokeInstanced.instanceMatrix.needsUpdate = true;
    this.n2oInstanced.instanceMatrix.needsUpdate = true;
    this.sparkInstanced.instanceMatrix.needsUpdate = true;
  }

  public update(
    dt: number,
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    carVelX: number,
    carVelZ: number,
    telemetry: VehicleTelemetry,
    cameraQuat: THREE.Quaternion
  ): void {
    this.skidTimer += dt;
    this.smokeTimer += dt;
    this.n2oTimer += dt;

    const velSpeed = Math.hypot(carVelX, carVelZ);
    const velYaw = velSpeed > 1.2 ? Math.atan2(carVelX, carVelZ) : Math.atan2(this.tmpFwd.x, this.tmpFwd.z);

    this.tmpFwd.set(0, 0, 1).applyQuaternion(carQuat);
    this.tmpLeft.set(1, 0, 0).applyQuaternion(carQuat);
    this.tmpUp.set(0, 1, 0).applyQuaternion(carQuat);

    // 1) Lay down instanced skidmarks at actual slipping wheel contact patches
    if (this.skidTimer >= 0.022 && telemetry.speedKmh > 12) {
      let wroteAny = false;
      for (let i = 0; i < 4; i++) {
        const w = telemetry.wheels[i];
        if (w.grounded && w.slipRatio > 0.34) {
          this.dummy.position.set(w.contactPoint.x, w.contactPoint.y + 0.022, w.contactPoint.z);
          this.dummy.rotation.set(0, velYaw, 0);
          const lenScale = THREE.MathUtils.clamp(velSpeed * 0.065, 0.75, 2.2);
          this.dummy.scale.set(1, 1, lenScale);
          this.dummy.updateMatrix();
          this.skidInstanced.setMatrixAt(this.skidCursor, this.dummy.matrix);
          this.skidCursor = (this.skidCursor + 1) % MAX_SKIDS;
          wroteAny = true;
        }
      }
      if (wroteAny) {
        this.skidTimer = 0;
        this.skidInstanced.instanceMatrix.needsUpdate = true;
      }
    }

    // 2) Tire smoke puffs from slipping rear/front wheels
    if (this.smokeTimer >= 0.038 && telemetry.speedKmh > 16) {
      let spawned = false;
      for (let i = 2; i < 4; i++) {
        const w = telemetry.wheels[i];
        if (w.grounded && w.slipRatio > 0.42) {
          this.spawnParticle(
            'smoke',
            w.contactPoint.x + (Math.random() - 0.5) * 0.16,
            w.contactPoint.y + 0.18,
            w.contactPoint.z + (Math.random() - 0.5) * 0.16,
            carVelX * 0.18 + (Math.random() - 0.5) * 1.4,
            0.75 + Math.random() * 0.65,
            carVelZ * 0.18 + (Math.random() - 0.5) * 1.4,
            0.65 + Math.random() * 0.35,
            0.55,
            2.45
          );
          spawned = true;
        }
      }
      if (spawned) this.smokeTimer = 0;
    }

    // 3) Twin rear diffuser N2O jet plumes when Nitrous is active
    if (telemetry.nitrousActive && this.n2oTimer >= 0.018) {
      this.n2oTimer = 0;
      for (const side of [-0.52, 0.52]) {
        this.tmpPos
          .copy(carPos)
          .addScaledVector(this.tmpFwd, -2.38)
          .addScaledVector(this.tmpUp, -0.18)
          .addScaledVector(this.tmpLeft, side);
        this.spawnParticle(
          'n2o',
          this.tmpPos.x,
          this.tmpPos.y,
          this.tmpPos.z,
          carVelX - this.tmpFwd.x * 16,
          -this.tmpFwd.y * 16 + (Math.random() - 0.5) * 0.6,
          carVelZ - this.tmpFwd.z * 16,
          0.11,
          0.95,
          0.15
        );
      }
    }

    // 4) Integrate & pack active particles into their 3 InstancedMeshes
    let smokeDirty = false;
    let n2oDirty = false;
    let sparkDirty = false;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) {
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
        this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
        this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
        this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
        this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
        smokeDirty = n2oDirty = sparkDirty = true;
        continue;
      }

      const t = p.age / p.maxAge;
      if (p.kind === 'spark') {
        p.vel.y -= 14.0 * dt;
      }
      p.pos.addScaledVector(p.vel, dt);
      if (p.kind === 'spark' && p.pos.y < 0.03) {
        p.pos.y = 0.03;
        p.vel.y = Math.abs(p.vel.y) * 0.35;
      }

      const sc = THREE.MathUtils.lerp(p.startScale, p.endScale, t);
      this.dummy.position.copy(p.pos);

      if (p.kind === 'smoke') {
        this.dummy.quaternion.copy(cameraQuat);
        const fade = Math.sin(Math.min(1, t) * Math.PI);
        const sVis = sc * (0.45 + 0.65 * fade);
        this.dummy.scale.set(sVis, sVis * 0.85, 1);
        this.dummy.updateMatrix();
        this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
        this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
        smokeDirty = true;
      } else if (p.kind === 'n2o') {
        this.dummy.quaternion.copy(carQuat);
        this.dummy.scale.set(sc, sc, sc * (1.2 + t * 0.6));
        this.dummy.updateMatrix();
        this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
        this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
        n2oDirty = true;
      } else {
        this.dummy.rotation.set(0, Math.atan2(p.vel.x, p.vel.z), 0);
        this.dummy.scale.set(sc, sc, sc * 1.3);
        this.dummy.updateMatrix();
        this.sparkInstanced.setMatrixAt(i, this.dummy.matrix);
        this.dummy.scale.copy(this.zeroScale);
        this.dummy.updateMatrix();
        this.smokeInstanced.setMatrixAt(i, this.dummy.matrix);
        this.n2oInstanced.setMatrixAt(i, this.dummy.matrix);
        sparkDirty = true;
      }
    }

    if (smokeDirty) this.smokeInstanced.instanceMatrix.needsUpdate = true;
    if (n2oDirty) this.n2oInstanced.instanceMatrix.needsUpdate = true;
    if (sparkDirty) this.sparkInstanced.instanceMatrix.needsUpdate = true;
  }
}
