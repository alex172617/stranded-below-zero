/**
 * River surface: a ribbon mesh following the authored centerline with an
 * animated, flow-aligned normal field, depth-based color and transparency,
 * sky reflections via the scene environment, rain ripples, and (winter)
 * snow-covered shelf ice along the shallow margins around an open lead.
 */
import * as THREE from 'three';
import { Noise2D } from '../core/Noise';
import { riverHalfWidth, riverLevel, riverX, riverDX } from './Layout';
import type { HeightField } from './Terrain';
import { shared } from '../rendering/Shared';

/** Tileable normal map from periodic noise, generated at load. */
function waterNormalTexture(seed: number): THREE.DataTexture {
  const N = 256;
  const nz = new Noise2D(seed);
  const h = new Float32Array(N * N);
  // Periodic noise: sample a torus in 4D via two 2D noises.
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const b = (j / N) * Math.PI * 2;
      let v = 0;
      let amp = 1;
      for (let o = 0; o < 4; o++) {
        const f = 1.2 * Math.pow(2, o);
        v += amp * nz.noise(Math.cos(a) * f + Math.sin(b) * f * 0.7 + o * 13, Math.sin(a) * f + Math.cos(b) * f * 0.7 - o * 7);
        amp *= 0.5;
      }
      h[j * N + i] = v;
    }
  }
  const data = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const hl = h[j * N + ((i - 1 + N) % N)];
      const hr = h[j * N + ((i + 1) % N)];
      const hd = h[((j - 1 + N) % N) * N + i];
      const hu = h[((j + 1) % N) * N + i];
      const n = new THREE.Vector3((hl - hr) * 2.2, (hd - hu) * 2.2, 1).normalize();
      const o = (j * N + i) * 4;
      data[o] = (n.x * 0.5 + 0.5) * 255;
      data[o + 1] = (n.y * 0.5 + 0.5) * 255;
      data[o + 2] = (n.z * 0.5 + 0.5) * 255;
      data[o + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

export class River {
  readonly mesh: THREE.Mesh;
  readonly uniforms = {
    uRain: { value: 0 },
    tWaterNormal: { value: null as THREE.Texture | null },
  };

  /**
   * @param ground surface height, including the land beyond the detailed terrain
   * @param extent the river is drawn for |z| up to this; past ~600 m it is frozen over
   */
  constructor(hf: HeightField, seed: number, ground: (x: number, z: number) => number = (x, z) => hf.height(x, z), extent = hf.half) {
    const zs: number[] = [];
    for (let z = -extent; z <= extent; z += z * z < hf.half * hf.half ? 2 : 4) zs.push(z);
    const across = 14;
    const pos: number[] = [];
    const uv: number[] = [];
    const depth: number[] = [];
    const idx: number[] = [];
    for (let k = 0; k < zs.length; k++) {
      const z = zs[k];
      const cx = riverX(z);
      const slope = riverDX(z);
      const nl = Math.sqrt(1 + slope * slope);
      const px = 1 / nl; // perpendicular (x,z) to the flow direction (slope,1)
      const pz = -slope / nl;
      const hw = riverHalfWidth(z) + 2.2;
      const L = riverLevel(z);
      for (let a = 0; a <= across; a++) {
        const u = (a / across) * 2 - 1;
        const x = cx + px * u * hw;
        const zz = z + pz * u * hw;
        pos.push(x, L, zz);
        uv.push(u, z);
        depth.push(Math.max(0, L - ground(x, zz)));
      }
    }
    for (let k = 0; k < zs.length - 1; k++) {
      for (let a = 0; a < across; a++) {
        const i0 = k * (across + 1) + a;
        const i1 = i0 + across + 1;
        idx.push(i0, i1, i0 + 1, i1, i1 + 1, i0 + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('depth', new THREE.Float32BufferAttribute(depth, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    this.uniforms.tWaterNormal.value = waterNormalTexture(seed + 77);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x14242a, // cold, dark winter water
      roughness: 0.06,
      metalness: 0,
      transparent: true,
      envMapIntensity: 1.0,
    });
    const U = this.uniforms;
    mat.onBeforeCompile = (s) => {
      s.uniforms.uTime = shared.uTime;
      s.uniforms.uRain = U.uRain;
      s.uniforms.tWaterNormal = U.tWaterNormal;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float depth;\nvarying float vDepth;\nvarying vec2 vRUv;\nvarying vec3 vRWorld;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDepth = depth; vRUv = uv; vRWorld = (modelMatrix * vec4(position,1.0)).xyz;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uTime; uniform float uRain; uniform sampler2D tWaterNormal;
          varying float vDepth; varying vec2 vRUv; varying vec3 vRWorld;
          float rHash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
          // Shelf ice grows out from the banks over shallow water; fast deep water stays open.
          float shelfIce(){
            float n = texture2D(tWaterNormal, vRWorld.xz * 0.045).z + texture2D(tWaterNormal, vRWorld.xz * 0.21).z * 0.5;
            // Over shallow water, and in a band along each bank with a ragged edge to the lead.
            float shallow = smoothstep(0.26, 0.16, vDepth + (n - 0.75) * 0.22);
            float bank = smoothstep(0.6, 0.72, abs(vRUv.x) + (n - 0.75) * 0.25);
            // Downstream and upstream of the valley the river is frozen right across.
            float frozen = smoothstep(480.0, 760.0, abs(vRUv.y) + (n - 0.75) * 80.0);
            return max(max(shallow, bank), frozen);
          }
          // Expanding rain ripple rings on a jittered grid
          vec2 rainRipple(vec2 p){
            vec2 cell = floor(p); vec2 f = fract(p);
            vec2 acc = vec2(0.0);
            for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
              vec2 c = cell + vec2(i,j);
              float h = rHash(c);
              vec2 center = vec2(i,j) + vec2(rHash(c+3.1), rHash(c+7.7));
              float t = fract(uTime * 1.3 + h);
              vec2 d = f - center; float r = length(d);
              float ring = sin((r - t * 0.9) * 40.0) * smoothstep(0.08, 0.0, abs(r - t * 0.9)) * (1.0 - t);
              acc += normalize(d + 1e-4) * ring;
            }
            return acc;
          }`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `{
            float speed = 1.1 * (1.0 - abs(vRUv.x) * 0.6);
            vec2 flowUv = vec2(vRUv.x * 3.0, vRUv.y * 0.22);
            vec3 n1 = texture2D(tWaterNormal, flowUv * 0.9 + vec2(0.0, -uTime * speed * 0.18)).xyz * 2.0 - 1.0;
            vec3 n2 = texture2D(tWaterNormal, flowUv * 2.3 + vec2(0.37, -uTime * speed * 0.41)).xyz * 2.0 - 1.0;
            vec3 n3 = texture2D(tWaterNormal, vRWorld.xz * 0.9 + vec2(uTime * 0.03, -uTime * 0.6)).xyz * 2.0 - 1.0;
            vec2 nxy = n1.xy * 0.55 + n2.xy * 0.35 + n3.xy * 0.18 * (0.4 + clamp(1.2 - vDepth, 0.0, 1.0));
            nxy += rainRipple(vRWorld.xz * 1.6) * 0.35 * uRain;
            nxy *= 1.0 - shelfIce();
            vec3 wn = normalize(vec3(nxy.x, 1.0, nxy.y));
            normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
          }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.8, shelfIce() * smoothstep(0.0, 0.03, vDepth));`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float dk = clamp(vDepth / 1.6, 0.0, 1.0);
          vec3 shallow = vec3(0.30, 0.33, 0.26);
          vec3 deep = vec3(0.04, 0.085, 0.075);
          diffuseColor.rgb = mix(shallow, deep, dk);
          // whitewater where it is shallow and fast
          float foam = smoothstep(0.35, 0.0, vDepth) * smoothstep(0.55, 0.9, texture2D(tWaterNormal, vec2(vRUv.x * 5.0, vRUv.y * 0.6 - uTime * 0.9)).z);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.78, 0.76), foam * 0.45);
          diffuseColor.a = mix(0.35, 0.94, smoothstep(0.0, 0.9, vDepth)) * smoothstep(0.0, 0.06, vDepth);
          float iceK = shelfIce() * smoothstep(0.0, 0.03, vDepth);
          // Snow-covered ice, with a gray-blue rim of bare ice at the edge of the lead.
          float rim = smoothstep(0.0, 0.35, iceK) * (1.0 - smoothstep(0.35, 0.8, iceK));
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.82, 0.86, 0.9), vec3(0.45, 0.55, 0.6), rim), iceK);
          diffuseColor.a = mix(diffuseColor.a, 1.0, iceK);`,
        );
    };
    mat.customProgramCacheKey = () => 'river-v4-ice';
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 2;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.uniforms.tWaterNormal.value?.dispose();
  }
}
