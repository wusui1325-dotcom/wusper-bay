import './styles.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

import { TextureLibrary, TimeOfDay } from './world/TextureLibrary';
import { RoadNetwork } from './world/RoadNetwork';
import { PeninsulaBuilder } from './world/PeninsulaBuilder';
import { HeroArchitecture } from './world/HeroArchitecture';
import { BayWater } from './world/BayWater';
import { TrafficSystem } from './world/TrafficSystem';
import { CarController } from './vehicle/CarController';
import { CarAudio } from './audio/CarAudio';
import { CameraRig } from './camera/CameraRig';
import { Controls } from './ui/Controls';
import { Minimap } from './ui/Minimap';

interface LightingPreset {
  id: TimeOfDay;
  label: string;
  sunDir: THREE.Vector3;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogDensity: number;
  exposure: number;
  envIntensity: number;
  waterDeep: number;
  waterShallow: number;
  isDusk: boolean;
}

const LIGHTING_PRESETS: LightingPreset[] = [
  {
    id: 'afternoon',
    label: '午後',
    sunDir: new THREE.Vector3(-0.74, 0.42, 0.52).normalize(),
    sunColor: 0xffe4be,
    sunIntensity: 3.15,
    hemiSky: 0x9ab8d4,
    hemiGround: 0x5c5347,
    hemiIntensity: 0.92,
    fogColor: 0xc2ccd4,
    fogDensity: 0.00050,
    exposure: 1.04,
    envIntensity: 1.05,
    waterDeep: 0x162d38,
    waterShallow: 0x2b4e57,
    isDusk: false,
  },
  {
    id: 'midday',
    label: '正午',
    sunDir: new THREE.Vector3(-0.34, 0.88, 0.33).normalize(),
    sunColor: 0xfffaf2,
    sunIntensity: 3.4,
    hemiSky: 0xb6d0e8,
    hemiGround: 0x67635c,
    hemiIntensity: 1.05,
    fogColor: 0xc9d7e3,
    fogDensity: 0.00042,
    exposure: 1.0,
    envIntensity: 1.12,
    waterDeep: 0x153344,
    waterShallow: 0x2c5c69,
    isDusk: false,
  },
  {
    id: 'dusk',
    label: '暮色',
    sunDir: new THREE.Vector3(-0.88, 0.12, 0.45).normalize(),
    sunColor: 0xe89c68,
    sunIntensity: 1.25,
    hemiSky: 0x556c8a,
    hemiGround: 0x25282e,
    hemiIntensity: 0.72,
    fogColor: 0x455264,
    fogDensity: 0.00066,
    exposure: 0.98,
    envIntensity: 0.75,
    waterDeep: 0x0d1a26,
    waterShallow: 0x192d3b,
    isDusk: true,
  },
];

