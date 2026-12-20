/**
 * 3D pickup models for inventory items. Real CC0 scans where available,
 * otherwise small procedural models with physically based materials.
 */
import * as THREE from 'three';
import type { Assets } from '../core/Assets';
import { MapRenderer } from '../ui/MapRenderer';

const std = (color: number, rough = 0.6, metal = 0, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** A tall label with the text running up it (for the side of a narrow box). */
function sideLabel(text: string, bg: string, fg: string, band: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 80;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 80, 256);
  g.fillStyle = band;
  g.fillRect(0, 0, 80, 34);
  g.fillRect(0, 222, 80, 34);
  g.translate(40, 128);
  g.rotate(-Math.PI / 2);
  g.fillStyle = fg;
  g.font = '700 30px Helvetica, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function labelTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 128);
  g.fillStyle = fg;
  g.font = '700 34px Helvetica, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** The printed map as a texture, kept current when the map is drawn for a new world. */
let mapTex: THREE.CanvasTexture | null = null;
function mapTexture(): THREE.Texture {
  if (!mapTex) {
    const blank = document.createElement('canvas');
    blank.width = blank.height = 4;
    const bg = blank.getContext('2d')!;
    bg.fillStyle = '#efe9d7';
    bg.fillRect(0, 0, 4, 4);
    mapTex = new THREE.CanvasTexture(MapRenderer.print.canvas ?? blank);
    mapTex.colorSpace = THREE.SRGBColorSpace;
    mapTex.anisotropy = 8;
    MapRenderer.print.listeners.add((c) => {
      mapTex!.image = c;
      mapTex!.needsUpdate = true;
    });
  }
  return mapTex;
}

/** An open map sheet, 0.32 m square, printed side up (north toward -z), creased down the middle. */
function mapSheet(): THREE.Group {
  const W = 0.32;
  const sheet = new THREE.Group();
  const print = new THREE.MeshStandardMaterial({ map: mapTexture(), roughness: 0.92 });
  const back = std(0xe4ddc8, 0.95);
  const crease = 0.07; // each half tilts up this much (radians) from the fold
  for (const side of [-1, 1]) {
    // Half the sheet, with half the print on it.
    const geo = new THREE.PlaneGeometry(W / 2, W, 1, 6);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 0.5 + (side > 0 ? 0.5 : 0));
    // A gentle curl along its length, as paper lies.
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setZ(i, 0.004 * Math.cos((pos.getY(i) / W) * Math.PI));
    geo.computeVertexNormals();
    geo.rotateX(-Math.PI / 2);
    geo.translate((side * W) / 4, 0, 0);
    const half = new THREE.Group();
    const front = new THREE.Mesh(geo, print);
    const rear = new THREE.Mesh(geo, back);
    rear.material.side = THREE.BackSide;
    front.receiveShadow = rear.receiveShadow = true;
    front.castShadow = true;
    half.add(front, rear);
    half.rotation.z = side * crease;
    half.position.y = 0.002;
    sheet.add(half);
  }
  return sheet;
}

/** A prop built by a Python script in headless Blender (scripts/blender/items.py): a clone of its root node, casting shadows. */
async function blenderProp(assets: Assets, file: string): Promise<THREE.Object3D | null> {
  const gl = await assets.gltf(file);
  const model = gl?.scene.getObjectByName(file);
  if (!model) return null;
  const s = model.clone(true);
  s.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true;
  });
  return s;
}

