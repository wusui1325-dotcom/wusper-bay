import * as THREE from 'three';
import { RoadNetwork, RoadRoute } from './RoadNetwork';

interface SplineTrafficCar {
  mesh: THREE.Group;
  route: RoadRoute;
  idxFloat: number;
  dir: 1 | -1;
  laneOffset: number;
  speed: number;
  baseSpeed: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

// Realistic desaturated California commuter car colors
const TRAFFIC_COLORS = [
  0xd5d8dc,
  0x2b2f35,
  0xe4e5e2,
  0x364352,
  0x5a6066,
  0x1d2024,
  0x6b322e,
  0x485449,
];

export class TrafficSystem {
  public root = new THREE.Group();
  public cars: SplineTrafficCar[] = [];

  private buildCarMesh(colorHex: number, isSUV: boolean): THREE.Group {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.24, metalness: 0.45, envMapIntensity: 1.35 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x161e26, roughness: 0.08, metalness: 0.65, envMapIntensity: 1.6 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1a1c1f, roughness: 0.85, metalness: 0.1 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xf4f7ff, emissive: 0xfff4dd, emissiveIntensity: 1.0, roughness: 0.15 });
    const tailMat = new THREE.MeshStandardMaterial({ color: 0x8a1414, emissive: 0xc21e1e, emissiveIntensity: 0.85, roughness: 0.2 });

    const bodyH = isSUV ? 0.72 : 0.56;
    const cabinH = isSUV ? 0.62 : 0.52;
    const cabinL = isSUV ? 2.65 : 2.15;

    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.86, bodyH, 4.55), bodyMat);
    lower.position.y = 0.34 + bodyH * 0.5;
    lower.castShadow = true;
    lower.receiveShadow = true;
    g.add(lower);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.56, cabinH, cabinL), glassMat);
    cabin.position.set(0, 0.34 + bodyH + cabinH * 0.48, isSUV ? -0.18 : -0.1);
    cabin.castShadow = true;
    g.add(cabin);

    const roofCap = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, cabinL - 0.18), bodyMat);
    roofCap.position.set(0, 0.34 + bodyH + cabinH * 0.96, isSUV ? -0.18 : -0.1);
    g.add(roofCap);

    const wheelGeom = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 14);
    wheelGeom.rotateZ(Math.PI / 2);
    for (const [wx, wz] of [[0.88, 1.38], [-0.88, 1.38], [0.88, -1.35], [-0.88, -1.35]] as [number, number][]) {
      const w = new THREE.Mesh(wheelGeom, darkMat);
      w.position.set(wx, 0.34, wz);
      g.add(w);
    }

    const hlGeom = new THREE.BoxGeometry(0.42, 0.12, 0.06);
    for (const sx of [-0.62, 0.62]) {
      const hl = new THREE.Mesh(hlGeom, headMat);
      hl.position.set(sx, 0.34 + bodyH * 0.62, 2.27);
      g.add(hl);
      const tl = new THREE.Mesh(hlGeom, tailMat);
      tl.position.set(sx, 0.34 + bodyH * 0.64, -2.27);
      g.add(tl);
    }
    return g;
  }

  constructor(roadNet: RoadNetwork) {
    // 22 realistic commuter vehicles cruising both lanes of the full 3.0 km Coastal Circuit
    // (Harbor Promenade -> Cable-Stayed Bridge -> Headland Rock Tunnel -> Cliffside Overlook -> Hairpin -> Hills -> Boatyard!)
    const main = roadNet.mainCircuit;
    const count = 22;
    for (let i = 0; i < count; i++) {
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const laneOffset = dir === 1 ? 3.8 : -3.8; // Right-hand driving
      const idxFloat = ((i + 0.5) / count) * main.points.length;
      const baseSpeed = 14 + (i % 5) * 2.2;
      const mesh = this.buildCarMesh(TRAFFIC_COLORS[i % TRAFFIC_COLORS.length], i % 3 === 0);
      this.root.add(mesh);

      this.cars.push({
        mesh,
        route: main,
        idxFloat,
        dir,
        laneOffset,
        speed: baseSpeed,
        baseSpeed,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
      });
    }
  }

  public update(dt: number, playerPos: THREE.Vector3): void {
    const cdt = Math.min(dt, 0.05);
    const up = new THREE.Vector3(0, 1, 0);
    const mat4 = new THREE.Matrix4();

    for (const c of this.cars) {
      const pts = c.route.points;
      const n = pts.length;

      // Yield cleanly if player car is directly ahead
      const dx = playerPos.x - c.x;
      const dz = playerPos.z - c.z;
      const dy = Math.abs(playerPos.y - c.y);
      const fx = Math.sin(c.yaw);
      const fz = Math.cos(c.yaw);
      const ahead = dx * fx + dz * fz;
      const lat = Math.abs(dx * fz - dz * fx);
      const shouldStop = dy < 4.5 && dx * dx + dz * dz < 25 * 25 && ahead > 0 && lat < 3.5;

      const targetSpd = shouldStop ? 0 : c.baseSpeed;
      c.speed += (targetSpd - c.speed) * Math.min(1, cdt * 4.5);

      const spacing = c.route.totalLength / n;
      c.idxFloat = ((c.idxFloat + (c.dir * c.speed * cdt) / spacing) % n + n) % n;

      const i0 = Math.floor(c.idxFloat) % n;
      const i1 = (i0 + 1) % n;
      const f = c.idxFloat - Math.floor(c.idxFloat);

      const p0 = pts[i0];
      const p1 = pts[i1];

      const pos = new THREE.Vector3().lerpVectors(p0.pos, p1.pos, f);
      const right = new THREE.Vector3().lerpVectors(p0.right, p1.right, f).normalize();
      const tangent = new THREE.Vector3().lerpVectors(p0.tangent, p1.tangent, f).normalize().multiplyScalar(c.dir);
      const normal = new THREE.Vector3().lerpVectors(p0.normal, p1.normal, f).normalize();

      pos.addScaledVector(right, c.laneOffset);
      c.x = pos.x;
      c.y = pos.y;
      c.z = pos.z;
      c.yaw = Math.atan2(tangent.x, tangent.z);

      // Align car cleanly with road hill slope & curve heading!
      const sideX = new THREE.Vector3().crossVectors(normal, tangent).normalize();
      const orthoUp = new THREE.Vector3().crossVectors(tangent, sideX).normalize();
      mat4.makeBasis(sideX, orthoUp, tangent);
      c.mesh.position.copy(pos);
      c.mesh.quaternion.setFromRotationMatrix(mat4);
      void up;
    }
  }
}
