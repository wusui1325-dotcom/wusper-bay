import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { COLLISION_GROUP, ImpactEvent, PhysicsWorld, SurfaceType } from './PhysicsWorld';

export type DriveAssistMode = 'drift' | 'grip' | 'pro';

export interface DriveModeSpec {
  id: DriveAssistMode;
  label: string;
}

export const DRIVE_MODES: DriveModeSpec[] = [
  { id: 'drift', label: '運動漂移' },
  { id: 'grip', label: '抓地競速' },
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
  compression: number;     // meters compressed from rest
  suspOffsetY: number;     // visual vertical travel relative to GLB rest height
  contactPoint: THREE.Vector3;
  contactNormal: THREE.Vector3;
  slipRatio: number;       // 0..1+ combined slip intensity
  spinAngle: number;       // cumulative visual roll angle (rad)
  angularVel: number;      // rad/s
  surface: SurfaceType;
}

export interface VehicleTelemetry {
  speedKmh: number;
  forwardSpeed: number;
  lateralSpeed: number;
  rpm: number;
  maxRpm: number;
  gear: string;            // 'P' | 'R' | 'N' | '1'..'6'
  gearIndex: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
  nitrousActive: boolean;
  nitrousLevel: number;    // 0..100
  steerNormalized: number; // -1 (left) to +1 (right) for steering wheel visual
  frontSteerRad: number;   // + = left, - = right (front wheel visual)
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

// Physical constants tuned for high-performance AWD/RWD-biased sport sedan (Tesla Model 3 Performance geometry)
const MASS = 1760;                  // kg
const GRAVITY = 9.81;
const CG_HEIGHT = 0.48;             // Body origin height above ground at static ride height
const WHEEL_RADIUS = 0.337;         // Exact GLB wheel radius
const SUSP_REST_LEN = 0.36;         // Unloaded spring length
const SUSP_STIFFNESS = 48000;       // N/m (~2.15 Hz crisp sport suspension)
const SUSP_DAMP_BUMP = 3700;        // N*s/m compression damping
const SUSP_DAMP_REBOUND = 5100;     // N*s/m rebound damping
const ARB_FRONT = 18500;            // Front anti-roll bar stiffness (N/m)
const ARB_REAR = 15500;             // Rear anti-roll bar stiffness (N/m)
const STATIC_COMP = (MASS * GRAVITY * 0.25) / SUSP_STIFFNESS; // ~0.090m equilibrium sag

// Wheel hardpoints in GLB coordinates (relative to ground y=0), shifted into body-CG frame
const WHEEL_MOUNTS = [
  { x: 0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: 1.4925, isFront: true, isLeft: true },   // FL
  { x: -0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: 1.4925, isFront: true, isLeft: false }, // FR
  { x: 0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: -1.3825, isFront: false, isLeft: true },  // RL
  { x: -0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: -1.3825, isFront: false, isLeft: false },// RR
] as const;

// 6-speed motorsport sequential gear ratios
const GEAR_RATIOS = [3.48, 2.32, 1.66, 1.24, 0.96, 0.76];
const FINAL_DRIVE = 3.72;
const IDLE_RPM = 950;
const REDLINE_RPM = 8000;

/**
 * Progressive Magic Formula lateral tire curve.
 * Peaks cleanly near 10-12 deg slip angle and holds a broad controllable plateau out to 45 deg
 * so drifts feel progressive and catchable rather than snapping abruptly.
 */
function magicFormulaLateral(slipRad: number, normalLoadN: number, mu: number, B: number, C: number, E: number): number {
  const D = mu * normalLoadN;
  const bx = B * slipRad;
  const inner = bx - E * (bx - Math.atan(bx));
  return -D * Math.sin(C * Math.atan(inner));
}

export class VehiclePhysics {
  public readonly body: CANNON.Body;
  public readonly cgOffsetY = CG_HEIGHT;

  // Interpolated render transform (zero micro-stutter at any monitor Hz)
  public readonly prevPos = new THREE.Vector3();
  public readonly currPos = new THREE.Vector3();
  public readonly prevQuat = new THREE.Quaternion();
  public readonly currQuat = new THREE.Quaternion();
  public readonly renderPos = new THREE.Vector3();
  public readonly renderQuat = new THREE.Quaternion();

  public modeIndex = 0; // default: 'drift' (運動漂移)
  public readonly telemetry: VehicleTelemetry;

