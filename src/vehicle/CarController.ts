import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { RoadNetwork, SurfaceKind } from '../world/RoadNetwork';
import { CarAudio } from '../audio/CarAudio';

export interface DrivingInput {
  steer: number;      // -1 (left) to +1 (right)
  throttle: number;   // 0 to 1
  brake: number;      // 0 to 1
  handbrake: boolean;
}

export interface PaintPreset {
  name: string;
  hex: string;
  color: number;
  metalness: number;
  roughness: number;
  clearcoat: number;
}

export const TESLA_PAINTS: PaintPreset[] = [
  { name: '珍珠白', hex: '#e6e8ea', color: 0xe2e5e8, metalness: 0.22, roughness: 0.18, clearcoat: 1.0 },
  { name: '星光銀', hex: '#9ca4ad', color: 0x9aa2ab, metalness: 0.72, roughness: 0.18, clearcoat: 1.0 },
  { name: '隱形灰', hex: '#43484f', color: 0x3b4047, metalness: 0.64, roughness: 0.20, clearcoat: 1.0 },
  { name: '烈焰紅', hex: '#8e1b22', color: 0x87181f, metalness: 0.52, roughness: 0.17, clearcoat: 1.0 },
  { name: '深海藍', hex: '#1d324c', color: 0x1a2d46, metalness: 0.58, roughness: 0.19, clearcoat: 1.0 },
  { name: '曜石黑', hex: '#16181c', color: 0x15171b, metalness: 0.42, roughness: 0.15, clearcoat: 1.0 },
];

interface SmokePuff {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

// Physical constants of Tesla Model 3 Performance (Highland)
const CAR_MASS = 1850;           // kg
const YAW_INERTIA = 3250;        // kg*m^2
const GRAVITY = 9.81;            // m/s^2
const LF = 1.44;                 // CG to front axle (m)
const LR = 1.435;                // CG to rear axle (m)
const WHEELBASE = LF + LR;       // 2.875 m
const CG_HEIGHT = 0.48;          // low EV battery pack CG (m)
const WHEEL_RADIUS = 0.337;      // m
const AERO_DRAG_COEFF = 0.32;    // 0.5 * rho * Cd * A
const DOWNFORCE_COEFF = 0.14;    // subtle high-speed aero stability

const SURFACE_MU: Record<SurfaceKind, number> = {
  asphalt: 1.04,
  concrete: 0.98,
  cobble: 0.88,
  dirt: 0.56,
};

/**
 * Pacejka-inspired Magic Formula lateral tire curve:
 * Realistic progressive bite up to ~8.5 deg slip angle, smooth saturation & slight drop-off past limit (real understeer/oversteer!)
 */
function pacejkaLateral(slipAngleRad: number, normalLoadN: number, mu: number, stiffnessB: number): number {
  const C = 1.42;
  const D = mu * normalLoadN;
  const E = 0.35;
  const bx = stiffnessB * slipAngleRad;
  const inner = bx - E * (bx - Math.atan(bx));
  return -D * Math.sin(C * Math.atan(inner));
}

export class CarController {
  public root = new THREE.Group();
  public bodyPivot = new THREE.Group();

  // Newtonian Rigid-Body State (world space!)
  public position = new THREE.Vector3(224, 0.8, 210);
  public velocity = new THREE.Vector3();
  public heading = Math.PI; // Facing North (-Z) along the curved Yacht Harbor Promenade!
  public yawRate = 0;       // rad/s (angular velocity around +Y)

  // Live Telemetry
  public speedKmh = 0;
  public forwardSpeed = 0;
  public lateralSpeed = 0;
  public steerAngle = 0;    // actual front wheel steering angle (rad)
  public gear: 'D' | 'R' | 'P' = 'P';
  public powerOutput = 0;
  public tireSlip = 0;
  public lateralG = 0;
  public longG = 0;
  public headlightsOn = false;
  public paintIndex = 0;

