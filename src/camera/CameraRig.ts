import * as THREE from 'three';
import { CarController } from '../vehicle/CarController';

export type CameraMode = 'chase' | 'low' | 'hood' | 'cockpit' | 'orbit';

export const CAMERA_MODES: { id: CameraMode; label: string }[] = [
  { id: 'chase', label: '追尾' },
  { id: 'low', label: '低位' },
  { id: 'hood', label: '引擎蓋' },
  { id: 'cockpit', label: '駕駛艙' },
  { id: 'orbit', label: '環視' },
];

export class CameraRig {
  public camera: THREE.PerspectiveCamera;
  public modeIndex = 0;

  private smoothPos = new THREE.Vector3();
  private smoothLook = new THREE.Vector3();
  private smoothYaw = Math.PI;
  private orbitYawOffset = 0;
  private orbitPitch = 0.22;
  private orbitIdleTimer = 0;
  private isDraggingOrbit = false;
  private initialized = false;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(54, aspect, 0.14, 4200);
  }

  public get mode(): CameraMode {
    return CAMERA_MODES[this.modeIndex].id;
  }

  public cycleMode(): { id: CameraMode; label: string } {
    this.modeIndex = (this.modeIndex + 1) % CAMERA_MODES.length;
    this.orbitYawOffset = 0;
    this.orbitPitch = this.mode === 'orbit' ? 0.28 : 0.2;
    this.initialized = false;
    return CAMERA_MODES[this.modeIndex];
  }

  public addOrbitDelta(dx: number, dy: number): void {
    this.isDraggingOrbit = true;
    this.orbitIdleTimer = 0;
    this.orbitYawOffset -= dx * 0.0055;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.0042, 0.05, 1.15);
  }

  public endOrbitDrag(): void {
    this.isDraggingOrbit = false;
  }

  public update(dt: number, car: CarController): void {
    const cdt = Math.min(dt, 0.05);
    const mode = this.mode;
    const speedRatio = Math.min(1, car.speedKmh / 220);

    // Smooth camera heading follow (shortest angular path)
    let diff = car.heading - this.smoothYaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.smoothYaw += diff * Math.min(1, cdt * (mode === 'chase' ? 6.2 : 8.5));

    // Gently re-center manual orbit back behind car once driving in chase/low mode
    if (!this.isDraggingOrbit && (mode === 'chase' || mode === 'low')) {
      this.orbitIdleTimer += cdt;
      if (this.orbitIdleTimer > 2.2 && car.speedKmh > 6) {
        this.orbitYawOffset *= Math.exp(-cdt * 2.8);
        this.orbitPitch += (0.2 - this.orbitPitch) * Math.min(1, cdt * 2.5);
      }
    }

    if (mode === 'orbit' && !this.isDraggingOrbit) {
      this.orbitYawOffset += cdt * 0.24;
    }

    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();
    let targetFov = 54;

    if (mode === 'cockpit') {
      // Driver seat inside the Tesla Model 3 looking over Steering_Wheel & Central_Touchscreen
      const localEye = new THREE.Vector3(0.39, 1.10, -0.06);
      const localTarget = new THREE.Vector3(0.36, 1.03, 18.0);
      car.bodyPivot.updateWorldMatrix(true, false);
      desiredPos.copy(localEye).applyMatrix4(car.bodyPivot.matrixWorld);
      desiredLook.copy(localTarget).applyMatrix4(car.bodyPivot.matrixWorld);
      targetFov = 62 + speedRatio * 7;
      this.camera.position.copy(desiredPos);
      this.camera.lookAt(desiredLook);
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, cdt * 6);
      this.camera.updateProjectionMatrix();
      return;
    }

    if (mode === 'hood') {
      const localEye = new THREE.Vector3(0.0, 1.24, 0.72);
      const localTarget = new THREE.Vector3(0.0, 1.02, 24.0);
      car.bodyPivot.updateWorldMatrix(true, false);
      desiredPos.copy(localEye).applyMatrix4(car.bodyPivot.matrixWorld);
      desiredLook.copy(localTarget).applyMatrix4(car.bodyPivot.matrixWorld);
      targetFov = 58 + speedRatio * 10;
      this.camera.position.copy(desiredPos);
      this.camera.lookAt(desiredLook);
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, cdt * 6);
      this.camera.updateProjectionMatrix();
      return;
    }

    // Chase / Low / Orbit spherical follow camera
    const baseYaw = mode === 'orbit' ? car.heading + Math.PI * 0.75 + this.orbitYawOffset : this.smoothYaw + this.orbitYawOffset;
    const dist =
      mode === 'low'
        ? 5.3 + speedRatio * 0.9
        : mode === 'orbit'
          ? 7.2
          : 6.45 + speedRatio * 1.45;
    const heightBase = mode === 'low' ? 1.55 : 2.15;

    const elevAngle = mode === 'low' ? Math.max(0.06, this.orbitPitch * 0.65) : this.orbitPitch;
    const horizDist = dist * Math.cos(elevAngle);
    const vertDist = Math.max(0.65, heightBase + dist * Math.sin(elevAngle) - 0.8);

    desiredPos.set(
      car.position.x - Math.sin(baseYaw) * horizDist,
      car.position.y + vertDist,
      car.position.z - Math.cos(baseYaw) * horizDist
    );

    // Slight look-ahead down the avenue
    const lookAhead = mode === 'orbit' ? 0.0 : 4.2 + speedRatio * 4.5;
    desiredLook.set(
      car.position.x + Math.sin(car.heading) * lookAhead,
      car.position.y + (mode === 'low' ? 0.98 : 1.15),
      car.position.z + Math.cos(car.heading) * lookAhead
    );

    targetFov = mode === 'low' ? 56 + speedRatio * 13 : mode === 'orbit' ? 46 : 52 + speedRatio * 13;

    if (!this.initialized) {
      this.smoothPos.copy(desiredPos);
      this.smoothLook.copy(desiredLook);
      this.initialized = true;
    } else {
      const posLerp = mode === 'orbit' ? 8.0 : 10.5;
      this.smoothPos.lerp(desiredPos, Math.min(1, cdt * posLerp));
      this.smoothLook.lerp(desiredLook, Math.min(1, cdt * 14.0));
    }

    // Never clip below deck/ground
    const minCamY = car.position.y + 0.55;
    if (this.smoothPos.y < minCamY) this.smoothPos.y = minCamY;

    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, cdt * 6);
    this.camera.updateProjectionMatrix();
  }
}
