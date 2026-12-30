import * as THREE from 'three';
import { BRIDGE, EW_ROADS, NS_ROADS, bridgeRampHeight } from './WorldMap';

interface TrafficCar {
  mesh: THREE.Group;
  mode: 'ns' | 'ew' | 'bridge';
  coord: number; // road center coord (x for ns, z for ew)
  laneOffset: number;
  dir: 1 | -1;
  pos: number; // distance along road or bridge loop progress
  speed: number;
  baseSpeed: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

// Realistic desaturated California commuter car paints (zero toy colors!)
const TRAFFIC_COLORS = [
  0xd5d8dc, // Silver
  0x2b2f35, // Charcoal
  0xe4e5e2, // Off-white
  0x364352, // Deep Slate Blue
  0x5a6066, // Pewter Grey
  0x1d2024, // Obsidian Black
  0x6b322e, // Burgundy
  0x485449, // Forest Sage
];

export class TrafficSystem {
  public root = new THREE.Group();
  public cars: TrafficCar[] = [];

  private buildCarMesh(colorHex: number, isSUV: boolean): THREE.Group {
    const g = new THREE.Group();

    const bodyMat = new THREE.MeshStandardMaterial({
      color: colorHex,
      roughness: 0.24,
      metalness: 0.45,
      envMapIntensity: 1.35,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x161e26,
      roughness: 0.08,
      metalness: 0.65,
      envMapIntensity: 1.6,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1a1c1f, roughness: 0.85, metalness: 0.1 });
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xf4f7ff,
      emissive: 0xfff4dd,
      emissiveIntensity: 1.1,
      roughness: 0.15,
    });
    const tailMat = new THREE.MeshStandardMaterial({
      color: 0x8a1414,
      emissive: 0xc21e1e,
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });

    const bodyH = isSUV ? 0.72 : 0.56;
    const cabinH = isSUV ? 0.62 : 0.52;
    const cabinL = isSUV ? 2.65 : 2.15;

