import './styles.css';
import * as THREE from 'three';
import { APP_VERSION } from './version';
import { PhysicsWorld } from './physics/PhysicsWorld';
import { VehiclePhysics, VehicleInput, DRIVE_MODES } from './physics/VehiclePhysics';
import { CarModel } from './vehicle/CarModel';
import { VehicleEffects } from './vehicle/VehicleEffects';
import { ProvingGround, LIGHTING_PRESETS } from './proving/ProvingGround';
import { CameraRig, CAMERA_MODES } from './camera/CameraRig';
import { CarAudio } from './audio/CarAudio';
import { InstrumentCluster } from './ui/InstrumentCluster';
import { Controls } from './ui/Controls';

const FIXED_DT = 1 / 120;
const MAX_SUBSTEPS = 8;

async function bootstrap() {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const loadingOverlay = document.getElementById('loading-overlay')!;
  const loadingBar = document.getElementById('loading-bar')!;
  const loadingStatus = document.getElementById('loading-status')!;
  const startBtn = document.getElementById('start-drive-btn')!;
  const hudRoot = document.getElementById('hud-root')!;
  const versionTags = document.querySelectorAll('.app-version');
  versionTags.forEach((el) => (el.textContent = `v${APP_VERSION}`));

  const setProgress = (pct: number, text: string) => {
    loadingBar.style.width = `${Math.max(4, Math.min(100, Math.round(pct * 100)))}%`;
    loadingStatus.textContent = text;
  };

  // Direct native MSAA WebGLRenderer (zero post-processing bloom stutter on mobile/tablet!)
  const isTouchDevice = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  const maxDpr = isTouchDevice ? 1.75 : 2.0;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = LIGHTING_PRESETS[0].exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const fog = new THREE.Fog(
    LIGHTING_PRESETS[0].fogColor,
    LIGHTING_PRESETS[0].fogNear,
    LIGHTING_PRESETS[0].fogFar
  );
  scene.fog = fog;

  // Crisp Directional Sun Light with tight car-following shadow frustum (1024 on mobile, 2048 desktop)
  const shadowRes = isTouchDevice ? 1024 : 2048;
  const shadowSpan = 42;
  const sunLight = new THREE.DirectionalLight(
    LIGHTING_PRESETS[0].sunColor,
    LIGHTING_PRESETS[0].sunIntensity
  );
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(shadowRes, shadowRes);
  sunLight.shadow.camera.near = 5;
  sunLight.shadow.camera.far = 220;
  sunLight.shadow.camera.left = -shadowSpan;
  sunLight.shadow.camera.right = shadowSpan;
  sunLight.shadow.camera.top = shadowSpan;
  sunLight.shadow.camera.bottom = -shadowSpan;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.025;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(
    LIGHTING_PRESETS[0].hemiSky,
    LIGHTING_PRESETS[0].hemiGround,
    LIGHTING_PRESETS[0].hemiIntensity
  );
  scene.add(hemiLight);

  // Core systems
  const physicsWorld = new PhysicsWorld();
  const provingGround = new ProvingGround(renderer);
  const cameraRig = new CameraRig(window.innerWidth / window.innerHeight);
  const audio = new CarAudio();
  const effects = new VehicleEffects();
  scene.add(effects.group);

  // 1) Build Proving Ground & PBR textures
  await provingGround.build(physicsWorld, (pct, label) => {
    setProgress(pct * 0.55, label);
  });
  scene.add(provingGround.group);

  // 2) Load Optimized Tesla Model 3 (Material-merged, Fixed Steering Axis, One-Way Black Privacy Glass, Live Cockpit Display)
  const carModel = new CarModel();
  // Shift visual chassis by balanced CG (0, -0.48, -0.06) so visual wheels match physical axles to 0.000mm
  carModel.chassisGroup.position.set(0, -0.48, -0.06);
  scene.add(carModel.root);

  setProgress(0.60, '載入高精度車模並校準轉向與單向黑玻璃...');
  await carModel.load((pct) => {
    setProgress(0.60 + pct * 0.36, '載入高精度車模並校準轉向與單向黑玻璃...');
  });

  // 3) Create 6-DOF Pro Vehicle Physics & bind collision callbacks
  const vehicle = new VehiclePhysics(physicsWorld, (impact) => {
    audio.playImpact(impact.speed, impact.isHeavy);
    if (impact.isHeavy) {
      effects.emitCollisionSparks(impact.point, impact.normal, impact.speed);
      cameraRig.addImpactShake(Math.min(0.38, impact.speed * 0.02));
    } else {
      cameraRig.addImpactShake(Math.min(0.08, impact.speed * 0.005));
    }
  });

  // Lighting preset switcher
  let lightingIdx = 0;
  const lblTime = document.getElementById('lbl-time')!;
  const applyLighting = (idx: number) => {
    lightingIdx = ((idx % LIGHTING_PRESETS.length) + LIGHTING_PRESETS.length) % LIGHTING_PRESETS.length;
    const p = LIGHTING_PRESETS[lightingIdx];
    scene.background = provingGround.skyTextures[p.id];
    scene.environment = provingGround.envMaps[p.id];
    scene.environmentIntensity = p.envIntensity;

    sunLight.color.setHex(p.sunColor);
    sunLight.intensity = p.sunIntensity;
    hemiLight.color.setHex(p.hemiSky);
    hemiLight.groundColor.setHex(p.hemiGround);
    hemiLight.intensity = p.hemiIntensity;

    fog.color.setHex(p.fogColor);
    fog.near = p.fogNear;
    fog.far = p.fogFar;
    renderer.toneMappingExposure = p.exposure;
    lblTime.textContent = p.label;
  };
  applyLighting(0);

  // HUD & Controls wiring
  const cluster = new InstrumentCluster();
  const lblCamera = document.getElementById('lbl-camera')!;
  const lblMode = document.getElementById('lbl-mode')!;
  const lblPaint = document.getElementById('lbl-paint')!;
  const paintSwatch = document.getElementById('paint-swatch')!;
  const btnLights = document.getElementById('btn-lights')!;
  const btnAudio = document.getElementById('btn-audio')!;
  const lblAudio = document.getElementById('lbl-audio')!;

  const syncCameraVisibility = () => {
    // Exterior glass is solid black: hide interior meshes outside cockpit for huge GPU speed boost!
    const isCockpit = cameraRig.mode === 'cockpit';
    carModel.setInteriorVisible(isCockpit);
    hudRoot.classList.toggle('cockpit-mode', isCockpit);
    lblCamera.textContent = CAMERA_MODES[cameraRig.modeIndex].label;
  };
  syncCameraVisibility();

  const controls = new Controls(canvas, {
    onUserGesture: () => audio.init(),
    onCycleCamera: () => {
      cameraRig.cycleMode();
      syncCameraVisibility();
    },
    onSelectCameraIndex: (idx) => {
      if (idx >= 0 && idx < CAMERA_MODES.length) {
        cameraRig.modeIndex = idx;
        syncCameraVisibility();
      }
    },
    onCycleDriveMode: () => {
      const m = vehicle.cycleDriveMode();
      lblMode.textContent = m.label;
    },
    onCycleLighting: () => applyLighting(lightingIdx + 1),
    onCyclePaint: () => {
      const p = carModel.applyPaint(carModel.paintIndex + 1);
      lblPaint.textContent = p.name;
      paintSwatch.style.background = p.hex;
    },
    onToggleLights: () => {
      carModel.setHeadlights(!carModel.headlightsOn);
      btnLights.classList.toggle('active', carModel.headlightsOn);
    },
    onToggleAudio: () => {
      audio.init();
      audio.setEnabled(!audio.enabled);
      btnAudio.classList.toggle('active', !audio.enabled);
      lblAudio.textContent = audio.enabled ? '音效' : '靜音';
    },
    onResetCar: () => {
      vehicle.reset();
      physicsWorld.resetDynamicProps();
      effects.clearAll();
    },
    onToggleFullscreen: () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    },
    onOrbitDrag: (dx, dy) => cameraRig.addOrbitDelta(dx, dy),
    onOrbitEnd: () => cameraRig.endOrbitDrag(),
  });

  // Ready state
  setProgress(1.0, `就緒 · 專業駕駛物理測試場 v${APP_VERSION}`);
  startBtn.classList.remove('hidden');

  let started = false;
  const enterDriving = () => {
    if (started) return;
    started = true;
    audio.init();
    loadingOverlay.classList.add('fade-out');
    hudRoot.classList.remove('hidden');
    setTimeout(() => loadingOverlay.classList.add('hidden'), 420);
  };
  startBtn.addEventListener('click', enterDriving);

  const handleResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    cameraRig.camera.aspect = w / h;
    cameraRig.camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', () => setTimeout(handleResize, 120));

  // Fixed-timestep physics accumulator + smooth render interpolation (ZERO stuttering!)
  let lastTime = performance.now();
  let accumulator = 0;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let currentFps = 60;

  const idleInput: VehicleInput = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    nitrous: false,
  };

  // Optional programmatic input override for automated QA / telemetry verification
  let testInputOverride: Partial<VehicleInput> | null = null;
  (window as unknown as Record<string, unknown>).__WUSPER_LAB__ = {
    version: APP_VERSION,
    enterDriving,
    setCamera: (id: 'chase' | 'drift' | 'hood' | 'cockpit' | 'orbit') => {
      cameraRig.setModeById(id);
      syncCameraVisibility();
    },
    setDriveMode: (idx: number) => {
      vehicle.modeIndex = idx;
      lblMode.textContent = DRIVE_MODES[idx]?.label || '運動漂移';
    },
    setTestInput: (inp: Partial<VehicleInput> | null) => {
      testInputOverride = inp;
    },
    reset: () => {
      vehicle.reset();
      physicsWorld.resetDynamicProps();
      effects.clearAll();
    },
    getTelemetry: () => ({
      fps: currentFps,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      camera: cameraRig.mode,
      interiorVisible: carModel.interiorVisible,
      pos: [vehicle.renderPos.x, vehicle.renderPos.y, vehicle.renderPos.z],
      ...vehicle.telemetry,
    }),
  };

  // Pre-allocated tuples for visual sync
  const suspOffsets: [number, number, number, number] = [0, 0, 0, 0];
  const spinAngles: [number, number, number, number] = [0, 0, 0, 0];

  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const frameDt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    let input: VehicleInput = started ? controls.getInput() : idleInput;
    if (testInputOverride) {
      input = {
        steer: testInputOverride.steer ?? input.steer,
        throttle: testInputOverride.throttle ?? input.throttle,
        brake: testInputOverride.brake ?? input.brake,
        handbrake: testInputOverride.handbrake ?? input.handbrake,
        nitrous: testInputOverride.nitrous ?? input.nitrous,
      };
    }

    // 1) Fixed 120Hz Physics Steps
    accumulator += frameDt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      vehicle.snapshotBeforeStep();
      physicsWorld.snapshotPropsBeforeStep();
      vehicle.applyForcesAndStepState(FIXED_DT, input);
      physicsWorld.step(FIXED_DT);
      vehicle.syncAfterStep();
      accumulator -= FIXED_DT;
      steps++;
    }
    if (steps >= MAX_SUBSTEPS && accumulator > FIXED_DT) {
      accumulator = 0; // Avoid spiral of death on background tab resume
    }

    // 2) Smooth Alpha Interpolation for silky 60/90/120Hz rendering
    const alpha = accumulator / FIXED_DT;
    vehicle.interpolate(alpha);
    physicsWorld.interpolateProps(alpha);

    // 3) Sync Car 3D Transform, 4-Wheel Suspension, Exact Steering Wheel, & Lights
    carModel.root.position.copy(vehicle.renderPos);
    carModel.root.quaternion.copy(vehicle.renderQuat);

    const t = vehicle.telemetry;
    for (let i = 0; i < 4; i++) {
      suspOffsets[i] = t.wheels[i].suspOffsetY;
      spinAngles[i] = t.wheels[i].spinAngle;
    }
    carModel.updateVisuals(
      t.steerNormalized,
      t.frontSteerRad,
      suspOffsets,
      spinAngles,
      t.brakingLights,
      t.reversingLights
    );

    // 4) Camera, Effects, Dynamic Sun Shadow Frustum, & Audio
    cameraRig.update(frameDt, vehicle, carModel.chassisGroup);
    effects.update(
      frameDt,
      vehicle.renderPos,
      vehicle.renderQuat,
      vehicle.body.velocity.x,
      vehicle.body.velocity.z,
      t,
      cameraRig.camera.quaternion
    );

    const preset = LIGHTING_PRESETS[lightingIdx];
    const texelSize = (shadowSpan * 2) / shadowRes;
    const snapX = Math.round(vehicle.renderPos.x / texelSize) * texelSize;
    const snapZ = Math.round(vehicle.renderPos.z / texelSize) * texelSize;
    sunLight.target.position.set(snapX, 0, snapZ);
    sunLight.position.set(
      snapX + preset.sunDir.x * 110,
      preset.sunDir.y * 110,
      snapZ + preset.sunDir.z * 110
    );

    renderer.render(scene, cameraRig.camera);

    // 5) Instrument Cluster & Audio
    fpsAccum += frameDt;
    fpsFrames++;
    if (fpsAccum >= 0.45) {
      currentFps = Math.round(fpsFrames / fpsAccum);
      fpsAccum = 0;
      fpsFrames = 0;
    }

    if (started) {
      cluster.render(t, currentFps);
      carModel.updateCockpitScreen(frameDt, t, DRIVE_MODES[vehicle.modeIndex].label);
      audio.update(t);
    }
  };

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Wusper Bay Proving Ground init failed:', err);
  const st = document.getElementById('loading-status');
  if (st) st.textContent = '載入發生錯誤，請重新整理頁面。';
});
