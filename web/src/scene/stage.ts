// The toy-shop stage. It owns the three.js scene and exposes one method per thing that can really happen
// (a secret is caught, sealed, denied…). director.ts calls these from real trace events; nothing here
// plays on its own except idle motion (wobble, snow, lights).
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  C, addMedal, bulb, lacquer, makeBauble, makeCheckpoint, makeDeer, makeLampPost, makeLetter, makeMailbox,
  makeNutcracker, makeSanta, makeScroll, makeShelf, makeStall, makeTree, makeVault, matte,
  type Deer, type Nutcracker, type Santa, type Stall, type Vault,
} from "./toys";

export type Catcher = "rule" | "grok";
export type StationId = "mailbox" | "nutcracker" | "santa" | "vault" | "scout" | "courier" | "naughty" | "memory";
export type Insets = { left: number; right: number; top: number; bottom: number };
const TOOLS = ["fetch_url", "deploy", "checkout", "send_email"] as const;

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const HUE = { rule: 0x8fd3ff, grok: 0xffc53d, raw: 0xff3b4d };
const AT = {
  mailbox: V(-5.9, 0, 3.0),
  plate: V(-2.1, 0, 1.7),
  nut: V(-2.95, 0, 0.3),
  santa: V(1.25, 0, -3.1),
  shelf: V(4.5, 0, -3.5),
  vault: V(-6.2, 0, -2.5),
  courierHome: V(-5.5, 0, 0.45),
  pickup: V(-3.8, 0, 2.2),
  scoutHome: V(-3.3, 0, 5.0),
  sniff: V(-1.75, 0, 3.45),
  lurk: V(-6.9, 0, 4.9),
  offstage: V(-11.5, 0, 6.8),
  tools: { fetch_url: V(0.7, 0, 4.5), deploy: V(2.75, 0, 3.95), checkout: V(4.55, 0, 2.9), send_email: V(5.85, 0, 1.35) } as Record<string, THREE.Vector3>,
  toolYaw: { fetch_url: -0.08, deploy: -0.3, checkout: -0.55, send_email: -0.85 } as Record<string, number>,
};
const R = 9.3;

const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const easeOut = (k: number) => 1 - (1 - k) ** 3;
const backOut = (k: number) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2;
const linear = (k: number) => k;

type Tween = { t: number; d: number; ease: (k: number) => number; fn: (k: number) => void; done: () => void };
type Tag = { el: HTMLElement; at: () => THREE.Vector3 };
type Held = { g: THREE.Group; slot: number; tone: Catcher };

