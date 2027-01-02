import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { COLLISION_GROUP, ImpactEvent, PhysicsWorld, SurfaceType } from './PhysicsWorld';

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
  bodySlipRad: number;     // signed slip angle rad (for cockpit look-to-apex)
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
  // Secondary sprung-mass chassis attitude (launch squat, hard-brake dive, stop rebound, cornering roll, bump heave)
  chassisPitchRad: number; // + = nose DOWN (braking dive), - = nose UP (launch squat)
  chassisRollRad: number;  // + = roll RIGHT (left turn), - = roll LEFT (right turn)
  chassisHeaveM: number;   // + = body UP (rebound), - = body DOWN (compression)
  steerInputRaw: number;   // -1..+1 direct smoothed driver steer input
  wheels: [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry];
}

// =============================================================================
// PHYSICAL CONSTANTS — Balanced 50.2/49.8 Performance Sport Sedan (運動漂移)
// =============================================================================
const MASS = 1760;                  // kg
const GRAVITY = 9.81;
const CG_HEIGHT = 0.48;             // CG height above ground (m)
const CG_Z_OFFSET = 0.06;           // Balanced 50.2% Front / 49.8% Rear weight distribution
const WHEELBASE = 2.875;            // m
const WHEEL_RADIUS = 0.337;         // Exact GLB wheel radius (m)
const SUSP_REST_LEN = 0.36;
const SUSP_STIFFNESS = 48000;       // N/m (~2.15 Hz sport sedan)
const SUSP_DAMP_BUMP = 3800;
const SUSP_DAMP_REBOUND = 5200;
const ARB_FRONT = 19500;
const ARB_REAR = 16500;
const STATIC_COMP = (MASS * GRAVITY * 0.25) / SUSP_STIFFNESS;

const WHEEL_MOUNTS = [
  { x: 0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: 1.4925 - CG_Z_OFFSET, isFront: true, isLeft: true },
  { x: -0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: 1.4925 - CG_Z_OFFSET, isFront: true, isLeft: false },
  { x: 0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: -1.3825 - CG_Z_OFFSET, isFront: false, isLeft: true },
  { x: -0.792, y: 0.337 + SUSP_REST_LEN - STATIC_COMP - CG_HEIGHT, z: -1.3825 - CG_Z_OFFSET, isFront: false, isLeft: false },
] as const;

const GEAR_RATIOS = [3.48, 2.32, 1.66, 1.24, 0.96, 0.76];
const FINAL_DRIVE = 3.72;
const IDLE_RPM = 950;
const REDLINE_RPM = 8000;

