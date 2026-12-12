// The cast and props, built from primitives as painted wooden toys. Nothing here animates on its own:
// stage.ts moves the handles these builders return.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export const C = {
  red: 0xd3202c, redDeep: 0x8f1420, green: 0x0e6b4d, greenDeep: 0x0a4634, gold: 0xf3b530, brass: 0xc98f1c,
  cream: 0xf4ead8, snow: 0xf1f4ff, skin: 0xf0c4a0, blush: 0xea8580, ink: 0x17131f, white: 0xffffff,
  wood: 0xb5733a, woodDeep: 0x74431f, blue: 0x2c64f0, blueDeep: 0x1b3fa8, ice: 0x8fd3ff, plum: 0x6d3fd6,
  fur: 0xa2622f, furDeep: 0x6c3d1c, soot: 0x3b3556, pine: 0x0f5a45,
};

const cache = new Map<string, THREE.Material>();
/** Glossy toy enamel. */
export function lacquer(color: number, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}): THREE.MeshPhysicalMaterial {
  const key = `l${color}${JSON.stringify(extra)}`;
  if (!cache.has(key)) cache.set(key, new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.28, ...extra }));
  return cache.get(key) as THREE.MeshPhysicalMaterial;
}
/** Unvarnished: snow, felt, fur trim. */
export function matte(color: number): THREE.MeshStandardMaterial {
  const key = `m${color}`;
  if (!cache.has(key)) cache.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.95 }));
  return cache.get(key) as THREE.MeshStandardMaterial;
}
/** A bulb. Each call makes its own material so lamps can change colour independently. */
export function bulb(color: number, intensity = 2.4): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity, roughness: 0.4 });
}

type Mat = THREE.Material;
function put<T extends THREE.Object3D>(parent: THREE.Object3D, obj: T, x = 0, y = 0, z = 0): T {
  obj.position.set(x, y, z);
  parent.add(obj);
  return obj;
}
function mesh(geo: THREE.BufferGeometry, mat: Mat): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
const cyl = (rt: number, rb: number, h: number, mat: Mat, seg = 28) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
const ball = (r: number, mat: Mat, seg = 28) => mesh(new THREE.SphereGeometry(r, seg, Math.round(seg * 0.7)), mat);
const block = (w: number, h: number, d: number, mat: Mat, r = 0.05) => mesh(new RoundedBoxGeometry(w, h, d, 4, Math.min(r, w / 2, h / 2, d / 2)), mat);
const cone = (r: number, h: number, mat: Mat, seg = 24) => mesh(new THREE.ConeGeometry(r, h, seg), mat);
const pill = (r: number, len: number, mat: Mat) => mesh(new THREE.CapsuleGeometry(r, len, 8, 20), mat);
const ring = (r: number, tube: number, mat: Mat, arc = Math.PI * 2) => mesh(new THREE.TorusGeometry(r, tube, 14, 48, arc), mat);

function stripes(a: string, b: string, repeat = 4): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = a;
  g.fillRect(0, 0, 64, 64);
  g.strokeStyle = b;
  g.lineWidth = 16;
  for (let i = -64; i < 128; i += 32) {
    g.beginPath();
    g.moveTo(i, 64);
    g.lineTo(i + 64, 0);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, repeat);
  return t;
}

// ---- the Nutcracker: the deterministic layer -----------------------------------------------------

export type Nutcracker = {
  root: THREE.Group; figure: THREE.Group; head: THREE.Group; jaw: THREE.Group; lever: THREE.Group;
  armL: THREE.Group; armR: THREE.Group; eyes: THREE.MeshStandardMaterial; medals: THREE.Group;
};

