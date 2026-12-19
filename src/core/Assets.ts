/**
 * Asset loading with progress reporting and caching. All external assets are
 * CC0 (Poly Haven); see ASSETS.md. Missing assets fall back to procedural
 * textures so the game remains playable.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const BASE = `${import.meta.env.BASE_URL}assets/`;

export type ProgressFn = (fraction: number, label: string) => void;

export class Assets {
  private images = new Map<string, Promise<HTMLImageElement | null>>();
  private textures = new Map<string, THREE.Texture>();
  private gltfs = new Map<string, Promise<GLTF | null>>();
  private gltfLoader = new GLTFLoader();
  maxAnisotropy = 8;
  /** Texture resolution used when building texture arrays. */
  arraySize = 1024;
  private pending = 0;
  private done = 0;
  onProgress: ProgressFn = () => {};
  readonly failures: string[] = [];

  constructor() {
    this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
  }

  private track<T>(p: Promise<T>, label: string): Promise<T> {
    this.pending++;
    return p.finally(() => {
      this.done++;
      this.onProgress(this.done / Math.max(1, this.pending), label);
    });
  }

  image(path: string): Promise<HTMLImageElement | null> {
    let p = this.images.get(path);
    if (!p) {
      p = this.track(
        new Promise<HTMLImageElement | null>((resolve) => {
          const img = new Image();
          img.decoding = 'async';
          img.onload = () => resolve(img);
          img.onerror = () => {
            this.failures.push(path);
            resolve(null);
          };
          img.src = BASE + path;
        }),
        path,
      );
      this.images.set(path, p);
    }
    return p;
  }

  /** Loads a texture from a texture set folder (diff | nor_gl | arm). */
  async texture(set: string, map: 'diff' | 'nor_gl' | 'arm', repeat = 1): Promise<THREE.Texture> {
    const key = `${set}/${map}/${repeat}`;
    const cached = this.textures.get(key);
    if (cached) return cached;
    const img = await this.image(`textures/${set}/${map}.jpg`);
    let tex: THREE.Texture;
    if (img) {
      tex = new THREE.Texture(img);
    } else {
      tex = fallbackTexture(map);
    }
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.anisotropy = this.maxAnisotropy;
    tex.colorSpace = map === 'diff' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    this.textures.set(key, tex);
    return tex;
  }

  async pbr(set: string, repeat = 1): Promise<{ map: THREE.Texture; normalMap: THREE.Texture; armMap: THREE.Texture }> {
    const [map, normalMap, armMap] = await Promise.all([
      this.texture(set, 'diff', repeat),
      this.texture(set, 'nor_gl', repeat),
      this.texture(set, 'arm', repeat),
    ]);
    return { map, normalMap, armMap };
  }

  /** Standard PBR material from a Poly Haven texture set. ARM = AO/Rough/Metal. */
  async material(set: string, repeat = 1, params: THREE.MeshStandardMaterialParameters = {}): Promise<THREE.MeshStandardMaterial> {
    const t = await this.pbr(set, repeat);
    return new THREE.MeshStandardMaterial({
      map: t.map,
      normalMap: t.normalMap,
      roughnessMap: t.armMap,
      metalnessMap: t.armMap,
      aoMap: t.armMap,
      roughness: 1,
      metalness: 1,
      ...params,
    });
  }

  gltf(name: string): Promise<GLTF | null> {
    let p = this.gltfs.get(name);
    if (!p) {
      p = this.track(
        this.gltfLoader.loadAsync(`${BASE}models/${name}.glb`).catch((e) => {
          console.warn('Model failed to load', name, e);
          this.failures.push(name);
          return null;
        }),
        name,
      );
      this.gltfs.set(name, p);
    }
    return p;
  }

  /**
   * Builds a pair of texture arrays for splat-mapped terrain:
   *  albedo: RGB = base color, A = roughness
   *  normal: RG = tangent-space normal XY, B = ambient occlusion, A = 1
   */
  private arrays = new Map<string, Promise<{ albedo: THREE.DataArrayTexture; normal: THREE.DataArrayTexture }>>();

  /** Cached: building arrays is expensive and they are reused across restarts. */
  terrainArrays(sets: string[]): Promise<{ albedo: THREE.DataArrayTexture; normal: THREE.DataArrayTexture }> {
    const key = `${sets.join(',')}@${this.arraySize}`;
    let p = this.arrays.get(key);
    if (!p) {
      p = this.buildArrays(sets);
      this.arrays.set(key, p);
    }
    return p;
  }

  private async buildArrays(sets: string[]): Promise<{ albedo: THREE.DataArrayTexture; normal: THREE.DataArrayTexture }> {
    const size = this.arraySize;
    const layer = size * size * 4;
    const albedo = new Uint8Array(layer * sets.length);
    const normal = new Uint8Array(layer * sets.length);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const read = (img: HTMLImageElement | null, fallback: [number, number, number]) => {
      if (!img) {
        ctx.fillStyle = `rgb(${fallback.join(',')})`;
        ctx.fillRect(0, 0, size, size);
      } else ctx.drawImage(img, 0, 0, size, size);
      return ctx.getImageData(0, 0, size, size).data;
    };
    for (let i = 0; i < sets.length; i++) {
      const [d, n, a] = await Promise.all([
        this.image(`textures/${sets[i]}/diff.jpg`),
        this.image(`textures/${sets[i]}/nor_gl.jpg`),
        this.image(`textures/${sets[i]}/arm.jpg`),
      ]);
      const dd = read(d, [90, 75, 55]);
      albedo.set(dd, i * layer);
      const nn = read(n, [128, 128, 255]);
      normal.set(nn, i * layer);
      const aa = read(a, [255, 220, 0]);
      for (let p = 0; p < size * size; p++) {
        albedo[i * layer + p * 4 + 3] = aa[p * 4 + 1]; // roughness
        normal[i * layer + p * 4 + 2] = aa[p * 4]; // AO
        normal[i * layer + p * 4 + 3] = 255;
      }
    }
    const mk = (data: Uint8Array, srgb: boolean) => {
      const t = new THREE.DataArrayTexture(data, size, size, sets.length);
      t.format = THREE.RGBAFormat;
      t.type = THREE.UnsignedByteType;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = this.maxAnisotropy;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.needsUpdate = true;
      return t;
    };
    return { albedo: mk(albedo, true), normal: mk(normal, false) };
  }
}

function fallbackTexture(map: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 4;
  const g = c.getContext('2d')!;
  g.fillStyle = map === 'diff' ? '#6b5a45' : map === 'nor_gl' ? '#8080ff' : '#ffd000';
  g.fillRect(0, 0, 4, 4);
  return new THREE.CanvasTexture(c);
}