  private readonly physicsWorld: PhysicsWorld;
  private readonly onImpact: (ev: ImpactEvent) => void;

  // Internal powertrain & dynamics state
  private steerAngleRad = 0;         // Actual physical front wheel steer angle (+ left, - right)
  private steerVisualNorm = 0;       // Smooth -1 (left) to +1 (right)
  private currentGear = 1;           // 1..6 (0 = R)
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

  // Pre-allocated scratch math objects (zero GC in 120Hz loop!)
  private readonly rayFrom = new CANNON.Vec3();
  private readonly rayTo = new CANNON.Vec3();
  private readonly rayResult = new CANNON.RaycastResult();
  private readonly rayOpts: CANNON.RayOptions = {
    collisionFilterMask: COLLISION_GROUP.GROUND,
    skipBackfaces: true,
  };
  private readonly cLocalPt = new CANNON.Vec3();
  private readonly cWorldPt = new CANNON.Vec3();
  private readonly cWorldForce = new CANNON.Vec3();
  private readonly cVelAtPt = new CANNON.Vec3();

  private readonly basisFwd = new THREE.Vector3();
  private readonly basisUp = new THREE.Vector3();
  private readonly basisLeft = new THREE.Vector3();
  private readonly bodyQuatThree = new THREE.Quaternion();
  private readonly wFwd = new THREE.Vector3();
  private readonly wLeft = new THREE.Vector3();
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpN = new THREE.Vector3();

  private spawnPos = new THREE.Vector3(0, CG_HEIGHT + 0.02, -60);
  private spawnHeading = 0; // Facing +Z straight down proving-ground main straight!