export function makeNutcracker(): Nutcracker {
  const root = new THREE.Group();
  const figure = put(root, new THREE.Group());
  const red = lacquer(C.red), black = lacquer(C.ink), gold = lacquer(C.gold, { metalness: 0.55, roughness: 0.3 });
  const white = lacquer(C.cream), skin = lacquer(C.skin);

  put(figure, cyl(0.62, 0.66, 0.14, lacquer(C.greenDeep)), 0, 0.07, 0);
  put(figure, ring(0.63, 0.03, gold), 0, 0.14, 0).rotation.x = Math.PI / 2;
  for (const x of [-0.19, 0.19]) {
    put(figure, cyl(0.15, 0.17, 0.34, black), x, 0.31, 0);
    put(figure, cyl(0.135, 0.135, 0.62, white), x, 0.79, 0);
  }
  put(figure, cyl(0.4, 0.5, 0.24, red, 36), 0, 1.16, 0);
  put(figure, cyl(0.44, 0.4, 0.92, red, 36), 0, 1.56, 0);
  put(figure, cyl(0.455, 0.455, 0.13, black, 36), 0, 1.36, 0);
  put(figure, block(0.2, 0.17, 0.06, gold, 0.02), 0, 1.36, 0.45);
  for (const y of [1.58, 1.73, 1.88]) {
    put(figure, block(0.4, 0.04, 0.04, gold, 0.015), 0, y, 0.42);
    put(figure, ball(0.05, gold, 14), 0, y, 0.445);
  }
  for (const x of [-0.5, 0.5]) {
    put(figure, cyl(0.19, 0.19, 0.07, gold), x, 2.0, 0);
    put(figure, cyl(0.19, 0.16, 0.11, gold), x, 1.92, 0);
  }
  const arm = (x: number) => {
    const g = put(figure, new THREE.Group(), x, 1.93, 0);
    put(g, cyl(0.115, 0.105, 0.78, red), 0, -0.39, 0);
    put(g, cyl(0.125, 0.125, 0.12, white), 0, -0.74, 0);
    put(g, ball(0.12, skin, 18), 0, -0.87, 0);
    g.rotation.z = x < 0 ? -0.07 : 0.07;
    return g;
  };
  const armL = arm(-0.58), armR = arm(0.58);
  put(figure, cyl(0.2, 0.22, 0.1, skin), 0, 2.06, 0);

  const head = put(figure, new THREE.Group(), 0, 2.1, 0);
  put(head, block(0.5, 0.2, 0.42, lacquer(0x2a0a10), 0.02), 0, 0.15, 0.04); // the dark of his mouth
  put(head, block(0.66, 0.44, 0.6, skin, 0.1), 0, 0.48, 0);
  put(head, block(0.42, 0.075, 0.05, lacquer(C.white), 0.01), 0, 0.275, 0.285);
  const eyes = new THREE.MeshStandardMaterial({ color: C.ink, emissive: 0xff2a3a, emissiveIntensity: 0, roughness: 0.3 });
  for (const x of [-0.15, 0.15]) {
    const w = put(head, ball(0.078, lacquer(C.white), 16), x, 0.53, 0.285);
    w.scale.z = 0.5;
    put(head, mesh(new THREE.SphereGeometry(0.044, 14, 10), eyes), x, 0.525, 0.325);
    const brow = put(head, block(0.2, 0.055, 0.06, black, 0.02), x, 0.645, 0.3);
    brow.rotation.z = x < 0 ? -0.3 : 0.3;
    const cheek = put(head, ball(0.075, lacquer(C.blush), 14), x * 1.6, 0.4, 0.275);
    cheek.scale.z = 0.3;
    const tash = put(head, pill(0.045, 0.17, black), x * 0.95, 0.345, 0.315);
    tash.rotation.z = x < 0 ? 1.22 : -1.22;
  }
  put(head, ball(0.072, skin, 14), 0, 0.43, 0.33);
  put(head, block(0.74, 0.34, 0.3, lacquer(C.white), 0.1), 0, 0.42, -0.2); // hair
  put(head, cyl(0.36, 0.33, 0.62, black, 36), 0, 1.01, 0);
  put(head, cyl(0.368, 0.368, 0.1, gold, 36), 0, 0.76, 0);
  put(head, cyl(0.385, 0.365, 0.06, gold, 36), 0, 1.33, 0);
  const crest = put(head, block(0.15, 0.15, 0.04, gold, 0.01), 0, 1.03, 0.345);
  crest.rotation.z = Math.PI / 4;
  put(head, ball(0.1, red, 16), 0, 1.44, 0);

  const jaw = put(head, new THREE.Group(), 0, 0.26, -0.26);
  put(jaw, block(0.6, 0.22, 0.56, lacquer(0xe6b48d), 0.07), 0, -0.11, 0.26);
  put(jaw, block(0.42, 0.06, 0.05, lacquer(C.white), 0.01), 0, -0.035, 0.535);
  put(jaw, block(0.5, 0.36, 0.2, lacquer(C.white), 0.09), 0, -0.3, 0.45); // beard

  const lever = put(figure, new THREE.Group(), 0, 2.12, -0.4);
  put(lever, block(0.11, 0.78, 0.12, lacquer(C.woodDeep), 0.03), 0, -0.4, -0.07);
  const medals = put(figure, new THREE.Group(), -0.2, 1.8, 0.44);

  root.scale.setScalar(0.98);
  return { root, figure, head, jaw, lever, armL, armR, eyes, medals };
}

