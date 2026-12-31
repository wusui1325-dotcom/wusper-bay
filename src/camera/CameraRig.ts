import * as THREE from 'three';
import { VehiclePhysics } from '../physics/VehiclePhysics';

export type CameraModeId = 'chase' | 'drift' | 'hood' | 'cockpit' | 'orbit';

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
  private orbitPitch = 0.21;
  private orbitIdleTimer = 0;
  private isDraggingOrbit = false;
  private initialized = false;
  private shakeIntensity = 0;

  // Scratch vectors (zero per-frame GC)
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly localEye = new THREE.Vector3();
  private readonly localTarget = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(54, aspect, 0.12, 2200);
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
    this.orbitPitch = this.mode === 'orbit' ? 0.24 : 0.21;
    this.initialized = false;
  }

  public addImpactShake(amount: number): void {
    this.shakeIntensity = Math.min(0.45, Math.max(this.shakeIntensity, amount));
  }

  public addOrbitDelta(dx: number, dy: number): void {
    this.isDraggingOrbit = true;
    this.orbitIdleTimer = 0;
    this.orbitYawOffset -= dx * 0.0052;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.004, 0.05, 1.05);
  }

  public endOrbitDrag(): void {
    this.isDraggingOrbit = false;
  }

  public update(dt: number, vehicle: VehiclePhysics, chassisGroup: THREE.Object3D): void {
    const cdt = Math.min(dt, 0.05);
    const mode = this.mode;
    const telem = vehicle.telemetry;
    const speedRatio = Math.min(1, telem.speedKmh / 260);
    const n2oBoostFov = telem.nitrousActive ? 8.5 : 0;

    // Decay impact camera shake
    this.shakeIntensity = Math.max(0, this.shakeIntensity - cdt * 1.8);
    const shakeX = (Math.random() - 0.5) * this.shakeIntensity;
    const shakeY = (Math.random() - 0.5) * this.shakeIntensity * 0.7;

    // 1) Interior Cockpit Camera (Driver Seat behind Steering_Wheel looking out through one-way clear glass!)
    if (mode === 'cockpit') {
      chassisGroup.updateWorldMatrix(true, false);
      // Driver head height in Tesla Model 3 GLB: Steering_Wheel center at (0.39, 0.787, 0.367)
      this.localEye.set(0.39, 1.11, -0.15);
      this.localTarget.set(0.37, 0.97, 16.0);
      this.desiredPos.copy(this.localEye).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredLook.copy(this.localTarget).applyMatrix4(chassisGroup.matrixWorld);

      // Subtle G-force head shift & road vibration in cockpit
      this.desiredPos.x += shakeX * 0.14;
      this.desiredPos.y += shakeY * 0.14;

      this.up.set(0, 1, 0).applyQuaternion(vehicle.renderQuat);
      this.camera.up.copy(this.up);
      this.camera.position.copy(this.desiredPos);
      this.camera.lookAt(this.desiredLook);

      const targetFov = 64 + speedRatio * 7 + n2oBoostFov * 0.65;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, cdt * 8);
      this.camera.updateProjectionMatrix();
      return;
    }

    // 2) Front Hood Track Camera
    if (mode === 'hood') {
      chassisGroup.updateWorldMatrix(true, false);
      this.localEye.set(0.0, 1.24, 0.68);
      this.localTarget.set(0.0, 1.02, 24.0);
      this.desiredPos.copy(this.localEye).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredLook.copy(this.localTarget).applyMatrix4(chassisGroup.matrixWorld);
      this.desiredPos.x += shakeX * 0.2;
      this.desiredPos.y += shakeY * 0.2;

      this.up.set(0, 1, 0).applyQuaternion(vehicle.renderQuat);
      this.camera.up.copy(this.up);
      this.camera.position.copy(this.desiredPos);
      this.camera.lookAt(this.desiredLook);

      const targetFov = 58 + speedRatio * 10 + n2oBoostFov * 0.8;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, cdt * 7);
      this.camera.updateProjectionMatrix();
      return;
    }

    // Reset world up for exterior chase / drift / orbit cameras
    this.camera.up.set(0, 1, 0);

    const carHeading = vehicle.getHeadingYaw();
    const vx = vehicle.body.velocity.x;
    const vz = vehicle.body.velocity.z;
    const horizSpeed = Math.hypot(vx, vz);
    const velYaw = horizSpeed > 3.5 && telem.forwardSpeed > 1.5 ? Math.atan2(vx, vz) : carHeading;

    // Drift cam blends strongly toward velocity direction so you frame the side of the drifting car heroically!
    let targetYaw = carHeading;
    if (mode === 'drift' && horizSpeed > 4.0 && telem.forwardSpeed > 1.0) {
      let slipDiff = velYaw - carHeading;
      while (slipDiff > Math.PI) slipDiff -= Math.PI * 2;
      while (slipDiff < -Math.PI) slipDiff += Math.PI * 2;
      targetYaw = carHeading + slipDiff * 0.72;
    } else if (mode === 'chase' && horizSpeed > 6.0 && telem.forwardSpeed > 2.0) {
      // Subtle Forza-style velocity blend in standard chase cam
      let slipDiff = velYaw - carHeading;
      while (slipDiff > Math.PI) slipDiff -= Math.PI * 2;
      while (slipDiff < -Math.PI) slipDiff += Math.PI * 2;
      targetYaw = carHeading + slipDiff * 0.34;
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
        this.orbitPitch += (0.21 - this.orbitPitch) * (1 - Math.exp(-cdt * 3.0));
      }
    }
    if (mode === 'orbit' && !this.isDraggingOrbit) {
      this.orbitYawOffset += cdt * 0.28;
    }

    const baseYaw =
      mode === 'orbit'
        ? carHeading + Math.PI * 0.78 + this.orbitYawOffset
        : this.smoothYaw + this.orbitYawOffset;

    const dist =
      mode === 'orbit'
        ? 6.6
        : mode === 'drift'
          ? 6.3 + speedRatio * 1.1 + (telem.nitrousActive ? 0.55 : 0)
          : 5.9 + speedRatio * 1.25 + (telem.nitrousActive ? 0.65 : 0);

    const elev = mode === 'orbit' ? this.orbitPitch : Math.max(0.09, this.orbitPitch);
    const horizDist = dist * Math.cos(elev);
    const vertDist = Math.max(0.75, 1.35 + dist * Math.sin(elev));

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
      groundY + (mode === 'orbit' ? 0.78 : 1.05),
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