  // Suspension & Chassis Pitch / Roll Dynamics
  private chassisPitch = 0;
  private chassisRoll = 0;
  private surfacePitch = 0;
  private surfaceRoll = 0;
  private wheelSpinAngle = 0;
  private smoothedLongAccel = 0;
  private smoothedLatAccel = 0;
  private impactCooldown = 0;

  // Bound GLB Nodes
  private wheelPivots: { fl?: THREE.Group; fr?: THREE.Group } = {};
  private wheelMeshes: { fl?: THREE.Object3D; fr?: THREE.Object3D; rl?: THREE.Object3D; rr?: THREE.Object3D } = {};
  private steeringWheel: THREE.Object3D | null = null;
  private steeringWheelInitQuat = new THREE.Quaternion();
  private paintMaterials: THREE.MeshPhysicalMaterial[] = [];
  private brakeMaterials: THREE.MeshStandardMaterial[] = [];
  private reverseMaterials: THREE.MeshStandardMaterial[] = [];
  private headLedMaterials: THREE.MeshStandardMaterial[] = [];

  // Headlamps
  private headLightL: THREE.SpotLight;
  private headLightR: THREE.SpotLight;

  // Tire Skidmarks & Smoke Pool
  private skidRoot = new THREE.Group();
  private skidMeshes: THREE.Mesh[] = [];
  private skidGeom = new THREE.PlaneGeometry(0.28, 0.95);
  private skidMat = new THREE.MeshBasicMaterial({
    color: 0x111214,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  private skidIndex = 0;
  private skidTimer = 0;

  private smokePuffs: SmokePuff[] = [];
  private smokeGeom = new THREE.IcosahedronGeometry(0.32, 1);
  private smokeMat = new THREE.MeshLambertMaterial({
    color: 0xc9ccd0,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  private smokeTimer = 0;

  private roadNet: RoadNetwork;
  private audio: CarAudio;

  constructor(scene: THREE.Scene, roadNet: RoadNetwork, audio: CarAudio) {
    this.roadNet = roadNet;
    this.audio = audio;

    this.root.add(this.bodyPivot);
    scene.add(this.root);

    this.skidGeom.rotateX(-Math.PI / 2);
    scene.add(this.skidRoot);

    for (let i = 0; i < 280; i++) {
      const m = new THREE.Mesh(this.skidGeom, this.skidMat);
      m.visible = false;
      this.skidRoot.add(m);
      this.skidMeshes.push(m);
    }

    // Authentic Warm-White LED SpotLights
    this.headLightL = new THREE.SpotLight(0xf6f8ff, 0, 105, Math.PI * 0.24, 0.55, 1.35);
    this.headLightL.position.set(0.65, 0.68, 2.25);
    const targetL = new THREE.Object3D();
    targetL.position.set(0.45, 0.15, 26);
    this.bodyPivot.add(this.headLightL, targetL);
    this.headLightL.target = targetL;

    this.headLightR = new THREE.SpotLight(0xf6f8ff, 0, 105, Math.PI * 0.24, 0.55, 1.35);
    this.headLightR.position.set(-0.65, 0.68, 2.25);
    const targetR = new THREE.Object3D();
    targetR.position.set(-0.45, 0.15, 26);
    this.bodyPivot.add(this.headLightR, targetR);
    this.headLightR.target = targetR;

    this.reset();
  }

  public async loadModel(onProgress?: (pct: number) => void): Promise<void> {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    loader.setDRACOLoader(draco);

    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.load(
        './models/tesla_model3.glb',
        (res) => resolve(res),
        (ev) => {
          if (ev.total > 0) onProgress?.(ev.loaded / ev.total);
        },
        reject
      );
    });

    const model = gltf.scene;
    const seenMats = new Set<THREE.Material>();
    const shadowCasterKeys = [
      'pearl_body',
      'door_skin',
      'tire',
      'roof_rail',
      'rear_aero_valance',
      'smooth_front_splitter',
      'mirror_housing',
      'mirror_cap',
      'deck_lip',
    ];

    model.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const nm = mesh.name.toLowerCase();
        mesh.castShadow = shadowCasterKeys.some((k) => nm.includes(k));
        mesh.receiveShadow = true;

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m || seenMats.has(m)) continue;
          seenMats.add(m);
          const sm = m as THREE.MeshPhysicalMaterial;
          const mName = (sm.name || '').toLowerCase();

          if (mName === 'paint') {
            sm.clearcoat = 1.0;
            sm.clearcoatRoughness = 0.04;
            sm.envMapIntensity = 1.55;
            this.paintMaterials.push(sm);
          } else if (mName === 'wind' || mName === 'roof' || mName === 'rearglass' || mName === 'glass' || mName === 'lensglass') {
            sm.envMapIntensity = 1.85;
            sm.clearcoat = 1.0;
            sm.clearcoatRoughness = 0.02;
          } else if (mName === 'chrome' || mName === 'silver' || mName === 'alloy' || mName === 'mirror') {
            sm.envMapIntensity = 1.65;
          } else if (mName === 'red' || mName === 'redcore') {
            this.brakeMaterials.push(sm);
          } else if (mName === 'led') {
            this.headLedMaterials.push(sm);
          }
        }

        if (nm.includes('reverse_light')) {
          const rm = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
          if (rm) {
            const cloned = rm.clone();
            mesh.material = cloned;
            this.reverseMaterials.push(cloned);
          }
        }
      }
    });

    // Grounded soft under-car Contact AO shadow plane
    const aoCanvas = document.createElement('canvas');
    aoCanvas.width = 256;
    aoCanvas.height = 512;
    const actx = aoCanvas.getContext('2d')!;
    const grad = actx.createRadialGradient(128, 256, 38, 128, 256, 124);
    grad.addColorStop(0.0, 'rgba(8, 10, 14, 0.74)');
    grad.addColorStop(0.62, 'rgba(10, 12, 16, 0.44)');
    grad.addColorStop(0.86, 'rgba(10, 12, 16, 0.14)');
    grad.addColorStop(1.0, 'rgba(10, 12, 16, 0.0)');
    actx.save();
    actx.scale(1.0, 2.0);
    actx.fillStyle = grad;
    actx.fillRect(0, 0, 256, 256);
    actx.restore();
    const aoPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.38, 5.25),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(aoCanvas),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    aoPlane.rotation.x = -Math.PI / 2;
    aoPlane.position.set(0, 0.025, 0.02);
    this.root.add(aoPlane);

    const wFL = model.getObjectByName('Wheel_FL');
    const wFR = model.getObjectByName('Wheel_FR');
    const wRL = model.getObjectByName('Wheel_RL');
    const wRR = model.getObjectByName('Wheel_RR');

    const wrapSteeringWheel = (w: THREE.Object3D | undefined): THREE.Group | undefined => {
      if (!w || !w.parent) return undefined;
      const pivot = new THREE.Group();
      pivot.position.copy(w.position);
      pivot.rotation.copy(w.rotation);
      w.parent.add(pivot);
      w.position.set(0, 0, 0);
      w.rotation.set(0, 0, 0);
      pivot.add(w);
      return pivot;
    };

    this.wheelPivots.fl = wrapSteeringWheel(wFL);
    this.wheelPivots.fr = wrapSteeringWheel(wFR);
    this.wheelMeshes.fl = wFL;
    this.wheelMeshes.fr = wFR;
    this.wheelMeshes.rl = wRL;
    this.wheelMeshes.rr = wRR;

    const sw = model.getObjectByName('Steering_Wheel');
    if (sw) {
      this.steeringWheel = sw;
      this.steeringWheelInitQuat.copy(sw.quaternion);
    }

    this.bodyPivot.add(model);
    this.applyPaint(this.paintIndex);
    this.setHeadlights(this.headlightsOn);
    draco.dispose();
  }

  public applyPaint(index: number): PaintPreset {
    this.paintIndex = ((index % TESLA_PAINTS.length) + TESLA_PAINTS.length) % TESLA_PAINTS.length;
    const p = TESLA_PAINTS[this.paintIndex];
    for (const mat of this.paintMaterials) {
      mat.color.setHex(p.color);
      mat.metalness = p.metalness;
      mat.roughness = p.roughness;
      mat.clearcoat = p.clearcoat;
      mat.needsUpdate = true;
    }
    return p;
  }

  public setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    this.headLightL.intensity = on ? 72 : 0;
    this.headLightR.intensity = on ? 72 : 0;
    for (const m of this.headLedMaterials) {
      m.emissiveIntensity = on ? 2.4 : 0.65;
    }
  }

  public reset(): void {
    // Spawn on Marina Yacht Promenade facing North toward the Yacht Club, Grand Hotel, Sail Tower & Cable-Stayed Bridge!
    const p0 = this.roadNet.mainCircuit.points[0];
    this.position.set(p0.pos.x + p0.right.x * 2.5, p0.pos.y + 0.02, p0.pos.z + p0.right.z * 2.5);
    this.heading = Math.atan2(p0.tangent.x, p0.tangent.z);
    this.velocity.set(0, 0, 0);
    this.yawRate = 0;
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.speedKmh = 0;
    this.steerAngle = 0;
    this.chassisPitch = 0;
    this.chassisRoll = 0;
    this.surfacePitch = 0;
    this.surfaceRoll = 0;
    this.smoothedLongAccel = 0;
    this.smoothedLatAccel = 0;
    this.syncTransforms();
  }

  public update(dt: number, input: DrivingInput, scene: THREE.Scene): void {
    const frameDt = Math.min(dt, 0.05);
    if (this.impactCooldown > 0) this.impactCooldown -= frameDt;

    // 4 substeps per frame (~240 Hz) for rock-solid stiff Pacejka tire stability at all speeds!
    const substeps = 4;
    const h = frameDt / substeps;

    let brakingVisual = false;
    let reversingVisual = false;
    let maxSlipThisFrame = 0;
    let lastLongAccel = 0;
    let lastLatAccel = 0;

    for (let step = 0; step < substeps; step++) {
      const fwdX = Math.sin(this.heading);
      const fwdZ = Math.cos(this.heading);
      const leftX = Math.cos(this.heading);
      const leftZ = -Math.sin(this.heading);

      // Current body-frame velocities from true world-space momentum
      const vLong = this.velocity.x * fwdX + this.velocity.z * fwdZ;
      const vLat = this.velocity.x * leftX + this.velocity.z * leftZ;
      const absVLong = Math.abs(vLong);

      // Surface sample (height, hill/bridge slope normal, surface grip mu!)
      const surf = this.roadNet.sampleSurface(this.position.x, this.position.z);
      const baseMu = SURFACE_MU[surf.surface];

      // 1) Realistic Speed-Sensitive Steering Rack (human steering wheel inertia — NEVER instant snap!)
      // Parking speed (< 25 km/h): ~31 deg max lock; Highway (180+ km/h): ~7.5 deg precision authority
      const speedKmhNow = absVLong * 3.6;
      const speedT = Math.min(1, speedKmhNow / 195);
      const maxSteerRad = THREE.MathUtils.lerp(0.54, 0.13, Math.pow(speedT, 0.72));
      // input.steer = -1 (left) -> +delta; +1 (right) -> -delta
      const targetSteer = -input.steer * maxSteerRad;
      // Progressive steering rack rate (feels weighty and deliberate, faster self-centering caster!)
      const isReturning = Math.abs(input.steer) < 0.05;
      const rackRate = isReturning ? 5.2 + speedT * 3.8 : 3.2;
      const maxDeltaStep = rackRate * h;
      const steerErr = targetSteer - this.steerAngle;
      this.steerAngle += THREE.MathUtils.clamp(steerErr, -maxDeltaStep, maxDeltaStep);

      // 2) Longitudinal Drive & Braking Forces (Dual-Motor AWD EV!)
      const maxFwdSpeed = 69.5; // ~250 km/h
      const maxRevSpeed = 16.5; // ~60 km/h
      let fDriveFront = 0;
      let fDriveRear = 0;

      if (input.throttle > 0.02) {
        const sr = Math.max(0, vLong / maxFwdSpeed);
        // Realistic EV torque curve: strong off-the-line launch tapering smoothly with speed
        const peakForce = 15200 * (1 - 0.64 * sr * sr) * input.throttle;
        // AWD Performance 40% front / 60% rear torque bias
        fDriveFront += peakForce * 0.40;
        fDriveRear += peakForce * 0.60;
        this.powerOutput = input.throttle * Math.max(0.22, 1 - 0.55 * sr * sr);
      } else {
        this.powerOutput = 0;
      }

      let fBrakeFront = 0;
      let fBrakeRear = 0;
      if (input.brake > 0.02) {
        if (vLong > 0.6) {
          // 65% front / 35% rear hydraulic + regen braking (shifts weight onto front tires!)
          const totalBrake = 22500 * input.brake;
          fBrakeFront = -totalBrake * 0.65;
          fBrakeRear = -totalBrake * 0.35;
          brakingVisual = true;
          this.powerOutput = -input.brake;
        } else {
          // Smooth reverse drive
          const rr = Math.max(0, -vLong / maxRevSpeed);
          const revForce = -8200 * (1 - rr * 0.8) * input.brake;
          fDriveFront += revForce * 0.4;
          fDriveRear += revForce * 0.6;
          reversingVisual = true;
          this.powerOutput = input.brake * 0.3;
        }
      }

      if (input.handbrake) {
        brakingVisual = true;
        if (absVLong > 0.4) {
          fBrakeRear -= Math.sign(vLong) * 9500;
        }
      }

      // Natural regenerative one-pedal lift-off + rolling resistance + aerodynamic drag
      const aeroDrag = -AERO_DRAG_COEFF * vLong * absVLong;
      const rollRes = absVLong > 0.05 ? -Math.sign(vLong) * (320 + (input.throttle < 0.02 && input.brake < 0.02 ? 1250 : 0)) : 0;
      if (input.throttle < 0.02 && input.brake < 0.02 && vLong > 0.8) {
        this.powerOutput = -Math.min(0.28, vLong / 48);
      }

      // Gravity along road slope (real hill climb & bridge ramp gravity!)
      const slopeFwd = surf.normal.x * fwdX + surf.normal.z * fwdZ;
      const slopeLeft = surf.normal.x * leftX + surf.normal.z * leftZ;
      const fGravLong = CAR_MASS * GRAVITY * slopeFwd;
      const fGravLat = CAR_MASS * GRAVITY * slopeLeft;

      // 3) Dynamic Normal Load Transfer (Front vs Rear Axle Weight!)
      const downforce = DOWNFORCE_COEFF * vLong * vLong;
      const totalWeight = CAR_MASS * GRAVITY + downforce;
      const loadTransfer = (CAR_MASS * this.smoothedLongAccel * CG_HEIGHT) / WHEELBASE;
      const fzFront = THREE.MathUtils.clamp(totalWeight * (LR / WHEELBASE) - loadTransfer, totalWeight * 0.25, totalWeight * 0.78);
      const fzRear = THREE.MathUtils.clamp(totalWeight * (LF / WHEELBASE) + loadTransfer, totalWeight * 0.22, totalWeight * 0.75);

      // 4) Real Slip Angles at Front & Rear Axles!
      // Smooth low-speed denominator prevents numerical explosion near v = 0 while preserving exact physics above 2.5 m/s
      const vLongSafe = Math.max(2.4, absVLong);
      const dirSign = vLong >= -0.05 ? 1 : -1;

      const vLatFront = vLat + this.yawRate * LF;
      const vLatRear = vLat - this.yawRate * LR;

      const alphaFront = Math.atan2(vLatFront, vLongSafe) - this.steerAngle * dirSign;
      const alphaRear = Math.atan2(vLatRear, vLongSafe);

      // Tire friction limits (handbrake breaks rear traction cleanly for real drift!)
      const muFront = baseMu;
      const muRear = input.handbrake ? baseMu * 0.40 : baseMu * 1.03; // slight natural rear stability bias

      // Pacejka Magic Formula raw lateral tire forces
      let fLatFront = pacejkaLateral(alphaFront, fzFront, muFront, 7.6);
      let fLatRear = pacejkaLateral(alphaRear, fzRear, muRear, 8.3);

      // 5) Tire Friction Circle (Combined Longitudinal + Lateral Force Limit!)
      // If you brake hard OR floor throttle while cornering, tires realistically run out of lateral grip!
      const clampFrictionCircle = (fx: number, fy: number, maxF: number): [number, number] => {
        const mag = Math.hypot(fx, fy);
        if (mag > maxF && mag > 1) {
          const s = maxF / mag;
          return [fx * s, fy * s];
        }
        return [fx, fy];
      };

      const [fxFront, fyFront] = clampFrictionCircle(fDriveFront + fBrakeFront, fLatFront, muFront * fzFront);
      const [fxRear, fyRear] = clampFrictionCircle(fDriveRear + fBrakeRear, fLatRear, muRear * fzRear);

      // 6) Sum Forces in Car Body Frame (including front tire angle projection -> real cornering induced drag!)
      const cosD = Math.cos(this.steerAngle);
      const sinD = Math.sin(this.steerAngle);

      const fBodyLong = fxFront * cosD - fyFront * sinD + fxRear + aeroDrag + rollRes + fGravLong;
      const fBodyLat = fxFront * sinD + fyFront * cosD + fyRear + fGravLat;

      // Sum Yaw Torque around CG (with realistic tire self-aligning / scrub yaw damping)
      const yawDamp = -this.yawRate * (absVLong < 2.0 ? 2400 : 480);
      const tauYaw = (fxFront * sinD + fyFront * cosD) * LF - fyRear * LR + yawDamp;

      // Linear & Angular Accelerations
      const aLong = fBodyLong / CAR_MASS;
      const aLat = fBodyLat / CAR_MASS;
      const alphaYaw = tauYaw / YAW_INERTIA;

      // Integrate World Velocity & Yaw Rate (TRUE NEWTONIAN MOMENTUM!)
      const worldAx = fwdX * aLong + leftX * aLat;
      const worldAz = fwdZ * aLong + leftZ * aLat;

      this.velocity.x += worldAx * h;
      this.velocity.z += worldAz * h;
      this.yawRate += alphaYaw * h;

      // Low-speed parking static friction stop (eliminates micro-creep when parked!)
      const newSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      if (newSpeed < 0.14 && input.throttle < 0.02 && input.brake < 0.02) {
        this.velocity.set(0, 0, 0);
        this.yawRate *= 0.6;
      } else if (newSpeed < 1.2) {
        // Gentle low-speed yaw damping so parking turns feel natural
        this.yawRate *= Math.exp(-3.5 * h);
      }

      // Clamp max yaw rate against numerical extremes only
      this.yawRate = THREE.MathUtils.clamp(this.yawRate, -3.2, 3.2);
      this.heading += this.yawRate * h;

      // Integrate World Position
      const nextX = this.position.x + this.velocity.x * h;
      const nextZ = this.position.z + this.velocity.z * h;

      // Smooth barrier / building / cliff guardrail collision resolution
      const col = this.roadNet.resolveCollision(nextX, nextZ, this.position.y, 1.32);
      this.position.x = col.x;
      this.position.z = col.z;

      if (col.hit) {
        const vn = this.velocity.x * col.nx + this.velocity.z * col.nz;
        if (vn < 0) {
          this.velocity.x -= col.nx * vn * 1.15;
          this.velocity.z -= col.nz * vn * 1.15;
          this.velocity.x *= 0.85;
          this.velocity.z *= 0.85;
          this.yawRate *= 0.55;
          if (-vn > 3.2 && this.impactCooldown <= 0) {
            this.audio.playImpact(Math.min(1.0, -vn / 20));
            this.impactCooldown = 0.28;
          }
        }
      }

      // Track tire slip magnitude for audio, skidmarks, and tire smoke
      const slipDeg = Math.max(Math.abs(alphaFront), Math.abs(alphaRear));
      const slipMetric = absVLong > 2.2 ? Math.min(1.2, slipDeg / 0.28) : 0;
      const brakeLockSlip = input.handbrake && absVLong > 4 ? 0.92 : 0;
      maxSlipThisFrame = Math.max(maxSlipThisFrame, slipMetric, brakeLockSlip);

      lastLongAccel = aLong;
      lastLatAccel = aLat;
    }

    // Smooth telemetry accelerations & G-forces
    this.smoothedLongAccel += (lastLongAccel - this.smoothedLongAccel) * Math.min(1, frameDt * 8);
    this.smoothedLatAccel += (lastLatAccel - this.smoothedLatAccel) * Math.min(1, frameDt * 8);
    this.longG = this.smoothedLongAccel / GRAVITY;
    this.lateralG = this.smoothedLatAccel / GRAVITY;

    // Final body-frame velocities & surface height/slope alignment
    const nFwdX = Math.sin(this.heading);
    const nFwdZ = Math.cos(this.heading);
    const nLeftX = Math.cos(this.heading);
    const nLeftZ = -Math.sin(this.heading);

    this.forwardSpeed = this.velocity.x * nFwdX + this.velocity.z * nFwdZ;
    this.lateralSpeed = this.velocity.x * nLeftX + this.velocity.z * nLeftZ;
    this.speedKmh = Math.hypot(this.velocity.x, this.velocity.z) * 3.6;
    this.tireSlip = maxSlipThisFrame;

    const finalSurf = this.roadNet.sampleSurface(this.position.x, this.position.z);
    this.position.y += (finalSurf.height - this.position.y) * Math.min(1, frameDt * 22);

    const nProjFwd = finalSurf.normal.x * nFwdX + finalSurf.normal.z * nFwdZ;
    const nProjLeft = finalSurf.normal.x * nLeftX + finalSurf.normal.z * nLeftZ;
    const targetSurfPitch = Math.asin(THREE.MathUtils.clamp(nProjFwd, -0.45, 0.45));
    const targetSurfRoll = -Math.asin(THREE.MathUtils.clamp(nProjLeft, -0.45, 0.45));
    this.surfacePitch += (targetSurfPitch - this.surfacePitch) * Math.min(1, frameDt * 12);
    this.surfaceRoll += (targetSurfRoll - this.surfaceRoll) * Math.min(1, frameDt * 12);

    // Real spring-damper chassis weight transfer pitch (squat/dive) & cornering body roll driven by actual G-forces!
    const targetChassisPitch = THREE.MathUtils.clamp(-this.smoothedLongAccel * 0.0028, -0.048, 0.042);
    const targetChassisRoll = THREE.MathUtils.clamp(-this.smoothedLatAccel * 0.0046, -0.062, 0.062);
    this.chassisPitch += (targetChassisPitch - this.chassisPitch) * Math.min(1, frameDt * 9);
    this.chassisRoll += (targetChassisRoll - this.chassisRoll) * Math.min(1, frameDt * 8.5);

    // Gear readout
    if (this.speedKmh < 0.7 && input.throttle < 0.02 && input.brake < 0.02) {
      this.gear = 'P';
    } else if (this.forwardSpeed < -0.25 || reversingVisual) {
      this.gear = 'R';
    } else {
      this.gear = 'D';
    }

    // Animate 4 wheels (Ackermann front steer + rolling spin) & cabin steering wheel!
    this.wheelSpinAngle += (this.forwardSpeed / WHEEL_RADIUS) * frameDt;
    if (this.wheelPivots.fl) this.wheelPivots.fl.rotation.y = this.steerAngle * 1.04;
    if (this.wheelPivots.fr) this.wheelPivots.fr.rotation.y = this.steerAngle * 0.96;
    if (this.wheelMeshes.fl) this.wheelMeshes.fl.rotation.x = this.wheelSpinAngle;
    if (this.wheelMeshes.fr) this.wheelMeshes.fr.rotation.x = this.wheelSpinAngle;
    if (this.wheelMeshes.rl) this.wheelMeshes.rl.rotation.x = this.wheelSpinAngle;
    if (this.wheelMeshes.rr) this.wheelMeshes.rr.rotation.x = this.wheelSpinAngle;

    if (this.steeringWheel) {
      const wheelRot = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0.34, 0.94).normalize(),
        -this.steerAngle * 4.8
      );
      this.steeringWheel.quaternion.copy(this.steeringWheelInitQuat).multiply(wheelRot);
    }

    // Reactive brake lights, reverse lights & headlights (auto headlights inside Rock Tunnel!)
    const autoHeadlights = this.headlightsOn || finalSurf.inTunnel;
    this.headLightL.intensity = autoHeadlights ? 72 : 0;
    this.headLightR.intensity = autoHeadlights ? 72 : 0;
    for (const m of this.headLedMaterials) {
      m.emissiveIntensity = autoHeadlights ? 2.4 : 0.65;
    }

    const brakeIntensity = brakingVisual ? 3.2 : autoHeadlights ? 0.95 : 0.25;
    for (const m of this.brakeMaterials) {
      m.emissiveIntensity = brakeIntensity;
    }
    for (const m of this.reverseMaterials) {
      m.emissive.setHex(reversingVisual ? 0xffffff : 0x000000);
      m.emissiveIntensity = reversingVisual ? 2.4 : 0.0;
    }

    // Skidmarks & tire smoke when exceeding real rubber slip threshold!
    this.updateSkidsAndSmoke(frameDt, nFwdX, nFwdZ, nLeftX, nLeftZ, scene);
    this.syncTransforms();
    this.audio.update(this.speedKmh, this.powerOutput, this.tireSlip);
  }

  private updateSkidsAndSmoke(
    dt: number,
    fwdX: number,
    fwdZ: number,
    leftX: number,
    leftZ: number,
    scene: THREE.Scene
  ): void {
    this.skidTimer += dt;
    this.smokeTimer += dt;

    // Velocity heading for skid orientation
    const velYaw = Math.hypot(this.velocity.x, this.velocity.z) > 1
      ? Math.atan2(this.velocity.x, this.velocity.z)
      : this.heading;

    if (this.tireSlip > 0.36 && this.speedKmh > 14 && this.skidTimer > 0.024) {
      this.skidTimer = 0;
      for (const side of [-0.79, 0.79]) {
        const wx = this.position.x - fwdX * 1.38 + leftX * side;
        const wz = this.position.z - fwdZ * 1.38 + leftZ * side;
        const m = this.skidMeshes[this.skidIndex];
        m.visible = true;
        m.position.set(wx, this.position.y + 0.048, wz);
        m.rotation.set(0, velYaw, 0);
        this.skidIndex = (this.skidIndex + 1) % this.skidMeshes.length;
      }
    }

    if (this.tireSlip > 0.48 && this.speedKmh > 18 && this.smokeTimer > 0.05 && this.smokePuffs.length < 36) {
      this.smokeTimer = 0;
      for (const side of [-0.78, 0.78]) {
        const puff = new THREE.Mesh(this.smokeGeom, this.smokeMat.clone());
        puff.position.set(
          this.position.x - fwdX * 1.48 + leftX * side,
          this.position.y + 0.24,
          this.position.z - fwdZ * 1.48 + leftZ * side
        );
        scene.add(puff);
        this.smokePuffs.push({
          mesh: puff,
          vel: new THREE.Vector3((Math.random() - 0.5) * 1.2, 0.7 + Math.random() * 0.6, (Math.random() - 0.5) * 1.2),
          age: 0,
          maxAge: 0.75 + Math.random() * 0.35,
        });
      }
    }

    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const p = this.smokePuffs[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        scene.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.smokePuffs.splice(i, 1);
        continue;
      }
      const t = p.age / p.maxAge;
      p.mesh.position.addScaledVector(p.vel, dt);
      const s = 0.65 + t * 2.4;
      p.mesh.scale.set(s, s * 0.75, s);
      (p.mesh.material as THREE.MeshLambertMaterial).opacity = 0.24 * (1 - t);
    }
  }

  private syncTransforms(): void {
    this.root.position.copy(this.position);
    this.root.rotation.set(0, this.heading, 0);
    this.bodyPivot.rotation.set(this.surfacePitch + this.chassisPitch, 0, this.surfaceRoll + this.chassisRoll);
  }
}