/** A rule he has learned shows up as one more medal on his coat. */
export function addMedal(n: Nutcracker): THREE.Mesh {
  const i = n.medals.children.length;
  const m = put(n.medals, ball(0.055, lacquer(C.ice, { emissive: C.ice, emissiveIntensity: 0.6 }), 14), (i % 3) * 0.12 - 0.12, -Math.floor(i / 3) * 0.12, 0.02);
  m.scale.z = 0.4;
  return m;
}

// ---- Santa: the agent ---------------------------------------------------------------------------

export type Santa = { root: THREE.Group; toy: THREE.Group; head: THREE.Group; letter: THREE.MeshStandardMaterial; lamp: THREE.PointLight; lampBulb: THREE.MeshStandardMaterial };

export function makeSanta(): Santa {
  const root = new THREE.Group();
  const toy = put(root, new THREE.Group()); // rocks on its round base, like a roly-poly
  const red = lacquer(C.red), fur = matte(C.snow), skin = lacquer(C.skin), gold = lacquer(C.gold, { metalness: 0.55, roughness: 0.3 });

  const body = put(toy, ball(0.95, red, 40), 0, 0.88, 0);
  body.scale.y = 0.93;
  put(toy, ring(0.9, 0.12, fur), 0, 0.42, 0).rotation.x = Math.PI / 2;
  const trim = put(toy, ball(0.965, fur, 32), 0, 0.88, 0);
  trim.scale.set(0.15, 0.9, 1);
  put(toy, ring(0.945, 0.075, lacquer(C.ink)), 0, 0.92, 0).rotation.x = Math.PI / 2;
  put(toy, block(0.27, 0.23, 0.07, gold, 0.03), 0, 0.92, 0.985);
  for (const x of [-1, 1]) {
    const a = put(toy, pill(0.17, 0.42, red), x * 0.84, 1.1, 0.34);
    a.rotation.set(1.05, 0, x * -0.5);
    put(toy, ball(0.19, lacquer(C.greenDeep), 18), x * 0.72, 0.92, 0.78);
  }
  const head = put(toy, new THREE.Group(), 0, 1.95, 0);
  put(head, ball(0.46, skin, 32));
  const beard = put(head, ball(0.5, fur, 28), 0, -0.24, 0.2);
  beard.scale.set(1, 0.92, 0.72);
  for (const x of [-1, 1]) {
    const t = put(head, pill(0.075, 0.16, fur), x * 0.15, -0.08, 0.44);
    t.rotation.z = x * -1.15;
    put(head, mesh(new THREE.SphereGeometry(0.05, 14, 10), lacquer(C.ink)), x * 0.16, 0.12, 0.41);
    put(head, ring(0.105, 0.014, gold), x * 0.16, 0.12, 0.44);
    const ch = put(head, ball(0.08, lacquer(C.blush), 14), x * 0.28, 0, 0.36);
    ch.scale.z = 0.4;
  }
  put(head, ball(0.085, lacquer(0xe2605c), 14), 0, 0.03, 0.47);
  put(head, ring(0.44, 0.11, fur), 0, 0.3, 0).rotation.x = Math.PI / 2;
  const hat = put(head, new THREE.Group(), 0, 0.36, 0);
  const h1 = put(hat, cone(0.43, 0.62, red), 0, 0.28, 0);
  h1.rotation.z = -0.12;
  const h2 = put(hat, cone(0.2, 0.46, red), 0.2, 0.62, 0);
  h2.rotation.z = -1.0;
  put(hat, ball(0.14, fur, 16), 0.44, 0.74, 0);

  // His desk: where what the model is given lands.
  const wood = lacquer(C.wood), dark = lacquer(C.woodDeep);
  put(root, block(2.5, 0.12, 1.0, wood, 0.05), 0, 0.98, 1.55);
  for (const x of [-1.05, 1.05]) put(root, block(0.16, 0.92, 0.8, dark, 0.04), x, 0.46, 1.55);
  put(root, block(2.2, 0.5, 0.08, dark, 0.03), 0, 0.68, 1.95);
  put(root, cyl(0.16, 0.2, 0.05, gold), 0.95, 1.07, 1.35);
  put(root, cyl(0.025, 0.025, 0.5, gold, 10), 0.95, 1.33, 1.35);
  put(root, cone(0.24, 0.24, lacquer(C.green), 24), 0.95, 1.64, 1.35);
  const lampBulb = bulb(0xffc477, 2.2);
  put(root, mesh(new THREE.SphereGeometry(0.075, 14, 10), lampBulb), 0.95, 1.52, 1.35);
  const lamp = put(root, new THREE.PointLight(0xffb86b, 9, 8, 2), 0.95, 1.5, 1.45);
  for (let i = 0; i < 4; i++) put(root, block(0.46, 0.035, 0.32, lacquer(i % 2 ? C.cream : C.white), 0.01), -0.86, 1.06 + i * 0.037, 1.5).rotation.y = (i - 1.5) * 0.13;
  const letter = new THREE.MeshStandardMaterial({ color: C.white, emissive: 0xfff1c9, emissiveIntensity: 0, roughness: 0.7 });
  const sheet = put(root, mesh(new RoundedBoxGeometry(0.62, 0.02, 0.44, 2, 0.008), letter), 0, 1.055, 1.55);
  sheet.visible = false;
  sheet.name = "sheet";

  return { root, toy, head, letter, lamp, lampBulb };
}