  constructor(physicsWorld: PhysicsWorld, onImpact: (ev: ImpactEvent) => void) {
    this.physicsWorld = physicsWorld;
    this.onImpact = onImpact;

    // 6-DOF Rigid Body with exact Tesla Model 3 compound hull
    this.body = new CANNON.Body({
      mass: MASS,
      material: physicsWorld.chassisMat,
      linearDamping: 0.015,
      angularDamping: 0.06,
      allowSleep: false,
      collisionFilterGroup: COLLISION_GROUP.VEHICLE,
      collisionFilterMask: COLLISION_GROUP.GROUND | COLLISION_GROUP.WALL | COLLISION_GROUP.PROP,
    });

    // Lower body box (width 1.84, height 0.56, length 4.66), bottom sits at ~0.22m above ground so it never drags flat road
    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(0.92, 0.28, 2.33)),
      new CANNON.Vec3(0, 0.50 - CG_HEIGHT, 0.0)
    );
    // Upper cabin greenhouse box (width 1.44, height 0.48, length 2.36)
    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(0.72, 0.24, 1.18)),
      new CANNON.Vec3(0, 1.04 - CG_HEIGHT, -0.14)
    );

    // Tune inertia tensor for authentic responsive GT/EV low-CG rotation (reduces excessive sluggishness & prevents twitchiness)
    this.body.inertia.set(950, 2950, 2750);
    this.body.invInertia.set(1 / 950, 1 / 2950, 1 / 2750);
    this.body.updateInertiaWorld(true);

    physicsWorld.world.addBody(this.body);

    // Real rigid-body impact telemetry listener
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
      gear: '1',
      gearIndex: 1,
      throttle: 0,
      brake: 0,
      handbrake: false,
      nitrousActive: false,
      nitrousLevel: 100,
      steerNormalized: 0,
      frontSteerRad: 0,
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

  public setSpawn(x: number, y: number, z: number, headingRad: number): void {
    this.spawnPos.set(x, y + CG_HEIGHT, z);
    this.spawnHeading = headingRad;
  }

  public reset(): void {
    this.body.position.set(this.spawnPos.x, this.spawnPos.y, this.spawnPos.z);
    this.body.quaternion.setFromEuler(0, this.spawnHeading, 0);
    this.body.velocity.setZero();
    this.body.angularVelocity.setZero();
    this.body.force.setZero();
    this.body.torque.setZero();

    this.steerAngleRad = 0;
    this.steerVisualNorm = 0;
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

  /**
   * Execute one 120Hz fixed-timestep vehicle physics step.
   */
  public applyForcesAndStepState(dt: number, input: VehicleInput): void {
    if (this.impactCooldown > 0) this.impactCooldown -= dt;
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    const mode = this.driveMode;

    // Extract chassis world basis vectors (+Z forward, +Y up, +X left)
    this.bodyQuatThree.set(
      this.body.quaternion.x,
      this.body.quaternion.y,
      this.body.quaternion.z,
      this.body.quaternion.w
    );
    this.basisFwd.set(0, 0, 1).applyQuaternion(this.bodyQuatThree);
    this.basisUp.set(0, 1, 0).applyQuaternion(this.bodyQuatThree);
    this.basisLeft.set(1, 0, 0).applyQuaternion(this.bodyQuatThree);

    // Body-frame linear velocities
    const vx = this.body.velocity.x;
    const vy = this.body.velocity.y;
    const vz = this.body.velocity.z;
    const vLong = vx * this.basisFwd.x + vy * this.basisFwd.y + vz * this.basisFwd.z;
    const vLat = vx * this.basisLeft.x + vy * this.basisLeft.y + vz * this.basisLeft.z;
    const horizSpeed = Math.hypot(vLong, vLat);
    const speedKmh = horizSpeed * 3.6;

    // Body-frame yaw rate around local +Y
    const yawRate =
      this.body.angularVelocity.x * this.basisUp.x +
      this.body.angularVelocity.y * this.basisUp.y +
      this.body.angularVelocity.z * this.basisUp.z;

    // Current chassis drift / slip angle (rad): positive when sliding left while pointing right
    const bodySlipRad = horizSpeed > 3.0 && vLong > 1.2 ? Math.atan2(vLat, Math.max(1.0, Math.abs(vLong))) : 0;
    const driftAngleDeg = Math.abs(THREE.MathUtils.radToDeg(bodySlipRad));
    const isDrifting = driftAngleDeg > 11.5 && speedKmh > 26;

    // =========================================================================
    // 1) SPEED-SENSITIVE STEERING RACK + DYNAMIC COUNTER-STEER AUTHORITY
    // =========================================================================
    const speedT = Math.min(1, speedKmh / 240);
    // Base steering lock: 37 deg low speed -> 14 deg at 240 km/h
    const baseMaxSteer = THREE.MathUtils.lerp(0.645, 0.245, Math.pow(speedT, 0.72));

    // When drifting, unlock extra counter-steer authority up to 46 deg in the catch direction
    // (Prevents the "Waterdrop" uncontrollable snap-spin!)
    // Note: bodySlipRad > 0 means velocity is to the LEFT (+X) of nose -> tail kicked RIGHT -> counter-steer is LEFT (steer < 0, angle > 0)
    let targetSteerRad = -input.steer * baseMaxSteer;
    if (Math.abs(bodySlipRad) > 0.14 && vLong > 4.0) {
      const isCounterSteering = Math.sign(targetSteerRad) === Math.sign(bodySlipRad);
      if (isCounterSteering) {
        const driftMaxLock = mode === 'drift' ? 0.80 : 0.72; // up to ~46 deg
        targetSteerRad = -input.steer * Math.max(baseMaxSteer, driftMaxLock);
      }
    }

    // Natural caster self-aligning assistance in 'drift' mode (gentle, never fights player!)
    let casterAssist = 0;
    if (mode === 'drift' && horizSpeed > 6.0 && vLong > 2.0) {
      // Gently guides front wheels slightly toward velocity direction when drifting
      const desiredCounter = THREE.MathUtils.clamp(bodySlipRad * 0.52, -0.52, 0.52);
      const userOverride = Math.abs(input.steer);
      // Stronger caster self-alignment when user eases off steer; subtle assist while holding steer
      const assistWeight = input.handbrake ? 0.22 : THREE.MathUtils.lerp(0.46, 0.18, userOverride);
      casterAssist = desiredCounter * assistWeight;
      if (Math.abs(input.steer) < 0.08) {
        targetSteerRad = desiredCounter * 0.72;
      } else {
        targetSteerRad = THREE.MathUtils.clamp(targetSteerRad + casterAssist * 0.45, -0.82, 0.82);
      }
    }

    const isReturning = Math.abs(input.steer) < 0.05;
    const steerRate = isReturning ? 6.8 + speedT * 4.0 : 5.4;
    const maxStep = steerRate * dt;
    this.steerAngleRad += THREE.MathUtils.clamp(targetSteerRad - this.steerAngleRad, -maxStep, maxStep);
    this.steerAngleRad = THREE.MathUtils.clamp(this.steerAngleRad, -0.82, 0.82);

    // Smooth visual steering wheel normalization (-1 left to +1 right)
    const visualNormTarget = THREE.MathUtils.clamp(-this.steerAngleRad / Math.max(0.28, baseMaxSteer), -1, 1);
    this.steerVisualNorm += (visualNormTarget - this.steerVisualNorm) * Math.min(1, dt * 16);

    // =========================================================================
    // 2) NITROUS OXIDE (N2O) SYSTEM
    // =========================================================================
    if (this.nitrousLevel < 3) this.nitrousLockout = true;
    if (this.nitrousLevel > 15) this.nitrousLockout = false;

    const wantsNitrous = input.nitrous && !this.nitrousLockout && this.nitrousLevel > 1 && vLong > -1.0;
    const nitrousActive = wantsNitrous && (input.throttle > 0.05 || speedKmh > 12);

    if (nitrousActive) {
      this.nitrousLevel = Math.max(0, this.nitrousLevel - 21.0 * dt);
    } else {
      // Passive baseline refill + Drift style refill bonus + Braking regen
      let regen = 5.5;
      if (isDrifting) {
        regen += Math.min(28, (driftAngleDeg - 10) * 0.72);
      }
      if (input.brake > 0.25 && vLong > 8) {
        regen += 7.5;
      }
      this.nitrousLevel = Math.min(100, this.nitrousLevel + regen * dt);
    }

    // =========================================================================
    // 3) 6-SPEED SEQUENTIAL GEARBOX & POWERTRAIN TORQUE
    // =========================================================================
    let throttleCmd = input.throttle;
    let brakeCmd = input.brake;
    let brakingLights = false;
    let reversingLights = false;

    // Reverse engagement state machine (ONLY at near-standstill so spins/drifts NEVER shift into R!)
    if (vLong > 1.0) {
      this.reverseEngaged = false;
    } else if (horizSpeed < 2.5 && brakeCmd > 0.15 && throttleCmd < 0.05 && vLong <= 0.65) {
      this.reverseEngaged = true;
    } else if (throttleCmd > 0.1 && vLong >= -0.65) {
      this.reverseEngaged = false;
    }

    // Auto sequential shifting for forward gears 1..6
    const wheelRpmFromSpeed = (Math.max(0, vLong) / WHEEL_RADIUS) * (60 / (2 * Math.PI));
    if (!this.reverseEngaged) {
      const ratioNow = GEAR_RATIOS[this.currentGear - 1] * FINAL_DRIVE;
      const coupledRpm = Math.max(IDLE_RPM, wheelRpmFromSpeed * ratioNow);
      const upshiftRpm = nitrousActive ? 7750 : 7500;
      const downshiftRpm = 3550;

      if (this.shiftTimer <= 0) {
        if (coupledRpm > upshiftRpm && this.currentGear < GEAR_RATIOS.length) {
          this.currentGear++;
          this.shiftTimer = 0.095;
        } else if (coupledRpm < downshiftRpm && this.currentGear > 1) {
          // Verify next lower gear won't immediately over-rev
          const lowerRatio = GEAR_RATIOS[this.currentGear - 2] * FINAL_DRIVE;
          if (wheelRpmFromSpeed * lowerRatio < 6900) {
            this.currentGear--;
            this.shiftTimer = 0.085;
          }
        }
      }

      const activeRatio = GEAR_RATIOS[this.currentGear - 1] * FINAL_DRIVE;
      const clutchSlipRpm =
        this.currentGear === 1 && vLong < 9
          ? IDLE_RPM + (throttleCmd > 0.05 ? (2200 + throttleCmd * 2600) * (1 - Math.min(1, vLong / 9)) : 0)
          : 0;
      let targetRpm = Math.max(IDLE_RPM, wheelRpmFromSpeed * activeRatio, clutchSlipRpm);
      if (this.shiftTimer > 0.04) targetRpm *= 0.88; // Crisp momentary shift RPM drop
      if (input.handbrake && throttleCmd > 0.2) targetRpm = Math.max(targetRpm, 5400);
      targetRpm = Math.min(REDLINE_RPM, targetRpm);
      this.smoothedRpm += (targetRpm - this.smoothedRpm) * Math.min(1, dt * 16);
    } else {
      const revRpm = Math.min(5800, IDLE_RPM + (Math.abs(vLong) / WHEEL_RADIUS) * (60 / (2 * Math.PI)) * 12.0 + brakeCmd * 1600);
      this.smoothedRpm += (revRpm - this.smoothedRpm) * Math.min(1, dt * 14);
    }

    // Torque curve: rich low-end pull + exhilarating high-RPM motorsport crescendo
    const rpmNorm = THREE.MathUtils.clamp((this.smoothedRpm - IDLE_RPM) / (REDLINE_RPM - IDLE_RPM), 0, 1);
    const torqueFactor = 0.78 + 0.34 * Math.sin(rpmNorm * Math.PI * 0.88);
    const maxSpeedFwd = nitrousActive ? 92.5 : 74.5; // ~333 km/h on N2O, ~268 km/h natural
    const maxSpeedRev = 18.5; // ~67 km/h reverse

    let totalDriveForce = 0;
    let totalBrakeForce = 0;

    if (!this.reverseEngaged) {
      const effectiveThrottle = nitrousActive ? Math.max(throttleCmd, 0.92) : throttleCmd;
      if (effectiveThrottle > 0.02 && vLong < maxSpeedFwd) {
        const sr = Math.max(0, vLong / maxSpeedFwd);
        const shiftCut = this.shiftTimer > 0.05 ? 0.35 : 1.0;
        const baseDrive = 17800 * torqueFactor * (1 - 0.54 * sr * sr) * effectiveThrottle * shiftCut;
        totalDriveForce = nitrousActive ? baseDrive * 1.56 : baseDrive;
      }
      if (brakeCmd > 0.02 && vLong > 0.35) {
        totalBrakeForce = 26500 * brakeCmd;
        brakingLights = true;
      }
    } else {
      // Reverse mode: Brake pedal drives backward, Throttle brakes back to standstill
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

    // Torque split between front and rear axles by driving mode
    let frontDriveBias = 0.22;
    let rearDriveBias = 0.78;
    if (mode === 'grip') {
      frontDriveBias = 0.38;
      rearDriveBias = 0.62;
    } else if (mode === 'pro') {
      frontDriveBias = 0.15;
      rearDriveBias = 0.85;
    } else if (input.handbrake || isDrifting) {
      // In Sport Drift, push torque strongly to rear while sliding for smooth throttle-controlled drift arcs
      frontDriveBias = 0.10;
      rearDriveBias = 0.90;
    }

    // =========================================================================
    // 4) 4-WHEEL RAYCAST SUSPENSION + ANTI-ROLL BARS
    // =========================================================================
    const compArray: [number, number, number, number] = [0, 0, 0, 0];
    const normalLoads: [number, number, number, number] = [0, 0, 0, 0];
    let groundedCount = 0;

    for (let i = 0; i < 4; i++) {
      const m = WHEEL_MOUNTS[i];
      const wt = this.telemetry.wheels[i];

      // Convert top mount to world space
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
        // Progressive bump stop near full compression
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
        const surf = this.physicsWorld.sampleSurface(wt.contactPoint.x, wt.contactPoint.z);
        wt.surface = surf.type;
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

    // Apply Anti-Roll Bar (ARB) forces between Left & Right wheels (keeps cornering flat, planted & realistic!)
    if (this.telemetry.wheels[0].grounded && this.telemetry.wheels[1].grounded) {
      const diffF = compArray[0] - compArray[1];
      const arbF = diffF * ARB_FRONT;
      normalLoads[0] = Math.max(0, normalLoads[0] + arbF);
      normalLoads[1] = Math.max(0, normalLoads[1] - arbF);
    }
    if (this.telemetry.wheels[2].grounded && this.telemetry.wheels[3].grounded) {
      const diffR = compArray[2] - compArray[3];
      const arbR = diffR * ARB_REAR;
      normalLoads[2] = Math.max(0, normalLoads[2] + arbR);
      normalLoads[3] = Math.max(0, normalLoads[3] - arbR);
    }

    // =========================================================================
    // 5) PER-WHEEL TIRE FORCES (PACEJKA + COMBINED FRICTION ELLIPSE + DRIFT)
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
        // Free-spinning airborne wheel
        const targetW =
          !m.isFront && input.handbrake
            ? 0
            : totalDriveForce !== 0
              ? (vLong / WHEEL_RADIUS) + Math.sign(totalDriveForce) * 14
              : wt.angularVel * Math.exp(-1.5 * dt);
        wt.angularVel += (targetW - wt.angularVel) * Math.min(1, dt * 8);
        wt.spinAngle += wt.angularVel * dt;
        continue;
      }

      // Apply vertical suspension force at wheel top-mount lever arm (relative to CoM in world orientation!)
      this.cLocalPt.set(m.x, m.y, m.z);
      this.body.vectorToWorldFrame(this.cLocalPt, this.cWorldPt);
      this.cWorldForce.set(
        wt.contactNormal.x * fz,
        wt.contactNormal.y * fz,
        wt.contactNormal.z * fz
      );
      this.body.applyForce(this.cWorldForce, this.cWorldPt);

      // Compute wheel heading basis in world space (projected onto contact plane)
      const wheelSteer = m.isFront ? this.steerAngleRad : 0;
      const cosS = Math.cos(wheelSteer);
      const sinS = Math.sin(wheelSteer);

      this.wFwd
        .copy(this.basisFwd)
        .multiplyScalar(cosS)
        .addScaledVector(this.basisLeft, sinS);
      // Remove component along contact normal
      const dotFN = this.wFwd.dot(wt.contactNormal);
      this.wFwd.addScaledVector(wt.contactNormal, -dotFN).normalize();

      this.wLeft.crossVectors(wt.contactNormal, this.wFwd).normalize();

      // World velocity at contact patch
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

      // Surface grip + tire setup per axle & mode
      const surfSample = this.physicsWorld.sampleSurface(wt.contactPoint.x, wt.contactPoint.z);
      let mu = surfSample.mu;
      let stiffnessB = 6.2;
      let shapeC = 1.32;
      let curvatureE = 0.42;

      if (m.isFront) {
        mu *= mode === 'grip' ? 1.12 : 1.06;
        stiffnessB = mode === 'grip' ? 7.2 : 6.0;
      } else {
        // Rear axle grip tuning:
        if (input.handbrake) {
          // Progressive drift initiation: breaks rear grip smoothly without whipping 90 deg
          mu *= mode === 'drift' ? 0.56 : 0.46;
          stiffnessB = 4.6;
          shapeC = 1.16;
        } else if (mode === 'drift') {
          // Balanced sport-drift bite: lets rear slide progressively under power while retaining push!
          const powerSlide = isDrifting && throttleCmd > 0.35 ? 0.86 : 1.06;
          mu *= powerSlide;
          stiffnessB = 5.6;
          shapeC = 1.20;
        } else if (mode === 'grip') {
          mu *= 1.16;
          stiffnessB = 7.4;
        } else {
          // Pro simulation (pure unassisted physics with balanced sport-car rear stability)
          mu *= 1.09;
          stiffnessB = 6.6;
          shapeC = 1.32;
        }
      }

      // Regularized slip angle (zero jitter near 0 km/h, exact physics above 4 m/s)
      const vReg = Math.hypot(vwLong, 1.85);
      const slipAngle = Math.atan2(vwLat, vReg);

      // Base lateral Pacejka force
      let fLat = magicFormulaLateral(slipAngle, fz, mu, stiffnessB, shapeC, curvatureE);

      // Low-speed static lateral damping so parked car never creeps sideways
      if (Math.hypot(vwLong, vwLat) < 1.5) {
        fLat = THREE.MathUtils.clamp(-vwLat * fz * 0.45, -mu * fz, mu * fz);
      }

      // Longitudinal force (drive + hydraulic brake + handbrake + rolling resistance)
      const axleDrive = m.isFront ? totalDriveForce * frontDriveBias * 0.5 : totalDriveForce * rearDriveBias * 0.5;
      let axleBrake = 0;
      if (totalBrakeForce > 0) {
        const brakeBias = m.isFront ? 0.66 : 0.34;
        const brakeDir = -Math.sign(vwLong || vLong || 1);
        axleBrake = brakeDir * totalBrakeForce * brakeBias * 0.5;
      }

      if (!m.isFront && input.handbrake && Math.abs(vwLong) > 0.2) {
        // Rear lockup braking from handbrake
        const hbDrag = isDrifting ? 2800 : 5400;
        axleBrake += -Math.sign(vwLong) * hbDrag;
      }

      // Natural engine braking + rolling resistance
      let rollRes = 0;
      if (Math.abs(vwLong) > 0.06) {
        const liftOff = throttleCmd < 0.02 && brakeCmd < 0.02 && !nitrousActive ? 310 : 85;
        rollRes = -Math.sign(vwLong) * liftOff;
      }

      let fLong = axleDrive + axleBrake + rollRes;

      // ABS modulation on heavy braking (prevents front lockup understeer)
      const maxTraction = mu * fz;
      if (totalBrakeForce > 0 && Math.abs(fLong) > maxTraction * 0.92 && absVLong > 3.5) {
        absTriggered = true;
        fLong = Math.sign(fLong) * maxTraction * 0.92;
      }

      // TCS modulation in 'grip' mode
      if (mode === 'grip' && axleDrive > 0 && Math.abs(fLong) > maxTraction * 0.94 && absVLong > 2.5) {
        tcsTriggered = true;
        fLong = Math.sign(fLong) * maxTraction * 0.94;
      }

      // Combined Friction Ellipse with lateral drift-bite floor:
      // Real performance tires retain minimum ~62% of their peak lateral force even under wheelspin,
      // preventing the rear axle from turning into zero-friction ice when powering through a drift!
      const mag = Math.hypot(fLong, fLat);
      let wheelSlipMetric = 0;
      if (mag > maxTraction && mag > 1) {
        const excess = (mag - maxTraction) / Math.max(1, maxTraction);
        const scale = maxTraction / mag;
        const minLatPreservation = !m.isFront && !input.handbrake ? 0.65 : 0.45;
        const latScale = Math.max(scale, minLatPreservation);
        fLat *= latScale;
        const remLong = Math.sqrt(Math.max(0, maxTraction * maxTraction - fLat * fLat));
        fLong = Math.sign(fLong) * Math.min(Math.abs(fLong), Math.max(remLong, maxTraction * 0.55));
        wheelSlipMetric = Math.min(1.2, excess * 1.4);
      }

      // Add lateral slip angle contribution to tire screech / skidmarks / smoke
      const latSlipMetric = horizSpeed > 4.0 ? Math.max(0, (Math.abs(slipAngle) - 0.14) / 0.36) : 0;
      const hbLockMetric = !m.isFront && input.handbrake && horizSpeed > 3.2 ? 0.95 : 0;
      wt.slipRatio = Math.min(1.2, Math.max(wheelSlipMetric, latSlipMetric, hbLockMetric));
      maxSlipThisStep = Math.max(maxSlipThisStep, wt.slipRatio);

      // Apply combined horizontal tire force at roll-center lever arm (relative to CoM in world orientation!)
      this.cLocalPt.set(m.x, -0.20, m.z);
      this.body.vectorToWorldFrame(this.cLocalPt, this.cWorldPt);
      this.cWorldForce.set(
        this.wFwd.x * fLong + this.wLeft.x * fLat,
        this.wFwd.y * fLong + this.wLeft.y * fLat,
        this.wFwd.z * fLong + this.wLeft.z * fLat
      );
      this.body.applyForce(this.cWorldForce, this.cWorldPt);

      // Physical visual wheel spin angular velocity
      if (!m.isFront && input.handbrake) {
        // Rear wheels visibly lock up when pulling handbrake!
        wt.angularVel *= Math.exp(-26 * dt);
      } else {
        const rollingW = vwLong / WHEEL_RADIUS;
        const spinBonus =
          !m.isFront && wheelSlipMetric > 0.15 && totalDriveForce > 0
            ? Math.sign(totalDriveForce) * wheelSlipMetric * 18
            : 0;
        wt.angularVel = rollingW + spinBonus;
      }
      wt.spinAngle += wt.angularVel * dt;
    }

    // =========================================================================
    // 6) AERODYNAMICS, DOWNFORCE & PRO MOTORSPORT DRIFT STABILITY CONTROLLER
    // =========================================================================
    if (horizSpeed > 0.5) {
      // Quadratic aerodynamic drag (Cd * A)
      const aeroDrag = 0.31 * horizSpeed * horizSpeed;
      const invS = 1 / horizSpeed;
      this.body.force.x -= (vx * invS) * aeroDrag;
      this.body.force.z -= (vz * invS) * aeroDrag;

      // High-speed aerodynamic downforce presses car onto the proving ground above 100 km/h
      if (groundedCount >= 2) {
        const downforce = 0.24 * horizSpeed * horizSpeed;
        this.body.force.x -= this.basisUp.x * downforce;
        this.body.force.y -= this.basisUp.y * downforce;
        this.body.force.z -= this.basisUp.z * downforce;
      }
    }

    // Grounded chassis yaw-rate & drift-angle controller
    if (groundedCount >= 2) {
      const baseYawDamp = mode === 'pro' ? 680 : mode === 'grip' ? 1650 : 1250;
      let stabTorqueY = -yawRate * baseYawDamp;

      if (mode === 'drift' && horizSpeed > 5.0 && vLong > 0.8) {
        // Forza/CarX-grade Progressive Drift Pocket Controller:
        // Note sign convention:
        // Turning LEFT -> yawRate > 0, velocity points RIGHT of nose -> bodySlipRad < 0.
        // Turning RIGHT -> yawRate < 0, velocity points LEFT of nose -> bodySlipRad > 0.
        const absSlip = Math.abs(bodySlipRad);
        const slipSign = Math.sign(bodySlipRad); // -1 in a LEFT drift, +1 in a RIGHT drift

        // 1) Sweet-spot drift angle wall: softly arrest excess spin past 34 deg so the car holds
        //    heroic, continuous 25-48 deg drifts instead of snapping 90+ deg!
        const softLimit = input.handbrake ? 0.62 : 0.56; // ~32-36 deg threshold
        if (absSlip > softLimit) {
          const excess = absSlip - softLimit;
          // Restoring yaw torque (same sign as bodySlipRad rotates nose BACK toward velocity!)
          stabTorqueY += slipSign * (excess * 38000 + excess * excess * 42000);
          // Strongly damp yaw velocity that is still pushing deeper into spin
          if (Math.sign(yawRate) === -slipSign) {
            stabTorqueY += slipSign * Math.abs(yawRate) * 9500;
          }
        }

        // 2) Smooth, crisp self-recovery when driver releases steering or counter-steers out of a drift
        const counterDir = Math.sign(-input.steer); // matches slipSign when counter-steering!
        if (absSlip > 0.12 && (Math.abs(input.steer) < 0.12 || counterDir === slipSign)) {
          const recoverGain = Math.abs(input.steer) < 0.12 ? 17500 : 22000 * Math.abs(input.steer);
          stabTorqueY += slipSign * absSlip * recoverGain;
        }

        // 3) Hard angular velocity ceiling against snappy waterdrop jerks
        const maxDriftYaw = 1.75;
        if (Math.abs(yawRate) > maxDriftYaw) {
          stabTorqueY -= (yawRate - Math.sign(yawRate) * maxDriftYaw) * 14000;
        }

        // 4) Gentle forward drift-momentum push while throttling inside a clean 15-48 deg slide
        if (absSlip > 0.24 && absSlip < 0.88 && throttleCmd > 0.35 && !input.handbrake) {
          const driftPush = 2400 * throttleCmd;
          this.body.force.x += this.basisFwd.x * driftPush;
          this.body.force.z += this.basisFwd.z * driftPush;
        }
      } else if (mode === 'grip' && horizSpeed > 6.0 && Math.abs(bodySlipRad) > 0.14 && !input.handbrake) {
        // Active ESC in Grip mode keeps the tail planted crisply at track speeds
        stabTorqueY += bodySlipRad * 19500;
      }

      this.body.torque.x += this.basisUp.x * stabTorqueY;
      this.body.torque.y += this.basisUp.y * stabTorqueY;
      this.body.torque.z += this.basisUp.z * stabTorqueY;

      // Subtle rear-squat pitch torque during Nitrous surge for visceral launch drama
      if (nitrousActive) {
        const squatTorque = -850;
        this.body.torque.x += this.basisLeft.x * squatTorque;
        this.body.torque.y += this.basisLeft.y * squatTorque;
        this.body.torque.z += this.basisLeft.z * squatTorque;
      }
    }

    // Clean full-stop parking lock (eliminates micro-creep when standing still)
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

    // Anti-flip safety (only if car somehow rolls upside-down after an extreme ramp stunt)
    if (this.basisUp.y < 0.15 && horizSpeed < 1.5) {
      this.body.torque.z += 3500;
    }

    // =========================================================================
    // 7) TELEMETRY, G-FORCES, DRIFT METER & 0-100 / 0-200 LAUNCH TIMER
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

    // Automatic 0-100 & 0-200 km/h launch timer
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
      if (this.best0To100 === null && speedKmh >= 100) {
        this.best0To100 = this.launchElapsed;
      }
      if (this.best0To200 === null && speedKmh >= 200) {
        this.best0To200 = this.launchElapsed;
        this.launchRunning = false;
      }
      if (this.launchElapsed > 25 || vLong < 0) {
        this.launchRunning = false;
      }
    }

    // Populate public telemetry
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

  /** Helper to expose vehicle world heading yaw (0 = +Z) */
  public getHeadingYaw(): number {
    this.tmpV.set(0, 0, 1).applyQuaternion(this.renderQuat);
    return Math.atan2(this.tmpV.x, this.tmpV.z);
  }
}