/**
 * Progressive Brush/Pacejka lateral tire curve with broad controllable slip plateau.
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

  public readonly telemetry: VehicleTelemetry;

  private readonly physicsWorld: PhysicsWorld;
  private readonly onImpact: (ev: ImpactEvent) => void;

  // Smooth steering & drift dynamics state
  private smoothSteerInput = 0;
  private steerAngleRad = 0;
  private steerVisualNorm = 0;
  private smoothSlipRad = 0;
  private driftLatch = 0;
  private rearWheelSpin = 0;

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
  private reverseHoldTimer = 0;

  // Secondary 2nd-order sprung-mass chassis dynamics (Launch squat, hard brake dive, stop rebound, roll, heave)
  private chassisPitch = 0;      // rad (+ nose down, - nose up)
  private chassisPitchVel = 0;   // rad/s
  private chassisRoll = 0;       // rad (+ roll right on left turn)
  private chassisRollVel = 0;    // rad/s
  private chassisHeave = 0;      // m (+ up, - down)
  private chassisHeaveVel = 0;   // m/s
  private prevLongAccelForJerk = 0;
  private prevLatAccelForJerk = 0;
  private wasBrakingHard = false;
  private prevSpeedForStop = 0;
  private prevThrottleForLaunch = 0;
  private prevNitrousActive = false;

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

    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(0.92, 0.28, 2.33)),
      new CANNON.Vec3(0, 0.50 - CG_HEIGHT, -CG_Z_OFFSET)
    );
    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(0.72, 0.24, 1.18)),
      new CANNON.Vec3(0, 1.04 - CG_HEIGHT, -0.14 - CG_Z_OFFSET)
    );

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
      chassisPitchRad: 0,
      chassisRollRad: 0,
      chassisHeaveM: 0,
      steerInputRaw: 0,
      wheels: [makeWheelTelem(), makeWheelTelem(), makeWheelTelem(), makeWheelTelem()],
    };

    this.reset();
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
    this.reverseHoldTimer = 0;
    this.prevWheelComp = [STATIC_COMP, STATIC_COMP, STATIC_COMP, STATIC_COMP];
    this.prevLocalVel.set(0, 0, 0);
    this.smoothLongAccel = 0;
    this.smoothLatAccel = 0;
    this.driftDistance = 0;
    this.chassisPitch = 0;
    this.chassisPitchVel = 0;
    this.chassisRoll = 0;
    this.chassisRollVel = 0;
    this.chassisHeave = 0;
    this.chassisHeaveVel = 0;
    this.prevLongAccelForJerk = 0;
    this.prevLatAccelForJerk = 0;
    this.wasBrakingHard = false;
    this.prevSpeedForStop = 0;
    this.prevThrottleForLaunch = 0;
    this.prevNitrousActive = false;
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

    // Extract chassis world basis (+Z forward, +Y up, +X left)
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

    // Speed regime blend for high-speed aerodynamic stability & sweeping drift envelope (105 -> 250 km/h)
    const highSpeedT = THREE.MathUtils.smoothstep(speedKmh, 105, 250);

    const yawRate =
      this.body.angularVelocity.x * this.basisUp.x +
      this.body.angularVelocity.y * this.basisUp.y +
      this.body.angularVelocity.z * this.basisUp.z;

    // Signed body slip angle:
    // Left drift (nose left of velocity -> vLat < 0) => bodySlipRad < 0
    // Right drift (nose right of velocity -> vLat > 0) => bodySlipRad > 0
    const rawSlipRad = horizSpeed > 2.5 && vLong > 0.5 ? Math.atan2(vLat, Math.max(0.8, vLong)) : 0;
    this.smoothSlipRad += (rawSlipRad - this.smoothSlipRad) * Math.min(1, dt * 15);
    const absSlipRad = Math.abs(this.smoothSlipRad);
    const driftAngleDeg = Math.abs(THREE.MathUtils.radToDeg(rawSlipRad));
    const isDrifting = driftAngleDeg > 10.5 && speedKmh > 25 && vLong > 1.5;

    // Smooth drift state latch:
    // - Handbrake cleanly engages drift latch
    // - Once already drifting (driftLatch > 0.15), holding throttle + even small slider steer (> 8%) sustains it!
    // - Extreme breakaway (> 17.5 deg, e.g. low-grip concrete slab) also latches drift
    // - Normal asphalt driving (< 12 deg slip, no handbrake) NEVER accidentally trips drift mode!
    const steerMagRaw = Math.abs(this.smoothSteerInput);
    const sustainSlipFloor = steerMagRaw > 0.08 && steerMagRaw < 0.88 ? 0.085 : 0.16;
    if (
      horizSpeed > 6.5 &&
      (input.handbrake ||
        (this.driftLatch > 0.15 && absSlipRad > sustainSlipFloor && input.throttle > 0.20) ||
        (absSlipRad > 0.305 && input.throttle > 0.25))
    ) {
      this.driftLatch = Math.min(1, this.driftLatch + dt * (input.handbrake ? 5.6 : 2.6));
    } else {
      const decay = input.throttle < 0.15 ? 3.4 : 2.0;
      this.driftLatch = Math.max(0, this.driftLatch - dt * decay);
    }

    // =========================================================================
    // 1) RESPONSIVE SPEED-CALIBRATED STEERING RACK + SLIDE CASTER ALIGNMENT
    // =========================================================================
    const inputDiff = input.steer - this.smoothSteerInput;
    const isCentering = Math.abs(input.steer) < 0.04;
    const isAnalogInput = Math.abs(input.steer) > 0.01 && Math.abs(input.steer) < 0.99;
    // Analog slider / wheel / stick tracks crisply in real time; digital keys/buttons keep smooth ramp
    const inputRate = isAnalogInput
      ? 14.0
      : isCentering
        ? 8.8
        : THREE.MathUtils.lerp(6.4, 5.4, highSpeedT);
    this.smoothSteerInput += THREE.MathUtils.clamp(inputDiff, -inputRate * dt, inputRate * dt);

    const steerMag = Math.abs(this.smoothSteerInput);
    // Continuous proportional drift command (0 at center -> 1 at full lock; exact 1.0 parity for buttons/keys!)
    const driftCmd = Math.pow(THREE.MathUtils.clamp((steerMag - 0.03) / 0.97, 0, 1), 0.90);

    // Calibrated speed-sensitive steering rack: delivers peak front tire bite at EVERY speed (35-260 km/h)
    // without saturating the front axle or forcing unintentional rear breakaway during normal driving!
    const effCornerAccel = THREE.MathUtils.lerp(13.0, 20.5, highSpeedT);
    const ackermannRef = Math.atan((WHEELBASE * effCornerAccel) / (horizSpeed * horizSpeed + 9.0));
    const optFrontSlip = THREE.MathUtils.lerp(0.135, 0.095, Math.min(1, speedKmh / 240));
    // Crisp normal-driving front wheel lock: ~35 deg low speed -> ~14 deg @ 100k -> ~6.6 deg @ 220k (peak bite!)
    const baseAuthorityRad = THREE.MathUtils.clamp(ackermannRef + optFrontSlip, 0.112, 0.62);

    // Caster self-alignment ONLY engages during an actual drift (> 10.5 deg slip),
    // so normal driving steering is 100% direct and NEVER fought by caster!
    const casterGain = THREE.MathUtils.lerp(0.86, 0.89, highSpeedT);
    const casterSpeedBlend = THREE.MathUtils.smoothstep(speedKmh, 18, 42);
    const casterSlipBlend = THREE.MathUtils.smoothstep(absSlipRad, 0.185, 0.35);
    const casterAngle =
      vLong > 1.5
        ? THREE.MathUtils.clamp(
            this.smoothSlipRad * casterGain * casterSpeedBlend * casterSlipBlend,
            -0.76,
            0.76
          )
        : 0;

    // During active drift, driver keeps crisp steering authority around caster angle
    const driftAdjustAuth = THREE.MathUtils.lerp(0.22, 0.175, highSpeedT);
    const activeAuthority = THREE.MathUtils.lerp(
      baseAuthorityRad,
      Math.max(baseAuthorityRad, driftAdjustAuth),
      casterSlipBlend
    );

    const hbEntryScale = THREE.MathUtils.lerp(0.28, 0.38, highSpeedT);
    const effectiveCaster = input.handbrake
      ? casterAngle * THREE.MathUtils.lerp(0.60, hbEntryScale, driftCmd)
      : casterAngle;
    const hbEntryBonus = input.handbrake
      ? THREE.MathUtils.lerp(0.045, 0.075, highSpeedT) * (0.45 + 0.55 * driftCmd)
      : 0;

    const maxLockRad = 0.82;
    const targetSteerRad = THREE.MathUtils.clamp(
      effectiveCaster - this.smoothSteerInput * (activeAuthority + hbEntryBonus),
      -maxLockRad,
      maxLockRad
    );

    const rackMaxSpeed = THREE.MathUtils.lerp(7.4, 6.0, highSpeedT);
    this.steerAngleRad += THREE.MathUtils.clamp(
      targetSteerRad - this.steerAngleRad,
      -rackMaxSpeed * dt,
      rackMaxSpeed * dt
    );

    // Visual steering wheel blends direct driver intent + real caster feedback so cockpit wheel looks crisp at high speed!
    const casterVisual = THREE.MathUtils.clamp(-casterAngle / 0.50, -1, 1);
    const directVisual = THREE.MathUtils.clamp(this.smoothSteerInput * 0.92, -1, 1);
    const visualNormTarget = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(directVisual, -this.steerAngleRad / 0.44 + casterVisual * 0.18, casterSlipBlend),
      -1,
      1
    );
    this.steerVisualNorm += (visualNormTarget - this.steerVisualNorm) * Math.min(1, dt * 16);

    // =========================================================================
    // 2) NITROUS OXIDE (N2O) SYSTEM
    // =========================================================================
    if (this.nitrousLevel < 3) this.nitrousLockout = true;
    if (this.nitrousLevel > 15) this.nitrousLockout = false;

    const wantsNitrous = input.nitrous && !this.nitrousLockout && this.nitrousLevel > 1 && vLong > -1.0;
    const nitrousActive = wantsNitrous && (input.throttle > 0.05 || speedKmh > 12);

    if (nitrousActive) {
      this.nitrousLevel = Math.max(0, this.nitrousLevel - 19.0 * dt);
    } else {
      let regen = 5.5;
      if (isDrifting) {
        regen += Math.min(30, (driftAngleDeg - 10) * 0.82);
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
    let didUpshift = false;
    let didDownshift = false;

    // Authentic 0.42s full-stop brake hold pause before shifting into Reverse (lets emergency stop rock cleanly!)
    if (vLong > 1.0) {
      this.reverseEngaged = false;
      this.reverseHoldTimer = 0.42;
    } else if (horizSpeed < 2.2 && brakeCmd > 0.15 && throttleCmd < 0.05 && vLong <= 0.65) {
      if (this.reverseHoldTimer > 0) {
        this.reverseHoldTimer = Math.max(0, this.reverseHoldTimer - dt);
        brakingLights = true;
      } else {
        this.reverseEngaged = true;
      }
    } else if (throttleCmd > 0.1 && vLong >= -0.65) {
      this.reverseEngaged = false;
      this.reverseHoldTimer = 0;
    } else if (brakeCmd < 0.05 && horizSpeed < 1.0) {
      this.reverseHoldTimer = 0;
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
          didUpshift = true;
        } else if (coupledRpm < downshiftRpm && this.currentGear > 1) {
          const lowerRatio = GEAR_RATIOS[this.currentGear - 2] * FINAL_DRIVE;
          if (wheelRpmFromSpeed * lowerRatio < 6900) {
            this.currentGear--;
            this.shiftTimer = 0.08;
            didDownshift = true;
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
    const maxSpeedFwd = nitrousActive ? 92.5 : 75.5;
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
      if (brakeCmd > 0.02 && vLong > 0.25) {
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

    const frontDriveBias = this.driftLatch > 0.25 ? THREE.MathUtils.lerp(0.16, 0.28, highSpeedT) : 0.28;
    const rearDriveBias = 1.0 - frontDriveBias;

    // Rear wheelspin modulation keeps shallow slider drifts smooth and progressive without snapping straight!
    const spinSteerScale = THREE.MathUtils.lerp(0.66, 1.0, driftCmd);
    const targetRearSpin =
      throttleCmd > 0.2 && horizSpeed > 5.0 && this.driftLatch > 0.20
        ? throttleCmd * THREE.MathUtils.lerp(0.88, 0.92, highSpeedT) * spinSteerScale
        : 0;
    this.rearWheelSpin += (targetRearSpin - this.rearWheelSpin) * Math.min(1, dt * 7.5);

    // =========================================================================
    // 4) 4-WHEEL RAYCAST SUSPENSION + ANTI-ROLL BARS
    // =========================================================================
    const compArray: [number, number, number, number] = [0, 0, 0, 0];
    const compVelArray: [number, number, number, number] = [0, 0, 0, 0];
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
        compVelArray[i] = compVel;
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
        compVelArray[i] = 0;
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
    // 5) PER-WHEEL TIRE DYNAMICS + REAL WEIGHT-TRANSFER & AERO DOWNFORCE GRIP
    // =========================================================================
    let maxSlipThisStep = 0;
    let absTriggered = false;
    const absVLong = Math.abs(vLong);
    // Sport-GT aerodynamic downforce load per wheel (0 at low speed -> +3200 N/wheel at 260 km/h)
    const aeroWheelLoad = 0.62 * horizSpeed * horizSpeed;
    // Dynamic sprung-mass weight transfer into tire normal loads (calibrated to preserve exact 33-36 deg full drift balance!)
    const dynPitchLoadN = THREE.MathUtils.clamp(this.chassisPitch * 11500, -680, 680);
    const dynRollLoadN = THREE.MathUtils.clamp(this.chassisRoll * 8200, -480, 480);

    for (let i = 0; i < 4; i++) {
      const m = WHEEL_MOUNTS[i];
      const wt = this.telemetry.wheels[i];
      const fzSusp = normalLoads[i];

      if (!wt.grounded || fzSusp <= 1) {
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

      // Vertical suspension force (relative lever arm to CoM)
      this.cLocalPt.set(m.x, m.y, m.z);
      this.body.vectorToWorldFrame(this.cLocalPt, this.cRelPt);
      this.cWorldForce.set(
        wt.contactNormal.x * fzSusp,
        wt.contactNormal.y * fzSusp,
        wt.contactNormal.z * fzSusp
      );
      this.body.applyForce(this.cWorldForce, this.cRelPt);

      // Effective tire normal load includes aero downforce + calibrated weight transfer!
      const pitchShift = m.isFront ? dynPitchLoadN : -dynPitchLoadN;
      const rollShift = m.isLeft ? -dynRollLoadN : dynRollLoadN;
      const fz = Math.max(900, fzSusp + aeroWheelLoad + pitchShift + rollShift);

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
      let stiffnessB = 8.2;
      let shapeC = 1.24;
      const curvatureE = 0.32;

      if (m.isFront) {
        muLat *= 1.38;
        muLong *= 1.22;
        stiffnessB = 9.0;
        shapeC = 1.22;
      } else {
        const baseRearMu = 1.50;
        muLong *= baseRearMu;
        if (input.handbrake) {
          const deepBlend = THREE.MathUtils.smoothstep(absSlipRad, 0.44, 0.68);
          const fullHbLatMult = THREE.MathUtils.lerp(
            THREE.MathUtils.lerp(0.42, 0.45, highSpeedT),
            THREE.MathUtils.lerp(0.56, 0.60, highSpeedT),
            deepBlend
          );
          // Even at 20% slider, HBK releases rear grip cleanly enough to initiate a tidy 13-15 deg slide!
          const hbLatMult = THREE.MathUtils.lerp(0.54, fullHbLatMult, Math.pow(steerMag, 0.60));
          muLat *= baseRearMu * hbLatMult;
          stiffnessB = THREE.MathUtils.lerp(5.2, 4.2, driftCmd);
          shapeC = 1.12;
        } else {
          const spinDrop = THREE.MathUtils.lerp(0.32, 0.38, highSpeedT) * this.rearWheelSpin;
          muLat *= baseRearMu * (1.0 - spinDrop);
          stiffnessB = THREE.MathUtils.lerp(9.2, 4.8, this.rearWheelSpin);
          shapeC = THREE.MathUtils.lerp(1.24, 1.12, this.rearWheelSpin);
        }
      }

      const vReg = Math.hypot(vwLong, 1.8);
      const slipAngle = Math.atan2(vwLat, vReg);

      let fLat = tireLateralForce(slipAngle, fz, muLat, stiffnessB, shapeC, curvatureE);
      if (Math.hypot(vwLong, vwLat) < 1.4) {
        fLat = THREE.MathUtils.clamp(-vwLat * fz * 0.45, -muLat * fz, muLat * fz);
      }

      const axleDrive = m.isFront ? totalDriveForce * frontDriveBias * 0.5 : totalDriveForce * rearDriveBias * 0.5;
      let axleBrake = 0;
      if (totalBrakeForce > 0) {
        const brakeBias = m.isFront ? 0.66 : 0.34;
        axleBrake = -Math.sign(vwLong || vLong || 1) * totalBrakeForce * brakeBias * 0.5;
      }

      if (!m.isFront && input.handbrake && Math.abs(vwLong) > 0.2) {
        const hbBrake = isDrifting ? 1800 : 4600;
        axleBrake += -Math.sign(vwLong) * hbBrake;
      }

      let rollRes = 0;
      if (Math.abs(vwLong) > 0.06) {
        const liftOff = throttleCmd < 0.02 && brakeCmd < 0.02 && !nitrousActive ? 290 : 80;
        const surfDrag = surfSample.type === 'gravel' ? 760 : surfSample.type === 'grass' ? 200 : 0;
        rollRes = -Math.sign(vwLong) * (liftOff + surfDrag);
      }

      let fLong = axleDrive + axleBrake + rollRes;

      const maxLong = muLong * fz;
      if (totalBrakeForce > 0 && Math.abs(fLong) > maxLong * 0.92 && absVLong > 3.5) {
        absTriggered = true;
        fLong = Math.sign(fLong) * maxLong * 0.92;
      }

      const maxLat = muLat * fz;
      const longRatio = Math.min(1, Math.abs(fLong) / Math.max(1, maxLong));
      const latRatio = Math.min(1, Math.abs(fLat) / Math.max(1, maxLat));
      const combined = Math.hypot(longRatio, latRatio);
      let wheelSlipMetric = 0;

      if (combined > 1.0) {
        const excess = combined - 1.0;
        const latKeep = Math.max(1 / combined, 0.78);
        fLat *= latKeep;
        const longCap = Math.max(0.62, Math.sqrt(Math.max(0, 1 - (latRatio * latKeep) * (latRatio * latKeep) * 0.7)));
        fLong = Math.sign(fLong) * Math.min(Math.abs(fLong), maxLong * longCap);
        wheelSlipMetric = Math.min(1.2, excess * 1.4);
      }

      const launchBurnMetric =
        !m.isFront && speedKmh < 38 && throttleCmd > 0.80 && (nitrousActive || this.currentGear === 1)
          ? THREE.MathUtils.clamp((throttleCmd - 0.72) * (1 - speedKmh / 42) * (nitrousActive ? 1.55 : 0.95), 0, 0.72)
          : 0;
      const latSlipMetric = horizSpeed > 4.0 ? Math.max(0, (Math.abs(slipAngle) - 0.13) / 0.34) : 0;
      const hbLockMetric = !m.isFront && input.handbrake && horizSpeed > 3.2 ? 0.95 : 0;
      wt.slipRatio = Math.min(1.2, Math.max(wheelSlipMetric, latSlipMetric, hbLockMetric, launchBurnMetric));
      maxSlipThisStep = Math.max(maxSlipThisStep, wt.slipRatio);

      this.cLocalPt.set(m.x, -0.20, m.z);
      this.body.vectorToWorldFrame(this.cLocalPt, this.cRelPt);
      this.cWorldForce.set(
        this.wFwd.x * fLong + this.wLeft.x * fLat,
        this.wFwd.y * fLong + this.wLeft.y * fLat,
        this.wFwd.z * fLong + this.wLeft.z * fLat
      );
      this.body.applyForce(this.cWorldForce, this.cRelPt);

      if (!m.isFront && input.handbrake) {
        wt.angularVel *= Math.exp(-26 * dt);
      } else {
        const rollingW = vwLong / WHEEL_RADIUS;
        const spinBonus =
          !m.isFront && (wheelSlipMetric > 0.12 || this.rearWheelSpin > 0.25 || launchBurnMetric > 0.15) && totalDriveForce > 0
            ? Math.sign(totalDriveForce) * (wheelSlipMetric * 14 + this.rearWheelSpin * 16 + launchBurnMetric * 18)
            : 0;
        wt.angularVel = rollingW + spinBonus;
      }
      wt.spinAngle += wt.angularVel * dt;
    }

    // =========================================================================
    // 6) ACTIVE VELOCITY-VECTOR CORNERING & PROPORTIONAL SLIP-RATE DRIFT PHYSICS
    // =========================================================================
    if (horizSpeed > 0.5) {
      const aeroDrag = 0.30 * horizSpeed * horizSpeed;
      const invS = 1 / horizSpeed;
      this.body.force.x -= vx * invS * aeroDrag;
      this.body.force.z -= vz * invS * aeroDrag;

      if (groundedCount >= 2) {
        const downforce = 0.28 * horizSpeed * horizSpeed;
        this.body.force.x -= this.basisUp.x * downforce;
        this.body.force.y -= this.basisUp.y * downforce;
        this.body.force.z -= this.basisUp.z * downforce;
      }
    }

    if (groundedCount >= 2 && horizSpeed > 3.5 && vLong > 0.5) {
      const invH = 1 / horizSpeed;
      const velDirX = vx * invH;
      const velDirZ = vz * invH;
      const velLeftX = velDirZ;
      const velLeftZ = -velDirX;

      const slipSign = Math.sign(this.smoothSlipRad); // -1 LEFT drift, +1 RIGHT drift
      const steerDir = -this.smoothSteerInput;        // +1 LEFT steer, -1 RIGHT steer
      const steeringIntoDrift = Math.sign(steerDir) === -slipSign && steerMag > 0.04;
      const isReleasing = steerMag < 0.06;
      const isCountering = Math.sign(steerDir) === slipSign && steerMag > 0.04;

      // A) CONTINUOUS PROPORTIONAL CENTRIPETAL DRIFT CARVING FORCE (Zero step jump at low slider!)
      let extraCarveAccel = 0;
      const inActiveDrift = this.driftLatch > 0.15 || absSlipRad > 0.24;
      if (inActiveDrift && absSlipRad > 0.10 && horizSpeed > 8.0) {
        const slipStrength = THREE.MathUtils.clamp((absSlipRad - 0.09) / 0.38, 0, 1);
        const steerCarveFactor = steeringIntoDrift
          ? THREE.MathUtils.lerp(0.38, 1.45, Math.pow(steerMag, 0.90))
          : isCountering
            ? THREE.MathUtils.lerp(0.38, 0.0, Math.min(1, steerMag * 1.25))
            : 0.38;
        const gasFactor = 0.45 + 0.55 * Math.max(throttleCmd, nitrousActive ? 1 : 0);
        const maxCarveG = THREE.MathUtils.lerp(5.8, 14.2, highSpeedT);
        extraCarveAccel = -slipSign * maxCarveG * slipStrength * steerCarveFactor * gasFactor;

        const fCarve = MASS * extraCarveAccel;
        this.body.force.x += velLeftX * fCarve;
        this.body.force.z += velLeftZ * fCarve;
      }

      const totalLatWorldF = this.body.force.x * velLeftX + this.body.force.z * velLeftZ;
      const velYawRate = (totalLatWorldF / MASS) / Math.max(4.0, horizSpeed);

      // B) SLIP-RATE DAMPING (Damps yawRate - velYawRate, NEVER fights steady normal or drift cornering!)
      const slipRate = yawRate - velYawRate;
      const slipDamp = THREE.MathUtils.lerp(2400, 4600, highSpeedT);
      let yawTorque = -slipRate * slipDamp;
      yawTorque -= yawRate * 320;

      // C) NORMAL DRIVING TURN-IN ASSIST (Proportional to steerDir, NEVER triggers unintended drift!)
      if (this.driftLatch < 0.18 && absSlipRad < 0.11 && steerMag > 0.04) {
        const slipFade = 1.0 - THREE.MathUtils.smoothstep(absSlipRad, 0.04, 0.11);
        const tvGain = THREE.MathUtils.lerp(1600, 2400, highSpeedT) * slipFade;
        yawTorque += steerDir * tvGain;
      }

      // D) REAL-TIME PROPORTIONAL DRIFT ANGLE TRACKER & ANTI-TANK-SLAPPER RECOVERY
      if (horizSpeed > 6.0) {
        const fullTargetDriftAngle = THREE.MathUtils.lerp(
          input.handbrake ? 0.62 : 0.58, // 33-35 deg at 90 km/h (full lock)
          input.handbrake ? 0.54 : 0.50, // 29-31 deg at 250 km/h (full lock)
          highSpeedT
        );
        const fullSoftCeiling = THREE.MathUtils.lerp(0.64, 0.54, highSpeedT);

        // Proportional target drift angle mapped linearly to analog slider/wheel/stick deflection!
        // steer = 22% -> ~15 deg shallow drift | 52% -> ~21 deg mid drift | 80% -> ~27 deg | 100% -> ~34 deg full drift!
        const minDriftAngle = 0.155; // ~8.9 deg crisp shallow slide floor
        const targetDriftAngle = THREE.MathUtils.lerp(minDriftAngle, fullTargetDriftAngle, driftCmd);

        const isDeepeningSlip = Math.sign(slipRate) === -slipSign;
        const isRecoveringSlip = Math.sign(slipRate) === slipSign;

        // 0) Handbrake entry helper: cleanly initiates partial-slider drifts up to targetDriftAngle without full-lock overshoot!
        if (input.handbrake && steerMag > 0.08 && absSlipRad < targetDriftAngle * 0.85) {
          const entryErr = targetDriftAngle - absSlipRad;
          const partialBoost = THREE.MathUtils.lerp(1.0, 0.25, driftCmd);
          yawTorque += steerDir * (entryErr * 6800 + 1400) * partialBoost;
        }

        // 1) Unified Critically-Damped Proportional Drift Angle Tracker (real-time slider/wheel/stick control!):
        // Smoothly builds, holds, OR pulls back slip angle right onto targetDriftAngle (14 deg @ 22% -> 34 deg @ 100%)
        // so sliding 100% -> 25% -> 75% mid-drift tracks effortlessly with ZERO overshoot or collapse!
        if (
          this.driftLatch > 0.16 &&
          absSlipRad > 0.075 &&
          throttleCmd > 0.25 &&
          steeringIntoDrift
        ) {
          const slipErr = targetDriftAngle - absSlipRad; // + deepen, - shallow
          const outwardSlipRate = -slipSign * slipRate;  // + deepening, - recovering
          const desiredOutwardRate = THREE.MathUtils.clamp(slipErr * 3.0, -0.78, 0.85);
          const rateErr = desiredOutwardRate - outwardSlipRate;
          const kp = THREE.MathUtils.lerp(15500, 23500, highSpeedT);
          const kd = THREE.MathUtils.lerp(9500, 15500, highSpeedT);
          const holdFeedForward = THREE.MathUtils.lerp(2100, 6200, highSpeedT) * (0.45 + 0.55 * driftCmd);
          const servoTorque = (slipErr * kp + rateErr * kd + holdFeedForward) * throttleCmd;
          yawTorque += -slipSign * THREE.MathUtils.clamp(servoTorque, -16500, 18500);
        }

        // 2) Proactive critical slip-rate brake approaching physical spinout ceiling
        if (isDeepeningSlip && absSlipRad > fullSoftCeiling * 0.56) {
          const approach = THREE.MathUtils.clamp(
            (absSlipRad - fullSoftCeiling * 0.56) / Math.max(0.08, fullSoftCeiling * 0.44),
            0,
            1.8
          );
          yawTorque += slipSign * Math.abs(slipRate) * approach * THREE.MathUtils.lerp(11500, 15500, highSpeedT);
        }
        if (absSlipRad > fullSoftCeiling) {
          const over = absSlipRad - fullSoftCeiling;
          yawTorque += slipSign * (over * THREE.MathUtils.lerp(32000, 40000, highSpeedT) + over * over * 60000);
        }

        // 3) CRITICAL ANTI-TANK-SLAPPER RECOVERY ON EXIT (Settles < 2 deg cleanly with ZERO opposite fishtail!)
        if (isReleasing && isRecoveringSlip) {
          const nearZeroBoost = 1.0 + 1.5 * (1.0 - Math.min(1, absSlipRad / 0.28));
          const critDamp = THREE.MathUtils.lerp(3200, 7600, highSpeedT) * nearZeroBoost;
          yawTorque -= slipRate * critDamp;
        } else if (isReleasing && absSlipRad > 0.03) {
          yawTorque += slipSign * absSlipRad * THREE.MathUtils.lerp(5800, 10800, highSpeedT);
        } else if (isCountering && isRecoveringSlip && absSlipRad < 0.18) {
          yawTorque -= slipRate * THREE.MathUtils.lerp(2600, 6000, highSpeedT);
        }

        // 4) Smooth slip-rate cap prevents violent whip transitions while allowing fast curved cornering!
        const maxSlipRate = THREE.MathUtils.lerp(1.30, 0.92, highSpeedT);
        if (Math.abs(slipRate) > maxSlipRate) {
          yawTorque -= (slipRate - Math.sign(slipRate) * maxSlipRate) * 12500;
        }

        // 5) Forward drift momentum sustain scaled cleanly with proportional drift depth
        if (this.driftLatch > 0.18 && absSlipRad > 0.12 && absSlipRad < 0.85 && throttleCmd > 0.3 && !input.handbrake) {
          const flowScale = THREE.MathUtils.clamp((absSlipRad - 0.10) / 0.26, 0.25, 1.0);
          const flowPush = THREE.MathUtils.lerp(2200, 3400, highSpeedT) * throttleCmd * flowScale;
          this.body.force.x += this.basisFwd.x * flowPush;
          this.body.force.z += this.basisFwd.z * flowPush;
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
    } else if (groundedCount >= 2) {
      // Gentle low-speed yaw damping when parking (< 12 km/h)
      const lowDamp = -yawRate * 1100;
      this.body.torque.x += this.basisUp.x * lowDamp;
      this.body.torque.y += this.basisUp.y * lowDamp;
      this.body.torque.z += this.basisUp.z * lowDamp;
    }

    // Full-stop parking hold (zero creep when idle OR during the 0.42s full-stop brake hold pause!)
    const holdingFullStopBrake = !this.reverseEngaged && this.reverseHoldTimer > 0 && brakeCmd > 0.15 && horizSpeed < 1.8;
    if (
      groundedCount === 4 &&
      ((horizSpeed < 0.22 && throttleCmd < 0.02 && brakeCmd < 0.02 && !nitrousActive) || holdingFullStopBrake)
    ) {
      const holdDecay = holdingFullStopBrake ? 20 : 12;
      this.body.velocity.x *= Math.exp(-holdDecay * dt);
      this.body.velocity.z *= Math.exp(-holdDecay * dt);
      this.body.angularVelocity.y *= Math.exp(-16 * dt);
    }

    if (this.basisUp.y < 0.15 && horizSpeed < 1.5) {
      this.body.torque.z += 3500;
    }

    // =========================================================================
    // 7) 120Hz SECONDARY SPRUNG-MASS CHASSIS DYNAMICS (Squat, Dive, Stop Rebound, Shift Kick, Roll, Heave)
    // =========================================================================
    const rawLongA = THREE.MathUtils.clamp((vLong - this.prevLocalVel.z) / dt, -26, 26);
    const rawLatA = THREE.MathUtils.clamp((vLat - this.prevLocalVel.x) / dt + vLong * yawRate, -26, 26);
    this.prevLocalVel.set(vLat, 0, vLong);

    this.smoothLongAccel += (rawLongA - this.smoothLongAccel) * Math.min(1, dt * 10);
    this.smoothLatAccel += (rawLatA - this.smoothLatAccel) * Math.min(1, dt * 10);

    // Event-driven physical suspension impulses (real tactile body language!)
    // A) Standing launch stab squat + slight drivetrain torque twist
    if (
      groundedCount >= 2 &&
      !this.reverseEngaged &&
      throttleCmd > 0.50 &&
      this.prevThrottleForLaunch <= 0.30 &&
      speedKmh < 38
    ) {
      this.chassisPitchVel -= 0.44 * throttleCmd;
      this.chassisRollVel += 0.12 * throttleCmd;
      this.chassisHeaveVel -= 0.06 * throttleCmd;
    }
    this.prevThrottleForLaunch = throttleCmd;

    // B) N2O ignition surge squat
    if (nitrousActive && !this.prevNitrousActive && groundedCount >= 2) {
      this.chassisPitchVel -= 0.50;
      this.chassisHeaveVel -= 0.08;
    }
    this.prevNitrousActive = nitrousActive;

    // C) Gear-shift torque-interrupt nod & snap-back
    if (didUpshift && groundedCount >= 2) {
      this.chassisPitchVel += 0.36;
    } else if (didDownshift && brakeCmd > 0.2 && groundedCount >= 2) {
      this.chassisPitchVel += 0.18;
    }

    // D) Hard-braking full-stop spring rebound rock (classic real-car suspension bounce on complete halt!)
    if (brakeCmd > 0.35 && vLong > 2.8) {
      this.wasBrakingHard = true;
    } else if (throttleCmd > 0.25 && vLong > 4.0) {
      this.wasBrakingHard = false;
    }
    if (
      groundedCount >= 2 &&
      this.wasBrakingHard &&
      ((this.prevSpeedForStop >= 3.2 && speedKmh < 3.2) || (brakeCmd < 0.08 && this.chassisPitch > 0.028))
    ) {
      // Stored front-spring energy snaps nose back UP past level -> unmistakable damped rebound rock!
      const reboundStrength = THREE.MathUtils.clamp(0.48 + this.chassisPitch * 11.5, 0.44, 1.08);
      this.chassisPitchVel -= reboundStrength;
      this.chassisHeaveVel += 0.095;
      this.wasBrakingHard = false;
    }
    this.prevSpeedForStop = speedKmh;

    // E) Longitudinal & lateral acceleration jerk kicks
    const longJerk = THREE.MathUtils.clamp((rawLongA - this.prevLongAccelForJerk) / dt, -140, 140);
    const latJerk = THREE.MathUtils.clamp((rawLatA - this.prevLatAccelForJerk) / dt, -140, 140);
    this.prevLongAccelForJerk = rawLongA;
    this.prevLatAccelForJerk = rawLatA;

    if (groundedCount >= 2) {
      this.chassisPitchVel += THREE.MathUtils.clamp(-longJerk * 0.00024, -0.18, 0.18) * dt * 60;
      this.chassisRollVel += THREE.MathUtils.clamp(latJerk * 0.00022, -0.18, 0.18) * dt * 60;

      const frontBumpVel = (compVelArray[0] + compVelArray[1]) * 0.5;
      const rearBumpVel = (compVelArray[2] + compVelArray[3]) * 0.5;
      const leftBumpVel = (compVelArray[0] + compVelArray[2]) * 0.5;
      const rightBumpVel = (compVelArray[1] + compVelArray[3]) * 0.5;
      const avgBumpVel = (frontBumpVel + rearBumpVel) * 0.5;

      this.chassisHeaveVel += THREE.MathUtils.clamp(avgBumpVel * 0.30, -0.8, 0.8) * dt * 12;
      this.chassisPitchVel += THREE.MathUtils.clamp((rearBumpVel - frontBumpVel) * 0.14, -0.5, 0.5) * dt * 10;
      this.chassisRollVel += THREE.MathUtils.clamp((leftBumpVel - rightBumpVel) * 0.18, -0.6, 0.6) * dt * 10;
    }

    // Target static sprung-mass equilibrium angles (nose-down +, nose-up -; roll-right + on left turn)
    const absChatter = absTriggered ? Math.sin(performance.now() * 0.095) * 0.0036 : 0;
    const brakeStabBias = !this.reverseEngaged && brakeCmd > 0.1 && vLong > 0.8 ? brakeCmd * 0.012 : 0;
    const launchSquatBias = !this.reverseEngaged && throttleCmd > 0.15 && vLong < 45 ? -throttleCmd * (1 - vLong / 52) * 0.016 : 0;
    const n2oSquatBias = nitrousActive ? -0.015 : 0;
    const shiftDipBias = this.shiftTimer > 0.04 ? 0.009 : 0;
    const effectiveLongA = holdingFullStopBrake ? 0 : this.smoothLongAccel;

    const targetPitch =
      groundedCount >= 2
        ? THREE.MathUtils.clamp(
            -effectiveLongA * 0.0040 + brakeStabBias + launchSquatBias + n2oSquatBias + shiftDipBias + absChatter,
            -0.068,
            0.074
          )
        : 0;

    const targetRoll =
      groundedCount >= 2
        ? THREE.MathUtils.clamp(this.smoothLatAccel * 0.0036, -0.066, 0.066)
        : 0;

    const avgCompDelta = (compArray[0] + compArray[1] + compArray[2] + compArray[3]) * 0.25 - STATIC_COMP;
    const aeroSquatM = -0.0000028 * horizSpeed * horizSpeed;
    const targetHeave =
      groundedCount >= 2
        ? THREE.MathUtils.clamp(
            aeroSquatM - Math.abs(effectiveLongA) * 0.0010 - avgCompDelta * 0.25,
            -0.045,
            0.036
          )
        : 0;

    const lowSpeedStopT = 1.0 - THREE.MathUtils.smoothstep(speedKmh, 4, 22);
    const omegaPitch = THREE.MathUtils.lerp(13.8, 11.4, lowSpeedStopT);
    const zetaPitch = THREE.MathUtils.lerp(0.48, 0.30, lowSpeedStopT);
    const pitchAcc = (targetPitch - this.chassisPitch) * (omegaPitch * omegaPitch) - this.chassisPitchVel * (2 * zetaPitch * omegaPitch);
    this.chassisPitchVel += pitchAcc * dt;
    this.chassisPitch = THREE.MathUtils.clamp(this.chassisPitch + this.chassisPitchVel * dt, -0.078, 0.084);

    const omegaRoll = 14.5;
    const zetaRoll = 0.46;
    const rollAcc = (targetRoll - this.chassisRoll) * (omegaRoll * omegaRoll) - this.chassisRollVel * (2 * zetaRoll * omegaRoll);
    this.chassisRollVel += rollAcc * dt;
    this.chassisRoll = THREE.MathUtils.clamp(this.chassisRoll + this.chassisRollVel * dt, -0.076, 0.076);

    const omegaHeave = 15.2;
    const zetaHeave = 0.50;
    const heaveAcc = (targetHeave - this.chassisHeave) * (omegaHeave * omegaHeave) - this.chassisHeaveVel * (2 * zetaHeave * omegaHeave);
    this.chassisHeaveVel += heaveAcc * dt;
    this.chassisHeave = THREE.MathUtils.clamp(this.chassisHeave + this.chassisHeaveVel * dt, -0.055, 0.050);

    // =========================================================================
    // 8) TELEMETRY & LAUNCH TIMER
    // =========================================================================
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
    t.tcsActive = false;
    t.brakingLights = brakingLights;
    t.reversingLights = reversingLights;
    t.tireSlipMax = maxSlipThisStep;
    t.zeroTo100 = this.best0To100;
    t.zeroTo200 = this.best0To200;
    t.lastLaunchActive = this.launchRunning;
    t.chassisPitchRad = this.chassisPitch;
    t.chassisRollRad = this.chassisRoll;
    t.chassisHeaveM = this.chassisHeave;
    t.steerInputRaw = this.smoothSteerInput;
  }

  public getHeadingYaw(): number {
    this.tmpV.set(0, 0, 1).applyQuaternion(this.renderQuat);
    return Math.atan2(this.tmpV.x, this.tmpV.z);
  }
}
