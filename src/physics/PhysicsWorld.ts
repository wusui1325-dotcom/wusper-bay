import * as THREE from 'three';
import * as CANNON from 'cannon-es';

export const COLLISION_GROUP = {
  GROUND: 1,
  WALL: 2,
  VEHICLE: 4,
  PROP: 8,
} as const;

export type SurfaceType = 'asphalt' | 'concrete' | 'metal' | 'grass' | 'gravel';

export interface SurfaceSample {
  type: SurfaceType;
  mu: number;
}

export interface DynamicProp {
  body: CANNON.Body;
  mesh: THREE.Object3D;
  initialPos: CANNON.Vec3;
  initialQuat: CANNON.Quaternion;
  prevPos: THREE.Vector3;
  prevQuat: THREE.Quaternion;
  currPos: THREE.Vector3;
  currQuat: THREE.Quaternion;
  kind: 'cone' | 'block' | 'tire' | 'barrier';
}

export interface ImpactEvent {
  speed: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  isHeavy: boolean;
}

export interface SurfaceZone {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  type: SurfaceType;
  mu: number;
}

export class PhysicsWorld {
  public readonly world: CANNON.World;
  public readonly groundMat: CANNON.Material;
  public readonly wallMat: CANNON.Material;
  public readonly chassisMat: CANNON.Material;
  public readonly propMat: CANNON.Material;

