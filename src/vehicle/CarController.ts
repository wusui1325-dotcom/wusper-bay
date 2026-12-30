import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { WorldMap } from '../world/WorldMap';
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

export class CarController {
  public root = new THREE.Group();
  public bodyPivot = new THREE.Group();

  // Dynamic kinematic state
  public position = new THREE.Vector3(220, 0, 220);
  public velocity = new THREE.Vector3();
  public heading = Math.PI; // Facing North (-Z) along The Embarcadero towards Ferry Building & skyline!
  public speedKmh = 0;
  public forwardSpeed = 0; // m/s
  public lateralSpeed = 0; // m/s
  public steerAngle = 0;
  public gear: 'D' | 'R' | 'P' = 'D';
  public powerOutput = 0; // -1 (regen/brake) to +1 (full EV acceleration)
  public tireSlip = 0;
  public headlightsOn = false;
  public paintIndex = 0;

  // Suspension & chassis visual pitch/roll
  private chassisPitch = 0;
  private chassisRoll = 0;
  private surfacePitch = 0;
  private surfaceRoll = 0;
  private wheelSpinAngle = 0;
  private impactCooldown = 0;

  // Bound GLB parts
  private wheelPivots: { fl?: THREE.Group; fr?: THREE.Group } = {};
  private wheelMeshes: { fl?: THREE.Object3D; fr?: THREE.Object3D; rl?: THREE.Object3D; rr?: THREE.Object3D } = {};
  private steeringWheel: THREE.Object3D | null = null;
  private steeringWheelInitQuat = new THREE.Quaternion();
  private paintMaterials: THREE.MeshPhysicalMaterial[] = [];
  private brakeMaterials: THREE.MeshStandardMaterial[] = [];
  private reverseMaterials: THREE.MeshStandardMaterial[] = [];
  private headLedMaterials: THREE.MeshStandardMaterial[] = [];

  // Real SpotLight Headlamps
  private headLightL: THREE.SpotLight;
  private headLightR: THREE.SpotLight;

  // Tire skidmarks & tire dust particles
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
    color: 0xc8cbd0,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  private smokeTimer = 0;

  private worldMap: WorldMap;
  private audio: CarAudio;

  constructor(scene: THREE.Scene, worldMap: WorldMap, audio: CarAudio) {
    this.worldMap = worldMap;
    this.audio = audio;

    this.root.add(this.bodyPivot);
    scene.add(this.root);

    this.skidGeom.rotateX(-Math.PI / 2);
    scene.add(this.skidRoot);

    // Pre-allocate skidmark pool (260 segments for smooth continuous drift trails!)
    for (let i = 0; i < 260; i++) {
      const m = new THREE.Mesh(this.skidGeom, this.skidMat);
      m.visible = false;
      this.skidRoot.add(m);
      this.skidMeshes.push(m);
    }

    // Real automotive warm-white LED SpotLights for headlights
    this.headLightL = new THREE.SpotLight(0xf6f8ff, 0, 95, Math.PI * 0.24, 0.55, 1.4);
    this.headLightL.position.set(0.65, 0.68, 2.25);
    const targetL = new THREE.Object3D();
    targetL.position.set(0.45, 0.2, 24);
    this.bodyPivot.add(this.headLightL, targetL);
    this.headLightL.target = targetL;

    this.headLightR = new THREE.SpotLight(0xf6f8ff, 0, 95, Math.PI * 0.24, 0.55, 1.4);
    this.headLightR.position.set(-0.65, 0.68, 2.25);
    const targetR = new THREE.Object3D();
    targetR.position.set(-0.45, 0.2, 24);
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

    // Exterior silhouette keywords that actually contribute to the sun shadow silhouette
    // (skipping 550+ interior stitching/speaker/seat/bolt meshes saves ~75% shadow pass cost with zero visual loss!)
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
        const castsExteriorShadow = shadowCasterKeys.some((k) => nm.includes(k));
        mesh.castShadow = castsExteriorShadow;
        mesh.receiveShadow = true;

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m || seenMats.has(m)) continue;
          seenMats.add(m);
          const sm = m as THREE.MeshPhysicalMaterial;
          const mName = (sm.name || '').toLowerCase();

          // Calibrate photorealistic automotive PBR reflections & clearcoat!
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

        // Capture reverse light meshes directly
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

