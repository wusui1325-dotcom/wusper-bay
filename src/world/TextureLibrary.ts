import * as THREE from 'three';

export interface PBRMaterialSet {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
}

export type TimeOfDay = 'afternoon' | 'midday' | 'dusk';

export class TextureLibrary {
  private loader = new THREE.TextureLoader();
  private maxAniso: number;
  private pmrem: THREE.PMREMGenerator;

  public skyTextures: Record<TimeOfDay, THREE.Texture> = {} as Record<TimeOfDay, THREE.Texture>;
  public envMaps: Record<TimeOfDay, THREE.Texture> = {} as Record<TimeOfDay, THREE.Texture>;
  public pbrSets: Record<string, PBRMaterialSet> = {};

  constructor(renderer: THREE.WebGLRenderer) {
    this.maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
  }

  private loadTex(url: string, isSRGB: boolean, wrap = true): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => {
      this.loader.load(
        url,
        (tex) => {
          tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          if (wrap) {
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
          }
          tex.anisotropy = this.maxAniso;
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        reject
      );
    });
  }

  public async loadAll(onProgress?: (ratio: number, label: string) => void): Promise<void> {
    const pbrNames = [
      'asphalt',
      'sidewalk',
      'concrete_wall',
      'terrain',
      'roof',
      'facade_glass',
      'facade_dark_glass',
      'facade_limestone',
      'facade_brick',
      'facade_marina',
      'facade_modern_concrete',
      'facade_storefront',
    ];

    const skyKeys: TimeOfDay[] = ['afternoon', 'midday', 'dusk'];
    const totalTasks = pbrNames.length * 3 + 2 + skyKeys.length;
    let done = 0;

    const tick = (label: string) => {
      done++;
      onProgress?.(done / totalTasks, label);
    };

    // Load sky panoramas & build PMREM IBL env maps
    await Promise.all(
      skyKeys.map(async (key) => {
        const tex = await this.loadTex(`./textures/sky_${key}.webp`, true, false);
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        this.skyTextures[key] = tex;
        this.envMaps[key] = this.pmrem.fromEquirectangular(tex).texture;
        tick('正在預計算真實天光環境貼圖...');
      })
    );

    // Load PBR texture triplets
    await Promise.all(
      pbrNames.map(async (name) => {
        const [albedo, normal, roughness] = await Promise.all([
          this.loadTex(`./textures/${name}_albedo.webp`, true).then((t) => {
            tick('正在載入建築與路面 PBR 材質...');
            return t;
          }),
          this.loadTex(`./textures/${name}_normal.webp`, false).then((t) => {
            tick('正在載入法線貼圖...');
            return t;
          }),
          this.loadTex(`./textures/${name}_roughness.webp`, false).then((t) => {
            tick('正在載入粗糙度貼圖...');
            return t;
          }),
        ]);
        this.pbrSets[name] = { albedo, normal, roughness };
      })
    );

    // Load architectural color variants sharing matching normal/roughness
    const [marinaSage, sandstone] = await Promise.all([
      this.loadTex('./textures/facade_marina_sage_albedo.webp', true).then((t) => {
        tick('正在載入舊金山聯排建築材質...');
        return t;
      }),
      this.loadTex('./textures/facade_sandstone_albedo.webp', true).then((t) => {
        tick('正在載入砂岩建築材質...');
        return t;
      }),
    ]);

    this.pbrSets['facade_marina_sage'] = {
      albedo: marinaSage,
      normal: this.pbrSets['facade_marina'].normal,
      roughness: this.pbrSets['facade_marina'].roughness,
    };
    this.pbrSets['facade_sandstone'] = {
      albedo: sandstone,
      normal: this.pbrSets['facade_limestone'].normal,
      roughness: this.pbrSets['facade_limestone'].roughness,
    };
  }

  public createPBRMaterial(
    key: string,
    opts: {
      roughness?: number;
      metalness?: number;
      envMapIntensity?: number;
      normalScale?: number;
      color?: number;
      repeatX?: number;
      repeatY?: number;
    } = {}
  ): THREE.MeshStandardMaterial {
    const set = this.pbrSets[key];
    const useClone = opts.repeatX !== undefined || opts.repeatY !== undefined;
    const rx = opts.repeatX ?? 1;
    const ry = opts.repeatY ?? 1;

    const getTex = (t: THREE.Texture, isSRGB: boolean) => {
      if (!useClone) return t;
      const c = t.clone();
      c.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      c.repeat.set(rx, ry);
      c.needsUpdate = true;
      return c;
    };

    const ns = opts.normalScale ?? 1.0;
    return new THREE.MeshStandardMaterial({
      map: getTex(set.albedo, true),
      normalMap: getTex(set.normal, false),
      normalScale: new THREE.Vector2(ns, ns),
      roughnessMap: getTex(set.roughness, false),
      roughness: opts.roughness ?? 1.0,
      metalness: opts.metalness ?? 0.05,
      envMapIntensity: opts.envMapIntensity ?? 1.0,
      color: opts.color !== undefined ? new THREE.Color(opts.color) : new THREE.Color(0xffffff),
    });
  }
}