export async function makeItemModel(id: string, assets: Assets): Promise<THREE.Object3D> {
  const g = new THREE.Group();
  switch (id) {
    case 'flashlight': {
      const gl = await assets.gltf('vintage_flashlight');
      if (gl) {
        const s = gl.scene.clone(true);
        const box = new THREE.Box3().setFromObject(s);
        const size = box.getSize(new THREE.Vector3());
        const k = 0.22 / Math.max(size.x, size.y, size.z);
        s.scale.setScalar(k);
        s.rotation.z = Math.PI / 2;
        s.traverse((o) => ((o as THREE.Mesh).castShadow = true));
        g.add(s);
        const b2 = new THREE.Box3().setFromObject(g);
        s.position.y -= b2.min.y;
      } else {
        const body = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.2, 12), std(0x2a2a2a, 0.4, 0.6), 0, 0.02, 0);
        body.rotation.z = Math.PI / 2;
        g.add(body);
      }
      break;
    }
    case 'compass': {
      const base = mesh(new THREE.CylinderGeometry(0.035, 0.037, 0.012, 24), std(0x2f3a30, 0.5, 0.2), 0, 0.006, 0);
      const plate = mesh(new THREE.BoxGeometry(0.06, 0.004, 0.1), std(0xd8dcd6, 0.2, 0, { transparent: true, opacity: 0.6 }), 0, 0.002, 0.02);
      const needle = mesh(new THREE.BoxGeometry(0.004, 0.003, 0.05), std(0xc0392b, 0.4), 0, 0.014, 0);
      g.add(plate, base, needle);
      break;
    }
    case 'map': {
      // The station's printed topographic map (the same print the map view shows), open, with a soft centre fold.
      g.add(mapSheet());
      break;
    }
    case 'battery': {
      // A shrink-wrapped two-pack of flashlight cells, label on the broad face.
      const dark = std(0x1d1f22, 0.35, 0.4);
      const face = new THREE.MeshStandardMaterial({ map: labelTexture('2 × D CELL', '#1d1f22', '#d9733b'), roughness: 0.4, metalness: 0.2 });
      const pack = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.034, 0.075), [dark, dark, face, face, dark, dark]);
      pack.position.y = 0.017;
      pack.castShadow = true;
      const band = mesh(new THREE.BoxGeometry(0.0745, 0.0345, 0.012), std(0xd9733b, 0.4, 0.2), 0, 0.017, 0.03);
      g.add(pack, band);
      break;
    }
    case 'water': {
      // Insulated steel water bottle (scripts/blender/items.py), standing on y = 0.
      const bp = await blenderProp(assets, 'water_bottle');
      if (bp) {
        g.add(bp);
        break;
      }
      // Fallback if the model fails to load.
      const bottle = mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.22, 16), std(0x506a76, 0.25, 0.6), 0, 0.11, 0);
      const cap = mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 12), std(0x1c1c1c, 0.5), 0, 0.235, 0);
      g.add(bottle, cap);
      break;
    }
    case 'food': {
      for (let i = 0; i < 3; i++) {
        const bar = mesh(new THREE.BoxGeometry(0.12, 0.02, 0.045), std(i === 1 ? 0x7d6a4a : 0x6b5a3e, 0.7), 0, 0.01 + i * 0.021, (i - 1) * 0.008);
        bar.rotation.y = (i - 1) * 0.15;
        g.add(bar);
      }
      break;
    }
    case 'firstaid': {
      const box = mesh(new THREE.BoxGeometry(0.22, 0.09, 0.15), std(0x2f6b45, 0.55), 0, 0.045, 0);
      const crossMat = std(0xf2f2ea, 0.5);
      const c1 = mesh(new THREE.BoxGeometry(0.07, 0.002, 0.022), crossMat, 0, 0.091, 0);
      const c2 = mesh(new THREE.BoxGeometry(0.022, 0.002, 0.07), crossMat, 0, 0.091, 0);
      g.add(box, c1, c2);
      break;
    }
    case 'blanket': {
      const b = mesh(new THREE.BoxGeometry(0.14, 0.025, 0.1), std(0xc9a85a, 0.25, 0.9), 0, 0.0125, 0);
      g.add(b);
      break;
    }
    case 'tablets': {
      const b = mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.07, 12), std(0x6c7b85, 0.4, 0.1), 0, 0.035, 0);
      const t = labelTexture('H2O TABS', '#e9e4d6', '#1f3a4d');
      const l = mesh(new THREE.CylinderGeometry(0.0225, 0.0225, 0.035, 12, 1, true), new THREE.MeshStandardMaterial({ map: t, roughness: 0.7 }), 0, 0.035, 0);
      g.add(b, l);
      break;
    }
    case 'rope': {
      const ropeMat = std(0xb5651d, 0.85);
      for (let i = 0; i < 4; i++) {
        const t = mesh(new THREE.TorusGeometry(0.16 - i * 0.008, 0.016, 8, 32), ropeMat, 0, 0.018 + i * 0.03, 0);
        t.rotation.x = Math.PI / 2;
        g.add(t);
      }
      break;
    }
    case 'fuse': {
      const body = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.07, 12), std(0xe8e4da, 0.3, 0, { transparent: true, opacity: 0.85 }), 0, 0.012, 0);
      body.rotation.z = Math.PI / 2;
      const capMat = std(0xb8b8b0, 0.3, 0.9);
      const a = mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.014, 12), capMat, -0.03, 0.012, 0);
      a.rotation.z = Math.PI / 2;
      const b = a.clone();
      b.position.x = 0.03;
      const boxm = mesh(new THREE.BoxGeometry(0.11, 0.03, 0.06), std(0x3b4a3f, 0.6), 0, 0.0, 0);
      boxm.position.y = -0.005;
      g.add(boxm, body, a, b);
      break;
    }
    case 'flare': {
      const t = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.26, 12), std(0xc0392b, 0.5), 0, 0.018, 0);
      t.rotation.z = Math.PI / 2;
      const cap = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.04, 12), std(0xe9e4d6, 0.5), 0.13, 0.018, 0);
      cap.rotation.z = Math.PI / 2;
      g.add(t, cap);
      break;
    }
    case 'parka': {
      // Folded down parka: quilted body with a fur-less hood roll on top.
      const shell = std(0xb4532a, 0.62);
      const body = mesh(new THREE.BoxGeometry(0.42, 0.1, 0.32, 6, 1, 4), shell, 0, 0.05, 0);
      const pos = body.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (y > 0) pos.setY(i, y + 0.012 * Math.cos(x * 45) * Math.cos(z * 30)); // baffles
      }
      body.geometry.computeVertexNormals();
      const hood = mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.4, 14), shell, 0, 0.12, -0.12);
      hood.rotation.z = Math.PI / 2;
      const zip = mesh(new THREE.BoxGeometry(0.012, 0.004, 0.3), std(0x1c1c1c, 0.4, 0.6), 0.02, 0.106, 0.01);
      g.add(body, hood, zip);
      break;
    }
    case 'hat': {
      const knit = std(0x23324a, 0.95);
      const dome = mesh(new THREE.SphereGeometry(0.1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), knit, 0, 0.025, 0);
      dome.scale.y = 0.9;
      const cuff = mesh(new THREE.CylinderGeometry(0.104, 0.104, 0.05, 20), knit, 0, 0.025, 0);
      const pom = mesh(new THREE.SphereGeometry(0.03, 10, 8), std(0xd9d4c8, 1), 0, 0.12, 0);
      g.add(dome, cuff, pom);
      break;
    }
    case 'mittens': {
      const fab = std(0x2c2f33, 0.85);
      for (const sx of [-1, 1]) {
        const hand = mesh(new THREE.CapsuleGeometry(0.045, 0.1, 4, 12), fab, sx * 0.055, 0.03, 0);
        hand.rotation.x = Math.PI / 2;
        hand.scale.set(1, 1, 0.55);
        const thumb = mesh(new THREE.CapsuleGeometry(0.016, 0.04, 4, 8), fab, sx * 0.1, 0.03, -0.01);
        thumb.rotation.set(Math.PI / 2, 0, sx * 0.5);
        const cuff = mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.04, 14), std(0x7a3420, 0.9), sx * 0.055, 0.03, 0.085);
        cuff.rotation.x = Math.PI / 2;
        cuff.scale.set(1, 1, 0.6);
        g.add(hand, thumb, cuff);
      }
      break;
    }
    case 'gloves': {
      // A pair of five-finger gloves lying flat, palms down.
      const fab = std(0x222326, 0.9);
      const palm = std(0x2c2a29, 0.65);
      for (const sx of [-1, 1]) {
        const p = new THREE.Group();
        const back = mesh(new THREE.SphereGeometry(1, 16, 10), fab, 0, 0.014, 0);
        back.scale.set(0.045, 0.014, 0.055);
        const sole = mesh(new THREE.SphereGeometry(1, 14, 8), palm, 0, 0.009, 0.004);
        sole.scale.set(0.043, 0.009, 0.05);
        p.add(back, sole);
        const fl = [0.07, 0.078, 0.072, 0.058];
        for (let i = 0; i < 4; i++) {
          const f = mesh(new THREE.CapsuleGeometry(0.0105, fl[i] - 0.021, 4, 8), fab, (i - 1.5) * 0.021 * sx, 0.012, -0.05 - fl[i] / 2);
          f.rotation.set(Math.PI / 2, 0, 0);
          f.rotation.y = (i - 1.5) * 0.06 * sx;
          p.add(f);
        }
        const th = mesh(new THREE.CapsuleGeometry(0.012, 0.04, 4, 8), fab, -sx * 0.05, 0.012, -0.02);
        th.rotation.set(Math.PI / 2, 0, -sx * 0.8);
        const cuff = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.07, 16), std(0x18191b, 0.95), 0, 0.016, 0.085);
        cuff.rotation.x = Math.PI / 2;
        cuff.scale.set(1, 1, 0.38);
        p.add(th, cuff);
        p.position.x = sx * 0.06;
        p.rotation.y = sx * 0.12;
        p.position.y = sx > 0 ? 0.012 : 0;
        g.add(p);
      }
      break;
    }
    case 'dry-layers': {
      const bag = mesh(new THREE.CylinderGeometry(0.08, 0.085, 0.26, 18), std(0x2f4a63, 0.45), 0, 0.08, 0);
      bag.rotation.z = Math.PI / 2;
      const roll = mesh(new THREE.TorusGeometry(0.075, 0.012, 8, 18), std(0x15191d, 0.5), 0.14, 0.08, 0);
      roll.rotation.y = Math.PI / 2;
      g.add(bag, roll);
      break;
    }
    case 'handwarmer': {
      const mat = std(0xd4cfc2, 0.7);
      for (let i = 0; i < 2; i++) {
        const p = mesh(new THREE.BoxGeometry(0.09, 0.012, 0.12), mat, i * 0.02 - 0.01, 0.006 + i * 0.012, i * 0.02);
        p.rotation.y = i * 0.3;
        g.add(p);
      }
      const t = labelTexture('HEAT', '#b4532a', '#f4efe6');
      const l = mesh(new THREE.PlaneGeometry(0.06, 0.03), new THREE.MeshStandardMaterial({ map: t, roughness: 0.8 }), 0.01, 0.0195, 0.02);
      l.rotation.x = -Math.PI / 2;
      l.rotation.z = 0.3;
      g.add(l);
      break;
    }
    case 'firewood': {
      const bark = std(0x5b4733, 0.95);
      const cut = std(0xb89366, 0.9);
      const logs: [number, number][] = [[-0.09, 0.05], [0.0, 0.05], [0.09, 0.05], [-0.045, 0.13], [0.045, 0.13]];
      for (const [x, y] of logs) {
        const lg = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.45, 7), [bark, cut, cut] as unknown as THREE.Material, x, y, 0);
        lg.rotation.x = Math.PI / 2;
        g.add(lg);
      }
      break;
    }
    case 'campstove': {
      // Canister camp stove with its pot (scripts/blender/items.py), standing on y = 0.
      const bp = await blenderProp(assets, 'camp_stove');
      if (bp) {
        g.add(bp);
        break;
      }
      // Fallback if the model fails to load.
      const steel = std(0x9aa0a6, 0.35, 0.8);
      const can = mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.1, 18), std(0x2f5f9a, 0.4, 0.3), 0, 0.05, 0);
      const burner = mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.04, 14), steel, 0, 0.12, 0);
      const pot = mesh(new THREE.CylinderGeometry(0.075, 0.07, 0.09, 20, 1, true), std(0x6f7479, 0.3, 0.85, { side: THREE.DoubleSide }), 0, 0.185, 0);
      const handle = mesh(new THREE.TorusGeometry(0.075, 0.004, 6, 20, Math.PI), steel, 0, 0.23, 0);
      g.add(can, burner, pot, handle);
      break;
    }
    case 'axe': {
      // The camp hatchet built in Blender (scripts/blender/hatchet.py): lying flat, handle
      // along X with the head at +X, the edge toward +Z, resting on y = 0.
      const gl = await assets.gltf('hatchet');
      const model = gl?.scene.getObjectByName('hatchet');
      if (model) {
        const s = model.clone(true);
        s.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true;
        });
        g.add(s);
        break;
      }
      // Fallback if the model fails to load: hickory handle, forged head with a bright edge.
      const handle = mesh(new THREE.CylinderGeometry(0.014, 0.017, 0.38, 8), std(0x8a6a44, 0.7), 0, 0.017, 0);
      handle.rotation.z = Math.PI / 2;
      const steel = std(0x3b3f44, 0.45, 0.85);
      const head = mesh(new THREE.BoxGeometry(0.035, 0.03, 0.12), steel, 0.17, 0.02, 0.025);
      const bit = mesh(new THREE.BoxGeometry(0.02, 0.028, 0.05), steel, 0.17, 0.02, 0.1);
      bit.scale.set(1.6, 1, 1);
      const edge = mesh(new THREE.BoxGeometry(0.06, 0.026, 0.006), std(0xc9ccd0, 0.25, 1), 0.17, 0.02, 0.125);
      g.add(handle, head, bit, edge);
      break;
    }
    case 'firekit': {
      const tin = mesh(new THREE.BoxGeometry(0.1, 0.03, 0.07), std(0x7d2f27, 0.5, 0.6), 0, 0.015, 0);
      const lid = mesh(new THREE.BoxGeometry(0.102, 0.008, 0.072), std(0x9a9ea3, 0.35, 0.9), 0, 0.034, 0);
      g.add(tin, lid);
      break;
    }
    case 'fuel': {
      // Red steel jerry can (scripts/blender/items.py), standing upright on y = 0.
      const bp = await blenderProp(assets, 'fuel_can');
      if (bp) {
        g.add(bp);
        break;
      }
      // Fallback if the model fails to load.
      // Red steel jerry can, standing upright (about 0.35 × 0.47 × 0.17 m).
      const red = std(0x8e2a20, 0.55, 0.35);
      const body = mesh(new THREE.BoxGeometry(0.35, 0.42, 0.17), red, 0, 0.21, 0);
      const handle = mesh(new THREE.BoxGeometry(0.2, 0.035, 0.05), red, -0.03, 0.45, 0);
      const spout = mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.06, 10), std(0x2a2a2a, 0.5, 0.6), 0.13, 0.45, 0);
      const ribA = mesh(new THREE.BoxGeometry(0.3, 0.012, 0.012), red, 0, 0.21, 0.087);
      ribA.rotation.z = 0.9;
      const ribB = ribA.clone();
      ribB.rotation.z = -0.9;
      g.add(body, handle, spout, ribA, ribB);
      break;
    }
    case 'sparkplug': {
      // A new spark plug in its narrow card box, label up the sides.
      const side = new THREE.MeshStandardMaterial({ map: sideLabel('SPARK PLUG', '#d9b13a', '#2a2418', '#9b2d20'), roughness: 0.8 });
      const end = std(0x9b2d20, 0.8);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.1, 0.03), [side, side, end, end, side, side]);
      box.position.y = 0.05;
      box.castShadow = true;
      g.add(box);
      break;
    }
    case 'snare': {
      const wire = mesh(new THREE.TorusGeometry(0.05, 0.0025, 5, 28), std(0xb08d3c, 0.35, 0.9), 0, 0.004, 0);
      wire.rotation.x = Math.PI / 2;
      const wire2 = wire.clone();
      wire2.scale.setScalar(0.8);
      wire2.position.y = 0.008;
      g.add(wire, wire2);
      break;
    }
    case 'rifle': {
      // The rifle built in Blender (scripts/blender/rifle.py), in the RIFLE model space below:
      // muzzle toward +x, top +y, bolt handle on +z, the grip cap at y = 0.
      const gl = await assets.gltf('rifle');
      const model = gl?.scene.getObjectByName('rifle');
      if (model) {
        const s = model.clone(true);
        s.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true;
        });
        g.add(s);
        break;
      }
      // Fallback if the model fails to load: the rifle built from primitives.
      g.add(rifleModel());
      break;
    }
    case 'ammo': {
      // A worn cardboard cartridge box, lid flap open, a few rounds showing.
      const card = std(0x6b4a2e, 0.85);
      const box = mesh(new THREE.BoxGeometry(0.1, 0.035, 0.065), card, 0, 0.0175, 0);
      const label = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.03), new THREE.MeshStandardMaterial({ map: labelTexture('RIFLE AMMO', '#d8c9a8', '#3a2a1a'), roughness: 0.85 }));
      label.rotation.x = -Math.PI / 2;
      label.position.set(0, 0.0352, 0.01);
      const flap = mesh(new THREE.BoxGeometry(0.1, 0.002, 0.03), card, 0, 0.05, -0.044);
      flap.rotation.x = -1.1;
      const brass = std(0xb8913f, 0.3, 0.95);
      for (let i = 0; i < 3; i++) {
        const c = mesh(new THREE.CylinderGeometry(0.0059, 0.0059, 0.06, 10), brass, 0.035 - i * 0.014, 0.012, 0.045);
        c.rotation.x = Math.PI / 2;
        g.add(c);
      }
      g.add(box, label, flap);
      break;
    }
    case 'meat': {
      // Meat in a cloth game bag (scripts/blender/items.py), lying on y = 0.
      const bp = await blenderProp(assets, 'meat_bag');
      if (bp) {
        g.add(bp);
        break;
      }
      // Fallback if the model fails to load.
      // Meat wrapped in a game bag: off-white cloth, stained.
      const bag = mesh(new THREE.SphereGeometry(0.13, 14, 10), std(0xc8bfae, 0.95), 0, 0.08, 0);
      bag.scale.set(1.3, 0.6, 0.9);
      const stain = mesh(new THREE.SphereGeometry(0.06, 10, 8), std(0x6a2a22, 0.8), 0.06, 0.12, 0.03);
      stain.scale.set(1, 0.3, 1);
      g.add(bag, stain);
      break;
    }
    case 'cooked-meat': {
      // A cooked piece of meat (scripts/blender/items.py), lying on y = 0.
      const bp = await blenderProp(assets, 'cooked_meat');
      if (bp) {
        g.add(bp);
        break;
      }
      // Fallback if the model fails to load.
      const m = mesh(new THREE.SphereGeometry(0.08, 12, 8), std(0x5a3220, 0.6), 0, 0.045, 0);
      m.scale.set(1.4, 0.55, 1);
      g.add(m);
      break;
    }
    default: {
      g.add(mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), std(0x888888)));
    }
  }
  return g;
}