// Subtle real-world photographic contrast & natural optical vignette shader
const FilmGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 0.24 },
    uContrast: { value: 1.05 },
    uSaturation: { value: 0.96 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uContrast;
    uniform float uSaturation;
    varying vec2 vUv;

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 c = tex.rgb;
      float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(luma), c, uSaturation);
      c = (c - 0.5) * uContrast + 0.5;
      c = max(c, 0.0);
      vec2 d = (vUv - 0.5) * vec2(1.12, 1.0);
      float vig = 1.0 - dot(d, d) * uVignette;
      c *= clamp(vig, 0.74, 1.0);
      gl_FragColor = vec4(c, tex.a);
    }
  `,
};

async function bootstrap() {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const loadingOverlay = document.getElementById('loading-overlay')!;
  const loadingBar = document.getElementById('loading-bar')!;
  const loadingStatus = document.getElementById('loading-status')!;
  const startBtn = document.getElementById('start-drive-btn')!;
  const hudRoot = document.getElementById('hud-root')!;

  const setProgress = (pct: number, text: string) => {
    loadingBar.style.width = `${Math.max(4, Math.min(100, Math.round(pct * 100)))}%`;
    loadingStatus.textContent = text;
  };

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    stencil: false,
  });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = LIGHTING_PRESETS[0].exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2(LIGHTING_PRESETS[0].fogColor, LIGHTING_PRESETS[0].fogDensity);
  scene.fog = fog;

  const sunLight = new THREE.DirectionalLight(LIGHTING_PRESETS[0].sunColor, LIGHTING_PRESETS[0].sunIntensity);
  sunLight.castShadow = true;
  const shadowRes = 2048;
  sunLight.shadow.mapSize.set(shadowRes, shadowRes);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 480;
  const shadowSpan = 96;
  sunLight.shadow.camera.left = -shadowSpan;
  sunLight.shadow.camera.right = shadowSpan;
  sunLight.shadow.camera.top = shadowSpan;
  sunLight.shadow.camera.bottom = -shadowSpan;
  sunLight.shadow.bias = -0.00035;
  sunLight.shadow.normalBias = 0.035;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(
    LIGHTING_PRESETS[0].hemiSky,
    LIGHTING_PRESETS[0].hemiGround,
    LIGHTING_PRESETS[0].hemiIntensity
  );
  scene.add(hemiLight);

  const cameraRig = new CameraRig(window.innerWidth / window.innerHeight);
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(dpr);
  composer.setSize(window.innerWidth, window.innerHeight);

  const renderPass = new RenderPass(scene, cameraRig.camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.15,
    0.35,
    0.94
  );
  const gradePass = new ShaderPass(FilmGradeShader);
  const outputPass = new OutputPass();

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(gradePass);
  composer.addPass(outputPass);

  // 1) Load AI-generated PBR Textures & Coastal Sky IBL Panoramas
  const texLib = new TextureLibrary(renderer);
  await texLib.loadAll((ratio, label) => {
    setProgress(ratio * 0.48, label);
  });

  // 2) Build Handcrafted Coastal Peninsula, Spline Roads, Tunnel, Cable-Stayed Bridge & Sculpted 3D Landmarks
  setProgress(0.54, '正在雕琢海岸半島地形、斜張大橋與穿山隧道...');
  const roadNet = new RoadNetwork();
  const peninsula = new PeninsulaBuilder(texLib, roadNet);
  scene.add(peninsula.build());

  setProgress(0.62, '正在建構手工精修立體建築地標與遊艇碼頭...');
  const heroArch = new HeroArchitecture(texLib, roadNet);
  scene.add(heroArch.buildAll());

  const bayWater = new BayWater(
    texLib.skyTextures.afternoon,
    LIGHTING_PRESETS[0].sunDir,
    new THREE.Color(LIGHTING_PRESETS[0].fogColor),
    LIGHTING_PRESETS[0].fogDensity
  );
  scene.add(bayWater.mesh);

  const traffic = new TrafficSystem(roadNet);
  scene.add(traffic.root);

  // 3) Load High-Precision Tesla Model 3 Highland GLB with Pacejka Rigid-Body Physics
  const audio = new CarAudio();
  const car = new CarController(scene, roadNet, audio);
  setProgress(0.68, '正在解碼高精度 Tesla Model 3 車模...');
  await car.loadModel((pct) => {
    setProgress(0.68 + pct * 0.29, '正在解碼高精度 Tesla Model 3 車模...');
  });

  let timeIndex = 0;
  const applyLighting = (idx: number) => {
    timeIndex = ((idx % LIGHTING_PRESETS.length) + LIGHTING_PRESETS.length) % LIGHTING_PRESETS.length;
    const p = LIGHTING_PRESETS[timeIndex];
    scene.background = texLib.skyTextures[p.id];
    scene.environment = texLib.envMaps[p.id];
    scene.environmentIntensity = p.envIntensity;

    sunLight.color.setHex(p.sunColor);
    sunLight.intensity = p.sunIntensity;
    hemiLight.color.setHex(p.hemiSky);
    hemiLight.groundColor.setHex(p.hemiGround);
    hemiLight.intensity = p.hemiIntensity;

    fog.color.setHex(p.fogColor);
    fog.density = p.fogDensity;
    renderer.toneMappingExposure = p.exposure;

    bayWater.setLighting(
      texLib.skyTextures[p.id],
      p.sunDir,
      new THREE.Color(p.sunColor),
      new THREE.Color(p.fogColor),
      p.fogDensity,
      p.waterDeep,
      p.waterShallow
    );
    peninsula.setDuskLights(p.isDusk);
    heroArch.setDuskState(p.isDusk);
    car.setHeadlights(p.isDusk);
    document.getElementById('lbl-time')!.textContent = p.label;
    document.getElementById('btn-lights')!.classList.toggle('active', car.headlightsOn);
  };
  applyLighting(0);

  const speedValEl = document.getElementById('speed-val')!;
  const gearValEl = document.getElementById('gear-val')!;
  const powerFillEl = document.getElementById('power-bar-fill')!;
  const elevValEl = document.getElementById('elev-val')!;
  const fpsValEl = document.getElementById('fps-val')!;
  const districtEnEl = document.getElementById('district-en')!;
  const districtZhEl = document.getElementById('district-zh')!;
  const lblCamera = document.getElementById('lbl-camera')!;
  const lblPaint = document.getElementById('lbl-paint')!;
  const paintSwatch = document.getElementById('paint-swatch')!;
  const btnLights = document.getElementById('btn-lights')!;
  const btnAudio = document.getElementById('btn-audio')!;
  const lblAudio = document.getElementById('lbl-audio')!;

  const minimap = new Minimap(roadNet);

  const controls = new Controls(canvas, {
    onUserGesture: () => audio.init(),
    onCycleCamera: () => {
      const m = cameraRig.cycleMode();
      lblCamera.textContent = m.label;
    },
    onCycleTime: () => applyLighting(timeIndex + 1),
    onCyclePaint: () => {
      const p = car.applyPaint(car.paintIndex + 1);
      lblPaint.textContent = p.name;
      paintSwatch.style.background = p.hex;
    },
    onToggleLights: () => {
      car.setHeadlights(!car.headlightsOn);
      btnLights.classList.toggle('active', car.headlightsOn);
    },
    onToggleAudio: () => {
      audio.init();
      audio.setEnabled(!audio.enabled);
      btnAudio.classList.toggle('active', !audio.enabled);
      lblAudio.textContent = audio.enabled ? '音效' : '靜音';
    },
    onResetCar: () => car.reset(),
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

  setProgress(1.0, '就緒 — 歡迎來到舊金山海岸半島');
  startBtn.classList.remove('hidden');

  let started = false;
  const enterGame = () => {
    if (started) return;
    started = true;
    audio.init();
    loadingOverlay.classList.add('fade-out');
    hudRoot.classList.remove('hidden');
    setTimeout(() => loadingOverlay.classList.add('hidden'), 480);
  };
  startBtn.addEventListener('click', enterGame);

  const handleResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    cameraRig.camera.aspect = w / h;
    cameraRig.camera.updateProjectionMatrix();
    const curDpr = Math.min(window.devicePixelRatio || 1, 2.0);
    renderer.setPixelRatio(curDpr);
    renderer.setSize(w, h);
    composer.setPixelRatio(curDpr);
    composer.setSize(w, h);
  };
  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', () => setTimeout(handleResize, 120));

  let lastTime = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;
  let minimapTick = 0;

  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    const input = started ? controls.getInput() : { steer: 0, throttle: 0, brake: 0, handbrake: false };
    car.update(dt, input, scene);
    traffic.update(dt, car.position);
    bayWater.update(dt);
    cameraRig.update(dt, car);

    const preset = LIGHTING_PRESETS[timeIndex];
    const texelSize = (shadowSpan * 2) / shadowRes;
    const snapX = Math.round(car.position.x / texelSize) * texelSize;
    const snapZ = Math.round(car.position.z / texelSize) * texelSize;
    sunLight.target.position.set(snapX, car.position.y, snapZ);
    sunLight.position.set(
      snapX + preset.sunDir.x * 210,
      car.position.y + preset.sunDir.y * 210,
      snapZ + preset.sunDir.z * 210
    );

    composer.render();

    if (started) {
      speedValEl.textContent = Math.round(car.speedKmh).toString();
      gearValEl.textContent = car.gear;
      // Show live real-time lateral G-force & elevation!
      const latG = Math.abs(car.lateralG);
      elevValEl.textContent = latG > 0.12 ? `${latG.toFixed(2)} G` : `${Math.max(0, Math.round(car.position.y))} m`;

      const pwr = car.powerOutput;
      if (pwr >= 0) {
        powerFillEl.classList.remove('regen');
        powerFillEl.style.left = '50%';
        powerFillEl.style.width = `${(pwr * 50).toFixed(1)}%`;
      } else {
        powerFillEl.classList.add('regen');
        const w = Math.min(50, Math.abs(pwr) * 50);
        powerFillEl.style.left = `${(50 - w).toFixed(1)}%`;
        powerFillEl.style.width = `${w.toFixed(1)}%`;
      }

      minimapTick++;
      if (minimapTick % 2 === 0) {
        const distInfo = roadNet.getDistrictAt(car.position.x, car.position.z);
        districtEnEl.textContent = distInfo.en;
        districtZhEl.textContent = distInfo.zh;
        minimap.render(car.position.x, car.position.z, car.heading, traffic.cars);
      }
    }

    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.5) {
      fpsValEl.textContent = `${Math.round(fpsFrames / fpsAccum)} FPS`;
      fpsAccum = 0;
      fpsFrames = 0;
    }
  };

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Wusper Bay init failed:', err);
  const st = document.getElementById('loading-status');
  if (st) st.textContent = '載入發生錯誤，請重新整理頁面。';
});
