import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { COLLISION_GROUP, ImpactEvent, PhysicsWorld, SurfaceType } from './PhysicsWorld';

export type DriveAssistMode = 'drift' | 'track' | 'pro';

export interface DriveModeSpec {
  id: DriveAssistMode;
  label: string;
}

export const DRIVE_MODES: DriveModeSpec[] = [
  { id: 'drift', label: '運動漂移' },
  { id: 'track', label: '賽道競速' },
  { id: 'pro', label: '專業擬真' },
];

export interface VehicleInput {
  steer: number;      // -1 (left) to +1 (right)
  throttle: number;   // 0 to 1
  brake: number;      // 0 to 1
  handbrake: boolean;
  nitrous: boolean;
}

export interface WheelTelemetry {
  grounded: boolean;
  compression: number;
  suspOffsetY: number;
  contactPoint: THREE.Vector3;
  contactNormal: THREE.Vector3;
  slipRatio: number;
  spinAngle: number;
  angularVel: number;
  surface: SurfaceType;
}

export interface VehicleTelemetry {
  speedKmh: number;
  forwardSpeed: number;
  lateralSpeed: number;
  rpm: number;
  maxRpm: number;
  gear: string;
  gearIndex: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
  nitrousActive: boolean;
  nitrousLevel: number;
  steerNormalized: number; // -1 (left) to +1 (right) for steering wheel visual
  frontSteerRad: number;   // + = left, - = right (front wheel visual)
  bodySlipRad: number;     // signed slip angle rad (for cockpit look-to-apex!)
  driftAngleDeg: number;
  isDrifting: boolean;
  driftDistanceM: number;
  longG: number;
  latG: number;
  absActive: boolean;
  tcsActive: boolean;
  brakingLights: boolean;
  reversingLights: boolean;
  tireSlipMax: number;
  zeroTo100: number | null;
  zeroTo200: number | null;
  lastLaunchActive: boolean;
  wheels: [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry];
}

// =============================================================================
// PHYSICAL CONSTANTS — Balanced 50.2/49.8 Performance Sport Sedan
// =============================================================================
const MASS = 1760;                  // kg
const GRAVITY = 9.81;
const CG_HEIGHT = 0.48;             // CG height above ground (m)
const CG_Z_OFFSET = 0.06;           // Shifts CG to exact 50.2% Front / 49.8% Rear weight balance!
const WHEELBASE = 2.875;            // m (1.4925 - (-1.3825))
const WHEEL_RADIUS = 0.337;         // Exact GLB wheel radius (m)
const SUSP_REST_LEN = 0.36;
const SUSP_STIFFNESS = 48000;       // N/m (~2.15 Hz sport sedan)
const SUSP_DAMP_BUMP = 3800;
const SUSP_DAMP_REBOUND = 5200;
const ARB_FRONT = 19500;
const ARB_REAR = 16500;
const STATIC_COMP = (MASS * GRAVITY * 0.25) / SUSP_STIFFNESS;

// Wheel mounts relative to balanced CG at (0, CG_HEIGHT, CG_Z_OFFSET):
// L_f = +1.4325 m, L_r = -1.4425 m -> natural neutral stability!
const WHEEL_MOUNTS = [
  { x: 0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: 1.4925 - CG_Z_OFFSET, isFront: true, isLeft: true },
  { x: -0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: 1.4925 - CG_Z_OFFSET, isFront: true, isLeft: false },
  { x: 0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: -1.3825 - CG_Z_OFFSET, isFront: false, isLeft: true },
  { x: -0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: -1.3825 - CG_Z_OFFSET, isFront: false, isLeft: false },
] as const;

// 6-speed motorsport sequential gear ratios
const GEAR_RATIOS = [3.48, 2.32, 1.66, 1.24, 0.96, 0.76];
const FINAL_DRIVE = 3.72;
const IDLE_RPM = 950;
const REDLINE_RPM = 8000;

/**
 * Progressive Brush/Pacejka lateral tire curve.
 * Smooth linear bite up to ~9 deg peak slip angle, followed by a gentle progressive plateau
 * so breaking rear traction feels gradual and readable rather than binary snap-oversteer.
 */
function tireLateralForce(slipRad: number, normalLoadN: number, mu: number, B: number, C: number, E: number): number {
  const D = mu * normalLoadN;
  const bx = B * slipRad;
  const inner = bx - E * (bx - Math.atan(bx));
  return -D * Math.sin(C * Math.atan(inner));
}

export class VehiclePhysics {
  public readonly body: CANNON.Body;
  public readonly cgOffsetY = CG_HEIGHT;
  public readonly cgOffsetZ = CG_Z_OFFSET;

  // Interpolated render state for silky-smooth rendering at any refresh rate
  public readonly prevPos = new THREE.Vector3();
  public readonly currPos = new THREE.Vector3();
  public readonly prevQuat = new THREE.Quaternion();
  public readonly currQuat = new THREE.Quaternion();
  public readonly renderPos = new THREE.Vector3();
  public readonly renderQuat = new THREE.Quaternion();

  public modeIndex = 0; // 0: drift (運動漂移), 1: track (賽道競速), 2: pro (專業擬真)
  public readonly telemetry: VehicleTelemetry;

  private readonly physicsWorld: PhysicsWorld;
  private readonly onImpact: (ev: ImpactEvent) => void;

  // Smooth steering & drift state
  private smoothSteerInput = 0;      // Filtered driver input -1..+1 (human ramp, zero digital twitch)
  private steerAngleRad = 0;         // Actual physical front wheel angle (+ left, - right)
  private steerVisualNorm = 0;       // -1 (left) to +1 (right) for cockpit wheel
  private smoothSlipRad = 0;         // Filtered body slip angle for smooth caster alignment
  private driftLatch = 0;            // 0..1 smooth drift engagement memory (decays cleanly on exit)
  private rearWheelSpin = 0;         // 0..1 rear longitudinal slip intensity for progressive throttle drift