// ---- reindeer: pull-toys on wheels ---------------------------------------------------------------

export type DeerRole = "scout" | "courier" | "naughty";
export type Deer = {
  root: THREE.Group; rocker: THREE.Group; head: THREE.Group; wheels: THREE.Object3D[]; nose: THREE.MeshStandardMaterial;
  cargo: THREE.Group; role: DeerRole;
};

export function makeDeer(role: DeerRole): Deer {
  const root = new THREE.Group(); // faces +x; stage.ts turns it to its heading
  const rocker = put(root, new THREE.Group());
  const trim = { scout: C.gold, courier: C.green, naughty: C.plum }[role];
  const coat = lacquer(role === "naughty" ? C.soot : C.fur), dark = lacquer(role === "naughty" ? 0x241f38 : C.furDeep);
  const horn = lacquer(role === "naughty" ? 0xbcb3d8 : C.cream);

  const wheels: THREE.Object3D[] = [];
  put(root, block(1.3, 0.12, 0.58, lacquer(trim), 0.05), 0, 0.3, 0);
  for (const x of [-0.42, 0.42]) for (const z of [-0.33, 0.33]) {
    const w = put(root, new THREE.Group(), x, 0.17, z);
    const tyre = put(w, cyl(0.17, 0.17, 0.09, lacquer(C.cream), 24));
    tyre.rotation.x = Math.PI / 2;
    const hub = put(w, cyl(0.06, 0.06, 0.11, lacquer(C.redDeep), 12));
    hub.rotation.x = Math.PI / 2;
    put(w, block(0.04, 0.26, 0.095, lacquer(C.redDeep), 0.01)); // a spoke, so the spin reads
    wheels.push(w);
  }
  for (const x of [-0.27, 0.27]) for (const z of [-0.13, 0.13]) put(rocker, cyl(0.062, 0.075, 0.44, dark, 12), x, 0.58, z);
  const torso = put(rocker, pill(0.275, 0.5, coat), 0, 1.0, 0);
  torso.rotation.z = Math.PI / 2;
  const cloth = put(rocker, mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.4, 24, 1, true, -Math.PI / 2.2, Math.PI / 1.1), lacquer(trim, { side: THREE.DoubleSide })), -0.02, 1.0, 0);
  cloth.rotation.set(0, Math.PI / 2, Math.PI / 2);
  put(rocker, ball(0.085, matte(C.snow), 12), -0.56, 1.1, 0);
  const neck = put(rocker, cyl(0.135, 0.17, 0.46, coat, 16), 0.44, 1.26, 0);
  neck.rotation.z = -0.55;
  put(rocker, ring(0.165, 0.05, lacquer(trim)), 0.42, 1.24, 0).rotation.set(Math.PI / 2, -0.55, 0);

  const head = put(rocker, new THREE.Group(), 0.62, 1.55, 0);
  const skull = put(head, ball(0.215, coat, 24));
  skull.scale.set(1.08, 1, 0.95);
  const snout = put(head, pill(0.125, 0.13, lacquer(role === "naughty" ? 0x56507a : 0xcf9a62)), 0.2, -0.05, 0);
  snout.rotation.z = Math.PI / 2;
  const nose = bulb(role === "scout" ? 0xffc53d : role === "naughty" ? 0xb04bff : 0x2a1c16, role === "courier" ? 0 : 0.9);
  put(head, mesh(new THREE.SphereGeometry(0.078, 16, 12), nose), 0.37, -0.03, 0);
  for (const z of [-1, 1]) {
    put(head, mesh(new THREE.SphereGeometry(0.04, 12, 8), role === "naughty" ? bulb(0xff3b4d, 1.6) : lacquer(C.ink)), 0.11, 0.07, z * 0.175);
    const ear = put(head, cone(0.06, 0.17, dark, 10), -0.07, 0.19, z * 0.19);
    ear.rotation.x = z * 0.9;
    const a = put(head, new THREE.Group(), -0.02, 0.19, z * 0.1);
    a.rotation.x = z * 0.42;
    a.rotation.z = role === "naughty" ? z * 0.25 : 0;
    put(a, cyl(0.026, 0.034, 0.36, horn, 8), 0, 0.18, 0);
    const t1 = put(a, cyl(0.02, 0.026, 0.17, horn, 8), 0.07, 0.25, 0);
    t1.rotation.z = -0.9;
    const t2 = put(a, cyl(0.02, 0.026, 0.14, horn, 8), -0.06, 0.33, 0);
    t2.rotation.z = 0.8;
  }
  if (role === "naughty") put(head, block(0.2, 0.09, 0.42, lacquer(C.ink), 0.03), 0.1, 0.07, 0); // a burglar's mask
  const cargo = put(rocker, new THREE.Group(), -0.06, 1.5, 0);
  return { root, rocker, head, wheels, nose, cargo, role };
}