/**
 * A bolt-action hunting rifle with a low-power scope, about 1.07 m long.
 * Model space: the muzzle toward +x, the top of the rifle +y, the bolt
 * handle on the right (+z), the lowest point at y = 0. The right hand grips
 * the wrist of the stock around (-0.2, 0.068, 0); the left hand cradles the
 * fore-end around (0.16, 0.06, 0); the scope's axis runs at y = 0.142.
 */
export const RIFLE = {
  grip: new THREE.Vector3(-0.2, 0.066, 0),
  forend: new THREE.Vector3(0.16, 0.058, 0),
  scopeY: 0.142,
  muzzle: new THREE.Vector3(0.57, 0.093, 0),
  butt: -0.5,
};

export function rifleModel(): THREE.Group {
  const g = new THREE.Group();
  const wood = std(0x5c3a22, 0.55, 0, { envMapIntensity: 0.7 });
  const blued = std(0x1c1e22, 0.32, 0.85);
  const rubber = std(0x141414, 0.9);
  // Stock from the side: a profile extruded to the stock's thickness.
  const side = new THREE.Shape();
  side.moveTo(-0.5, 0.0);
  side.lineTo(-0.5, 0.13); // butt pad
  side.lineTo(-0.27, 0.1); // comb
  side.lineTo(-0.15, 0.092);
  side.lineTo(-0.1, 0.082); // tang
  side.lineTo(0.3, 0.078); // fore-end top
  side.lineTo(0.31, 0.062);
  side.lineTo(0.3, 0.042);
  side.lineTo(0.02, 0.04); // fore-end belly
  side.lineTo(-0.06, 0.044);
  side.lineTo(-0.12, 0.022); // pistol grip
  side.lineTo(-0.16, 0.02);
  side.lineTo(-0.18, 0.046);
  side.lineTo(-0.27, 0.05); // wrist underside
  side.closePath();
  const stockGeo = new THREE.ExtrudeGeometry(side, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 2, curveSegments: 4 });
  stockGeo.translate(0, 0, -0.02);
  const stock = mesh(stockGeo, wood);
  const pad = mesh(new THREE.BoxGeometry(0.02, 0.135, 0.05), rubber, -0.508, 0.066, 0);
  // Receiver, bolt and barrel.
  const recv = mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.22, 14), blued, 0.0, 0.094, 0);
  recv.rotation.z = Math.PI / 2;
  const barrel = mesh(new THREE.CylinderGeometry(0.0085, 0.012, 0.47, 12), blued, 0.335, 0.093, 0);
  barrel.rotation.z = -Math.PI / 2;
  const crown = mesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.004, 8), std(0x050505, 0.9), 0.571, 0.093, 0);
  crown.rotation.z = Math.PI / 2;
  const bolt = mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.06, 8), std(0x9a9ea3, 0.3, 0.95), -0.065, 0.094, 0.03);
  bolt.rotation.x = Math.PI / 2;
  bolt.rotation.z = 0.35;
  const knob = mesh(new THREE.SphereGeometry(0.009, 10, 8), std(0x9a9ea3, 0.3, 0.95), -0.075, 0.084, 0.058);
  const guard = mesh(new THREE.TorusGeometry(0.022, 0.0035, 6, 16, Math.PI), blued, -0.105, 0.042, 0);
  guard.rotation.z = Math.PI;
  const trigger = mesh(new THREE.BoxGeometry(0.004, 0.018, 0.006), blued, -0.1, 0.034, 0);
  trigger.rotation.z = 0.25;
  const mag = mesh(new THREE.BoxGeometry(0.075, 0.01, 0.032), blued, -0.015, 0.037, 0);
  // Scope and rings.
  const tube = mesh(new THREE.CylinderGeometry(0.0127, 0.0127, 0.2, 16), blued, 0.0, RIFLE.scopeY, 0);
  tube.rotation.z = Math.PI / 2;
  const objective = mesh(new THREE.CylinderGeometry(0.021, 0.0127, 0.07, 18), blued, 0.13, RIFLE.scopeY, 0);
  objective.rotation.z = -Math.PI / 2;
  const ocular = mesh(new THREE.CylinderGeometry(0.0185, 0.0185, 0.06, 18), blued, -0.13, RIFLE.scopeY, 0);
  ocular.rotation.z = Math.PI / 2;
  const turret = mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.02, 12), blued, 0.0, RIFLE.scopeY + 0.018, 0);
  const lens = new THREE.MeshStandardMaterial({ color: 0x1a2a2a, roughness: 0.05, metalness: 0.6 });
  const front = mesh(new THREE.CircleGeometry(0.019, 18), lens, 0.166, RIFLE.scopeY, 0);
  front.rotation.y = Math.PI / 2;
  g.add(stock, pad, recv, barrel, crown, bolt, knob, guard, trigger, mag, tube, objective, ocular, turret, front);
  for (const x of [-0.045, 0.055]) {
    g.add(mesh(new THREE.BoxGeometry(0.018, 0.032, 0.03), blued, x, 0.118, 0));
  }
  // Sling swivels.
  for (const x of [-0.36, 0.24]) {
    const sw = mesh(new THREE.TorusGeometry(0.008, 0.0018, 5, 10), std(0x9a9ea3, 0.3, 0.95), x, x < 0 ? 0.035 : 0.034, 0);
    g.add(sw);
  }
  return g;
}