  private currentGear = 1;
  private shiftTimer = 0;
  private smoothedRpm = IDLE_RPM;
  private nitrousLevel = 100;
  private nitrousLockout = false;
  private prevWheelComp: [number, number, number, number] = [STATIC_COMP, STATIC_COMP, STATIC_COMP, STATIC_COMP];
  private prevLocalVel = new THREE.Vector3();
  private smoothLongAccel = 0;
  private smoothLatAccel = 0;
  private driftDistance = 0;
  private impactCooldown = 0;
  private reverseEngaged = false;

  // Launch telemetry (0-100 / 0-200 km/h)
  private launchArmed = true;
  private launchRunning = false;
  private launchElapsed = 0;
  private best0To100: number | null = null;
  private best0To200: number | null = null;

  // Pre-allocated scratch math objects (zero GC in 120Hz loop)
  private readonly rayFrom = new CANNON.Vec3();
  private readonly rayTo = new CANNON.Vec3();
  private readonly rayResult = new CANNON.RaycastResult();
  private readonly rayOpts: CANNON.RayOptions = {
    collisionFilterMask: COLLISION_GROUP.GROUND,
    skipBackfaces: true,
  };
  private readonly cLocalPt = new CANNON.Vec3();
  private readonly cWorldPt = new CANNON.Vec3();
  private readonly cRelPt = new CANNON.Vec3();
  private readonly cWorldForce = new CANNON.Vec3();
  private readonly cVelAtPt = new CANNON.Vec3();

  private readonly basisFwd = new THREE.Vector3();
  private readonly basisUp = new THREE.Vector3();
  private readonly basisLeft = new THREE.Vector3();
  private readonly bodyQuatThree = new THREE.Quaternion();
  private readonly wFwd = new THREE.Vector3();
  private readonly wLeft = new THREE.Vector3();
  private readonly tmpV = new THREE.Vector3();

  private spawnPos = new THREE.Vector3(0, CG_HEIGHT + 0.02, -60);
  private spawnHeading = 0;