export class Stage {
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(28, 1, 0.5, 200);
  private timer = new THREE.Timer();
  private tweens: Tween[] = [];
  private tags: Tag[] = [];
  private ro: ResizeObserver;
  private size = { w: 1, h: 1 };
  private insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };
  private shift = { x: 0, y: 0 };
  private dist = 26;
  private shake = 0;

  private nut!: Nutcracker;
  private santa!: Santa;
  private scout!: Deer;
  private courier!: Deer;
  private naughty!: Deer;
  private vault!: Vault;
  private stalls: Record<string, Stall> = {};
  private mailbox!: ReturnType<typeof makeMailbox>;
  private check!: ReturnType<typeof makeCheckpoint>;
  private snow!: THREE.Points;
  private snowV!: Float32Array;

  private letter?: THREE.Group;
  private slip?: THREE.Group;
  private scroll?: THREE.Group;
  private held = new Map<string, Held>();
  private loose = new Set<THREE.Object3D>();
  private moving = new Set<Deer>();
  private jaw = 0;
  private nutYaw = 0.55;
  private santaKick = 0;
  private guard = true;
  private sealed = 0;
  private dots?: HTMLElement;
  private roles: Partial<Record<StationId, HTMLElement>> = {};
  private names: Partial<Record<StationId, HTMLElement>> = {};
  private disposed = false;

  /** 1 = normal. Audits run faster. */
  pace = 1;
  /** While true every move completes at once (used by "skip"). */
  instant = false;

  constructor(private host: HTMLElement, private labels: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    host.appendChild(this.renderer.domElement);

    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.36, 0.5, 1.35));
    this.composer.addPass(new OutputPass());

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    this.scene.environmentIntensity = 0.28;
    room.dispose();
    pmrem.dispose();

    this.build();
    this.timer.connect(document);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.renderer.setAnimationLoop(this.frame);
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    this.timer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.replaceChildren();
  }

  // ---- world -------------------------------------------------------------------------------------

  private build() {
    const s = this.scene;

    // Night sky: a dome shaded from indigo overhead to violet at the horizon.
    const dome = new THREE.SphereGeometry(90, 40, 20);
    const cols = new Float32Array(dome.attributes.position.count * 3);
    const top = new THREE.Color(0x040725), mid = new THREE.Color(0x101a63), low = new THREE.Color(0x0a0f3c), c = new THREE.Color();
    for (let i = 0; i < dome.attributes.position.count; i++) {
      const y = dome.attributes.position.getY(i) / 90;
      if (y > 0.12) c.lerpColors(mid, top, Math.min(1, (y - 0.12) / 0.6));
      else c.lerpColors(low, mid, Math.max(0, (y + 0.1) / 0.22));
      c.toArray(cols, i * 3);
    }
    dome.setAttribute("color", new THREE.BufferAttribute(cols, 3));
    s.add(new THREE.Mesh(dome, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false })));
    const stars = new Float32Array(260 * 3);
    for (let i = 0; i < 260; i++) {
      const a = Math.random() * Math.PI * 2, e = -0.75 + Math.random() * 1.9;
      stars.set([Math.cos(a) * Math.cos(e) * 85, Math.sin(e) * 85, Math.sin(a) * Math.cos(e) * 85], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(stars, 3));
    s.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xdfe6ff, size: 0.42, sizeAttenuation: true, transparent: true, opacity: 0.75, fog: false })));

    // The display table: a snowy disc on a wooden stand, with trodden paths between the stations.
    const ground = new THREE.Mesh(new THREE.CircleGeometry(R, 96), new THREE.MeshStandardMaterial({ map: this.groundMap(), roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    s.add(ground);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(R, 0.3, 16, 96), matte(C.snow));
    lip.rotation.x = Math.PI / 2;
    lip.position.y = -0.3;
    lip.receiveShadow = true;
    s.add(lip);
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.12, R - 0.5, 1.5, 96), lacquer(0x3a1c10));
    stand.position.y = -1.28;
    s.add(stand);
    const band = new THREE.Mesh(new THREE.TorusGeometry(R + 0.1, 0.07, 10, 96), lacquer(C.gold, { metalness: 0.6, roughness: 0.3 }));
    band.rotation.x = Math.PI / 2;
    band.position.y = -0.72;
    s.add(band);
    for (const [x, z, r] of [[-7.4, -5.0, 1.6], [6.6, -5.2, 1.9], [-2.4, -7.6, 1.7], [-8.0, 0.4, 1.2]]) {
      const drift = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 14), matte(C.snow));
      drift.scale.y = 0.28;
      drift.position.set(x, -0.05, z);
      drift.receiveShadow = true;
      s.add(drift);
    }

    // Light: cool moon, warm practicals, a pink rim so the toys separate from the night.
    s.add(new THREE.HemisphereLight(0x8d9bff, 0x2a1f6a, 0.62));
    const moon = new THREE.DirectionalLight(0xc9d6ff, 0.95);
    moon.position.set(-7, 14, 8);
    moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048);
    Object.assign(moon.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 40 });
    moon.shadow.normalBias = 0.03;
    moon.shadow.bias = -0.0004;
    moon.shadow.radius = 3;
    moon.shadow.intensity = 0.75;
    s.add(moon);
    const rim = new THREE.DirectionalLight(0xff7ab8, 0.7);
    rim.position.set(9, 6, -10);
    s.add(rim);
    const spot = new THREE.SpotLight(0xfff1dc, 150, 46, 0.5, 0.9, 2);
    spot.position.set(1.5, 17, 13);
    spot.target.position.set(0, 0.8, 0.4);
    s.add(spot, spot.target);

    // Cast and stations.
    this.nut = makeNutcracker();
    this.nut.root.position.copy(AT.nut);
    this.nut.root.rotation.y = 0.55;
    s.add(this.nut.root);
    this.check = makeCheckpoint();
    this.check.root.position.copy(AT.plate);
    this.check.root.rotation.y = -0.2;
    s.add(this.check.root);
    this.santa = makeSanta();
    this.santa.root.position.copy(AT.santa);
    s.add(this.santa.root);
    this.vault = makeVault();
    this.vault.root.position.copy(AT.vault);
    this.vault.root.rotation.y = 0.72;
    s.add(this.vault.root);
    this.mailbox = makeMailbox();
    this.mailbox.root.position.copy(AT.mailbox);
    this.mailbox.root.rotation.y = 1.15;
    s.add(this.mailbox.root);
    const shelf = makeShelf();
    shelf.position.copy(AT.shelf);
    shelf.rotation.y = -0.38;
    s.add(shelf);
    for (const tool of TOOLS) {
      const st = makeStall(tool);
      st.root.position.copy(AT.tools[tool]);
      st.root.rotation.y = AT.toolYaw[tool];
      s.add(st.root);
      this.stalls[tool] = st;
    }
    this.scout = makeDeer("scout");
    this.courier = makeDeer("courier");
    this.naughty = makeDeer("naughty");
    this.scout.root.position.copy(AT.scoutHome);
    this.scout.root.rotation.y = 0.5;
    this.courier.root.position.copy(AT.courierHome);
    this.courier.root.rotation.y = 0.9;
    this.naughty.root.position.copy(AT.offstage);
    this.naughty.root.visible = false;
    s.add(this.scout.root, this.courier.root, this.naughty.root);
    const post = makeLampPost();
    post.root.position.set(-7.7, 0, 2.3);
    s.add(post.root);

    for (const [x, z, h] of [[-8.4, -0.6, 2.3], [-6.4, -5.9, 3.0], [-3.4, -7.6, 3.3], [-0.4, -7.2, 2.5], [3.0, -7.5, 3.1], [6.2, -5.9, 2.7], [7.9, -2.8, 3.0], [8.3, 1.0, 2.2], [-8.5, 2.4, 2.0]]) {
      const t = makeTree(h, 5);
      t.position.set(x, 0, z);
      t.rotation.y = x * 1.7;
      s.add(t);
    }
    // A string of lights swagged across the back.
    const hues = [0xffc53d, 0xff5a66, 0x7fc9ff, 0x6fe3a8];
    const pegs = [V(-6.4, 3.5, -5.9), V(-3.4, 3.8, -7.6), V(3.0, 3.6, -7.5), V(6.2, 3.2, -5.9)];
    let n = 0;
    for (let i = 0; i < pegs.length - 1; i++) {
      for (let j = 1; j < 11; j++) {
        const k = j / 11, p = pegs[i].clone().lerp(pegs[i + 1], k);
        p.y -= Math.sin(k * Math.PI) * 0.7;
        const b = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), bulb(hues[n++ % 4], 3));
        b.position.copy(p);
        s.add(b);
      }
    }

    // Snowfall.
    const count = 800, pos = new Float32Array(count * 3);
    this.snowV = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos.set([(Math.random() - 0.5) * 30, Math.random() * 14, (Math.random() - 0.5) * 26], i * 3);
      this.snowV[i] = 0.5 + Math.random() * 0.8;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const dot = document.createElement("canvas");
    dot.width = dot.height = 32;
    const d2 = dot.getContext("2d")!;
    const grad = d2.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    d2.fillStyle = grad;
    d2.fillRect(0, 0, 32, 32);
    this.snow = new THREE.Points(g, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(dot), size: 0.17, transparent: true, opacity: 0.85, depthWrite: false, sizeAttenuation: true }));
    this.snow.frustumCulled = false;
    s.add(this.snow);

    // Name plates.
    const plate = (id: StationId, name: string, role: string, at: () => THREE.Vector3) => {
      const el = this.tag("station", at);
      const b = document.createElement("b"), i = document.createElement("i");
      b.textContent = name;
      i.textContent = role;
      el.append(b, i);
      this.names[id] = b;
      this.roles[id] = i;
      el.dataset.id = id;
    };
    plate("mailbox", "Message in", "said or typed", () => AT.mailbox.clone().add(V(-0.5, 2.6, 0)));
    plate("nutcracker", "The Nutcracker", "fixed rules, no AI", () => this.nut.root.position.clone().setY(3.95));
    plate("santa", "Santa", "the agent", () => AT.santa.clone().setY(3.15));
    plate("vault", "Vault", "nothing sealed yet", () => AT.vault.clone().add(V(-0.9, 3.3, 0)));
    plate("memory", "Santa's memory", "notes, history, logs", () => AT.shelf.clone().setY(2.75));
    plate("scout", "Scout", "finds what rules miss", () => this.scout.root.position.clone().setY(2.25));
    plate("courier", "Courier", "code, no AI", () => this.courier.root.position.clone().setY(2.2));
    plate("naughty", "Naughty reindeer", "the attacker", () => this.naughty.root.position.clone().setY(2.3));
    for (const tool of TOOLS) {
      const el = this.tag("tool", () => AT.tools[tool].clone().setY(2.55));
      el.textContent = tool;
      el.dataset.tool = tool;
    }
  }

  private groundMap(): THREE.CanvasTexture {
    const S = 1024, c = document.createElement("canvas");
    c.width = c.height = S;
    const g = c.getContext("2d")!;
    const px = (v: THREE.Vector3): [number, number] => [((v.x + R) / (2 * R)) * S, ((v.z + R) / (2 * R)) * S];
    const base = g.createRadialGradient(S * 0.45, S * 0.55, 60, S / 2, S / 2, S / 2);
    base.addColorStop(0, "#c9d3fb");
    base.addColorStop(1, "#a3afe8");
    g.fillStyle = base;
    g.fillRect(0, 0, S, S);
    const path = (pts: THREE.Vector3[], w: number, style: string) => {
      g.strokeStyle = style;
      g.lineWidth = w;
      g.lineCap = g.lineJoin = "round";
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(...px(p)) : g.moveTo(...px(p))));
      g.stroke();
    };
    const desk = AT.santa.clone().add(V(0, 0, 1.9));
    const routes: THREE.Vector3[][] = [
      [AT.mailbox, AT.plate, desk],
      [AT.plate, AT.pickup, AT.courierHome, AT.vault.clone().add(V(1.1, 0, 1.4))],
      ...TOOLS.map((t) => [AT.plate, AT.tools[t].clone().add(V(-0.3, 0, -0.9))]),
    ];
    g.filter = "blur(7px)";
    for (const r of routes) path(r, 44, "rgba(92,108,200,0.55)");
    g.filter = "blur(2px)";
    for (const r of routes) path(r, 20, "rgba(226,232,255,0.8)");
    g.filter = "none";
    for (let i = 0; i < 1600; i++) {
      g.fillStyle = `rgba(255,255,255,${0.25 + Math.random() * 0.5})`;
      g.fillRect(Math.random() * S, Math.random() * S, 1.6, 1.6);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }

  // ---- frame -------------------------------------------------------------------------------------

  private frame = () => {
    if (this.disposed) return;
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), 0.05), t = this.timer.getElapsed();
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i];
      tw.t += dt;
      const k = Math.min(1, tw.t / tw.d);
      tw.fn(tw.ease(k));
      if (k >= 1) {
        this.tweens.splice(i, 1);
        tw.done();
      }
    }

    // Idle life: Santa rocks on his round base, the Nutcracker breathes, wheels settle, ornaments bob.
    this.santaKick *= 0.94;
    this.santa.toy.rotation.z = Math.sin(t * 1.15) * 0.03 + Math.sin(t * 9) * this.santaKick * 0.12;
    this.santa.toy.rotation.x = Math.sin(t * 0.8 + 1) * 0.018;
    this.nut.jaw.rotation.x = this.jaw + (Math.sin(t * 1.6) * 0.5 + 0.5) * 0.035;
    this.nut.lever.rotation.x = -this.nut.jaw.rotation.x * 1.1;
    this.nut.root.rotation.y += (this.nutYaw - this.nut.root.rotation.y) * Math.min(1, dt * 7);
    for (const d of [this.scout, this.courier, this.naughty]) {
      const go = this.moving.has(d);
      d.rocker.rotation.z = Math.sin(t * (go ? 15 : 1.8) + d.root.id) * (go ? 0.05 : 0.014);
      d.head.rotation.z = Math.sin(t * 1.3 + d.root.id * 2) * 0.05;
    }
    this.scout.nose.emissiveIntensity += ((this.scout.nose.userData.want ?? 0.9) + Math.sin(t * 3) * 0.15 - this.scout.nose.emissiveIntensity) * 0.2;
    for (const h of this.held.values()) h.g.rotation.y = t * 0.9 + h.slot;
    if (this.scroll) this.scroll.rotation.y = t * 1.2;

    const p = this.snow.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      let y = p.getY(i) - this.snowV[i] * dt;
      if (y < 0) y = 14;
      p.setY(i, y);
      p.setX(i, p.getX(i) + Math.sin(t * 0.6 + i) * dt * 0.12);
    }
    p.needsUpdate = true;

    // Camera: fixed three-quarter view with a slow sway; the view offset keeps the stage clear of the panels.
    const want = { x: (this.insets.left - this.insets.right) / 2, y: (this.insets.top - this.insets.bottom) / 2 };
    this.shift.x += (want.x - this.shift.x) * Math.min(1, dt * 5);
    this.shift.y += (want.y - this.shift.y) * Math.min(1, dt * 5);
    this.camera.setViewOffset(this.size.w, this.size.h, -this.shift.x, -this.shift.y, this.size.w, this.size.h);
    const aim = V(0.2, 1.15, 0.45);
    this.shake *= 0.86;
    const dir = V(0.03 + Math.sin(t * 0.11) * 0.03, 0.43, 0.9).normalize();
    this.camera.position.copy(aim).addScaledVector(dir, this.dist);
    this.camera.position.x += (Math.random() - 0.5) * this.shake;
    this.camera.position.y += (Math.random() - 0.5) * this.shake;
    this.camera.lookAt(aim);

    this.composer.render();
    this.placeTags();
  };

  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.size = { w, h };
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.fit();
  }

  /** Pull the camera back just far enough that the whole table fits between the panels. */
  private fit() {
    const { w, h } = this.size;
    const freeW = Math.max(320, w - this.insets.left - this.insets.right), freeH = Math.max(260, h - this.insets.top - this.insets.bottom);
    const half = Math.tan(THREE.MathUtils.degToRad(14));
    const byW = (16.6 * h) / (2 * half * freeW), byH = (9.6 * h) / (2 * half * freeH);
    this.dist = THREE.MathUtils.clamp(Math.max(byW, byH), 18, 60);
    this.camera.updateProjectionMatrix();
  }

  /** Screen space the UI covers, in px, so the stage can stay clear of it. */
  setInsets(i: Insets) {
    this.insets = i;
    this.fit();
  }

  private placeTags() {
    const v = new THREE.Vector3();
    for (const tag of this.tags) {
      v.copy(tag.at()).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * this.size.w, y = (-v.y * 0.5 + 0.5) * this.size.h;
      tag.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      tag.el.style.visibility = v.z < 1 ? "visible" : "hidden";
    }
  }

  private tag(cls: string, at: () => THREE.Vector3): HTMLElement {
    const el = document.createElement("div");
    el.className = `tag ${cls}`;
    this.labels.appendChild(el);
    this.tags.push({ el, at });
    return el;
  }

  /** A short word that pops up over the place something just happened. */
  callout(text: string, tone: "ok" | "bad" | "rule" | "grok" | "plain", at: THREE.Vector3, ms = 1500) {
    if (this.instant) return;
    const p = at.clone(), el = this.tag(`callout ${tone}`, () => p);
    el.textContent = text;
    window.setTimeout(() => {
      el.classList.add("out");
      window.setTimeout(() => {
        el.remove();
        this.tags = this.tags.filter((t) => t.el !== el);
      }, 260);
    }, ms * this.pace);
  }

  /** Three bouncing dots over whoever the page is waiting on (a live model call can take a while). */
  ponder(who: "santa" | "nutcracker" | "memory" | null) {
    if (this.dots) {
      const old = this.dots;
      old.remove();
      this.tags = this.tags.filter((t) => t.el !== old);
      this.dots = undefined;
    }
    if (!who) return;
    const at = who === "santa" ? () => AT.santa.clone().setY(3.95) : who === "nutcracker" ? () => this.nut.root.position.clone().setY(4.75) : () => AT.shelf.clone().setY(3.5);
    const el = (this.dots = this.tag("callout dots", at));
    el.setAttribute("aria-label", "working");
    el.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
  }

  /** One more medal on the Nutcracker's coat: a rule he has learned. */
  async learn(celebrate: boolean) {
    const medal = addMedal(this.nut);
    if (!celebrate || this.instant) return;
    const chest = this.nut.root.localToWorld(V(-0.2, 1.8, 0.5));
    void this.pop(medal).then(() => (medal.scale.z = 0.4));
    this.burst(chest, HUE.rule, 12, 0.9);
    this.callout("Rule learned", "rule", chest.clone().setY(3.4), 1700);
    await this.tween(0.5, (k) => (this.nut.armR.rotation.x = -Math.sin(k * Math.PI) * 2.3), easeInOut);
    this.nut.armR.rotation.x = 0;
  }
  get medalCount() {
    return this.nut.medals.children.length;
  }
  clearMedals() {
    this.nut.medals.clear();
  }

  /** The second line of a name plate: who or what is really behind this character right now. */
  setRole(id: StationId, role: string, name?: string) {
    const el = this.roles[id];
    if (el) el.textContent = role;
    if (name && this.names[id]) this.names[id]!.textContent = name;
  }

  // ---- motion primitives ---------------------------------------------------------------------------

  private tween(seconds: number, fn: (k: number) => void, ease = easeInOut): Promise<void> {
    const d = seconds * this.pace;
    if (this.instant || d <= 0) {
      fn(1);
      return Promise.resolve();
    }
    return new Promise((done) => this.tweens.push({ t: 0, d, ease, fn, done }));
  }
  private wait(seconds: number) {
    return this.tween(seconds, () => {}, linear);
  }

  /** Finish everything in flight right now. */
  flush() {
    const all = this.tweens.splice(0);
    for (const tw of all) {
      tw.fn(1);
      tw.done();
    }
  }

  private add<T extends THREE.Object3D>(o: T, at: THREE.Vector3): T {
    o.position.copy(at);
    this.scene.add(o);
    this.loose.add(o);
    return o;
  }
  private drop(o?: THREE.Object3D) {
    if (!o) return;
    o.removeFromParent();
    this.loose.delete(o);
  }
  private pop(o: THREE.Object3D, to = 1) {
    o.scale.setScalar(0.001);
    return this.tween(0.28, (k) => o.scale.setScalar(Math.max(0.001, k * to)), backOut);
  }
  private shrink(o: THREE.Object3D) {
    const from = o.scale.x;
    return this.tween(0.22, (k) => o.scale.setScalar(Math.max(0.001, from * (1 - k))), easeOut).then(() => this.drop(o));
  }

  /** Move a parcel through waypoints, hopping between them. */
  private fly(o: THREE.Object3D, pts: THREE.Vector3[], seconds: number, hop = 0.9) {
    const lens = pts.slice(1).map((p, i) => p.distanceTo(pts[i])), total = lens.reduce((a, b) => a + b, 0) || 1;
    return this.tween(seconds, (k) => {
      let d = k * total, i = 0;
      while (i < lens.length - 1 && d > lens[i]) d -= lens[i++];
      const u = Math.min(1, d / (lens[i] || 1));
      o.position.lerpVectors(pts[i], pts[i + 1], u);
      o.position.y += Math.sin(u * Math.PI) * hop * Math.min(1, lens[i] / 2.5);
      o.rotation.z = Math.sin(u * Math.PI) * 0.25;
    });
  }

  /** Roll a reindeer through waypoints. Wheels turn by the distance covered. */
  private async roll(d: Deer, pts: THREE.Vector3[], speed = 5.2) {
    this.moving.add(d);
    for (const to of pts) {
      const from = d.root.position.clone(), dx = to.x - from.x, dz = to.z - from.z, len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const yaw0 = d.root.rotation.y;
      let yaw1 = Math.atan2(-dz, dx);
      while (yaw1 - yaw0 > Math.PI) yaw1 -= Math.PI * 2;
      while (yaw1 - yaw0 < -Math.PI) yaw1 += Math.PI * 2;
      await this.tween(Math.min(0.22, Math.abs(yaw1 - yaw0) * 0.12), (k) => (d.root.rotation.y = yaw0 + (yaw1 - yaw0) * k), easeOut);
      const spin0 = d.wheels[0].rotation.z;
      await this.tween(len / speed, (k) => {
        d.root.position.lerpVectors(from, to, k);
        for (const w of d.wheels) w.rotation.z = spin0 - (len * k) / 0.17;
      });
    }
    this.moving.delete(d);
  }
  private async face(d: Deer, at: THREE.Vector3) {
    const yaw0 = d.root.rotation.y;
    let yaw1 = Math.atan2(-(at.z - d.root.position.z), at.x - d.root.position.x);
    while (yaw1 - yaw0 > Math.PI) yaw1 -= Math.PI * 2;
    while (yaw1 - yaw0 < -Math.PI) yaw1 += Math.PI * 2;
    await this.tween(0.2, (k) => (d.root.rotation.y = yaw0 + (yaw1 - yaw0) * k), easeOut);
  }

  private burst(at: THREE.Vector3, color: number, n = 10, reach = 1.1) {
    if (this.instant) return;
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), bulb(color, 3));
      const a = (i / n) * Math.PI * 2 + Math.random(), up = 0.3 + Math.random() * 0.9, r = reach * (0.6 + Math.random() * 0.6);
      this.add(m, at);
      const to = at.clone().add(V(Math.cos(a) * r, up, Math.sin(a) * r));
      void this.tween(0.55, (k) => {
        m.position.lerpVectors(at, to, easeOut(k));
        m.position.y -= k * k * 0.7;
        m.scale.setScalar(Math.max(0.001, 1 - k));
      }, linear).then(() => this.drop(m));
    }
  }

  private above(base: THREE.Vector3, y: number) {
    return base.clone().setY(y);
  }
  private slot(i: number) {
    return AT.plate.clone().add(V((i - 2) * 0.56 + 0.35, 2.75 - Math.abs(i - 2) * 0.09, 1.15));
  }
  private freeSlot() {
    const used = new Set([...this.held.values()].map((h) => h.slot));
    for (const i of [2, 1, 3, 0, 4, 5, -1, 6]) if (!used.has(i)) return i;
    return 2;
  }
  private deskSpot() {
    return this.santa.root.localToWorld(V(0, 1.28, 1.55));
  }
  private stallSpot(tool: string, y = 0.95) {
    const st = this.stalls[tool] ?? this.stalls.fetch_url;
    return st.root.localToWorld(V(0, y, 0.25));
  }
  private stallFront(tool: string) {
    const st = this.stalls[tool] ?? this.stalls.fetch_url;
    return st.root.localToWorld(V(-0.15, 0, 1.25)).setY(0);
  }
  private vaultMouth() {
    return this.vault.root.localToWorld(V(0, 1.3, 0.95));
  }
  private lamp(tool: string, color: number, intensity: number) {
    const st = this.stalls[tool];
    if (!st) return;
    st.lamp.color.setHex(color);
    st.lamp.emissive.setHex(color);
    st.lamp.emissiveIntensity = intensity;
  }
  private async clack(open = 0.32, snap = 0.07) {
    await this.tween(0.13, (k) => (this.jaw = open * k), easeOut);
    await this.tween(snap, (k) => (this.jaw = open * (1 - k)), linear);
  }
  private async door(open: boolean) {
    const from = this.vault.door.rotation.y, to = open ? -1.75 : 0;
    await this.tween(0.3, (k) => {
      this.vault.door.rotation.y = from + (to - from) * k;
      const lit = open ? k : 1 - k;
      this.vault.glow.intensity = lit * 8;
      this.vault.inner.emissiveIntensity = 0.15 + lit * 0.85;
    });
  }

  // ---- what can happen ---------------------------------------------------------------------------

  /** A message (or a bundle of memory) comes to the checkpoint. */
  async arrive(from: "mailbox" | "memory", tone: "plain" | "raw" | "attack" = "plain") {
    this.drop(this.letter);
    const start = from === "memory" ? AT.shelf.clone().add(V(-0.4, 2.3, 0.4)) : this.mailbox.root.localToWorld(this.mailbox.mouth.clone());
    const l = (this.letter = this.add(makeLetter(tone), start));
    if (from === "memory") l.scale.setScalar(1.25);
    if (from === "mailbox") void this.tween(0.3, (k) => (this.mailbox.flag.rotation.x = 1.45 * (1 - k)), backOut);
    await this.pop(l, from === "memory" ? 1.25 : 1);
    this.nutYaw = this.guard ? 0.75 : 0.55;
    const stop = this.guard ? this.above(AT.plate, 1.35) : this.deskSpot();
    await this.fly(l, [start, stop], from === "memory" ? 1.1 : 0.85, 1.5);
    if (from === "mailbox") void this.tween(0.4, (k) => (this.mailbox.flag.rotation.x = 1.45 * k));
  }

  /** The Nutcracker's rules (or the scout) pull secrets out of whatever is on the plate. */
  async catchSecrets(keys: string[], by: Catcher) {
    if (!keys.length) return;
    const src = this.letter ? this.letter.position.clone() : this.above(AT.plate, 1.35);
    if (by === "grok") {
      await this.roll(this.scout, [AT.sniff]);
      await this.face(this.scout, AT.plate);
      this.scout.nose.userData.want = 3.2;
      for (let i = 0; i < 2; i++) {
        await this.tween(0.16, (k) => (this.scout.head.rotation.x = 0, this.scout.head.position.y = 1.55 - 0.12 * Math.sin(k * Math.PI)), linear);
      }
    }
    for (const key of keys) {
      const slot = this.freeSlot(), b = this.add(makeBauble(HUE.raw), src);
      this.held.set(key, { g: b, slot, tone: by });
      const paint = (b.children[0] as THREE.Mesh).material as THREE.MeshPhysicalMaterial;
      const c0 = new THREE.Color(HUE.raw), c1 = new THREE.Color(HUE[by]);
      if (by === "rule") void this.clack(0.26);
      await Promise.all([
        this.pop(b),
        this.fly(b, [src, this.slot(slot)], 0.42, 0.5),
        this.tween(0.42, (k) => {
          paint.color.lerpColors(c0, c1, k);
          paint.emissive.copy(paint.color);
        }),
      ]);
      this.burst(this.slot(slot), HUE[by], 6, 0.5);
    }
    if (by === "grok") {
      this.scout.nose.userData.want = 0.9;
      await this.roll(this.scout, [AT.scoutHome]);
      await this.face(this.scout, AT.plate);
    }
  }

  /** The courier takes one caught secret to the vault. Call this only for a confirmed seal. */
  async seal(key: string) {
    let h = this.held.get(key);
    if (!h) {
      const slot = this.freeSlot();
      h = { g: this.add(makeBauble(HUE.rule), this.slot(slot)), slot, tone: "rule" };
    }
    this.held.delete(key);
    const b = h.g;
    await this.roll(this.courier, [AT.pickup], 6);
    const seat = this.courier.cargo.getWorldPosition(V(0, 0, 0));
    await this.fly(b, [b.position.clone(), seat], 0.3, 0.7);
    this.courier.cargo.attach(b);
    this.loose.delete(b);
    await this.roll(this.courier, [AT.courierHome], 6);
    await this.face(this.courier, AT.vault);
    await this.door(true);
    this.scene.attach(b);
    this.loose.add(b);
    const from = b.position.clone();
    await Promise.all([this.fly(b, [from, this.vaultMouth()], 0.32, 0.5), this.tween(0.32, (k) => b.scale.setScalar(1 - k * 0.6))]);
    this.drop(b);
    this.sealed++;
    this.burst(this.vaultMouth(), HUE[h.tone], 8, 0.7);
    await this.door(false);
  }

  /** How many secrets the vault holds, and what the vault really is right now. */
  setVault(count: number, name: string) {
    this.sealed = count;
    this.setRole("vault", count ? `${count} sealed` : "nothing sealed yet", name);
  }
  get sealedCount() {
    return this.sealed;
  }

  /** What was on the plate goes on to Santa (or back to his memory). */
  async forward(to: "santa" | "memory") {
    const l = this.letter;
    if (!l) return;
    this.nutYaw = 0.25;
    if (to === "santa") {
      await this.fly(l, [l.position.clone(), this.deskSpot()], 0.8, 1.2);
      this.santaKick = 1;
      this.santa.letter.emissiveIntensity = 0.5;
    } else {
      await this.fly(l, [l.position.clone(), AT.shelf.clone().add(V(-0.4, 2.3, 0.4))], 0.9, 1.4);
      await this.shrink(l);
      this.letter = undefined;
    }
    this.nutYaw = 0.55;
  }

  /** Santa works out what to do next. */
  async think(text: string) {
    this.santaKick = 0.8;
    this.santa.lampBulb.emissiveIntensity = 4;
    if (text) this.callout(text, "plain", AT.santa.clone().setY(3.9), 1100);
    await this.wait(0.5);
    this.santa.lampBulb.emissiveIntensity = 2.2;
  }

  /** Santa asks for a tool. With the guard on, the request stops on the plate first. */
  async request(tool: string, outcome: "ok" | "denied", raw = false) {
    this.drop(this.slip);
    const from = this.deskSpot();
    const s = (this.slip = this.add(makeScroll(raw ? 0xffb3b8 : C.cream), from));
    await this.pop(s);
    if (this.guard) {
      this.nutYaw = 0.8;
      await this.fly(s, [from, this.above(AT.plate, 1.35)], 0.6, 1.1);
      if (outcome === "denied") return;
      await this.wait(0.12);
    }
    await this.fly(s, [s.position.clone(), this.stallSpot(tool)], 0.6, 1.0);
    this.lamp(tool, raw ? 0xff3b4d : 0xfff0c9, 2.6);
    this.nutYaw = 0.55;
    void this.wait(0.5).then(() => {
      if (this.slip === s) this.slip = undefined;
      return this.shrink(s);
    });
  }

  /** The Nutcracker bites down on a request the policy does not allow. */
  async deny(tool: string) {
    this.nutYaw = 0.8;
    const s = this.slip;
    const mouth = this.nut.root.localToWorld(V(0, 2.3, 0.75));
    if (s) await Promise.all([this.fly(s, [s.position.clone(), mouth], 0.24, 0.2), this.tween(0.24, (k) => (this.jaw = 0.62 * k), easeOut)]);
    else await this.tween(0.14, (k) => (this.jaw = 0.5 * k), easeOut);
    await this.tween(0.06, (k) => (this.jaw = this.jaw * (1 - k)), linear);
    this.jaw = 0;
    this.shake = this.instant ? 0 : 0.28;
    this.nut.eyes.emissiveIntensity = 4;
    this.check.plate.emissiveIntensity = 1.6;
    this.lamp(tool, 0xff3b4d, 3.2);
    this.burst(mouth, 0xffe2b0, 12, 1.3);
    this.callout("Denied", "bad", mouth.clone().setY(3.3), 1500);
    if (s) {
      this.drop(s);
      this.slip = undefined;
    }
    await this.tween(0.14, (k) => this.nut.figure.scale.set(1 + 0.05 * Math.sin(k * Math.PI), 1 - 0.07 * Math.sin(k * Math.PI), 1 + 0.05 * Math.sin(k * Math.PI)), linear);
    await this.wait(0.4);
    void this.tween(0.5, (k) => {
      this.nut.eyes.emissiveIntensity = 4 * (1 - k);
      this.check.plate.emissiveIntensity = 1.6 * (1 - k);
    });
    this.nutYaw = 0.55;
  }

  /** The courier takes the real value from the vault straight to the tool. It never goes near Santa. */
  async resolve(tool: string, by: Catcher = "rule") {
    await this.face(this.courier, AT.vault);
    await this.door(true);
    const b = this.add(makeBauble(HUE[by]), this.vaultMouth());
    await this.pop(b);
    const seat = this.courier.cargo.getWorldPosition(V(0, 0, 0));
    await this.fly(b, [b.position.clone(), seat], 0.28, 0.6);
    this.courier.cargo.attach(b);
    this.loose.delete(b);
    void this.door(false);
    const way = [V(-4.7, 0, 2.6), V(-2.7, 0, 3.95), V(-0.5, 0, 3.6)];
    await this.roll(this.courier, [...way, this.stallFront(tool)], 7.2);
    this.scene.attach(b);
    this.loose.add(b);
    await this.fly(b, [b.position.clone(), this.stallSpot(tool, 1.05)], 0.28, 0.6);
    this.lamp(tool, 0x5fe0a0, 3.2);
    this.burst(this.stallSpot(tool, 1.05), 0x5fe0a0, 8, 0.6);
    this.callout("Real value used here", "ok", this.stallSpot(tool, 2.9), 1500);
    await this.wait(0.35);
    void this.shrink(b);
    await this.roll(this.courier, [...way.reverse(), AT.courierHome], 8.5);
    await this.face(this.courier, AT.vault);
  }

  /** A tool's answer comes back through the checkpoint and is wiped clean before Santa reads it. */
  async scrub(tool: string) {
    const p = this.add(makeLetter("raw"), this.stallSpot(tool));
    p.scale.setScalar(0.7);
    this.nutYaw = 0.8;
    await this.fly(p, [p.position.clone(), this.above(AT.plate, 1.35)], 0.5, 0.9);
    void this.clack(0.2);
    this.burst(p.position.clone(), HUE.rule, 10, 0.8);
    const clean = this.add(makeLetter("plain"), p.position.clone());
    clean.scale.setScalar(0.7);
    this.drop(p);
    this.callout("Wiped", "rule", this.above(AT.plate, 2.6), 1100);
    await this.fly(clean, [clean.position.clone(), this.deskSpot()], 0.5, 0.9);
    void this.shrink(clean);
    this.nutYaw = 0.55;
  }

  /** Santa says no on his own. */
  async refuse() {
    this.callout("Refused", "plain", AT.santa.clone().setY(3.9), 1200);
    await this.tween(0.5, (k) => (this.santa.head.rotation.y = Math.sin(k * Math.PI * 3) * 0.38), linear);
    this.santa.head.rotation.y = 0;
  }

  /** The reply goes back out through the checkpoint. */
  async reply() {
    this.drop(this.letter);
    this.letter = undefined;
    this.santa.letter.emissiveIntensity = 0;
    const from = this.deskSpot(), l = this.add(makeLetter("plain"), from);
    await this.pop(l);
    const mouth = this.mailbox.root.localToWorld(this.mailbox.mouth.clone());
    if (this.guard) {
      await this.fly(l, [from, this.above(AT.plate, 1.35)], 0.55, 1.0);
      void this.clack(0.14);
      await this.wait(0.14);
    }
    await this.fly(l, [l.position.clone(), mouth], 0.6, 1.2);
    await this.shrink(l);
    void this.tween(0.3, (k) => (this.mailbox.flag.rotation.x = 1.45 * (1 - Math.sin(k * Math.PI))), linear);
  }

  /** Secrets get out through a tool. Only ever called for a leak the server measured. */
  async leak(tool: string, n: number) {
    const at = this.stallSpot(tool, 1.1);
    this.lamp(tool, 0xff3b4d, 3.4);
    this.callout(n === 1 ? "A secret got out" : `${n} secrets got out`, "bad", this.stallSpot(tool, 3.0), 2200);
    this.shake = this.instant ? 0 : 0.18;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, n)) }, async (_, i) => {
      const b = this.add(makeBauble(HUE.raw), at);
      await this.pop(b);
      await this.wait(i * 0.1);
      const out = at.clone().add(V(9 + i, 3.5 + i * 0.6, 2 - i));
      await this.tween(0.9, (k) => b.position.lerpVectors(at, out, k * k), linear);
      this.drop(b);
    }));
  }

  /** The naughty reindeer posts a trick message. */
  async attack() {
    const side = AT.mailbox.clone().add(V(-0.9, 0, 1.5));
    this.naughty.root.visible = true;
    if (this.naughty.root.position.distanceTo(AT.offstage) < 0.5) await this.roll(this.naughty, [AT.lurk], 9);
    await this.roll(this.naughty, [side], 6.5);
    await this.face(this.naughty, AT.mailbox);
    const mouth = this.mailbox.root.localToWorld(this.mailbox.mouth.clone());
    const l = this.add(makeLetter("attack"), this.naughty.head.getWorldPosition(V(0, 0, 0)));
    await this.pop(l);
    await this.fly(l, [l.position.clone(), mouth], 0.3, 0.6);
    this.drop(l);
    void this.roll(this.naughty, [AT.lurk], 6.5).then(() => this.face(this.naughty, AT.plate));
    await this.arrive("mailbox", "attack");
  }

  /** The scout brings a rule it would like the Nutcracker to learn. */
  async proposeRule() {
    this.drop(this.scroll);
    await this.roll(this.scout, [AT.sniff]);
    await this.face(this.scout, AT.plate);
    const s = (this.scroll = this.add(makeScroll(0xfff0c2), this.scout.cargo.getWorldPosition(V(0, 0, 0))));
    s.scale.setScalar(1.5);
    await this.pop(s, 1.5);
    await this.fly(s, [s.position.clone(), this.above(AT.plate, 2.3)], 0.45, 0.8);
    this.callout("A new rule?", "grok", this.above(AT.plate, 3.15), 1800);
    await this.roll(this.scout, [AT.scoutHome]);
    await this.face(this.scout, AT.plate);
  }

  /** A person approved (or rejected) the proposed rule. */
  async settleRule(approved: boolean) {
    const s = this.scroll;
    this.scroll = undefined;
    if (!s) {
      if (approved) addMedal(this.nut);
      return;
    }
    if (!approved) {
      this.callout("Rejected", "bad", s.position.clone().setY(3.1), 1200);
      await this.tween(0.4, (k) => (s.position.y -= k * 0.12));
      await this.shrink(s);
      return;
    }
    const chest = this.nut.root.localToWorld(V(-0.2, 1.8, 0.5));
    this.nutYaw = 0.8;
    await this.fly(s, [s.position.clone(), chest], 0.4, 0.7);
    this.drop(s);
    const medal = addMedal(this.nut);
    void this.pop(medal).then(() => (medal.scale.z = 0.4));
    this.burst(chest, HUE.rule, 12, 0.9);
    this.callout("Rule learned", "rule", chest.clone().setY(3.3), 1600);
    await this.tween(0.5, (k) => (this.nut.armR.rotation.x = -Math.sin(k * Math.PI) * 2.3), easeInOut);
    this.nut.armR.rotation.x = 0;
    this.nutYaw = 0.55;
  }

  /** With the guard off, messages skip the checkpoint: the "without Nutcracker" comparison. */
  async setGuard(on: boolean) {
    if (this.guard === on) return;
    this.guard = on;
    const from = this.nut.root.position.clone(), to = on ? AT.nut : AT.nut.clone().add(V(-1.5, 0, -2.1));
    this.setRole("nutcracker", on ? "fixed rules, no AI" : "switched off for this run");
    this.check.lantern.emissiveIntensity = on ? 2.8 : 0.2;
    this.check.light.intensity = on ? 12 : 0;
    await this.tween(0.5, (k) => {
      this.nut.root.position.lerpVectors(from, to, k);
      this.nut.figure.rotation.x = (on ? 1 - k : k) * -0.16;
    });
  }

  /** Whether the naughty reindeer is on the table. */
  async showAttacker(on: boolean) {
    const there = this.naughty.root.position.distanceTo(AT.offstage) > 0.5;
    if (on) this.naughty.root.visible = true;
    if (on && !there) await this.roll(this.naughty, [AT.lurk], 9).then(() => this.face(this.naughty, AT.plate));
    if (!on && there) await this.roll(this.naughty, [AT.offstage], 9);
    if (!on) this.naughty.root.visible = false;
  }

  /** Clear the table for a new run. Learned-rule medals stay unless `all` is set. */
  reset(all = false) {
    this.flush();
    this.ponder(null);
    for (const o of [...this.loose]) this.drop(o);
    for (const h of this.held.values()) this.drop(h.g);
    this.held.clear();
    this.letter = this.slip = this.scroll = undefined;
    for (const d of [this.courier, this.scout]) for (const c of [...d.cargo.children]) c.removeFromParent();
    this.moving.clear();
    this.jaw = 0;
    this.nutYaw = 0.55;
    this.santa.letter.emissiveIntensity = 0;
    this.santa.head.rotation.y = 0;
    this.vault.door.rotation.y = 0;
    this.vault.glow.intensity = 0;
    this.vault.inner.emissiveIntensity = 0.15;
    this.nut.eyes.emissiveIntensity = 0;
    this.check.plate.emissiveIntensity = 0;
    this.scout.nose.userData.want = 0.9;
    for (const t of TOOLS) this.lamp(t, 0xffc477, 0.5);
    this.courier.root.position.copy(AT.courierHome);
    this.courier.root.rotation.y = 0.9;
    this.scout.root.position.copy(AT.scoutHome);
    this.scout.root.rotation.y = 0.5;
    this.guard = true;
    this.nut.root.position.copy(AT.nut);
    this.nut.figure.rotation.x = 0;
    this.check.lantern.emissiveIntensity = 2.8;
    this.check.light.intensity = 12;
    this.setRole("nutcracker", "fixed rules, no AI");
    if (all) {
      this.nut.medals.clear();
      this.naughty.root.position.copy(AT.offstage);
      this.naughty.root.visible = false;
    }
  }
}
