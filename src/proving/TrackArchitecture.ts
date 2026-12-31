import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { TrackLayout } from './TrackLayout';

export interface ArchitectureTextures {
  barrierAlbedo: THREE.Texture;
  barrierNormal: THREE.Texture;
  barrierRough: THREE.Texture;
  rampAlbedo: THREE.Texture;
  rampNormal: THREE.Texture;
  foliageAtlas: THREE.Texture;
}

/**
 * Helper to create a BoxGeometry pre-translated/rotated in local space for clean static batch merging.
 */
function makeBoxGeo(
  w: number,
  h: number,
  d: number,
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  if (rz !== 0) g.rotateZ(rz);
  g.translate(px, py, pz);
  return g;
}

/**
 * Builds authentic, multi-part 3D motorsport architecture, curved Armco guardrails,
 * FIA distance markers, paddock light masts, and botanical Mediterranean pine/oak trees.
 * ZERO flat block skyscrapers, ZERO pasted yellow window squares, ZERO lollipop sphere trees!
 */
export function buildTrackArchitecture(
  parent: THREE.Group,
  layout: TrackLayout,
  physicsWorld: PhysicsWorld,
  tex: ArchitectureTextures
): void {
  // ===========================================================================
  // SHARED REALISTIC ARCHITECTURAL PBR MATERIALS (Matte/Satin, ZERO plastic!)
  // ===========================================================================
  const archConcreteMat = new THREE.MeshStandardMaterial({
    map: tex.barrierAlbedo,
    normalMap: tex.barrierNormal,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: tex.barrierRough,
    color: 0xc2c6ca,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.18,
  });

  const darkConcreteMat = new THREE.MeshStandardMaterial({
    map: tex.barrierAlbedo,
    normalMap: tex.barrierNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    color: 0x52575e,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.15,
  });

  const steelDarkMat = new THREE.MeshStandardMaterial({
    color: 0x262a30,
    roughness: 0.54,
    metalness: 0.72,
    envMapIntensity: 0.45,
  });

  const steelGalvMat = new THREE.MeshStandardMaterial({
    map: tex.rampAlbedo,
    normalMap: tex.rampNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    color: 0xa4abb3,
    roughness: 0.52,
    metalness: 0.74,
    envMapIntensity: 0.52,
  });

  const accentRedMat = new THREE.MeshStandardMaterial({
    color: 0x9b241e,
    roughness: 0.62,
    metalness: 0.10,
    envMapIntensity: 0.25,
  });

  const interiorDarkMat = new THREE.MeshStandardMaterial({
    color: 0x0c0f13,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.05,
  });

  const archGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b121a,
    metalness: 0.08,
    roughness: 0.07,
    clearcoat: 0.65,
    clearcoatRoughness: 0.05,
    specularIntensity: 0.65,
    envMapIntensity: 0.85,
  });

  const flushBatch = (
    geos: THREE.BufferGeometry[],
    mat: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean
  ) => {
    if (geos.length === 0) return;
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) return;
    const m = new THREE.Mesh(merged, mat);
    m.castShadow = castShadow;
    m.receiveShadow = receiveShadow;
    parent.add(m);
  };

  // ===========================================================================
  // 1) MODERN ARCHITECTURAL PIT GARAGE COMPLEX & RACE CONTROL TOWER (x = -36)
  // ===========================================================================
  {
    const concGeos: THREE.BufferGeometry[] = [];
    const darkConcGeos: THREE.BufferGeometry[] = [];
    const steelGeos: THREE.BufferGeometry[] = [];
    const galvGeos: THREE.BufferGeometry[] = [];
    const redGeos: THREE.BufferGeometry[] = [];
    const voidGeos: THREE.BufferGeometry[] = [];
    const glassGeos: THREE.BufferGeometry[] = [];

    const pitFrontX = -27.5; // Faces +X directly toward Pit Lane & Main Straight!
    const pitBackX = -46.5;
    const pitCenterX = (pitFrontX + pitBackX) * 0.5; // -37.0
    const pitDepth = Math.abs(pitFrontX - pitBackX); // 19.0
    const bayCount = 12;
    const bayPitch = 13.5;
    const pitStartZ = -96;
    const pitLen = bayCount * bayPitch; // 162m (z = -96 to +66)
    const pitMidZ = pitStartZ + pitLen * 0.5; // -15

    // Solid rear structural core & dark recessed garage interiors (depth = 4.6m behind columns!)
    concGeos.push(makeBoxGeo(pitDepth - 4.6, 4.8, pitLen, pitBackX + (pitDepth - 4.6) * 0.5, 2.4, pitMidZ));
    voidGeos.push(makeBoxGeo(4.8, 4.4, pitLen - 1.2, pitFrontX - 2.4, 2.2, pitMidZ));

    // Ground-floor structural colonnade pillars + recessed half-open steel roll-up shutters + protective bollards
    for (let i = 0; i <= bayCount; i++) {
      const bz = pitStartZ + i * bayPitch;
      // Fluted concrete column separating each garage bay
      concGeos.push(makeBoxGeo(1.4, 4.9, 1.35, pitFrontX - 0.7, 2.45, bz));
      // Structural steel tie-back beam
      steelGeos.push(makeBoxGeo(4.6, 0.35, 0.35, pitFrontX - 2.3, 4.55, bz));

      if (i < bayCount) {
        const bayMidZ = bz + bayPitch * 0.5;
        // Varied realistic galvanized roll-up shutters (some open, some partially lowered)
        const shutterDrop = i % 4 === 2 ? 2.6 : i % 3 === 0 ? 1.15 : 0.75;
        galvGeos.push(
          makeBoxGeo(0.18, shutterDrop, bayPitch - 1.5, pitFrontX - 0.65, 4.45 - shutterDrop * 0.5, bayMidZ)
        );
        // Subtle matte interior divider wall between adjacent bays
        darkConcGeos.push(makeBoxGeo(4.4, 4.4, 0.25, pitFrontX - 2.4, 2.2, bz));
        // Protective safety bollards flanking pit garage apron
        redGeos.push(makeBoxGeo(0.22, 0.95, 0.22, pitFrontX + 0.55, 0.475, bz + 0.95));
        redGeos.push(makeBoxGeo(0.22, 0.95, 0.22, pitFrontX + 0.55, 0.475, bz + bayPitch - 0.95));
      }
    }

    // Cantilevered pit-lane overhang canopy + crisp horizontal motorsport fascia band
    darkConcGeos.push(makeBoxGeo(pitDepth + 4.8, 0.75, pitLen + 2.4, pitCenterX + 2.2, 5.15, pitMidZ));
    redGeos.push(makeBoxGeo(0.18, 0.36, pitLen + 2.5, pitFrontX + 4.65, 5.22, pitMidZ));

    // Upper Paddock Club / Hospitality Lounge (y = 5.5 -> 9.6m, deeply recessed smoked glass behind mullions!)
    concGeos.push(makeBoxGeo(pitDepth - 3.0, 4.2, pitLen - 2.0, pitBackX + (pitDepth - 3.0) * 0.5, 7.6, pitMidZ));
    // Continuous recessed smoked-glass curtain wall along entire upper floor facing track
    glassGeos.push(makeBoxGeo(0.22, 3.3, pitLen - 4.0, pitFrontX - 2.6, 7.55, pitMidZ));
    // Architectural vertical charcoal steel mullions + horizontal brise-soleil sunshade fins
    for (let z = pitStartZ + 2; z <= pitStartZ + pitLen - 2; z += 4.5) {
      steelGeos.push(makeBoxGeo(0.32, 3.6, 0.14, pitFrontX - 2.42, 7.55, z));
    }
    steelGeos.push(makeBoxGeo(0.55, 0.12, pitLen - 3.0, pitFrontX - 2.25, 8.85, pitMidZ));
    steelGeos.push(makeBoxGeo(0.55, 0.12, pitLen - 3.0, pitFrontX - 2.25, 6.25, pitMidZ));
    // Upper balcony safety railing along canopy terrace
    steelGeos.push(makeBoxGeo(0.08, 0.08, pitLen + 1.4, pitFrontX + 4.35, 6.45, pitMidZ));
    for (let z = pitStartZ; z <= pitStartZ + pitLen; z += 6.0) {
      steelGeos.push(makeBoxGeo(0.08, 1.0, 0.08, pitFrontX + 4.35, 6.0, z));
    }

    // Sweeping cantilevered flat modern roof overhang + rooftop parapet + realistic HVAC units
    concGeos.push(makeBoxGeo(pitDepth + 6.2, 0.65, pitLen + 4.4, pitCenterX + 2.4, 9.85, pitMidZ));
    darkConcGeos.push(makeBoxGeo(pitDepth + 6.4, 0.42, pitLen + 4.6, pitCenterX + 2.4, 10.22, pitMidZ));
    // Subtle rooftop mechanical housings (breaks silhouette cleanly!)
    for (const hz of [-68, -24, 18]) {
      galvGeos.push(makeBoxGeo(4.8, 1.45, 7.5, pitCenterX - 3.5, 11.1, hz));
      steelGeos.push(makeBoxGeo(5.0, 0.18, 7.7, pitCenterX - 3.5, 11.88, hz));
    }

    // Sculpted Race Control Timing Tower (North end of Pit Complex: z = +64, height = 19m!)
    const twX = pitFrontX - 5.2;
    const twZ = pitStartZ + pitLen + 8.5; // +74.5
    concGeos.push(makeBoxGeo(11.5, 13.5, 14.0, twX, 6.75, twZ));
    // Angled cantilevered Race Control observation room (y = 13.5 -> 17.6m)
    darkConcGeos.push(makeBoxGeo(15.2, 0.65, 16.5, twX + 2.2, 13.6, twZ));
    voidGeos.push(makeBoxGeo(13.0, 3.2, 14.2, twX + 1.4, 15.5, twZ));
    // Smoked panoramic observation windows on all 4 sides with crisp steel mullions
    glassGeos.push(makeBoxGeo(0.24, 3.1, 14.8, twX + 8.3, 15.5, twZ));
    glassGeos.push(makeBoxGeo(13.6, 3.1, 0.24, twX + 1.6, 15.5, twZ + 7.5));
    glassGeos.push(makeBoxGeo(13.6, 3.1, 0.24, twX + 1.6, 15.5, twZ - 7.5));
    for (let k = -6; k <= 6; k += 3) {
      steelGeos.push(makeBoxGeo(0.32, 3.2, 0.16, twX + 8.42, 15.5, twZ + k));
    }
    // Overhanging thin Race Control roof + telemetry mast
    concGeos.push(makeBoxGeo(16.6, 0.55, 17.8, twX + 2.4, 17.45, twZ));
    redGeos.push(makeBoxGeo(0.22, 0.32, 17.9, twX + 10.72, 17.45, twZ));
    galvGeos.push(makeBoxGeo(0.24, 7.5, 0.24, twX - 2.0, 21.4, twZ + 3.0));
    galvGeos.push(makeBoxGeo(3.2, 0.12, 0.12, twX - 2.0, 23.6, twZ + 3.0));

    // Pit-Lane Concrete Divider Wall separating Main Straight from Pit Lane (with safe entry/exit openings!)
    concGeos.push(makeBoxGeo(0.65, 1.05, 146, -10.8, 0.525, -14));
    redGeos.push(makeBoxGeo(0.69, 0.14, 146, -10.8, 1.08, -14));

    flushBatch(concGeos, archConcreteMat, true, true);
    flushBatch(darkConcGeos, darkConcreteMat, true, true);
    flushBatch(steelGeos, steelDarkMat, true, true);
    flushBatch(galvGeos, steelGalvMat, true, true);
    flushBatch(redGeos, accentRedMat, false, true);
    flushBatch(voidGeos, interiorDarkMat, false, false);
    flushBatch(glassGeos, archGlassMat, false, false);

    // Clean bay fascia signage ("WUSPER BAY PIT COMPLEX") along pit overhang
    const signCanvas = document.createElement('canvas');
    signCanvas.width = 1024;
    signCanvas.height = 128;
    const sctx = signCanvas.getContext('2d')!;
    sctx.fillStyle = '#1b1f25';
    sctx.fillRect(0, 0, 1024, 128);
    sctx.fillStyle = '#9b241e';
    sctx.fillRect(0, 114, 1024, 14);
    sctx.fillStyle = '#dce2e8';
    sctx.font = '700 50px Inter, system-ui, sans-serif';
    sctx.textAlign = 'center';
    sctx.textBaseline = 'middle';
    sctx.fillText('WUSPER BAY  ·  MOTORSPORT PARK  ·  PIT LANE', 512, 60);
    const signTex = new THREE.CanvasTexture(signCanvas);
    signTex.colorSpace = THREE.SRGBColorSpace;
    const signMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(42, 2.0),
      new THREE.MeshStandardMaterial({
        map: signTex,
        roughness: 0.72,
        metalness: 0.12,
        envMapIntensity: 0.25,
      })
    );
    signMesh.rotation.y = Math.PI * 0.5;
    signMesh.position.set(pitFrontX + 4.74, 5.92, 6);
    parent.add(signMesh);

    // Solid physics colliders for Pit Complex, Race Control Tower, and Pit Wall
    physicsWorld.addStaticBox(pitDepth * 0.5, 6.0, pitLen * 0.5, pitCenterX, 6.0, pitMidZ, undefined, false);
    physicsWorld.addStaticBox(6.8, 9.0, 7.6, twX + 1.0, 9.0, twZ, undefined, false);
    physicsWorld.addStaticBox(0.35, 0.7, 73, -10.8, 0.7, -14, undefined, false);
  }

  // ===========================================================================
  // 2) COVERED TIERED MOTORSPORT GRANDSTAND (East of Main Straight: x = +33, facing -X)
  // ===========================================================================
  {
    const concGeos: THREE.BufferGeometry[] = [];
    const darkConcGeos: THREE.BufferGeometry[] = [];
    const steelGeos: THREE.BufferGeometry[] = [];
    const galvGeos: THREE.BufferGeometry[] = [];
    const redGeos: THREE.BufferGeometry[] = [];

    const gsFrontX = 25.5;
    const gsLen = 112;
    const gsMidZ = -32; // z = -88 to +24 (leaves North Connector at z = +92 completely open!)
    const tiers = 7;

    // Concrete lower front podium wall
    concGeos.push(makeBoxGeo(1.0, 2.2, gsLen, gsFrontX, 1.1, gsMidZ));
    redGeos.push(makeBoxGeo(1.06, 0.26, gsLen, gsFrontX, 2.15, gsMidZ));

    // 7 stepped concrete seating terraces rising backward (+X)
    for (let t = 0; t < tiers; t++) {
      const tx = gsFrontX + 1.4 + t * 1.65;
      const ty = 2.0 + t * 0.85;
      concGeos.push(makeBoxGeo(1.75, 0.9, gsLen, tx, ty, gsMidZ));
      // Seating deck surface strip
      darkConcGeos.push(makeBoxGeo(1.25, 0.14, gsLen - 1.2, tx - 0.1, ty + 0.50, gsMidZ));
    }

    // Rear windbreak concrete enclosure wall & architectural end shear walls
    const backX = gsFrontX + 1.4 + tiers * 1.65 + 0.6;
    concGeos.push(makeBoxGeo(0.9, 10.6, gsLen, backX, 5.3, gsMidZ));
    concGeos.push(makeBoxGeo(tiers * 1.65 + 2.2, 8.6, 0.8, (gsFrontX + backX) * 0.5, 4.3, gsMidZ - gsLen * 0.5));
    concGeos.push(makeBoxGeo(tiers * 1.65 + 2.2, 8.6, 0.8, (gsFrontX + backX) * 0.5, 4.3, gsMidZ + gsLen * 0.5));

    // Cantilevered steel space-frame canopy roof + 9 structural steel V-columns
    const colCount = 9;
    const roofTilt = -0.14; // Tilts cleanly upward toward the track (-X) for panoramic sightlines!
    for (let c = 0; c < colCount; c++) {
      const cz = gsMidZ - gsLen * 0.48 + (c / (colCount - 1)) * (gsLen * 0.96);
      // Main rear vertical steel column
      steelGeos.push(makeBoxGeo(0.42, 12.2, 0.42, backX - 0.5, 6.1, cz));
      // Angled cantilevered roof truss spine reaching forward over spectators
      steelGeos.push(makeBoxGeo(17.5, 0.55, 0.32, (gsFrontX + backX) * 0.5 - 1.4, 12.4, cz, 0, 0, roofTilt));
      // Diagonal structural tension brace
      steelGeos.push(makeBoxGeo(0.24, 6.2, 0.24, backX - 2.6, 9.8, cz, 0, 0, 0.58));
    }
    // Sweeping matte galvanized roof deck & front rain fascia
    galvGeos.push(makeBoxGeo(18.2, 0.26, gsLen + 3.2, (gsFrontX + backX) * 0.5 - 1.5, 12.75, gsMidZ, 0, 0, roofTilt));
    darkConcGeos.push(makeBoxGeo(0.45, 0.85, gsLen + 3.4, gsFrontX - 3.6, 13.8, gsMidZ));

    flushBatch(concGeos, archConcreteMat, true, true);
    flushBatch(darkConcGeos, darkConcreteMat, true, true);
    flushBatch(steelGeos, steelDarkMat, true, true);
    flushBatch(galvGeos, steelGalvMat, true, true);
    flushBatch(redGeos, accentRedMat, false, true);

    // Physics collider for Grandstand
    const gsHalfW = (backX - gsFrontX) * 0.5 + 0.5;
    physicsWorld.addStaticBox(gsHalfW, 6.0, gsLen * 0.5, (gsFrontX + backX) * 0.5, 6.0, gsMidZ, undefined, false);
  }

  // ===========================================================================
  // 3) OVERHEAD START/FINISH STEEL LATTICE TIMING GANTRY (z = -42)
  // ===========================================================================
  {
    const steelGeos: THREE.BufferGeometry[] = [];
    const galvGeos: THREE.BufferGeometry[] = [];
    const gz = -42;
    const spanHalf = 12.8;
    const trussY = 8.4;

    // Left & Right lattice towers cleanly outside the 18m Main Straight
    for (const sx of [-spanHalf, spanHalf]) {
      steelGeos.push(makeBoxGeo(0.42, trussY + 1.4, 0.42, sx, (trussY + 1.4) * 0.5, gz - 0.7));
      steelGeos.push(makeBoxGeo(0.42, trussY + 1.4, 0.42, sx, (trussY + 1.4) * 0.5, gz + 0.7));
      for (let h = 1.4; h < trussY; h += 1.6) {
        galvGeos.push(makeBoxGeo(0.14, 0.14, 1.5, sx, h, gz));
        galvGeos.push(makeBoxGeo(0.12, 1.9, 0.12, sx, h + 0.8, gz, 0.72, 0, 0));
      }
      // Concrete plinth bases
      steelGeos.push(makeBoxGeo(1.1, 0.8, 2.2, sx, 0.4, gz));
      physicsWorld.addStaticBox(0.55, 4.5, 1.1, sx, 4.5, gz, undefined, false);
    }

    // Horizontal overhead space-frame bridge truss
    const spanW = spanHalf * 2 + 0.8;
    steelGeos.push(makeBoxGeo(spanW, 0.28, 0.28, 0, trussY - 0.7, gz - 0.7));
    steelGeos.push(makeBoxGeo(spanW, 0.28, 0.28, 0, trussY - 0.7, gz + 0.7));
    steelGeos.push(makeBoxGeo(spanW, 0.28, 0.28, 0, trussY + 0.9, gz - 0.7));
    steelGeos.push(makeBoxGeo(spanW, 0.28, 0.28, 0, trussY + 0.9, gz + 0.7));
    for (let x = -spanHalf + 1.5; x <= spanHalf - 1.5; x += 2.4) {
      galvGeos.push(makeBoxGeo(0.12, 1.6, 0.12, x, trussY + 0.1, gz - 0.7));
      galvGeos.push(makeBoxGeo(0.12, 1.6, 0.12, x, trussY + 0.1, gz + 0.7));
      galvGeos.push(makeBoxGeo(0.12, 0.12, 1.4, x, trussY - 0.7, gz));
    }

    // 5 authentic FIA Start-Light Signal Pods hanging under the truss
    for (let k = -2; k <= 2; k++) {
      steelGeos.push(makeBoxGeo(0.45, 0.92, 0.34, k * 1.45, trussY - 1.25, gz));
    }

    flushBatch(steelGeos, steelDarkMat, true, true);
    flushBatch(galvGeos, steelGalvMat, true, true);

    // Clean matte motorsport livery gantry fascia (both front & rear faces!)
    const gCanvas = document.createElement('canvas');
    gCanvas.width = 1024;
    gCanvas.height = 160;
    const gctx = gCanvas.getContext('2d')!;
    gctx.fillStyle = '#181c22';
    gctx.fillRect(0, 0, 1024, 160);
    gctx.fillStyle = '#9b241e';
    gctx.fillRect(0, 0, 1024, 16);
    gctx.fillRect(0, 144, 1024, 16);
    gctx.fillStyle = '#e2e6ec';
    gctx.font = '700 62px Inter, system-ui, sans-serif';
    gctx.textAlign = 'center';
    gctx.textBaseline = 'middle';
    gctx.fillText('WUSPER BAY CIRCUIT', 512, 82);

    const gTex = new THREE.CanvasTexture(gCanvas);
    gTex.colorSpace = THREE.SRGBColorSpace;
    const gMat = new THREE.MeshStandardMaterial({
      map: gTex,
      roughness: 0.74,
      metalness: 0.12,
      envMapIntensity: 0.25,
    });
    const boardFront = new THREE.Mesh(new THREE.PlaneGeometry(21.0, 1.75), gMat);
    boardFront.position.set(0, trussY + 0.1, gz - 0.88);
    boardFront.rotation.y = Math.PI; // Faces approaching car from z = -60 driving toward +Z!
    parent.add(boardFront);

    const boardBack = new THREE.Mesh(new THREE.PlaneGeometry(21.0, 1.75), gMat);
    boardBack.position.set(0, trussY + 0.1, gz + 0.88);
    parent.add(boardBack);
  }

  // ===========================================================================
  // 4) CONTINUOUS CURVED 3D ARMCO GUARDRAILS & SMOOTH SLIDING OUTER BARRIERS
  // ===========================================================================
  {
    const frames = layout.frames;
    const n = frames.length;
    const railPos: number[] = [];
    const railNorm: number[] = [];
    const railUv: number[] = [];
    const railIdx: number[] = [];
    const postMatrices: THREE.Matrix4[] = [];
    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpP = new THREE.Vector3();
    const tmpS = new THREE.Vector3(1, 1, 1);

    // Outer boundary guardrail wraps cleanly around the OUTSIDE (-left) of the entire circuit
    // with generous 13m-26m grass/gravel runoff before hitting the Armco!
    const sampleStep = 4; // ~13.7m spline intervals -> smooth flowing curve, ~110 collision boxes
    const outerPts: THREE.Vector3[] = [];
    for (let i = 0; i < n; i += sampleStep) {
      const f = frames[i];
      // Push Armco cleanly outside Pit Complex & ALL Gravel Traps so runoff is wide and authentic!
      let offset = f.halfWidth + 15.0;
      if (f.pos.x < 12 && f.pos.z > -128 && f.pos.z < 92) {
        // Behind Pit Garage apron (west side of Pit Complex)
        offset = 54.0;
      } else if (
        layout.isInGravelTrap(f.pos.x - f.left.x * 16, f.pos.z - f.left.z * 16) ||
        layout.isInGravelTrap(f.pos.x - f.left.x * 26, f.pos.z - f.left.z * 26) ||
        layout.isInGravelTrap(f.pos.x - f.left.x * 36, f.pos.z - f.left.z * 36)
      ) {
        offset = f.halfWidth + 36.0;
      } else if (Math.abs(f.curvature) > 0.0065) {
        offset = f.halfWidth + 22.0;
      }
      outerPts.push(new THREE.Vector3(f.pos.x - f.left.x * offset, 0, f.pos.z - f.left.z * offset));
    }

    // Smooth outer guardrail polyline over 2 passes so transitions past Pit & Gravel Traps curve organically!
    for (let pass = 0; pass < 2; pass++) {
      const nextPts = outerPts.map((_, idx) => {
        const prev = outerPts[(idx - 1 + outerPts.length) % outerPts.length];
        const curr = outerPts[idx];
        const next = outerPts[(idx + 1) % outerPts.length];
        return new THREE.Vector3(
          prev.x * 0.22 + curr.x * 0.56 + next.x * 0.22,
          0,
          prev.z * 0.22 + curr.z * 0.56 + next.z * 0.22
        );
      });
      for (let i = 0; i < outerPts.length; i++) outerPts[i].copy(nextPts[i]);
    }

    // Corrugated FIA galvanized steel W-beam canvas texture (2 stamped ribs + splice bolts every 2m)
    const armcoCanvas = document.createElement('canvas');
    armcoCanvas.width = 512;
    armcoCanvas.height = 128;
    const actx = armcoCanvas.getContext('2d')!;
    const grad = actx.createLinearGradient(0, 0, 0, 128);
    // Double-tier W-beam corrugated metallic shading profile
    grad.addColorStop(0.00, '#6c737c');
    grad.addColorStop(0.07, '#c6cdd5');
    grad.addColorStop(0.18, '#aeb6bf');
    grad.addColorStop(0.28, '#555c65'); // Upper W-groove shadow trough
    grad.addColorStop(0.38, '#bcc4cd');
    grad.addColorStop(0.47, '#7e8690');
    grad.addColorStop(0.50, '#3a4048'); // Center gap between dual Armco rails
    grad.addColorStop(0.53, '#7e8690');
    grad.addColorStop(0.62, '#c4cbd3');
    grad.addColorStop(0.74, '#555c65'); // Lower W-groove shadow trough
    grad.addColorStop(0.86, '#b5bdc6');
    grad.addColorStop(0.94, '#8d959f');
    grad.addColorStop(1.00, '#4f555e');
    actx.fillStyle = grad;
    actx.fillRect(0, 0, 512, 128);
    // Subtle vertical splice seam & galvanized bolt heads every 2.0m
    actx.fillStyle = 'rgba(30, 34, 40, 0.42)';
    actx.fillRect(254, 0, 4, 128);
    actx.fillRect(0, 0, 2, 128);
    actx.fillStyle = 'rgba(230, 236, 242, 0.55)';
    for (const bx of [248, 264]) {
      for (const by of [24, 44, 86, 106]) {
        actx.fillRect(bx, by, 4, 4);
      }
    }
    const armcoTex = new THREE.CanvasTexture(armcoCanvas);
    armcoTex.colorSpace = THREE.SRGBColorSpace;
    armcoTex.wrapS = THREE.RepeatWrapping;
    armcoTex.wrapT = THREE.ClampToEdgeWrapping;
    armcoTex.anisotropy = 4;

    const armcoMat = new THREE.MeshStandardMaterial({
      map: armcoTex,
      normalMap: tex.rampNormal,
      normalScale: new THREE.Vector2(0.28, 0.28),
      roughness: 0.46,
      metalness: 0.68,
      envMapIntensity: 0.46,
    });

    // Build closed 3D double-tier W-beam Armco rail (front + top + back with exact CCW outward winding!)
    let vBase = 0;
    let cumArc = 0;
    const mCount = outerPts.length;
    for (let i = 0; i < mCount; i++) {
      const a = outerPts[i];
      const b = outerPts[(i + 1) % mCount];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.5) continue;

      const tx = dx / segLen;
      const tz = dz / segLen;
      // Inward normal pointing toward track (+left of outer boundary)
      const nx = tz;
      const nz = -tx;

      const y0 = 0.28;
      const y1 = 1.08;
      const u0 = cumArc * 0.25;
      const u1 = (cumArc + segLen) * 0.25;
      cumArc += segLen;

      const bx0 = a.x - nx * 0.18;
      const bz0 = a.z - nz * 0.18;
      const bx1 = b.x - nx * 0.18;
      const bz1 = b.z - nz * 0.18;

      // 1) Front face (facing track +n): CCW winding (v0, v2, v1) -> normal = (+nx, 0, +nz)!
      railPos.push(a.x, y0, a.z, b.x, y0, b.z, b.x, y1, b.z, a.x, y1, a.z);
      railNorm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      railUv.push(u0, 0, u1, 0, u1, 1, u0, 1);
      railIdx.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      vBase += 4;

      // 2) Top cap (facing sky +Y): CCW winding (v0, v2, v1) -> normal = (0, +1, 0)!
      railPos.push(a.x, y1, a.z, b.x, y1, b.z, bx1, y1, bz1, bx0, y1, bz0);
      railNorm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
      railUv.push(u0, 0.05, u1, 0.05, u1, 0.15, u0, 0.15);
      railIdx.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      vBase += 4;

      // 3) Back face (facing outward -n so cross-circuit views are also solid!): CCW (v0, v1, v2) -> normal = (-nx, 0, -nz)!
      railPos.push(bx0, y0, bz0, bx1, y0, bz1, bx1, y1, bz1, bx0, y1, bz0);
      railNorm.push(-nx, 0, -nz, -nx, 0, -nz, -nx, 0, -nz, -nx, 0, -nz);
      railUv.push(u0, 0, u1, 0, u1, 1, u0, 1);
      railIdx.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      vBase += 4;

      // Instanced steel H-posts cleanly tucked behind the corrugated rail every ~4.5m
      const posts = Math.max(1, Math.round(segLen / 4.5));
      const yaw = Math.atan2(tx, tz);
      tmpQ.setFromEuler(new THREE.Euler(0, yaw, 0));
      for (let p = 0; p < posts; p++) {
        const frac = p / posts;
        tmpP.set(
          a.x + dx * frac - nx * 0.22,
          0.56,
          a.z + dz * frac - nz * 0.22
        );
        tmpM.compose(tmpP, tmpQ, tmpS);
        postMatrices.push(tmpM.clone());
      }

      // Smooth overlapping low-friction physics barrier aligned strictly to the front steel face (anti-tunnel!)
      const midX = (a.x + b.x) * 0.5 - nx * 0.60;
      const midZ = (a.z + b.z) * 0.5 - nz * 0.60;
      const boxQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
      physicsWorld.addStaticBox(0.75, 1.3, segLen * 0.55, midX, 1.3, midZ, boxQ, false);
    }

    const railGeo = new THREE.BufferGeometry();
    railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
    railGeo.setAttribute('normal', new THREE.Float32BufferAttribute(railNorm, 3));
    railGeo.setAttribute('uv', new THREE.Float32BufferAttribute(railUv, 2));
    railGeo.setIndex(railIdx);
    const railMesh = new THREE.Mesh(railGeo, armcoMat);
    railMesh.castShadow = false;
    railMesh.receiveShadow = true;
    parent.add(railMesh);

    if (postMatrices.length > 0) {
      const postGeo = new THREE.BoxGeometry(0.14, 1.14, 0.12);
      const postInst = new THREE.InstancedMesh(postGeo, steelDarkMat, postMatrices.length);
      for (let i = 0; i < postMatrices.length; i++) {
        postInst.setMatrixAt(i, postMatrices[i]);
      }
      postInst.instanceMatrix.needsUpdate = true;
      postInst.castShadow = false;
      postInst.receiveShadow = false;
      parent.add(postInst);
    }
  }

  // ===========================================================================
  // 5) FIA BRAKE DISTANCE BOARDS (150 / 100 / 50) & PADDOCK LIGHT MASTS
  // ===========================================================================
  {
    const makeBoardMat = (label: string) => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 192;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#dde1e6';
      ctx.fillRect(0, 0, 256, 192);
      ctx.strokeStyle = '#1d2128';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, 240, 176);
      ctx.fillStyle = '#14171d';
      ctx.font = '800 96px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 128, 102);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      return new THREE.MeshStandardMaterial({
        map: t,
        roughness: 0.85,
        metalness: 0.0,
        envMapIntensity: 0.18,
      });
    };

    const boardMats = {
      '150': makeBoardMat('150'),
      '100': makeBoardMat('100'),
      '50': makeBoardMat('50'),
    };
    const boardGeo = new THREE.PlaneGeometry(1.5, 1.12);
    const legGeo = new THREE.BoxGeometry(0.08, 1.5, 0.08);

    // Braking boards before Turn 1 along Main Straight & before Turn 6 Sunset Hairpin
    const placements: { x: number; z: number; yaw: number; label: '150' | '100' | '50' }[] = [
      { x: 11.4, z: 105, yaw: Math.PI, label: '150' },
      { x: 11.4, z: 145, yaw: Math.PI, label: '100' },
      { x: 11.4, z: 185, yaw: Math.PI, label: '50' },
      { x: 314, z: -90, yaw: 0, label: '150' },
      { x: 306, z: -130, yaw: 0.15, label: '100' },
      { x: 294, z: -168, yaw: 0.35, label: '50' },
    ];

    for (const p of placements) {
      const grp = new THREE.Group();
      grp.position.set(p.x, 0, p.z);
      grp.rotation.y = p.yaw;
      const face = new THREE.Mesh(boardGeo, boardMats[p.label]);
      face.position.set(0, 1.05, 0.05);
      const back = new THREE.Mesh(boardGeo, darkConcreteMat);
      back.position.set(0, 1.05, -0.05);
      back.rotation.y = Math.PI;
      const legL = new THREE.Mesh(legGeo, steelDarkMat);
      legL.position.set(-0.55, 0.75, 0);
      const legR = new THREE.Mesh(legGeo, steelDarkMat);
      legR.position.set(0.55, 0.75, 0);
      grp.add(face, back, legL, legR);
      parent.add(grp);
    }

    // Sleek matte galvanized architectural light masts along Pit Apron & Grandstand (ZERO neon!)
    const mastGeos: THREE.BufferGeometry[] = [];
    const mastCoords: [number, number, number][] = [
      [-12.5, -82, 0],
      [-12.5, -44, 0],
      [-12.5, -6, 0],
      [-12.5, 32, 0],
      [-12.5, 70, 0],
      [22.5, -75, Math.PI],
      [22.5, -30, Math.PI],
      [22.5, 15, Math.PI],
    ];
    for (const [mx, mz, ry] of mastCoords) {
      const armDir = ry === 0 ? 1 : -1;
      mastGeos.push(makeBoxGeo(0.24, 13.5, 0.24, mx, 6.75, mz));
      mastGeos.push(makeBoxGeo(2.2, 0.16, 0.22, mx + armDir * 1.0, 13.45, mz));
      mastGeos.push(makeBoxGeo(0.85, 0.22, 1.35, mx + armDir * 1.9, 13.35, mz));
    }
    flushBatch(mastGeos, steelGalvMat, false, true);
  }

  // ===========================================================================
  // 6) PHOTOREALISTIC INSTANCED MEDITERRANEAN PINE & COASTAL OAK TREES (Grounded & Lush!)
  // ===========================================================================
  {
    // Solid rooted 3D lower trunk anchored -0.6m below local origin so roots NEVER hover!
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.34, 2.8, 6);
    trunkGeo.translate(0, 0.8, 0);

    const barkMat = new THREE.MeshStandardMaterial({
      color: 0x362b23,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.10,
    });

    // 3 full-height crossed botanical pine/cypress silhouette planes with soft spherical canopy normals!
    // Texture trunk base (v = 0.86) sits cleanly at y = -0.10m; sunlit layered boughs climb to y = 6.2m!
    const crownCards: THREE.BufferGeometry[] = [];
    const cardSpecs: [number, number, number, number, number, number, number][] = [
      [7.4, 0.0, 2.75, 0.0, 0.03, 0.0, 0.0],
      [7.2, 0.0, 2.70, 0.0, -0.03, Math.PI / 3, 0.02],
      [7.0, 0.0, 2.65, 0.0, 0.02, (Math.PI * 2) / 3, -0.02],
    ];

    const centerY = 3.1;
    for (const [sz, px, py, pz, rx, ry, rz] of cardSpecs) {
      const card = new THREE.PlaneGeometry(sz, sz);
      card.rotateX(rx);
      card.rotateY(ry);
      card.rotateZ(rz);
      card.translate(px, py, pz);

      const pos = card.getAttribute('position');
      const nrm = card.getAttribute('normal');
      const v = new THREE.Vector3();
      for (let k = 0; k < pos.count; k++) {
        v.set(pos.getX(k), (pos.getY(k) - centerY) * 1.05 + 1.25, pos.getZ(k)).normalize();
        nrm.setXYZ(k, v.x, v.y, v.z);
      }
      crownCards.push(card);
    }

    const crownGeo = mergeGeometries(crownCards, false)!;
    for (const c of crownCards) c.dispose();

    const foliageMat = new THREE.MeshStandardMaterial({
      map: tex.foliageAtlas,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });

    let seed = 918273;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const treeTransforms: { m: THREE.Matrix4; tint: THREE.Color }[] = [];
    const tmpM = new THREE.Matrix4();
    const tmpP = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const tmpS = new THREE.Vector3();
    const eul = new THREE.Euler();

    const tryPlaceTree = (x: number, z: number, minScale: number, maxScale: number) => {
      if (layout.isOnPavedSurface(x, z, 15)) return;
      if (layout.isInsideBuilding(x, z, 10)) return;
      if (layout.isInGravelTrap(x, z)) return;
      if (Math.abs(x) < 18 && z > -165 && z < 210) return;

      // Strictly anchor trees inside the flat basin & gentle foothill apron (y <= 5.5m)
      // so ZERO trees ever sit stranded high on steep foggy ridges!
      const y = layout.sampleValleyHeight(x, z);
      if (y > 5.5) return;

      const sc = minScale + rand() * (maxScale - minScale);
      const sx = sc * (0.92 + rand() * 0.26);
      const sy = sc * (0.92 + rand() * 0.36);
      tmpP.set(x, y, z);
      eul.set(0, rand() * Math.PI * 2, 0);
      tmpQ.setFromEuler(eul);
      tmpS.set(sx, sy, sx);
      tmpM.compose(tmpP, tmpQ, tmpS);

      const shade = 0.78 + rand() * 0.32;
      const warm = (rand() - 0.5) * 0.08;
      treeTransforms.push({
        m: tmpM.clone(),
        tint: new THREE.Color(shade + warm, shade, shade - warm * 0.8),
      });
    };

    // Curated, dense natural trackside & foothill-skirt groves framing every vista cleanly!
    const groveCenters: [number, number, number, number][] = [
      [-74, -55, 24, 12],   // Behind Pit Garage Complex
      [-76, 48, 28, 12],    // Behind Race Control Tower
      [58, -55, 18, 8],     // Behind Grandstand South
      [58, 24, 18, 8],      // Behind Grandstand North
      [142, 222, 34, 14],   // Scenic island inside Turn 1-2 Bay Sweeper
      [224, 52, 22, 9],     // Inside Coastal Esses bend
      [-36, 215, 26, 12],   // Outer Turn 1 Bay Sweeper woodland backdrop
      [-18, 292, 28, 12],   // North-West Turn 1 tree line along foothill skirt
      [188, 355, 28, 10],   // North-East Turn 2 foothill woodland
      [340, 48, 24, 10],    // East Coastal Esses backdrop
      [-30, -210, 28, 10],  // South Final Corner backdrop
      [92, -280, 28, 10],   // South-East Sunset Hairpin foothill skirt
    ];
    for (const [gx, gz, gr, cnt] of groveCenters) {
      for (let i = 0; i < cnt; i++) {
        const a = rand() * Math.PI * 2;
        const r = Math.sqrt(rand()) * gr;
        tryPlaceTree(gx + Math.cos(a) * r, gz + Math.sin(a) * r, 1.15, 1.75);
      }
    }

    const tCount = treeTransforms.length;
    if (tCount > 0) {
      const trunkInst = new THREE.InstancedMesh(trunkGeo, barkMat, tCount);
      const crownInst = new THREE.InstancedMesh(crownGeo, foliageMat, tCount);
      for (let i = 0; i < tCount; i++) {
        trunkInst.setMatrixAt(i, treeTransforms[i].m);
        crownInst.setMatrixAt(i, treeTransforms[i].m);
        crownInst.setColorAt(i, treeTransforms[i].tint);
      }
      trunkInst.instanceMatrix.needsUpdate = true;
      crownInst.instanceMatrix.needsUpdate = true;
      if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
      trunkInst.castShadow = false;
      trunkInst.receiveShadow = false;
      crownInst.castShadow = false;
      crownInst.receiveShadow = false;
      parent.add(trunkInst, crownInst);
    }
  }
}