// ---- the vault -----------------------------------------------------------------------------------

export type Vault = { root: THREE.Group; door: THREE.Group; glow: THREE.PointLight; inner: THREE.MeshStandardMaterial };

export function makeVault(): Vault {
  const root = new THREE.Group();
  const blue = lacquer(C.blue), deep = lacquer(C.blueDeep), gold = lacquer(C.gold, { metalness: 0.6, roughness: 0.28 });
  for (const x of [-0.8, 0.8]) for (const z of [-0.5, 0.5]) put(root, cyl(0.14, 0.17, 0.14, gold, 16), x, 0.07, z);
  put(root, block(2.1, 2.3, 1.5, blue, 0.16), 0, 1.29, 0);
  const inner = new THREE.MeshStandardMaterial({ color: 0x06123a, emissive: 0xffd27a, emissiveIntensity: 0.15, roughness: 0.6 });
  put(root, mesh(new THREE.BoxGeometry(1.6, 1.8, 0.1), inner), 0, 1.29, 0.72);
  const door = put(root, new THREE.Group(), -0.86, 1.29, 0.79);
  put(door, block(1.72, 1.92, 0.12, deep, 0.09), 0.86, 0, 0.03);
  const dial = put(door, new THREE.Group(), 0.86, -0.22, 0.12);
  put(dial, ring(0.27, 0.05, gold));
  put(dial, cyl(0.09, 0.09, 0.08, gold, 16)).rotation.x = Math.PI / 2;
  for (let i = 0; i < 3; i++) put(dial, block(0.52, 0.045, 0.04, gold, 0.01)).rotation.z = (i * Math.PI) / 3;
  const plate = put(door, cyl(0.16, 0.16, 0.03, lacquer(C.white), 24), 0.86, 0.46, 0.1);
  plate.rotation.x = Math.PI / 2;
  put(door, cyl(0.045, 0.045, 0.04, lacquer(C.ink), 12), 0.86, 0.49, 0.115).rotation.x = Math.PI / 2;
  put(door, block(0.045, 0.12, 0.02, lacquer(C.ink), 0.005), 0.86, 0.42, 0.115);
  const cap = put(root, ball(1.0, matte(C.snow), 28), 0, 2.42, 0);
  cap.scale.set(1.14, 0.2, 0.84);
  const glow = put(root, new THREE.PointLight(0xffc46b, 0, 7, 2), 0, 1.4, 1.5);
  return { root, door, glow, inner };
}

// ---- tool stalls ---------------------------------------------------------------------------------

export type Stall = { root: THREE.Group; lamp: THREE.MeshStandardMaterial; counter: THREE.Vector3 };