    // Grounded under-car soft Ambient Occlusion shadow plane (anchors vehicle tightly to asphalt!)
    const aoCanvas = document.createElement('canvas');
    aoCanvas.width = 256;
    aoCanvas.height = 512;
    const actx = aoCanvas.getContext('2d')!;
    const grad = actx.createRadialGradient(128, 256, 40, 128, 256, 124);
    grad.addColorStop(0.0, 'rgba(8, 10, 14, 0.72)');
    grad.addColorStop(0.62, 'rgba(10, 12, 16, 0.44)');
    grad.addColorStop(0.86, 'rgba(10, 12, 16, 0.14)');
    grad.addColorStop(1.0, 'rgba(10, 12, 16, 0.0)');
    actx.save();
    actx.scale(1.0, 2.0);
    actx.fillStyle = grad;
    actx.fillRect(0, 0, 256, 256);
    actx.restore();
    const aoTex = new THREE.CanvasTexture(aoCanvas);
    const aoPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.38, 5.25),
      new THREE.MeshBasicMaterial({
        map: aoTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    aoPlane.rotation.x = -Math.PI / 2;
    aoPlane.position.set(0, 0.022, 0.02);
    this.root.add(aoPlane);

    // Bind wheels & wrap front wheels in steering pivot groups so they steer around Y AND roll around X!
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

    // Bind cabin steering wheel for Cockpit view!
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
    this.headLightL.intensity = on ? 65 : 0;
    this.headLightR.intensity = on ? 65 : 0;
    for (const m of this.headLedMaterials) {
      m.emissiveIntensity = on ? 2.4 : 0.65;
    }
  }

  public reset(): void {
    // Spawn on The Embarcadero right-hand northbound lane, facing the Ferry Building, SF Skyline, and Bay!
    this.position.set(224.5, 0.01, 210);
    this.velocity.set(0, 0, 0);
    this.heading = Math.PI; // -Z (North along waterfront!)
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.speedKmh = 0;
    this.steerAngle = 0;
    this.chassisPitch = 0;
    this.chassisRoll = 0;
    this.surfacePitch = 0;
    this.surfaceRoll = 0;
    this.syncTransforms();
  }

  public update(dt: number, input: DrivingInput, scene: THREE.Scene): void {
    const clampedDt = Math.min(dt, 0.05);
    if (this.impactCooldown > 0) this.impactCooldown -= clampedDt;

    // Local forward (+Z in model space) & right (-X in model space, since model +X is driver-left!)
    const fwdX = Math.sin(this.heading);
    const fwdZ = Math.cos(this.heading);
    const leftX = Math.cos(this.heading);
    const leftZ = -Math.sin(this.heading);

    // Project current velocity into car local frame
    let vFwd = this.velocity.x * fwdX + this.velocity.z * fwdZ;
    let vLeft = this.velocity.x * leftX + this.velocity.z * leftZ;

    // Speed-sensitive steering angle (sharper at low speed, rock-stable at 220 km/h)
    const absSpd = Math.abs(vFwd);
    const maxSteer = THREE.MathUtils.lerp(0.56, 0.16, Math.min(1, absSpd / 58));
    // Note: input.steer = -1 (left) -> positive yaw (+left), +1 (right) -> negative yaw (-right)
    const targetSteer = -input.steer * maxSteer;
    const steerRate = input.steer === 0 ? 8.5 : 7.2;
    this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, clampedDt * steerRate);

    // Dual-Motor Tesla Model 3 Performance longitudinal dynamics
    // Max speed ~255 km/h (70.8 m/s), 0-100 km/h in ~3.3s!
    const maxForwardMs = 71.0;
    const maxReverseMs = 19.5;
    let longAccel = 0;
    let brakingVisual = false;
    let reversingVisual = false;

    if (input.throttle > 0.02) {
      // Strong instant EV torque tapering realistically at high speed
      const speedRatio = Math.max(0, vFwd / maxForwardMs);
      const torqueCurve = 1.0 - 0.68 * speedRatio * speedRatio;
      longAccel += input.throttle * 12.6 * Math.max(0.15, torqueCurve);
      this.powerOutput = input.throttle * Math.max(0.25, torqueCurve);
    } else {
      this.powerOutput = 0;
    }

    if (input.brake > 0.02) {
      if (vFwd > 0.8) {
        // Strong regenerative + friction braking
        longAccel -= input.brake * 24.5;
        brakingVisual = true;
        this.powerOutput = -input.brake;
      } else {
        // Reverse gear!
        const revRatio = Math.max(0, -vFwd / maxReverseMs);
        longAccel -= input.brake * 8.2 * (1 - revRatio * 0.75);
        reversingVisual = true;
        this.powerOutput = input.brake * 0.35;
      }
    }

    if (input.handbrake) {
      brakingVisual = true;
      if (absSpd > 0.4) {
        longAccel -= Math.sign(vFwd) * 11.0;
      }
    }

    // Natural EV regenerative coasting + aerodynamic drag + rolling resistance
    const aeroDrag = 0.00052 * vFwd * absSpd;
    const rollingDrag = absSpd > 0.05 ? Math.sign(vFwd) * (0.48 + (input.throttle < 0.02 && input.brake < 0.02 ? 1.45 : 0)) : 0;
    if (input.throttle < 0.02 && input.brake < 0.02 && vFwd > 0.5) {
      this.powerOutput = -Math.min(0.32, vFwd / 50);
    }

    // Surface slope gravity component (e.g., climbing Bay Bridge ramp!)
    const surf = this.worldMap.sampleSurface(this.position.x, this.position.z);
    const slopeFwd = surf.normal.x * fwdX + surf.normal.z * fwdZ;
    const gravitySlope = slopeFwd * 9.81;

    vFwd += (longAccel - aeroDrag - rollingDrag + gravitySlope) * clampedDt;
    if (Math.abs(vFwd) < 0.06 && input.throttle < 0.02 && input.brake < 0.02) {
      vFwd = 0;
    }
    vFwd = THREE.MathUtils.clamp(vFwd, -maxReverseMs, maxForwardMs);

    // Bicycle-model yaw rate + realistic tire cornering grip & controllable drift
    const wheelbase = 2.875;
    const effectiveSpeed = Math.abs(vFwd) > 0.15 ? vFwd : 0;
    const turnFactor = input.handbrake ? 1.48 : 1.0;
    const angularVel = (effectiveSpeed / wheelbase) * Math.tan(this.steerAngle) * turnFactor;
    this.heading += angularVel * clampedDt;

    // Lateral grip (handbrake loosens rear grip smoothly for realistic drifts!)
    const latGrip = input.handbrake ? 2.1 : 9.4;
    // Inject slight centrifugal lateral velocity during hard cornering so drift & slip feel tactile
    vLeft -= angularVel * vFwd * (input.handbrake ? 0.28 : 0.085) * clampedDt;
    vLeft *= Math.exp(-latGrip * clampedDt);

    // Recompute world velocity from updated heading & local velocities
    const nFwdX = Math.sin(this.heading);
    const nFwdZ = Math.cos(this.heading);
    const nLeftX = Math.cos(this.heading);
    const nLeftZ = -Math.sin(this.heading);

    this.velocity.x = nFwdX * vFwd + nLeftX * vLeft;
    this.velocity.z = nFwdZ * vFwd + nLeftZ * vLeft;

    // Integrate position
    const nextX = this.position.x + this.velocity.x * clampedDt;
    const nextZ = this.position.z + this.velocity.z * clampedDt;

    // Collision resolution against city buildings, seawall, and Bay Bridge concrete Jersey barriers
    const col = this.worldMap.resolveCollision(nextX, nextZ, this.position.y, 1.35);
    this.position.x = col.x;
    this.position.z = col.z;

    if (col.hit) {
      const vn = this.velocity.x * col.nx + this.velocity.z * col.nz;
      if (vn < 0) {
        // Slide smoothly along wall/barrier while absorbing normal impact energy
        this.velocity.x -= col.nx * vn * 1.18;
        this.velocity.z -= col.nz * vn * 1.18;
        this.velocity.x *= 0.84;
        this.velocity.z *= 0.84;
        if (-vn > 3.5 && this.impactCooldown <= 0) {
          this.audio.playImpact(Math.min(1.0, -vn / 22));
          this.impactCooldown = 0.28;
        }
      }
    }

    // Smooth surface height & road pitch/roll alignment (Bay Bridge ramps & curbs!)
    const newSurf = this.worldMap.sampleSurface(this.position.x, this.position.z);
    this.position.y += (newSurf.height - this.position.y) * Math.min(1, clampedDt * 18);

    const nProjFwd = newSurf.normal.x * nFwdX + newSurf.normal.z * nFwdZ;
    const nProjLeft = newSurf.normal.x * nLeftX + newSurf.normal.z * nLeftZ;
    const targetSurfPitch = Math.asin(THREE.MathUtils.clamp(nProjFwd, -0.4, 0.4));
    const targetSurfRoll = -Math.asin(THREE.MathUtils.clamp(nProjLeft, -0.4, 0.4));
    this.surfacePitch += (targetSurfPitch - this.surfacePitch) * Math.min(1, clampedDt * 12);
    this.surfaceRoll += (targetSurfRoll - this.surfaceRoll) * Math.min(1, clampedDt * 12);

    // Weight-transfer chassis pitch (squat/dive) & cornering body roll
    const targetChassisPitch = THREE.MathUtils.clamp(-longAccel * 0.0022, -0.042, 0.038);
    const latAccel = angularVel * vFwd;
    const targetChassisRoll = THREE.MathUtils.clamp(latAccel * 0.0038, -0.055, 0.055);
    this.chassisPitch += (targetChassisPitch - this.chassisPitch) * Math.min(1, clampedDt * 9);
    this.chassisRoll += (targetChassisRoll - this.chassisRoll) * Math.min(1, clampedDt * 8.5);

    // Update telemetry properties
    this.forwardSpeed = vFwd;
    this.lateralSpeed = vLeft;
    this.speedKmh = Math.abs(vFwd) * 3.6;
    if (absSpd < 0.2 && input.throttle < 0.02 && input.brake < 0.02) {
      this.gear = 'P';
    } else if (vFwd < -0.25 || reversingVisual) {
      this.gear = 'R';
    } else {
      this.gear = 'D';
    }

    // Tire slip metric for audio, skidmarks, and tire smoke
    const latSlip = Math.abs(vLeft) / Math.max(4.5, absSpd);
    const brakeSlip = input.handbrake && absSpd > 5 ? 0.85 : brakingVisual && absSpd > 16 && input.brake > 0.8 ? 0.42 : 0;
    this.tireSlip = Math.max(latSlip * 1.45, brakeSlip);

    // Animate wheels & cabin steering wheel!
    this.wheelSpinAngle += (vFwd / 0.337) * clampedDt;
    if (this.wheelPivots.fl) this.wheelPivots.fl.rotation.y = this.steerAngle * 1.05;
    if (this.wheelPivots.fr) this.wheelPivots.fr.rotation.y = this.steerAngle * 0.95;
    if (this.wheelMeshes.fl) this.wheelMeshes.fl.rotation.x = this.wheelSpinAngle;
    if (this.wheelMeshes.fr) this.wheelMeshes.fr.rotation.x = this.wheelSpinAngle;
    if (this.wheelMeshes.rl) this.wheelMeshes.rl.rotation.x = this.wheelSpinAngle;
    if (this.wheelMeshes.rr) this.wheelMeshes.rr.rotation.x = this.wheelSpinAngle;

    if (this.steeringWheel) {
      // Rotate Tesla steering wheel realistically around its local steering column axis
      const wheelRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0.34, 0.94).normalize(), -this.steerAngle * 4.5);
      this.steeringWheel.quaternion.copy(this.steeringWheelInitQuat).multiply(wheelRot);
    }

    // Reactive brake lights & reverse lights
    const brakeIntensity = brakingVisual ? 3.2 : this.headlightsOn ? 0.95 : 0.25;
    for (const m of this.brakeMaterials) {
      m.emissiveIntensity = brakeIntensity;
    }
    for (const m of this.reverseMaterials) {
      m.emissive.setHex(reversingVisual ? 0xffffff : 0x000000);
      m.emissiveIntensity = reversingVisual ? 2.4 : 0.0;
    }

    // Lay dynamic tire skidmarks & tire dust when drifting or hard braking!
    this.updateSkidsAndSmoke(clampedDt, nFwdX, nFwdZ, nLeftX, nLeftZ, scene);

    // Sync Three.js transforms & audio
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

    if (this.tireSlip > 0.28 && this.speedKmh > 14 && this.skidTimer > 0.025) {
      this.skidTimer = 0;
      // Rear left and rear right tire ground contact spots
      for (const side of [-0.79, 0.79]) {
        const wx = this.position.x - fwdX * 1.38 + leftX * side;
        const wz = this.position.z - fwdZ * 1.38 + leftZ * side;
        const m = this.skidMeshes[this.skidIndex];
        m.visible = true;
        m.position.set(wx, this.position.y + 0.038, wz);
        m.rotation.set(0, this.heading, 0);
        this.skidIndex = (this.skidIndex + 1) % this.skidMeshes.length;
      }
    }

    if (this.tireSlip > 0.36 && this.speedKmh > 18 && this.smokeTimer > 0.055 && this.smokePuffs.length < 36) {
      this.smokeTimer = 0;
      for (const side of [-0.78, 0.78]) {
        const puff = new THREE.Mesh(this.smokeGeom, this.smokeMat.clone());
        puff.position.set(
          this.position.x - fwdX * 1.48 + leftX * side,
          this.position.y + 0.22,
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
    // Apply combined road slope + suspension weight transfer on chassis pivot
    this.bodyPivot.rotation.set(this.surfacePitch + this.chassisPitch, 0, this.surfaceRoll + this.chassisRoll);
  }
}
