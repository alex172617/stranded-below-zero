/**
 * Procedural sky dome: atmospheric gradient, sun glow, animated fbm cloud
 * layer whose coverage/darkness follow the weather, stars, aurora curtains on
 * clear subarctic nights, and lightning flashes.
 */
import * as THREE from 'three';
import { shared } from '../rendering/Shared';

export class Sky {
  readonly mesh: THREE.Mesh;
  readonly uniforms = {
    uSunDir: { value: new THREE.Vector3(0.3, 0.4, -0.8).normalize() },
    uZenith: { value: new THREE.Color(0x5d7690) },
    uHorizon: { value: new THREE.Color(0xa9b4b8) },
    uSunColor: { value: new THREE.Color(0xffe2b8) },
    uCloudCover: { value: 0.7 },
    uCloudDark: { value: 0.3 },
    uTime: shared.uTime,
    uFlash: shared.uFlash,
    uWind: shared.uWind,
    uNight: { value: 0 },
    /** Aurora strength 0..1 (dark, clear sky only). */
    uAurora: { value: 0 },
    /** Scene fog color, and how far the sky is drawn into it (falling snow). */
    uFogColor: { value: new THREE.Color(0xc4ccd6) },
    uSkyFog: { value: 0 },
  };

  constructor() {
    const geo = new THREE.SphereGeometry(2600, 48, 24);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir; uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSunColor;
        uniform float uCloudCover; uniform float uCloudDark; uniform float uTime; uniform float uFlash;
        uniform vec2 uWind; uniform float uNight; uniform float uAurora; uniform vec3 uFogColor; uniform float uSkyFog;
        varying vec3 vDir;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float n(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
        float fbm(vec2 p){ float s=0.0, a=0.5; for(int i=0;i<6;i++){ s+=a*n(p); p*=2.03; a*=0.5; } return s; }
        void main() {
          vec3 d = normalize(vDir);
          float y = max(d.y, -0.2);
          vec3 col = mix(uHorizon, uZenith, pow(clamp(y, 0.0, 1.0), 0.55));
          float sd = max(dot(d, normalize(uSunDir)), 0.0);
          col += uSunColor * (pow(sd, 6.0) * 0.35 + pow(sd, 64.0) * 0.6) * (1.0 - uCloudCover * 0.7);
          // Cloud layer projected on a plane
          float cover = 0.0;
          if (d.y > -0.05) {
            vec2 cp = d.xz / (d.y + 0.12) * 1.4 + uWind * uTime * 0.012;
            float c = fbm(cp * 0.9);
            float c2 = fbm(cp * 2.7 + 5.0);
            cover = smoothstep(1.0 - uCloudCover - 0.05, 1.0 - uCloudCover + 0.45, c * 0.75 + c2 * 0.35);
            vec3 cloudLit = mix(uHorizon * 1.05, uSunColor * 0.9 + uHorizon * 0.3, pow(sd, 3.0) * 0.5);
            vec3 cloudCol = mix(cloudLit, cloudLit * (0.35 + 0.25 * c2), uCloudDark);
            cloudCol *= 0.85 + 0.15 * smoothstep(0.0, 0.4, d.y);
            col = mix(col, cloudCol, cover * smoothstep(-0.05, 0.12, d.y));
          }
          // Stars through gaps in the cloud on clear winter nights
          if (uNight > 0.55 && d.y > 0.0) {
            vec2 cell = floor(vec2(atan(d.z, d.x) * 260.0, asin(clamp(d.y, -1.0, 1.0)) * 260.0));
            float sv = h(cell);
            float star = smoothstep(0.9968, 1.0, sv) * (0.5 + 0.5 * sin(uTime * (1.0 + sv * 3.0) + sv * 40.0));
            col += vec3(0.85, 0.9, 1.0) * star * 1.4 * smoothstep(0.55, 0.95, uNight) * (1.0 - cover) * smoothstep(0.02, 0.25, d.y);
          }
          // Aurora: curtains along a slowly drifting arc across the northern sky.
          // Projected on a high plane, a curtain's lower edge is the far (northern)
          // edge and its rays reach up toward the zenith.
          if (uAurora > 0.001 && d.y > 0.02) {
            vec2 q = d.xz / max(d.y, 0.06);
            float n = -q.y;
            float wave = 0.45 * sin(q.x * 0.55 + uTime * 0.018) + 0.2 * sin(q.x * 1.7 - uTime * 0.03 + 1.3);
            float yy = (1.7 + wave) - n;
            float edge = smoothstep(-0.06, 0.03, yy);
            float glow = edge * exp(-max(yy, 0.0) * 1.15);
            // Rays follow vertical field lines, which project to lines through the zenith,
            // so they vary with azimuth, not with plane position.
            float az = atan(q.x, -q.y);
            float rays = 0.35 + 0.65 * fbm(vec2(az * 9.0 + wave * 2.0, uTime * 0.04));
            rays *= 0.65 + 0.35 * sin(az * 70.0 + uTime * 0.25 + rays * 5.0);
            vec3 ac = mix(vec3(0.22, 1.0, 0.55), vec3(0.55, 0.3, 0.85), smoothstep(0.4, 1.6, yy));
            float a = glow * rays * uAurora * (1.0 - cover) * smoothstep(0.02, 0.14, d.y);
            col += ac * a * 0.55;
          }
          // horizon haze
          col = mix(col, uHorizon, smoothstep(0.25, 0.0, abs(d.y)) * 0.6);
          // In falling snow the sky closes in: it fades into the fog color, fully at the horizon.
          col = mix(col, uFogColor, uSkyFog * (0.55 + 0.45 * smoothstep(0.7, 0.0, d.y)));
          col += vec3(0.75, 0.8, 1.0) * uFlash * (0.6 + 0.4 * smoothstep(-0.1, 0.5, d.y));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  follow(cam: THREE.Vector3) {
    this.mesh.position.copy(cam);
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