    // Lower sculpted chassis
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.86, bodyH, 4.55), bodyMat);
    lower.position.y = 0.34 + bodyH * 0.5;
    lower.castShadow = true;
    lower.receiveShadow = true;
    g.add(lower);

    // Upper cabin greenhouse
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.56, cabinH, cabinL), glassMat);
    cabin.position.set(0, 0.34 + bodyH + cabinH * 0.48, isSUV ? -0.18 : -0.1);
    cabin.castShadow = true;
    g.add(cabin);

    // Roof cap painted
    const roofCap = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, cabinL - 0.18), bodyMat);
    roofCap.position.set(0, 0.34 + bodyH + cabinH * 0.96, isSUV ? -0.18 : -0.1);
    g.add(roofCap);

    // 4 wheels
    const wheelGeom = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 14);
    wheelGeom.rotateZ(Math.PI / 2);
    const wCoords: [number, number][] = [
      [0.88, 1.38],
      [-0.88, 1.38],
      [0.88, -1.35],
      [-0.88, -1.35],
    ];
    for (const [wx, wz] of wCoords) {
      const w = new THREE.Mesh(wheelGeom, darkMat);
      w.position.set(wx, 0.34, wz);
      g.add(w);
    }

    // Headlights (+Z front) & Taillights (-Z rear)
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

  constructor() {
    let colorIdx = 0;

    // 1) City N-S Avenue Traffic (18 vehicles)
    for (const road of NS_ROADS) {
      for (let i = 0; i < 3; i++) {
        const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
        // Right-hand driving: moving +Z keeps on -X side; moving -Z keeps on +X side
        const laneOffset = dir === 1 ? -(road.width * 0.22) : road.width * 0.22;
        const pos = -360 + i * 260 + (colorIdx % 3) * 35;
        const mesh = this.buildCarMesh(TRAFFIC_COLORS[colorIdx % TRAFFIC_COLORS.length], colorIdx % 3 === 0);
        this.root.add(mesh);
        this.cars.push({
          mesh,
          mode: 'ns',
          coord: road.coord,
          laneOffset,
          dir,
          pos,
          speed: 11 + (colorIdx % 5) * 1.8,
          baseSpeed: 11 + (colorIdx % 5) * 1.8,
          x: road.coord + laneOffset,
          y: 0,
          z: pos,
          yaw: dir === 1 ? 0 : Math.PI,
        });
        colorIdx++;
      }
    }

    // 2) City E-W Street Traffic (14 vehicles)
    for (const road of EW_ROADS) {
      for (let i = 0; i < 2; i++) {
        const dir: 1 | -1 = i === 0 ? 1 : -1;
        // Moving +X keeps on +Z side; moving -X keeps on -Z side
        const laneOffset = dir === 1 ? road.width * 0.22 : -(road.width * 0.22);
        const pos = -320 + i * 320 + (colorIdx % 4) * 28;
        const mesh = this.buildCarMesh(TRAFFIC_COLORS[colorIdx % TRAFFIC_COLORS.length], colorIdx % 2 === 0);
        this.root.add(mesh);
        this.cars.push({
          mesh,
          mode: 'ew',
          coord: road.coord,
          laneOffset,
          dir,
          pos,
          speed: 10.5 + (colorIdx % 4) * 1.9,
          baseSpeed: 10.5 + (colorIdx % 4) * 1.9,
          x: pos,
          y: 0,
          z: road.coord + laneOffset,
          yaw: dir === 1 ? Math.PI / 2 : -Math.PI / 2,
        });
        colorIdx++;
      }
    }

    // 3) Bay Bridge Scenic Loop Traffic (10 vehicles cruising at highway speeds!)
    const loopLen = this.getBridgeLoopLength();
    for (let i = 0; i < 10; i++) {
      const mesh = this.buildCarMesh(TRAFFIC_COLORS[colorIdx % TRAFFIC_COLORS.length], i % 3 === 0);
      this.root.add(mesh);
      this.cars.push({
        mesh,
        mode: 'bridge',
        coord: 0,
        laneOffset: i % 2 === 0 ? 3.8 : -3.8,
        dir: 1,
        pos: (i / 10) * loopLen,
        speed: 22 + (i % 4) * 2.5,
        baseSpeed: 22 + (i % 4) * 2.5,
        x: 500,
        y: BRIDGE.deckHeight,
        z: BRIDGE.southZ,
        yaw: Math.PI / 2,
      });
      colorIdx++;
    }
  }

  private getBridgeLoopLength(): number {
    const s1 = BRIDGE.straightEndX - BRIDGE.rampStartX; // South straight
    const c1 = (Math.PI / 2) * BRIDGE.curveRadius;      // SE curve
    const s2 = BRIDGE.curveCenterZSouth - BRIDGE.curveCenterZNorth; // East causeway
    const c2 = (Math.PI / 2) * BRIDGE.curveRadius;      // NE curve
    const s3 = BRIDGE.straightEndX - BRIDGE.rampStartX; // North straight
    const s4 = BRIDGE.southZ - BRIDGE.northZ;           // Embarcadero return
    return s1 + c1 + s2 + c2 + s3 + s4;
  }

  private evalBridgeLoop(s: number, laneOffset: number): { x: number; y: number; z: number; yaw: number } {
    const s1 = BRIDGE.straightEndX - BRIDGE.rampStartX;
    const c1 = (Math.PI / 2) * BRIDGE.curveRadius;
    const s2 = BRIDGE.curveCenterZSouth - BRIDGE.curveCenterZNorth;
    const c2 = (Math.PI / 2) * BRIDGE.curveRadius;
    const s3 = BRIDGE.straightEndX - BRIDGE.rampStartX;
    const s4 = BRIDGE.southZ - BRIDGE.northZ;
    const total = s1 + c1 + s2 + c2 + s3 + s4;
    let d = ((s % total) + total) % total;

    if (d < s1) {
      // South span heading +X
      const x = BRIDGE.rampStartX + d;
      return { x, y: bridgeRampHeight(x), z: BRIDGE.southZ + laneOffset, yaw: Math.PI / 2 };
    }
    d -= s1;
    if (d < c1) {
      // SE curve: angle PI/2 -> 0
      const ang = Math.PI / 2 - d / BRIDGE.curveRadius;
      const r = BRIDGE.curveRadius + laneOffset;
      return {
        x: BRIDGE.straightEndX + Math.cos(ang) * r,
        y: BRIDGE.deckHeight,
        z: BRIDGE.curveCenterZSouth + Math.sin(ang) * r,
        yaw: Math.PI - ang,
      };
    }
    d -= c1;
    if (d < s2) {
      // East causeway heading -Z
      return {
        x: BRIDGE.eastX + laneOffset,
        y: BRIDGE.deckHeight,
        z: BRIDGE.curveCenterZSouth - d,
        yaw: Math.PI,
      };
    }
    d -= s2;
    if (d < c2) {
      // NE curve: angle 0 -> -PI/2
      const ang = -(d / BRIDGE.curveRadius);
      const r = BRIDGE.curveRadius + laneOffset;
      return {
        x: BRIDGE.straightEndX + Math.cos(ang) * r,
        y: BRIDGE.deckHeight,
        z: BRIDGE.curveCenterZNorth + Math.sin(ang) * r,
        yaw: Math.PI - ang,
      };
    }
    d -= c2;
    if (d < s3) {
      // North span heading -X
      const x = BRIDGE.straightEndX - d;
      return { x, y: bridgeRampHeight(x), z: BRIDGE.northZ - laneOffset, yaw: -Math.PI / 2 };
    }
    d -= s3;
    // Return along Embarcadero heading +Z
    return {
      x: 220 - laneOffset * 1.15,
      y: 0,
      z: BRIDGE.northZ + d,
      yaw: 0,
    };
  }

  public update(dt: number, playerPos: THREE.Vector3): void {
    for (const c of this.cars) {
      // Yield smoothly if player is right ahead
      const dx = playerPos.x - c.x;
      const dz = playerPos.z - c.z;
      const dy = Math.abs(playerPos.y - c.y);
      const distSq = dx * dx + dz * dz;
      const fx = Math.sin(c.yaw);
      const fz = Math.cos(c.yaw);
      const ahead = dx * fx + dz * fz;
      const lateral = Math.abs(dx * fz - dz * fx);

      const shouldSlow = dy < 4 && distSq < 26 * 26 && ahead > 0 && lateral < 3.4;
      const targetSpd = shouldSlow ? 0 : c.baseSpeed;
      c.speed += (targetSpd - c.speed) * Math.min(1, dt * 4.5);

      if (c.mode === 'ns') {
        c.pos += c.dir * c.speed * dt;
        if (c.pos > 425) c.pos = -425;
        if (c.pos < -425) c.pos = 425;
        c.x = c.coord + c.laneOffset;
        c.y = 0;
        c.z = c.pos;
        c.yaw = c.dir === 1 ? 0 : Math.PI;
      } else if (c.mode === 'ew') {
        c.pos += c.dir * c.speed * dt;
        if (c.pos > 210) c.pos = -395;
        if (c.pos < -395) c.pos = 210;
        c.x = c.pos;
        c.y = 0;
        c.z = c.coord + c.laneOffset;
        c.yaw = c.dir === 1 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        c.pos += c.speed * dt;
        const p = this.evalBridgeLoop(c.pos, c.laneOffset);
        c.x = p.x;
        c.y = p.y;
        c.z = p.z;
        c.yaw = p.yaw;
      }

      c.mesh.position.set(c.x, c.y, c.z);
      c.mesh.rotation.y = c.yaw;
    }
  }
}