  public readonly dynamicProps: DynamicProp[] = [];
  private readonly surfaceZones: SurfaceZone[] = [];
  private surfaceResolver: ((x: number, z: number) => SurfaceSample) | null = null;

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor() {
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.81, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;
    (this.world.solver as CANNON.GSSolver).iterations = 8;

    this.groundMat = new CANNON.Material('ground');
    this.wallMat = new CANNON.Material('wall');
    this.chassisMat = new CANNON.Material('chassis');
    this.propMat = new CANNON.Material('prop');

    // Ultra-smooth low-friction glancing guardrail contacts (NEVER sticky or snagging!)
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.chassisMat, this.wallMat, {
        friction: 0.045,
        restitution: 0.22,
        contactEquationStiffness: 1e7,
        contactEquationRelaxation: 3,
      })
    );

    // Low underbody friction on ground/ramps so bottoming out glides cleanly
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.chassisMat, this.groundMat, {
        friction: 0.16,
        restitution: 0.08,
        contactEquationStiffness: 1e7,
        contactEquationRelaxation: 3,
      })
    );

    // Satisfying knockable prop physics
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.chassisMat, this.propMat, {
        friction: 0.25,
        restitution: 0.42,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.propMat, this.groundMat, {
        friction: 0.58,
        restitution: 0.32,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.propMat, this.propMat, {
        friction: 0.48,
        restitution: 0.30,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.propMat, this.wallMat, {
        friction: 0.45,
        restitution: 0.35,
      })
    );

    // Infinite flat proving-ground base plane at y = 0
    const groundBody = new CANNON.Body({
      mass: 0,
      material: this.groundMat,
      collisionFilterGroup: COLLISION_GROUP.GROUND,
      collisionFilterMask: COLLISION_GROUP.VEHICLE | COLLISION_GROUP.PROP,
    });
    groundBody.addShape(new CANNON.Plane());
    groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(groundBody);
  }

  public addSurfaceZone(zone: SurfaceZone): void {
    this.surfaceZones.push(zone);
  }

  public setSurfaceResolver(resolver: (x: number, z: number) => SurfaceSample): void {
    this.surfaceResolver = resolver;
  }

  public sampleSurface(x: number, z: number): SurfaceSample {
    for (let i = 0; i < this.surfaceZones.length; i++) {
      const zne = this.surfaceZones[i];
      if (x >= zne.minX && x <= zne.maxX && z >= zne.minZ && z <= zne.maxZ) {
        return { type: zne.type, mu: zne.mu };
      }
    }
    if (this.surfaceResolver) {
      return this.surfaceResolver(x, z);
    }
    return { type: 'asphalt', mu: 1.14 };
  }

  public addStaticBox(
    hx: number,
    hy: number,
    hz: number,
    px: number,
    py: number,
    pz: number,
    quat?: THREE.Quaternion,
    isDrivableGround = false
  ): CANNON.Body {
    const body = new CANNON.Body({
      mass: 0,
      material: isDrivableGround ? this.groundMat : this.wallMat,
      collisionFilterGroup: isDrivableGround ? COLLISION_GROUP.GROUND : COLLISION_GROUP.WALL,
      collisionFilterMask: COLLISION_GROUP.VEHICLE | COLLISION_GROUP.PROP,
    });
    body.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
    body.position.set(px, py, pz);
    if (quat) {
      body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    }
    this.world.addBody(body);
    return body;
  }

  public addDynamicProp(
    shape: CANNON.Shape,
    mass: number,
    mesh: THREE.Object3D,
    px: number,
    py: number,
    pz: number,
    kind: DynamicProp['kind'],
    yaw = 0
  ): DynamicProp {
    const body = new CANNON.Body({
      mass,
      material: this.propMat,
      linearDamping: 0.16,
      angularDamping: 0.24,
      sleepSpeedLimit: 0.22,
      sleepTimeLimit: 0.65,
      collisionFilterGroup: COLLISION_GROUP.PROP,
      collisionFilterMask:
        COLLISION_GROUP.GROUND | COLLISION_GROUP.WALL | COLLISION_GROUP.VEHICLE | COLLISION_GROUP.PROP,
    });
    body.addShape(shape);
    body.position.set(px, py, pz);
    body.quaternion.setFromEuler(0, yaw, 0);
    body.sleep();
    this.world.addBody(body);

    const p = new THREE.Vector3(px, py, pz);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    mesh.position.copy(p);
    mesh.quaternion.copy(q);

    const prop: DynamicProp = {
      body,
      mesh,
      initialPos: new CANNON.Vec3(px, py, pz),
      initialQuat: body.quaternion.clone(),
      prevPos: p.clone(),
      prevQuat: q.clone(),
      currPos: p.clone(),
      currQuat: q.clone(),
      kind,
    };
    this.dynamicProps.push(prop);
    return prop;
  }

  public snapshotPropsBeforeStep(): void {
    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      if (p.body.sleepState === CANNON.Body.SLEEPING) continue;
      p.prevPos.copy(p.currPos);
      p.prevQuat.copy(p.currQuat);
    }
  }

  public step(fixedDt: number): void {
    this.world.step(fixedDt);
    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      if (p.body.sleepState === CANNON.Body.SLEEPING) continue;
      p.currPos.set(p.body.position.x, p.body.position.y, p.body.position.z);
      p.currQuat.set(p.body.quaternion.x, p.body.quaternion.y, p.body.quaternion.z, p.body.quaternion.w);
    }
  }

  public interpolateProps(alpha: number): void {
    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      if (p.body.sleepState === CANNON.Body.SLEEPING) continue;
      this.tmpVec.lerpVectors(p.prevPos, p.currPos, alpha);
      this.tmpQuat.slerpQuaternions(p.prevQuat, p.currQuat, alpha);
      p.mesh.position.copy(this.tmpVec);
      p.mesh.quaternion.copy(this.tmpQuat);
    }
  }

  public resetDynamicProps(): void {
    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      p.body.wakeUp();
      p.body.position.copy(p.initialPos);
      p.body.quaternion.copy(p.initialQuat);
      p.body.velocity.setZero();
      p.body.angularVelocity.setZero();
      p.body.force.setZero();
      p.body.torque.setZero();
      p.body.sleep();
      p.prevPos.set(p.initialPos.x, p.initialPos.y, p.initialPos.z);
      p.currPos.copy(p.prevPos);
      p.prevQuat.set(p.initialQuat.x, p.initialQuat.y, p.initialQuat.z, p.initialQuat.w);
      p.currQuat.copy(p.prevQuat);
      p.mesh.position.copy(p.currPos);
      p.mesh.quaternion.copy(p.currQuat);
    }
  }
}