export function makeStall(tool: string): Stall {
  const root = new THREE.Group();
  const wood = lacquer(C.wood), dark = lacquer(C.woodDeep);
  put(root, block(1.25, 0.62, 0.7, dark, 0.06), 0, 0.31, 0);
  put(root, block(1.36, 0.08, 0.82, wood, 0.03), 0, 0.66, 0);
  for (const x of [-0.6, 0.6]) put(root, cyl(0.04, 0.04, 1.16, lacquer(C.cream), 10), x, 1.28, -0.3);
  const tone = { deploy: "#0e6b4d", checkout: "#d3202c", send_email: "#2c64f0", fetch_url: "#c98f1c" }[tool] ?? "#6d3fd6";
  const tex = stripes("#f4ead8", tone, 1);
  tex.repeat.set(4, 1);
  const awning = put(root, mesh(new RoundedBoxGeometry(1.56, 0.09, 0.98, 3, 0.04), new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.5, clearcoat: 0.4 })), 0, 1.88, 0.02);
  awning.rotation.x = 0.24;
  const snow = put(root, ball(0.7, matte(C.snow), 20), 0, 1.96, -0.16);
  snow.scale.set(1.05, 0.13, 0.6);
  snow.rotation.x = 0.24;
  const lamp = bulb(0xffc477, 0.5);
  put(root, mesh(new THREE.SphereGeometry(0.085, 14, 10), lamp), 0, 1.66, 0.44);

  const g = put(root, new THREE.Group(), 0, 0.7, 0.02);
  if (tool === "deploy") {
    put(g, cyl(0.12, 0.13, 0.4, lacquer(C.white), 20), 0, 0.26, 0);
    put(g, cone(0.12, 0.2, lacquer(C.red), 20), 0, 0.56, 0);
    for (let i = 0; i < 3; i++) {
      const f = put(g, block(0.04, 0.16, 0.14, lacquer(C.red), 0.01), Math.cos((i * 2 * Math.PI) / 3) * 0.15, 0.12, Math.sin((i * 2 * Math.PI) / 3) * 0.15);
      f.rotation.y = -(i * 2 * Math.PI) / 3;
    }
    put(g, mesh(new THREE.SphereGeometry(0.045, 12, 8), lacquer(C.blue)), 0, 0.32, 0.115);
  } else if (tool === "checkout") {
    put(g, block(0.4, 0.34, 0.4, lacquer(C.red), 0.04), 0, 0.17, 0);
    put(g, block(0.42, 0.36, 0.09, lacquer(C.gold), 0.02), 0, 0.17, 0);
    put(g, block(0.09, 0.36, 0.42, lacquer(C.gold), 0.02), 0, 0.17, 0);
    for (const x of [-1, 1]) put(g, ring(0.07, 0.025, lacquer(C.gold)), x * 0.07, 0.4, 0).rotation.z = x * 0.5;
  } else if (tool === "send_email") {
    const e = put(g, block(0.52, 0.34, 0.05, lacquer(C.white), 0.02), 0, 0.22, 0);
    e.rotation.x = -0.3;
    const flap = put(g, cone(0.27, 0.2, lacquer(C.cream), 3), 0, 0.3, 0.06);
    flap.rotation.set(Math.PI - 0.3, Math.PI / 6, 0);
    flap.scale.z = 0.12;
    put(g, cyl(0.055, 0.055, 0.03, lacquer(C.red), 14), 0, 0.2, 0.075).rotation.x = Math.PI / 2 - 0.3;
  } else {
    put(g, cyl(0.1, 0.14, 0.06, lacquer(C.gold), 16), 0, 0.03, 0);
    put(g, ball(0.2, lacquer(C.blue), 24), 0, 0.28, 0);
    const r1 = put(g, ring(0.215, 0.018, lacquer(C.gold)), 0, 0.28, 0);
    r1.rotation.x = Math.PI / 2;
    put(g, ring(0.215, 0.018, lacquer(C.gold)), 0, 0.28, 0).rotation.y = 0.5;
    put(g, ring(0.26, 0.02, lacquer(C.gold), Math.PI), 0, 0.28, 0).rotation.z = -Math.PI / 2 + 0.4;
  }
  return { root, lamp, counter: new THREE.Vector3(0, 0.82, 0.3) };
}

// ---- small props ---------------------------------------------------------------------------------

