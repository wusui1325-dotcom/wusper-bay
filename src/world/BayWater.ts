import * as THREE from 'three';
import { WATER_LEVEL } from './RoadNetwork';

export class BayWater {
  public mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;

  constructor(skyTexture: THREE.Texture, sunDir: THREE.Vector3, fogColor: THREE.Color, fogDensity: number) {
    const geom = new THREE.PlaneGeometry(5400, 5400, 1, 1);
    geom.rotateX(-Math.PI / 2);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSkyMap: { value: skyTexture },
        uSunDir: { value: sunDir.clone().normalize() },
        uSunColor: { value: new THREE.Color(0xfff1d6) },
        uDeepColor: { value: new THREE.Color(0x142a36) },
        uShallowColor: { value: new THREE.Color(0x284b54) },
        uFogColor: { value: fogColor.clone() },
        uFogDensity: { value: fogDensity },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D uSkyMap;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;

        varying vec3 vWorldPos;
        const float PI = 3.14159265359;

        vec2 waveGrad(vec2 p, float t) {
          vec2 g = vec2(0.0);
          vec2 d1 = normalize(vec2(0.85, 0.52));
          g += d1 * cos(dot(p, d1) * 0.14 + t * 0.85) * 0.045;
          vec2 d2 = normalize(vec2(-0.42, 0.91));
          g += d2 * cos(dot(p, d2) * 0.23 - t * 1.12) * 0.036;
          vec2 d3 = normalize(vec2(0.71, -0.70));
          g += d3 * cos(dot(p, d3) * 0.58 + t * 1.75) * 0.028;
          vec2 d4 = normalize(vec2(-0.88, -0.47));
          g += d4 * cos(dot(p, d4) * 1.35 + t * 2.45) * 0.022;
          vec2 d5 = normalize(vec2(0.25, 0.97));
          g += d5 * cos(dot(p, d5) * 2.65 - t * 3.10) * 0.015;
          return g;
        }

        vec3 sampleEquirect(vec3 dir) {
          vec3 d = normalize(dir);
          float u = atan(d.z, d.x) / (2.0 * PI) + 0.5;
          float v = asin(clamp(d.y, -1.0, 1.0)) / PI + 0.5;
          return texture2D(uSkyMap, vec2(u, v)).rgb;
        }

        void main() {
          vec3 V = normalize(cameraPosition - vWorldPos);
          float dist = length(cameraPosition - vWorldPos);

          float rippleAtten = 1.0 / (1.0 + dist * 0.0022);
          vec2 g = waveGrad(vWorldPos.xz, uTime) * (0.35 + 0.65 * rippleAtten);
          vec3 N = normalize(vec3(-g.x, 1.0, -g.y));

          float NdotV = max(dot(N, V), 0.001);
          float F0 = 0.024;
          float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 4.5);

          vec3 R = reflect(-V, N);
          R.y = max(R.y, 0.02);
          vec3 skyRefl = sampleEquirect(R);

          // Natural shallow coastal turquoise-slate glow near peninsula cove
          float coveDist = length(vWorldPos.xz - vec2(120.0, -60.0));
          float shallowMix = exp(-max(0.0, coveDist - 180.0) * 0.0035);
          vec3 waterBody = mix(uDeepColor, uShallowColor, shallowMix);

          float sunUp = max(uSunDir.y, 0.04);
          waterBody *= (0.45 + 0.85 * sunUp);

          vec3 col = mix(waterBody, skyRefl * 0.96, clamp(fresnel * 1.15, 0.08, 0.94));

          vec3 H = normalize(uSunDir + V);
          float specTight = pow(max(dot(N, H), 0.0), 380.0) * 2.4;
          float specBroad = pow(max(dot(N, H), 0.0), 42.0) * 0.22;
          col += uSunColor * (specTight + specBroad) * smoothstep(0.02, 0.14, uSunDir.y);

          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.mesh = new THREE.Mesh(geom, this.material);
    this.mesh.position.set(350, WATER_LEVEL, -60);
    this.mesh.receiveShadow = false;
  }

  public update(dt: number): void {
    this.material.uniforms.uTime.value += dt;
  }

  public setLighting(
    skyTexture: THREE.Texture,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number,
    deepHex: number,
    shallowHex: number
  ): void {
    this.material.uniforms.uSkyMap.value = skyTexture;
    this.material.uniforms.uSunDir.value.copy(sunDir).normalize();
    this.material.uniforms.uSunColor.value.copy(sunColor);
    this.material.uniforms.uFogColor.value.copy(fogColor);
    this.material.uniforms.uFogDensity.value = fogDensity;
    this.material.uniforms.uDeepColor.value.setHex(deepHex);
    this.material.uniforms.uShallowColor.value.setHex(shallowHex);
  }
}
