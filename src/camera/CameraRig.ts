import * as THREE from 'three';
import { VehiclePhysics } from '../physics/VehiclePhysics';

export type CameraModeId = 'chase' | 'drift' | 'cockpit' | 'hood' | 'orbit';

export interface CameraModeSpec {
  id: CameraModeId;
  label: string;
}

export const CAMERA_MODES: CameraModeSpec[] = [
  { id: 'chase', label: '標準追尾' },
  { id: 'drift', label: '漂移視角' },
  { id: 'cockpit', label: '駕駛艙' },
  { id: 'hood', label: '引擎蓋' },
  { id: 'orbit', label: '環視鑑賞' },
];

export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public modeIndex = 0;

  private readonly smoothPos = new THREE.Vector3();
  private readonly smoothLook = new THREE.Vector3();
  private smoothYaw = 0;
  private orbitYawOffset = 0;
  private orbitPitch = 0.20;
  private orbitIdleTimer = 0;
  private isDraggingOrbit = false;
  private initialized = false;
  private shakeIntensity = 0;

  // Dynamic cockpit head-tracking state (Look-to-Apex + G-force inertia)
  private cockpitLookYaw = 0;
  private cockpitHeadX = 0;
  private cockpitHeadZ = 0;

  // Scratch vectors (zero per-frame GC)
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly localEye = new THREE.Vector3();
  private readonly localTarget = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(54, aspect, 0.08, 2200);
  }

  public get mode(): CameraModeId {
    return CAMERA_MODES[this.modeIndex].id;
  }

  public setModeById(id: CameraModeId): CameraModeSpec {
    const idx = CAMERA_MODES.findIndex((m) => m.id === id);
    if (idx >= 0) {
      this.modeIndex = idx;
      this.resetOrbit();
    }
    return CAMERA_MODES[this.modeIndex];
  }

  public cycleMode(): CameraModeSpec {
    this.modeIndex = (this.modeIndex + 1) % CAMERA_MODES.length;
    this.resetOrbit();
    return CAMERA_MODES[this.modeIndex];
  }

  private resetOrbit(): void {
    this.orbitYawOffset = 0;
    this.orbitPitch = this.mode === 'orbit' ? 0.24 : 0.20;
    this.cockpitLookYaw = 0;
    this.cockpitHeadX = 0;
    this.cockpitHeadZ = 0;
    this.initialized = false;
  }

  public addImpactShake(amount: number): void {
    this.shakeIntensity = Math.min(0.45, Math.max(this.shakeIntensity, amount));
  }

  public addOrbitDelta(dx: number, dy: number): void {
    this.isDraggingOrbit = true;
    this.orbitIdleTimer = 0;
    this.orbitYawOffset -= dx * 0.005;
    if (this.mode === 'cockpit') {
      this.orbitYawOffset = THREE.MathUtils.clamp(this.orbitYawOffset, -0.95, 0.95);
      this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.0035, -0.25, 0.35);
    } else {
      this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.004, 0.05, 1.05);
    }
  }

  public endOrbitDrag(): void {
    this.isDraggingOrbit = false;
  }

  public update(dt: number, vehicle: VehiclePhysics, chassisGroup: THREE.Object3D): void {
    const cdt = Math.min(dt, 0.05);
    const mode = this.mode;
    const telem = vehicle.telemetry;
    const speedRatio = Math.min(1, telem.speedKmh / 260);
    const n2oBoostFov = telem.nitrousActive ? 7.5 : 0;

    // Decay impact camera shake
    this.shakeIntensity = Math.max(0, this.shakeIntensity - cdt * 1.9);
    const shakeX = (Math.random() - 0.5) * this.shakeIntensity;
    const shakeY = (Math.random() - 0.5) * this.shakeIntensity * 0.7;

    // =========================================================================
    // 1) PRO MOTORSPORT COCKPIT CAMERA (GT7 / Assetto Corsa Calibrated Framing)
    // =========================================================================
    if (mode === 'cockpit') {
      chassisGroup.updateWorldMatrix(true, false);

      // Gentle re-centering of manual head look when driving
      if (!this.isDraggingOrbit) {
        this.orbitIdleTimer += cdt;
        if (this.orbitIdleTimer > 1.2) {
          this.orbitYawOffset *= Math.exp(-cdt * 4.5);
          this.orbitPitch *= Math.exp(-cdt * 4.5);
        }
      }

      // Dynamic Drift Look-to-Apex: smoothly turns driver head into the slide / velocity vector
      // Note: turning/drifting LEFT -> bodySlipRad < 0 -> driver looks slightly LEFT (+X local!)
      const slipLookTarget =
        telem.speedKmh > 18
          ? THREE.MathUtils.clamp(-telem.bodySlipRad * 0.55 - telem.steerNormalized * 0.07, -0.44, 0.44)
          : -telem.steerNormalized * 0.05;
      this.cockpitLookYaw += (slipLookTarget - this.cockpitLookYaw) * (1 - Math.exp(-cdt * 6.5));

      // Subtle physical G-force head shift (never clips A-pillar or seat backrest)
      const targetHeadX = THREE.MathUtils.clamp(telem.latG * 0.018, -0.028, 0.028);
      const targetHeadZ = THREE.MathUtils.clamp(-telem.longG * 0.018, -0.028, 0.024);
      this.cockpitHeadX += (targetHeadX - this.cockpitHeadX) * (1 - Math.exp(-cdt * 8.0));
      this.cockpitHeadZ += (targetHeadZ - this.cockpitHeadZ) * (1 - Math.exp(-cdt * 8.0));

      // Calibrated driver eye position inside Tesla Model 3:
      // - Centered over Steering_Wheel (X=0.39)
      // - Slightly further back (Z=-0.165) & FOV 60 deg so FULL upper 85% of wheel, metallic spokes,
      //   silver Tesla emblem, wood dash, left mirror, & live Tesla touchscreen frame harmoniously!
      const speedVib =
        telem.speedKmh > 120
          ? Math.sin(performance.now() * 0.045) * 0.0018 * Math.min(1, (telem.speedKmh - 120) / 140)
          : 0;

      this.localEye.set(
        0.388 + this.cockpitHeadX,
        1.124 + shakeY * 0.06 + speedVib,
        -0.165 + this.cockpitHeadZ
      );

      // Gaze angled ~5.6 deg downward onto proving ground so horizon sits at golden ~58% height
      const totalLookYaw = this.cockpitLookYaw + this.orbitYawOffset;
      const lookDist = 14.0;
      const lookPitchDrop = -1.38 - (this.isDraggingOrbit ? this.orbitPitch * 5.0 : 0);
      this.localTarget.set(
        this.localEye.x + Math.sin(totalLookYaw) * lookDist,
        this.localEye.y + lookPitchDrop,
        this.localEye.z + Math.cos(totalLookYaw) * lookDist
      );

      this.desiredPos.copy(this.localEye).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredLook.copy(this.localTarget).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredPos.x += shakeX * 0.10;

      // Horizon-stabilized cockpit up vector (blends 65% chassis roll + 35% world up)
      this.up.set(0, 1, 0).applyQuaternion(vehicle.renderQuat);
      this.up.lerp(this.worldUp, 0.35).normalize();
      this.camera.up.copy(this.up);
      this.camera.position.copy(this.desiredPos);
      this.camera.lookAt(this.desiredLook);

      // Crisp 60 deg single-screen cockpit FOV expanding smoothly at high speeds & N2O
      const targetFov = 60 + speedRatio * 7.0 + n2oBoostFov * 0.55;
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-cdt * 7));
      this.camera.updateProjectionMatrix();
      return;
    }

    // =========================================================================
    // 2) FRONT HOOD TRACK CAMERA
    // =========================================================================
    if (mode === 'hood') {
      chassisGroup.updateWorldMatrix(true, false);
      this.localEye.set(0.0, 1.24, 0.68);
      this.localTarget.set(0.0, 0.94, 24.0);
      this.desiredPos.copy(this.localEye).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredLook.copy(this.localTarget).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredPos.x += shakeX * 0.16;
      this.desiredPos.y += shakeY * 0.16;

      this.up.set(0, 1, 0).applyQuaternion(vehicle.renderQuat).lerp(this.worldUp, 0.45).normalize();
      this.camera.up.copy(this.up);
      this.camera.position.copy(this.desiredPos);
      this.camera.lookAt(this.desiredLook);

      const targetFov = 57 + speedRatio * 10 + n2oBoostFov * 0.75;
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-cdt * 7));
      this.camera.updateProjectionMatrix();
      return;
    }

    // =========================================================================
    // 3) EXTERIOR CHASE / DRIFT / ORBIT CAMERAS
    // =========================================================================
    this.camera.up.set(0, 1, 0);

    const carHeading = vehicle.getHeadingYaw();
    const vx = vehicle.body.velocity.x;
    const vz = vehicle.body.velocity.z;
    const horizSpeed = Math.hypot(vx, vz);
    const velYaw = horizSpeed > 3.5 && telem.forwardSpeed > 1.5 ? Math.atan2(vx, vz) : carHeading;

    let targetYaw = carHeading;
    if (mode === 'drift' && horizSpeed > 4.0 && telem.forwardSpeed > 1.0) {
      let slipDiff = velYaw - carHeading;
      while (slipDiff > Math.PI) slipDiff -= Math.PI * 2;
      while (slipDiff < -Math.PI) slipDiff += Math.PI * 2;
      targetYaw = carHeading + slipDiff * 0.72;
    } else if (mode === 'chase' && horizSpeed > 6.0 && telem.forwardSpeed > 2.0) {
      let slipDiff = velYaw - carHeading;
      while (slipDiff > Math.PI) slipDiff -= Math.PI * 2;
      while (slipDiff < -Math.PI) slipDiff += Math.PI * 2;
      targetYaw = carHeading + slipDiff * 0.36;
    }

    let yawDiff = targetYaw - this.smoothYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    const yawRate = mode === 'drift' ? 5.2 : 7.4;
    if (!this.initialized) {
      this.smoothYaw = targetYaw;
    } else {
      this.smoothYaw += yawDiff * (1 - Math.exp(-cdt * yawRate));
    }

    if (!this.isDraggingOrbit && (mode === 'chase' || mode === 'drift')) {
      this.orbitIdleTimer += cdt;
      if (this.orbitIdleTimer > 1.8 && telem.speedKmh > 6) {
        this.orbitYawOffset *= Math.exp(-cdt * 3.0);
        this.orbitPitch += (0.20 - this.orbitPitch) * (1 - Math.exp(-cdt * 3.0));
      }
    }
    if (mode === 'orbit' && !this.isDraggingOrbit) {
      this.orbitYawOffset += cdt * 0.26;
    }

    const baseYaw =
      mode === 'orbit'
        ? carHeading + Math.PI * 0.78 + this.orbitYawOffset
        : this.smoothYaw + this.orbitYawOffset;

    // Subtle elastic longitudinal G-force camera lag (pulls slightly back on hard launch/N2O, tightens on hard brake!)
    const longElasticDist = THREE.MathUtils.clamp(telem.longG * 0.26, -0.34, 0.42);
    const dist =
      mode === 'orbit'
        ? 6.5
        : mode === 'drift'
          ? 6.1 + speedRatio * 1.1 + (telem.nitrousActive ? 0.55 : 0) + longElasticDist
          : 5.8 + speedRatio * 1.2 + (telem.nitrousActive ? 0.60 : 0) + longElasticDist;

    const elev = mode === 'orbit' ? this.orbitPitch : Math.max(0.09, this.orbitPitch);
    const horizDist = dist * Math.cos(elev);
    const vertDist = Math.max(0.75, 1.32 + dist * Math.sin(elev) - telem.chassisPitchRad * 1.35);

    const groundY = vehicle.renderPos.y - vehicle.cgOffsetY;
    this.desiredPos.set(
      vehicle.renderPos.x - Math.sin(baseYaw) * horizDist,
      groundY + vertDist,
      vehicle.renderPos.z - Math.cos(baseYaw) * horizDist
    );

    const lookAhead = mode === 'orbit' ? 0.0 : 3.6 + speedRatio * 4.2;
    this.fwd.set(Math.sin(carHeading), 0, Math.cos(carHeading));
    this.desiredLook.set(
      vehicle.renderPos.x + this.fwd.x * lookAhead,
      groundY + (mode === 'orbit' ? 0.78 : 1.02 - telem.chassisPitchRad * 0.9),
      vehicle.renderPos.z + this.fwd.z * lookAhead
    );

    if (!this.initialized) {
      this.smoothPos.copy(this.desiredPos);
      this.smoothLook.copy(this.desiredLook);
      this.initialized = true;
    } else {
      const posAlpha = 1 - Math.exp(-cdt * (mode === 'orbit' ? 8.0 : 12.5));
      const lookAlpha = 1 - Math.exp(-cdt * 16.0);
      this.smoothPos.lerp(this.desiredPos, posAlpha);
      this.smoothLook.lerp(this.desiredLook, lookAlpha);
    }

    if (this.smoothPos.y < 0.45) this.smoothPos.y = 0.45;

    this.camera.position.set(
      this.smoothPos.x + shakeX,
      this.smoothPos.y + shakeY,
      this.smoothPos.z
    );
    this.camera.lookAt(this.smoothLook);

    const targetFov =
      mode === 'orbit'
        ? 44
        : (mode === 'drift' ? 56 : 53) + speedRatio * 12 + n2oBoostFov;
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-cdt * 7));
    this.camera.updateProjectionMatrix();
  }
}