  constructor(physicsWorld: PhysicsWorld, onImpact: (ev: ImpactEvent) => void) {
    this.physicsWorld = physicsWorld;
    this.onImpact = onImpact;

    this.body = new CANNON.Body({
      mass: MASS,
      material: physicsWorld.chassisMat,
      linearDamping: 0.014,
      angularDamping: 0.05,
      allowSleep: false,
      collisionFilterGroup: COLLISION_GROUP.VEHICLE,
      collisionFilterMask: COLLISION_GROUP.GROUND | COLLISION_GROUP.WALL | COLLISION_GROUP.PROP,
    });

    // Compound hull aligned to balanced CG
    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(0.92, 0.28, 2.33)),
      new CANNON.Vec3(0, 0.50 - CG_HEIGHT, -CG_Z_OFFSET)
    );
    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(0.72, 0.24, 1.18)),
      new CANNON.Vec3(0, 1.04 - CG_HEIGHT, -0.14 - CG_Z_OFFSET)
    );

    // Authentic motorsport inertia tensor (high enough yaw inertia Iyy=3350 for weighty, non-snappy rotation!)
    this.body.inertia.set(980, 3350, 2900);
    this.body.invInertia.set(1 / 980, 1 / 3350, 1 / 2900);
    this.body.updateInertiaWorld(true);

    physicsWorld.world.addBody(this.body);

    this.body.addEventListener('collide', (e: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
      if (this.impactCooldown > 0) return;
      const other = e.body;
      const isGround = other.collisionFilterGroup === COLLISION_GROUP.GROUND;
      const relVel = Math.abs(e.contact.getImpactVelocityAlongNormal());
      const threshold = isGround ? 4.8 : other.collisionFilterGroup === COLLISION_GROUP.PROP ? 1.5 : 2.2;
      if (relVel < threshold) return;

      const isHeavy = other.collisionFilterGroup === COLLISION_GROUP.WALL || (isGround && relVel > 5.5);
      const pt = new THREE.Vector3(
        this.body.position.x + e.contact.ri.x,
        this.body.position.y + e.contact.ri.y,
        this.body.position.z + e.contact.ri.z
      );
      const nrm = new THREE.Vector3(e.contact.ni.x, e.contact.ni.y, e.contact.ni.z);

      this.impactCooldown = isHeavy ? 0.16 : 0.08;
      this.onImpact({
        speed: relVel,
        point: pt,
        normal: nrm,
        isHeavy,
      });
    });

    const makeWheelTelem = (): WheelTelemetry => ({
      grounded: true,
      compression: STATIC_COMP,
      suspOffsetY: 0,
      contactPoint: new THREE.Vector3(),
      contactNormal: new THREE.Vector3(0, 1, 0),
      slipRatio: 0,
      spinAngle: 0,
      angularVel: 0,
      surface: 'asphalt',
    });

    this.telemetry = {
      speedKmh: 0,
      forwardSpeed: 0,
      lateralSpeed: 0,
      rpm: IDLE_RPM,
      maxRpm: REDLINE_RPM,
      gear: 'N',
      gearIndex: 1,
      throttle: 0,
      brake: 0,
      handbrake: false,
      nitrousActive: false,
      nitrousLevel: 100,
      steerNormalized: 0,
      frontSteerRad: 0,
      bodySlipRad: 0,
      driftAngleDeg: 0,
      isDrifting: false,
      driftDistanceM: 0,
      longG: 0,
      latG: 0,
      absActive: false,
      tcsActive: false,
      brakingLights: false,
      reversingLights: false,
      tireSlipMax: 0,
      zeroTo100: null,
      zeroTo200: null,
      lastLaunchActive: false,
      wheels: [makeWheelTelem(), makeWheelTelem(), makeWheelTelem(), makeWheelTelem()],
    };

    this.reset();
  }

  public get driveMode(): DriveAssistMode {
    return DRIVE_MODES[this.modeIndex].id;
  }

  public cycleDriveMode(): DriveModeSpec {
    this.modeIndex = (this.modeIndex + 1) % DRIVE_MODES.length;
    return DRIVE_MODES[this.modeIndex];
  }

  public reset(): void {
    this.body.position.set(this.spawnPos.x, this.spawnPos.y, this.spawnPos.z);
    this.body.quaternion.setFromEuler(0, this.spawnHeading, 0);
    this.body.velocity.setZero();
    this.body.angularVelocity.setZero();
    this.body.force.setZero();
    this.body.torque.setZero();

    this.smoothSteerInput = 0;
    this.steerAngleRad = 0;
    this.steerVisualNorm = 0;
    this.smoothSlipRad = 0;
    this.driftLatch = 0;
    this.rearWheelSpin = 0;
    this.currentGear = 1;
    this.shiftTimer = 0;
    this.smoothedRpm = IDLE_RPM;
    this.nitrousLevel = 100;
    this.nitrousLockout = false;
    this.reverseEngaged = false;
    this.prevWheelComp = [STATIC_COMP, STATIC_COMP, STATIC_COMP, STATIC_COMP];
    this.prevLocalVel.set(0, 0, 0);
    this.smoothLongAccel = 0;
    this.smoothLatAccel = 0;
    this.driftDistance = 0;
    this.launchArmed = true;
    this.launchRunning = false;
    this.launchElapsed = 0;
    this.best0To100 = null;
    this.best0To200 = null;

    for (const w of this.telemetry.wheels) {
      w.grounded = true;
      w.compression = STATIC_COMP;
      w.suspOffsetY = 0;
      w.slipRatio = 0;
      w.angularVel = 0;
    }

    this.prevPos.set(this.body.position.x, this.body.position.y, this.body.position.z);
    this.currPos.copy(this.prevPos);
    this.renderPos.copy(this.prevPos);
    this.prevQuat.set(this.body.quaternion.x, this.body.quaternion.y, this.body.quaternion.z, this.body.quaternion.w);
    this.currQuat.copy(this.prevQuat);
    this.renderQuat.copy(this.prevQuat);
  }

  public snapshotBeforeStep(): void {
    this.prevPos.copy(this.currPos);
    this.prevQuat.copy(this.currQuat);
  }

  public syncAfterStep(): void {
    this.currPos.set(this.body.position.x, this.body.position.y, this.body.position.z);
    this.currQuat.set(this.body.quaternion.x, this.body.quaternion.y, this.body.quaternion.z, this.body.quaternion.w);
  }

  public interpolate(alpha: number): void {
    this.renderPos.lerpVectors(this.prevPos, this.currPos, alpha);
    this.renderQuat.slerpQuaternions(this.prevQuat, this.currQuat, alpha);
  }

  public applyForcesAndStepState(dt: number, input: VehicleInput): void {
    if (this.impactCooldown > 0) this.impactCooldown -= dt;
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    const mode = this.driveMode;

    // Extract world basis (+Z forward, +Y up, +X left)
    this.bodyQuatThree.set(
      this.body.quaternion.x,
      this.body.quaternion.y,
      this.body.quaternion.z,
      this.body.quaternion.w
    );
    this.basisFwd.set(0, 0, 1).applyQuaternion(this.bodyQuatThree);
    this.basisUp.set(0, 1, 0).applyQuaternion(this.bodyQuatThree);
    this.basisLeft.set(1, 0, 0).applyQuaternion(this.bodyQuatThree);

    const vx = this.body.velocity.x;
    const vy = this.body.velocity.y;
    const vz = this.body.velocity.z;
    const vLong = vx * this.basisFwd.x + vy * this.basisFwd.y + vz * this.basisFwd.z;
    const vLat = vx * this.basisLeft.x + vy * this.basisLeft.y + vz * this.basisLeft.z;
    const horizSpeed = Math.hypot(vLong, vLat);
    const speedKmh = horizSpeed * 3.6;

    const yawRate =
      this.body.angularVelocity.x * this.basisUp.x +
      this.body.angularVelocity.y * this.basisUp.y +
      this.body.angularVelocity.z * this.basisUp.z;

    // Signed body slip angle:
    // Turning/drifting LEFT (nose left of velocity -> vLat < 0) => bodySlipRad < 0
    // Turning/drifting RIGHT (nose right of velocity -> vLat > 0) => bodySlipRad > 0
    const rawSlipRad = horizSpeed > 2.5 && vLong > 0.5 ? Math.atan2(vLat, Math.max(0.8, vLong)) : 0;
    this.smoothSlipRad += (rawSlipRad - this.smoothSlipRad) * Math.min(1, dt * 14);
    const absSlipRad = Math.abs(this.smoothSlipRad);
    const driftAngleDeg = Math.abs(THREE.MathUtils.radToDeg(rawSlipRad));
    const isDrifting = driftAngleDeg > 11.0 && speedKmh > 25 && vLong > 1.5;

    // Smooth drift state latch: enters intentionally on handbrake or deep slip (> 13 deg) + throttle
    if (horizSpeed > 8.0 && (input.handbrake || (absSlipRad > 0.23 && input.throttle > 0.25))) {
      this.driftLatch = Math.min(1, this.driftLatch + dt * (input.handbrake ? 4.8 : 2.0));
    } else {
      const decay = input.throttle < 0.15 ? 2.8 : 1.5;
      this.driftLatch = Math.max(0, this.driftLatch - dt * decay);
    }

    // =========================================================================
    // 1) TRUE SPEED-CALIBRATED STEERING RACK + PROGRESSIVE CASTER SELF-ALIGNMENT
    // =========================================================================
    const inputDiff = input.steer - this.smoothSteerInput;
    const isCentering = Math.abs(input.steer) < 0.05;
    const inputRate = isCentering ? 7.8 : 5.4;
    this.smoothSteerInput += THREE.MathUtils.clamp(inputDiff, -inputRate * dt, inputRate * dt);

    // Physically exact Ackermann + optimal front slip angle vs speed:
    // 0-20 km/h: ~36 deg | 60 km/h: ~13.5 deg | 100 km/h: ~9.2 deg | 160 km/h: ~6.2 deg | 240 km/h: ~4.6 deg
    const ackermannRef = Math.atan((WHEELBASE * 11.6) / (horizSpeed * horizSpeed + 12.0));
    const optFrontSlip = THREE.MathUtils.lerp(0.125, 0.072, Math.min(1, speedKmh / 220));
    const baseAuthorityRad = THREE.MathUtils.clamp(ackermannRef + optFrontSlip, 0.08, 0.63);

    // Caster self-alignment engages smoothly once chassis enters a genuine slide (> 6 deg),
    // so normal grip cornering stays crisp & direct (~1.0G) while drifts counter-steer effortlessly!
    const casterGain = mode === 'drift' ? 0.90 : mode === 'track' ? 0.72 : 0.56;
    const casterSpeedBlend = THREE.MathUtils.smoothstep(speedKmh, 16, 40);
    const casterSlipBlend = THREE.MathUtils.smoothstep(absSlipRad, 0.10, 0.28);
    const casterAngle =
      vLong > 1.5
        ? THREE.MathUtils.clamp(
            this.smoothSlipRad * casterGain * casterSpeedBlend * casterSlipBlend,
            -0.76,
            0.76
          )
        : 0;

    // During an active slide, keep driver steering adjustment around the caster angle crisp & bounded
    // so counter-steering catches smoothly instead of whipping 90 deg the opposite direction!
    const inSlide = casterSlipBlend;
    const driftAdjustAuth = mode === 'drift' ? 0.165 : mode === 'track' ? 0.14 : 0.18;
    const activeAuthority = THREE.MathUtils.lerp(baseAuthorityRad, Math.max(baseAuthorityRad, driftAdjustAuth), inSlide);

    // While handbrake is held, reduce caster resistance so initiating a drift feels responsive & direct
    const effectiveCaster = input.handbrake ? casterAngle * 0.32 : casterAngle;

    const maxLockRad = 0.82; // 47 deg drift knuckle lock
    const targetSteerRad = THREE.MathUtils.clamp(
      effectiveCaster - this.smoothSteerInput * activeAuthority,
      -maxLockRad,
      maxLockRad
    );

    const rackMaxSpeed = 6.0;
    this.steerAngleRad += THREE.MathUtils.clamp(
      targetSteerRad - this.steerAngleRad,
      -rackMaxSpeed * dt,
      rackMaxSpeed * dt
    );

    // Visual cockpit steering wheel follows actual front wheel angle (visibly counter-steers!)
    const visualNormTarget = THREE.MathUtils.clamp(-this.steerAngleRad / 0.48, -1, 1);
    this.steerVisualNorm += (visualNormTarget - this.steerVisualNorm) * Math.min(1, dt * 16);

    // =========================================================================
    // 2) NITROUS OXIDE (N2O) SYSTEM
    // =========================================================================
    if (this.nitrousLevel < 3) this.nitrousLockout = true;
    if (this.nitrousLevel > 15) this.nitrousLockout = false;

    const wantsNitrous = input.nitrous && !this.nitrousLockout && this.nitrousLevel > 1 && vLong > -1.0;
    const nitrousActive = wantsNitrous && (input.throttle > 0.05 || speedKmh > 12);

    if (nitrousActive) {
      this.nitrousLevel = Math.max(0, this.nitrousLevel - 20.0 * dt);
    } else {
      let regen = 5.5;
      if (isDrifting) {
        regen += Math.min(28, (driftAngleDeg - 10) * 0.78);
      }
      if (input.brake > 0.25 && vLong > 8) {
        regen += 7.5;
      }
      this.nitrousLevel = Math.min(100, this.nitrousLevel + regen * dt);
    }

    // =========================================================================
    // 3) 6-SPEED SEQUENTIAL GEARBOX & POWERTRAIN TORQUE
    // =========================================================================
    const throttleCmd = input.throttle;
    const brakeCmd = input.brake;
    let brakingLights = false;
    let reversingLights = false;

    // Reverse ONLY at near-standstill (< 2.5 m/s) so drifts NEVER accidentally shift into R
    if (vLong > 1.0) {
      this.reverseEngaged = false;
    } else if (horizSpeed < 2.5 && brakeCmd > 0.15 && throttleCmd < 0.05 && vLong <= 0.65) {
      this.reverseEngaged = true;
    } else if (throttleCmd > 0.1 && vLong >= -0.65) {
      this.reverseEngaged = false;
    }

    const wheelRpmFromSpeed = (Math.max(0, vLong) / WHEEL_RADIUS) * (60 / (2 * Math.PI));
    if (!this.reverseEngaged) {
      const ratioNow = GEAR_RATIOS[this.currentGear - 1] * FINAL_DRIVE;
      const coupledRpm = Math.max(IDLE_RPM, wheelRpmFromSpeed * ratioNow);
      const upshiftRpm = nitrousActive ? 7750 : 7500;
      const downshiftRpm = 3550;

      if (this.shiftTimer <= 0) {
        if (coupledRpm > upshiftRpm && this.currentGear < GEAR_RATIOS.length) {
          this.currentGear++;
          this.shiftTimer = 0.09;
        } else if (coupledRpm < downshiftRpm && this.currentGear > 1) {
          const lowerRatio = GEAR_RATIOS[this.currentGear - 2] * FINAL_DRIVE;
          if (wheelRpmFromSpeed * lowerRatio < 6900) {
            this.currentGear--;
            this.shiftTimer = 0.08;
          }
        }
      }

      const activeRatio = GEAR_RATIOS[this.currentGear - 1] * FINAL_DRIVE;
      const clutchSlipRpm =
        this.currentGear === 1 && vLong < 9
          ? IDLE_RPM + (throttleCmd > 0.05 ? (2200 + throttleCmd * 2600) * (1 - Math.min(1, vLong / 9)) : 0)
          : 0;
      let targetRpm = Math.max(IDLE_RPM, wheelRpmFromSpeed * activeRatio, clutchSlipRpm);
      if (this.shiftTimer > 0.04) targetRpm *= 0.88;
      if (isDrifting && throttleCmd > 0.3) targetRpm = Math.max(targetRpm, 5200 + throttleCmd * 1600);
      targetRpm = Math.min(REDLINE_RPM, targetRpm);
      this.smoothedRpm += (targetRpm - this.smoothedRpm) * Math.min(1, dt * 16);
    } else {
      const revRpm = Math.min(
        5800,
        IDLE_RPM + (Math.abs(vLong) / WHEEL_RADIUS) * (60 / (2 * Math.PI)) * 12.0 + brakeCmd * 1600
      );
      this.smoothedRpm += (revRpm - this.smoothedRpm) * Math.min(1, dt * 14);
    }

    const rpmNorm = THREE.MathUtils.clamp((this.smoothedRpm - IDLE_RPM) / (REDLINE_RPM - IDLE_RPM), 0, 1);
    const torqueFactor = 0.80 + 0.32 * Math.sin(rpmNorm * Math.PI * 0.88);
    const maxSpeedFwd = nitrousActive ? 92.5 : 75.0; // ~333 km/h N2O, ~270 km/h natural
    const maxSpeedRev = 18.5;

    let totalDriveForce = 0;
    let totalBrakeForce = 0;

    if (!this.reverseEngaged) {
      const effectiveThrottle = nitrousActive ? Math.max(throttleCmd, 0.92) : throttleCmd;
      if (effectiveThrottle > 0.02 && vLong < maxSpeedFwd) {
        const sr = Math.max(0, vLong / maxSpeedFwd);
        const shiftCut = this.shiftTimer > 0.05 ? 0.4 : 1.0;
        const baseDrive = 17800 * torqueFactor * (1 - 0.54 * sr * sr) * effectiveThrottle * shiftCut;
        totalDriveForce = nitrousActive ? baseDrive * 1.56 : baseDrive;
      }
      if (brakeCmd > 0.02 && vLong > 0.35) {
        totalBrakeForce = 26500 * brakeCmd;
        brakingLights = true;
      }
    } else {
      if (brakeCmd > 0.02 && -vLong < maxSpeedRev) {
        const rr = Math.max(0, -vLong / maxSpeedRev);
        totalDriveForce = -10500 * (1 - rr * 0.78) * brakeCmd;
        reversingLights = true;
      }
      if (throttleCmd > 0.02 && vLong < -0.35) {
        totalBrakeForce = 22000 * throttleCmd;
        brakingLights = true;
      }
    }

    if (input.handbrake) {
      brakingLights = true;
    }

    // Torque bias by mode (AWD traction balance)
    let frontDriveBias = 0.25;
    let rearDriveBias = 0.75;
    if (mode === 'track') {
      frontDriveBias = 0.34;
      rearDriveBias = 0.66;
    } else if (mode === 'pro') {
      frontDriveBias = 0.22;
      rearDriveBias = 0.78;
    } else if (this.driftLatch > 0.25) {
      frontDriveBias = 0.14;
      rearDriveBias = 0.86;
    }

    // Smooth rear throttle-slip intensity: only engages during a real slide (driftLatch > 0.25 or slip > 12.5 deg)
    // so normal turns NEVER accidentally spin out, while initiated drifts respond smoothly to the gas pedal!
    const targetRearSpin =
      throttleCmd > 0.2 && horizSpeed > 5.0 && (this.driftLatch > 0.25 || absSlipRad > 0.22)
        ? throttleCmd * (mode === 'drift' ? 0.92 : mode === 'pro' ? 0.78 : 0.62)
        : 0;
    this.rearWheelSpin += (targetRearSpin - this.rearWheelSpin) * Math.min(1, dt * 6.5);

    // =========================================================================
    // 4) 4-WHEEL RAYCAST SUSPENSION + ANTI-ROLL BARS
    // =========================================================================
    const compArray: [number, number, number, number] = [0, 0, 0, 0];
    const normalLoads: [number, number, number, number] = [0, 0, 0, 0];
    let groundedCount = 0;

    for (let i = 0; i < 4; i++) {
      const m = WHEEL_MOUNTS[i];
      const wt = this.telemetry.wheels[i];

      this.cLocalPt.set(m.x, m.y, m.z);
      this.body.pointToWorldFrame(this.cLocalPt, this.rayFrom);

      const maxRayDist = SUSP_REST_LEN + WHEEL_RADIUS;
      this.rayTo.set(
        this.rayFrom.x - this.basisUp.x * maxRayDist,
        this.rayFrom.y - this.basisUp.y * maxRayDist,
        this.rayFrom.z - this.basisUp.z * maxRayDist
      );

      this.rayResult.reset();
      this.physicsWorld.world.raycastClosest(this.rayFrom, this.rayTo, this.rayOpts, this.rayResult);

      if (this.rayResult.hasHit) {
        groundedCount++;
        const hitDist = this.rayResult.distance;
        const suspLen = Math.max(0.06, hitDist - WHEEL_RADIUS);
        const comp = THREE.MathUtils.clamp(SUSP_REST_LEN - suspLen, 0, SUSP_REST_LEN - 0.06);
        compArray[i] = comp;

        const compVel = (comp - this.prevWheelComp[i]) / dt;
        const damperCoeff = compVel > 0 ? SUSP_DAMP_BUMP : SUSP_DAMP_REBOUND;
        let springForce = comp * SUSP_STIFFNESS + compVel * damperCoeff;
        if (comp > 0.21) {
          springForce += (comp - 0.21) * 140000;
        }
        normalLoads[i] = Math.max(0, springForce);

        wt.grounded = true;
        wt.compression = comp;
        wt.suspOffsetY = THREE.MathUtils.clamp(comp - STATIC_COMP, -0.14, 0.12);
        wt.contactPoint.set(
          this.rayResult.hitPointWorld.x,
          this.rayResult.hitPointWorld.y,
          this.rayResult.hitPointWorld.z
        );
        wt.contactNormal.set(
          this.rayResult.hitNormalWorld.x,
          this.rayResult.hitNormalWorld.y,
          this.rayResult.hitNormalWorld.z
        );
        wt.surface = this.physicsWorld.sampleSurface(wt.contactPoint.x, wt.contactPoint.z).type;
      } else {
        compArray[i] = 0;
        normalLoads[i] = 0;
        wt.grounded = false;
        wt.compression = 0;
        wt.suspOffsetY += (-0.14 - wt.suspOffsetY) * Math.min(1, dt * 12);
        wt.slipRatio = 0;
      }
      this.prevWheelComp[i] = compArray[i];
    }

    if (this.telemetry.wheels[0].grounded && this.telemetry.wheels[1].grounded) {
      const arbF = (compArray[0] - compArray[1]) * ARB_FRONT;
      normalLoads[0] = Math.max(0, normalLoads[0] + arbF);
      normalLoads[1] = Math.max(0, normalLoads[1] - arbF);
    }
    if (this.telemetry.wheels[2].grounded && this.telemetry.wheels[3].grounded) {
      const arbR = (compArray[2] - compArray[3]) * ARB_REAR;
      normalLoads[2] = Math.max(0, normalLoads[2] + arbR);
      normalLoads[3] = Math.max(0, normalLoads[3] - arbR);
    }

    // =========================================================================
    // 5) PER-WHEEL TIRE DYNAMICS (PROGRESSIVE DRIFT BITE + NATURAL BALANCE)
    // =========================================================================
    let maxSlipThisStep = 0;
    let absTriggered = false;
    let tcsTriggered = false;
    const absVLong = Math.abs(vLong);

    for (let i = 0; i < 4; i++) {
      const m = WHEEL_MOUNTS[i];
      const wt = this.telemetry.wheels[i];
      const fz = normalLoads[i];

      if (!wt.grounded || fz <= 1) {
        const targetW =
          !m.isFront && input.handbrake
            ? 0
            : totalDriveForce !== 0
              ? vLong / WHEEL_RADIUS + Math.sign(totalDriveForce) * 14
              : wt.angularVel * Math.exp(-1.5 * dt);
        wt.angularVel += (targetW - wt.angularVel) * Math.min(1, dt * 8);
        wt.spinAngle += wt.angularVel * dt;
        continue;
      }

      // Vertical suspension force (relative lever arm to CoM!)
      this.cLocalPt.set(m.x, m.y, m.z);
      this.body.vectorToWorldFrame(this.cLocalPt, this.cRelPt);
      this.cWorldForce.set(
        wt.contactNormal.x * fz,
        wt.contactNormal.y * fz,
        wt.contactNormal.z * fz
      );
      this.body.applyForce(this.cWorldForce, this.cRelPt);

      // Wheel heading basis projected onto contact normal
      const wheelSteer = m.isFront ? this.steerAngleRad : 0;
      const cosS = Math.cos(wheelSteer);
      const sinS = Math.sin(wheelSteer);

      this.wFwd
        .copy(this.basisFwd)
        .multiplyScalar(cosS)
        .addScaledVector(this.basisLeft, sinS);
      const dotFN = this.wFwd.dot(wt.contactNormal);
      this.wFwd.addScaledVector(wt.contactNormal, -dotFN).normalize();
      this.wLeft.crossVectors(wt.contactNormal, this.wFwd).normalize();

      // Contact patch world velocity
      this.cWorldPt.set(wt.contactPoint.x, wt.contactPoint.y, wt.contactPoint.z);
      this.body.getVelocityAtWorldPoint(this.cWorldPt, this.cVelAtPt);
      const vwLong =
        this.cVelAtPt.x * this.wFwd.x +
        this.cVelAtPt.y * this.wFwd.y +
        this.cVelAtPt.z * this.wFwd.z;
      const vwLat =
        this.cVelAtPt.x * this.wLeft.x +
        this.cVelAtPt.y * this.wLeft.y +
        this.cVelAtPt.z * this.wLeft.z;

      const surfSample = this.physicsWorld.sampleSurface(wt.contactPoint.x, wt.contactPoint.z);
      let muLat = surfSample.mu;
      let muLong = surfSample.mu;
      let stiffnessB = 6.8;
      let shapeC = 1.24;
      const curvatureE = 0.35;

      if (m.isFront) {
        const frontScale = mode === 'track' ? 1.15 : mode === 'drift' ? 1.08 : 1.07;
        muLat *= frontScale;
        muLong *= frontScale;
        stiffnessB = mode === 'track' ? 7.6 : 6.8;
        shapeC = 1.22;
      } else {
        // Rear baseline grip slightly higher than front -> 100% planted normal turns in ALL 3 modes!
        const baseRearMu = mode === 'track' ? 1.22 : mode === 'drift' ? 1.16 : 1.17;
        muLong *= baseRearMu;

        if (input.handbrake) {
          const hbLatMult = mode === 'drift' ? 0.52 : mode === 'track' ? 0.56 : 0.48;
          muLat *= baseRearMu * hbLatMult;
          stiffnessB = 4.3;
          shapeC = 1.12;
        } else {
          const spinDrop =
            mode === 'drift'
              ? 0.28 * this.rearWheelSpin
              : mode === 'track'
                ? 0.21 * this.rearWheelSpin
                : 0.22 * this.rearWheelSpin;
          muLat *= baseRearMu * (1.0 - spinDrop);
          stiffnessB = THREE.MathUtils.lerp(7.4, 5.0, this.rearWheelSpin);
          shapeC = THREE.MathUtils.lerp(1.24, 1.12, this.rearWheelSpin);
        }
      }

      // Regularized slip angle
      const vReg = Math.hypot(vwLong, 1.9);
      const slipAngle = Math.atan2(vwLat, vReg);

      let fLat = tireLateralForce(slipAngle, fz, muLat, stiffnessB, shapeC, curvatureE);
      if (Math.hypot(vwLong, vwLat) < 1.4) {
        fLat = THREE.MathUtils.clamp(-vwLat * fz * 0.45, -muLat * fz, muLat * fz);
      }

      // Longitudinal forces (drive + hydraulic brake + handbrake + rolling resistance)
      const axleDrive = m.isFront ? totalDriveForce * frontDriveBias * 0.5 : totalDriveForce * rearDriveBias * 0.5;
      let axleBrake = 0;
      if (totalBrakeForce > 0) {
        const brakeBias = m.isFront ? 0.66 : 0.34;
        axleBrake = -Math.sign(vwLong || vLong || 1) * totalBrakeForce * brakeBias * 0.5;
      }

      if (!m.isFront && input.handbrake && Math.abs(vwLong) > 0.2) {
        const hbBrake = isDrifting ? 2200 : 4800;
        axleBrake += -Math.sign(vwLong) * hbBrake;
      }

      let rollRes = 0;
      if (Math.abs(vwLong) > 0.06) {
        const liftOff = throttleCmd < 0.02 && brakeCmd < 0.02 && !nitrousActive ? 290 : 80;
        rollRes = -Math.sign(vwLong) * liftOff;
      }

      let fLong = axleDrive + axleBrake + rollRes;

      // ABS modulation on heavy braking
      const maxLong = muLong * fz;
      if (totalBrakeForce > 0 && Math.abs(fLong) > maxLong * 0.92 && absVLong > 3.5) {
        absTriggered = true;
        fLong = Math.sign(fLong) * maxLong * 0.92;
      }

      // Gentle TCS in Track mode only on straight hard launches (never kills intentional handbrake slides)
      if (mode === 'track' && !input.handbrake && axleDrive > 0 && Math.abs(fLong) > maxLong * 0.94 && absVLong > 2.5) {
        tcsTriggered = true;
        fLong = Math.sign(fLong) * maxLong * 0.94;
      }

      // Independent longitudinal clamp + smooth lateral preservation (prevents rear tire turning to zero-friction ice!)
      const maxLat = muLat * fz;
      const longRatio = Math.min(1, Math.abs(fLong) / Math.max(1, maxLong));
      const latRatio = Math.min(1, Math.abs(fLat) / Math.max(1, maxLat));
      const combined = Math.hypot(longRatio, latRatio);
      let wheelSlipMetric = 0;

      if (combined > 1.0) {
        const excess = combined - 1.0;
        // Preserve healthy lateral push (minimum 74% of current muLat) so drifting feels weighty & connected
        const latKeep = Math.max(1 / combined, 0.74);
        fLat *= latKeep;
        const longCap = Math.max(0.60, Math.sqrt(Math.max(0, 1 - (latRatio * latKeep) * (latRatio * latKeep) * 0.7)));
        fLong = Math.sign(fLong) * Math.min(Math.abs(fLong), maxLong * longCap);
        wheelSlipMetric = Math.min(1.2, excess * 1.4);
      }

      const latSlipMetric = horizSpeed > 4.0 ? Math.max(0, (Math.abs(slipAngle) - 0.13) / 0.34) : 0;
      const hbLockMetric = !m.isFront && input.handbrake && horizSpeed > 3.2 ? 0.95 : 0;
      wt.slipRatio = Math.min(1.2, Math.max(wheelSlipMetric, latSlipMetric, hbLockMetric));
      maxSlipThisStep = Math.max(maxSlipThisStep, wt.slipRatio);

      // Apply horizontal tire force at realistic roll-center lever arm
      this.cLocalPt.set(m.x, -0.20, m.z);
      this.body.vectorToWorldFrame(this.cLocalPt, this.cRelPt);
      this.cWorldForce.set(
        this.wFwd.x * fLong + this.wLeft.x * fLat,
        this.wFwd.y * fLong + this.wLeft.y * fLat,
        this.wFwd.z * fLong + this.wLeft.z * fLat
      );
      this.body.applyForce(this.cWorldForce, this.cRelPt);

      // Visual physical wheel angular spin
      if (!m.isFront && input.handbrake) {
        wt.angularVel *= Math.exp(-26 * dt);
      } else {
        const rollingW = vwLong / WHEEL_RADIUS;
        const spinBonus =
          !m.isFront && (wheelSlipMetric > 0.12 || this.rearWheelSpin > 0.25) && totalDriveForce > 0
            ? Math.sign(totalDriveForce) * (wheelSlipMetric * 14 + this.rearWheelSpin * 16)
            : 0;
        wt.angularVel = rollingW + spinBonus;
      }
      wt.spinAngle += wt.angularVel * dt;
    }

    // =========================================================================
    // 6) AERODYNAMICS & FLUID PROGRESSIVE YAW-DYNAMICS (ZERO RUBBER WALLS!)
    // =========================================================================
    if (horizSpeed > 0.5) {
      const aeroDrag = 0.30 * horizSpeed * horizSpeed;
      const invS = 1 / horizSpeed;
      this.body.force.x -= vx * invS * aeroDrag;
      this.body.force.z -= vz * invS * aeroDrag;

      if (groundedCount >= 2) {
        const downforce = 0.24 * horizSpeed * horizSpeed;
        this.body.force.x -= this.basisUp.x * downforce;
        this.body.force.y -= this.basisUp.y * downforce;
        this.body.force.z -= this.basisUp.z * downforce;
      }
    }

    if (groundedCount >= 2) {
      // Smooth continuous tire-scrub yaw damping (weighty chassis feel, zero twitch)
      const yawDamp = mode === 'drift' ? 2350 : mode === 'track' ? 2250 : 1550;
      let yawTorque = -yawRate * yawDamp;

      if (horizSpeed > 6.0 && vLong > 0.8) {
        const slipSign = Math.sign(this.smoothSlipRad); // -1 in LEFT drift, +1 in RIGHT drift

        if (mode === 'drift') {
          // 1) Smooth drift-angle equilibrium around 32-44 deg while holding turn + gas
          const steeringIntoDrift = Math.sign(-this.smoothSteerInput) === -slipSign;
          if (absSlipRad > 0.18 && absSlipRad < 0.66 && throttleCmd > 0.35 && steeringIntoDrift) {
            const targetAngle = input.handbrake ? 0.66 : 0.58; // ~33 deg gas drift, ~38 deg HBK
            const angleErr = targetAngle - absSlipRad;
            if (angleErr > 0) {
              yawTorque += -slipSign * angleErr * 4200 * throttleCmd;
            }
          }
          // 2) Smooth progressive angle arrest above ~38 deg (prevents 60+ deg overshoot cleanly!)
          if (absSlipRad > 0.66) {
            const over = absSlipRad - 0.66;
            yawTorque += slipSign * (over * 22000 + over * over * 28000);
            if (Math.sign(yawRate) === -slipSign) {
              yawTorque += slipSign * Math.abs(yawRate) * 6500;
            }
          }
          // 3) Smooth momentum flow through wide corners
          if (absSlipRad > 0.22 && absSlipRad < 0.88 && throttleCmd > 0.3 && !input.handbrake) {
            const flowPush = 2100 * throttleCmd;
            this.body.force.x += this.basisFwd.x * flowPush;
            this.body.force.z += this.basisFwd.z * flowPush;
          }
        } else if (mode === 'track') {
          // Gran Turismo Sport-ESC: allows fast, clean 16-34 deg rally/track powerslides!
          if (absSlipRad > 0.54 && !input.handbrake) {
            const over = absSlipRad - 0.54;
            yawTorque += slipSign * (over * 18000);
          }
        }

        // Smooth angular-velocity cap eliminates violent snap-whipping on counter-steer transitions
        const maxCleanYaw = mode === 'pro' ? 1.85 : 1.42;
        if (Math.abs(yawRate) > maxCleanYaw) {
          yawTorque -= (yawRate - Math.sign(yawRate) * maxCleanYaw) * 11500;
        }
      }

      this.body.torque.x += this.basisUp.x * yawTorque;
      this.body.torque.y += this.basisUp.y * yawTorque;
      this.body.torque.z += this.basisUp.z * yawTorque;

      if (nitrousActive) {
        const squatTorque = -820;
        this.body.torque.x += this.basisLeft.x * squatTorque;
        this.body.torque.y += this.basisLeft.y * squatTorque;
        this.body.torque.z += this.basisLeft.z * squatTorque;
      }
    }

    // Full-stop parking hold (zero creep when idle)
    if (
      groundedCount === 4 &&
      horizSpeed < 0.22 &&
      throttleCmd < 0.02 &&
      brakeCmd < 0.02 &&
      !nitrousActive
    ) {
      this.body.velocity.x *= Math.exp(-12 * dt);
      this.body.velocity.z *= Math.exp(-12 * dt);
      this.body.angularVelocity.y *= Math.exp(-14 * dt);
    }

    if (this.basisUp.y < 0.15 && horizSpeed < 1.5) {
      this.body.torque.z += 3500;
    }

    // =========================================================================
    // 7) TELEMETRY, G-FORCES & LAUNCH TIMER
    // =========================================================================
    const rawLongA = (vLong - this.prevLocalVel.z) / dt;
    const rawLatA = (vLat - this.prevLocalVel.x) / dt + vLong * yawRate;
    this.prevLocalVel.set(vLat, 0, vLong);

    this.smoothLongAccel += (THREE.MathUtils.clamp(rawLongA, -28, 28) - this.smoothLongAccel) * Math.min(1, dt * 10);
    this.smoothLatAccel += (THREE.MathUtils.clamp(rawLatA, -28, 28) - this.smoothLatAccel) * Math.min(1, dt * 10);

    if (isDrifting) {
      this.driftDistance += horizSpeed * dt;
    } else if (driftAngleDeg < 6.0 || speedKmh < 15) {
      this.driftDistance = Math.max(0, this.driftDistance - 60 * dt);
      if (this.driftDistance < 1) this.driftDistance = 0;
    }

    if (speedKmh < 1.2) {
      this.launchArmed = true;
      this.launchRunning = false;
      this.launchElapsed = 0;
    } else if (this.launchArmed && !this.launchRunning && vLong > 0.5 && (throttleCmd > 0.2 || nitrousActive)) {
      this.launchArmed = false;
      this.launchRunning = true;
      this.launchElapsed = 0;
      this.best0To100 = null;
      this.best0To200 = null;
    }

    if (this.launchRunning) {
      this.launchElapsed += dt;
      if (this.best0To100 === null && speedKmh >= 100) this.best0To100 = this.launchElapsed;
      if (this.best0To200 === null && speedKmh >= 200) {
        this.best0To200 = this.launchElapsed;
        this.launchRunning = false;
      }
      if (this.launchElapsed > 25 || vLong < 0) this.launchRunning = false;
    }

    const t = this.telemetry;
    t.speedKmh = speedKmh;
    t.forwardSpeed = vLong;
    t.lateralSpeed = vLat;
    t.rpm = this.smoothedRpm;
    t.gear =
      speedKmh < 0.8 && throttleCmd < 0.02 && brakeCmd < 0.02
        ? 'N'
        : this.reverseEngaged
          ? 'R'
          : String(this.currentGear);
    t.gearIndex = this.reverseEngaged ? 0 : this.currentGear;
    t.throttle = throttleCmd;
    t.brake = brakeCmd;
    t.handbrake = input.handbrake;
    t.nitrousActive = nitrousActive;
    t.nitrousLevel = this.nitrousLevel;
    t.steerNormalized = this.steerVisualNorm;
    t.frontSteerRad = this.steerAngleRad;
    t.bodySlipRad = this.smoothSlipRad;
    t.driftAngleDeg = isDrifting ? driftAngleDeg : 0;
    t.isDrifting = isDrifting;
    t.driftDistanceM = this.driftDistance;
    t.longG = this.smoothLongAccel / GRAVITY;
    t.latG = this.smoothLatAccel / GRAVITY;
    t.absActive = absTriggered;
    t.tcsActive = tcsTriggered;
    t.brakingLights = brakingLights;
    t.reversingLights = reversingLights;
    t.tireSlipMax = maxSlipThisStep;
    t.zeroTo100 = this.best0To100;
    t.zeroTo200 = this.best0To200;
    t.lastLaunchActive = this.launchRunning;
  }

  public getHeadingYaw(): number {
    this.tmpV.set(0, 0, 1).applyQuaternion(this.renderQuat);
    return Math.atan2(this.tmpV.x, this.tmpV.z);
  }
}