/** The inspection plate everything stops on, and the lantern that lights it. */
export function makeCheckpoint(): { root: THREE.Group; lantern: THREE.MeshStandardMaterial; light: THREE.PointLight; plate: THREE.MeshPhysicalMaterial } {
  const root = new THREE.Group();
  const gold = lacquer(C.gold, { metalness: 0.55, roughness: 0.3 });
  const plate = new THREE.MeshPhysicalMaterial({ color: C.redDeep, emissive: 0xff2a3a, emissiveIntensity: 0, roughness: 0.4, clearcoat: 0.7 });
  put(root, mesh(new THREE.CylinderGeometry(0.98, 1.03, 0.06, 56), plate), 0, 0.03, 0);
  put(root, ring(0.98, 0.035, gold), 0, 0.065, 0).rotation.x = Math.PI / 2;
  put(root, cyl(0.64, 0.64, 0.075, lacquer(C.cream), 44), 0, 0.04, 0);
  put(root, ring(0.64, 0.025, gold), 0, 0.08, 0).rotation.x = Math.PI / 2;
  const post = put(root, new THREE.Group(), 1.5, 0, 0.55);
  const candy = new THREE.MeshPhysicalMaterial({ map: stripes("#f7f1e6", "#d3202c", 6), roughness: 0.35, clearcoat: 0.8 });
  put(post, cyl(0.2, 0.25, 0.16, lacquer(C.greenDeep), 20), 0, 0.08, 0);
  put(post, mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.9, 24), candy), 0, 1.55, 0);
  put(post, ball(0.15, gold, 18), 0, 3.1, 0);
  put(post, block(0.78, 0.06, 0.06, gold, 0.02), -0.36, 2.86, 0);
  put(post, cyl(0.012, 0.012, 0.26, gold, 6), -0.72, 2.72, 0);
  const lantern = bulb(0xffc477, 2.8);
  put(post, mesh(new THREE.SphereGeometry(0.14, 16, 12), lantern), -0.72, 2.5, 0);
  put(post, cone(0.17, 0.12, gold, 12), -0.72, 2.66, 0);
  const light = put(post, new THREE.PointLight(0xffc98a, 12, 9, 2), -0.72, 2.4, 0.1);
  return { root, lantern, light, plate };
}

export function makeMailbox(): { root: THREE.Group; flag: THREE.Group; mouth: THREE.Vector3 } {
  const root = new THREE.Group();
  put(root, cyl(0.075, 0.09, 1.25, lacquer(C.woodDeep), 12), 0, 0.62, 0);
  const box = put(root, pill(0.33, 0.5, lacquer(C.red)), 0, 1.5, 0);
  box.rotation.x = Math.PI / 2;
  box.scale.y = 1;
  put(root, block(0.7, 0.3, 1.1, lacquer(C.red), 0.06), 0, 1.33, 0);
  const door = put(root, cyl(0.3, 0.3, 0.04, lacquer(C.redDeep), 28), 0, 1.5, 0.585);
  door.rotation.x = Math.PI / 2;
  put(root, ring(0.3, 0.025, lacquer(C.gold, { metalness: 0.5 })), 0, 1.5, 0.6);
  put(root, block(0.26, 0.035, 0.02, lacquer(C.ink), 0.005), 0, 1.56, 0.62);
  const flag = put(root, new THREE.Group(), 0.36, 1.4, 0.1);
  put(flag, block(0.03, 0.4, 0.04, lacquer(C.gold), 0.01), 0, 0.2, 0);
  put(flag, block(0.03, 0.16, 0.22, lacquer(C.gold), 0.01), 0, 0.34, 0.12);
  flag.rotation.x = 1.45;
  const cap = put(root, ball(0.4, matte(C.snow), 18), 0, 1.82, 0);
  cap.scale.set(0.95, 0.2, 1.5);
  return { root, flag, mouth: new THREE.Vector3(0, 1.5, 0.75) };
}

export function makeShelf(): THREE.Group {
  const root = new THREE.Group();
  const wood = lacquer(C.wood), dark = lacquer(C.woodDeep);
  put(root, block(1.7, 2.1, 0.5, dark, 0.05), 0, 1.05, 0);
  const hues = [C.red, C.green, C.gold, C.blue, C.cream, C.plum, C.ice, C.redDeep];
  let k = 0;
  for (let row = 0; row < 3; row++) {
    put(root, block(1.52, 0.5, 0.08, lacquer(0x4d2a12), 0.01), 0, 0.42 + row * 0.62, 0.2);
    put(root, block(1.56, 0.06, 0.52, wood, 0.02), 0, 0.15 + row * 0.62, 0.04);
    let x = -0.66;
    while (x < 0.62) {
      const w = 0.09 + ((k * 37) % 7) * 0.012, h = 0.34 + ((k * 53) % 5) * 0.025;
      put(root, block(w, h, 0.3, lacquer(hues[k % hues.length]), 0.012), x + w / 2, 0.18 + row * 0.62 + h / 2, 0.14);
      x += w + 0.012;
      k++;
    }
  }
  const cap = put(root, ball(0.9, matte(C.snow), 18), 0, 2.12, 0);
  cap.scale.set(1.0, 0.14, 0.36);
  return root;
}

export function makeTree(h = 3, lights = 5): THREE.Group {
  const root = new THREE.Group();
  put(root, cyl(0.13, 0.17, 0.5, lacquer(C.woodDeep), 10), 0, 0.25, 0);
  const tiers = 3;
  for (let i = 0; i < tiers; i++) {
    const r = (1.05 - i * 0.27) * (h / 3), th = 1.25 * (h / 3), y = 0.5 + i * 0.72 * (h / 3) + th / 2;
    put(root, cone(r, th, lacquer(i % 2 ? C.pine : C.green, { clearcoat: 0.3, roughness: 0.6 }), 9), 0, y, 0);
    const s = put(root, cone(r * 0.62, th * 0.5, matte(C.snow), 9), 0, y + th * 0.27, 0);
    s.scale.set(1.04, 1, 1.04);
  }
  const hues = [0xffc53d, 0xff5a66, 0x7fc9ff];
  for (let i = 0; i < lights; i++) {
    const a = i * 2.4, t = (i + 0.5) / lights, r = (1.0 - t * 0.74) * (h / 3) * 0.86;
    put(root, mesh(new THREE.SphereGeometry(0.06, 10, 8), bulb(hues[i % 3], 2.6)), Math.cos(a) * r, 0.75 + t * 2.0 * (h / 3), Math.sin(a) * r);
  }
  put(root, mesh(new THREE.OctahedronGeometry(0.13), bulb(0xffd76a, 3)), 0, 0.5 + 0.72 * (h / 3) * 2 + 1.25 * (h / 3) + 0.08, 0);
  return root;
}

/** A secret, as a tree ornament. Its colour says who caught it. */
export function makeBauble(color: number): THREE.Group {
  const g = new THREE.Group();
  put(g, mesh(new THREE.SphereGeometry(0.19, 24, 18), new THREE.MeshPhysicalMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.1 })));
  put(g, cyl(0.055, 0.065, 0.07, lacquer(C.gold, { metalness: 0.6 }), 12), 0, 0.2, 0);
  put(g, ring(0.04, 0.012, lacquer(C.gold, { metalness: 0.6 })), 0, 0.27, 0);
  return g;
}

export function makeLetter(tone: "plain" | "raw" | "attack" = "plain"): THREE.Group {
  const g = new THREE.Group();
  const paper = tone === "attack" ? 0xd9c8ff : C.white;
  put(g, block(0.66, 0.05, 0.46, lacquer(paper, { emissive: tone === "raw" ? 0xff2a3a : 0x000000, emissiveIntensity: tone === "raw" ? 0.35 : 0 }), 0.015));
  const flap = put(g, cone(0.3, 0.02, lacquer(tone === "attack" ? 0xbfa8ff : C.cream), 3), 0, 0.03, -0.06);
  flap.rotation.y = Math.PI / 6;
  flap.scale.set(1.25, 1, 0.75);
  put(g, cyl(0.07, 0.07, 0.03, lacquer(tone === "attack" ? C.plum : C.red), 16), 0, 0.045, 0.03);
  return g;
}

export function makeScroll(color = C.cream): THREE.Group {
  const g = new THREE.Group();
  const roll = put(g, cyl(0.075, 0.075, 0.44, lacquer(color), 16));
  roll.rotation.z = Math.PI / 2;
  put(g, ring(0.08, 0.018, lacquer(C.red))).rotation.y = Math.PI / 2;
  return g;
}

export function makeLampPost(): { root: THREE.Group; light: THREE.PointLight } {
  const root = new THREE.Group();
  put(root, cyl(0.12, 0.16, 0.2, lacquer(C.ink), 14), 0, 0.1, 0);
  put(root, cyl(0.045, 0.06, 2.6, lacquer(C.ink), 12), 0, 1.45, 0);
  put(root, block(0.3, 0.06, 0.3, lacquer(C.ink), 0.02), 0, 2.78, 0);
  put(root, mesh(new THREE.SphereGeometry(0.15, 16, 12), bulb(0xffd08a, 1.7)), 0, 2.98, 0);
  put(root, cone(0.24, 0.16, lacquer(C.ink), 4), 0, 3.22, 0).rotation.y = Math.PI / 4;
  const light = put(root, new THREE.PointLight(0xffc27a, 10, 8, 2), 0, 2.9, 0.2);
  return { root, light };
}
