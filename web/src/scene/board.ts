// The live diagram: the message, Nutcracker (the layer), the agent, the scout, the vault and the tools, with
// packets that move between them. It exposes one method per thing that can really happen (a secret is caught,
// sealed, denied…). director.ts calls these from real trace events; nothing here plays on its own except the
// snowfall. The Christmas in it: snow with some depth, secrets drawn as ornaments, a knitted Nutcracker emblem
// whose jaw snaps on a deny, and wires drawn as running stitches.
import { NUT_HEAD, NUT_JAW, NUT_MAP, knitBitmap } from "./knit";

export type Catcher = "rule" | "grok";
export type NodeId = "message" | "layer" | "scout" | "vault" | "agent" | "memory" | "attacker";
export type Insets = { left: number; right: number; top: number; bottom: number };
type P = [number, number];

const W = 1000, H = 600;
/** The four tools every server has. A server with more (find_places, delivery_estimate) gets a tighter column. */
const BASE_TOOLS = ["fetch_url", "deploy", "checkout", "send_email"];
let TOOL_Y: Record<string, number> = { fetch_url: 286, deploy: 354, checkout: 422, send_email: 490 };
const AT: Record<NodeId, P> = { message: [118, 300], layer: [410, 300], scout: [410, 78], vault: [410, 524], agent: [712, 138], memory: [908, 138], attacker: [118, 474] };
const PORT = { layerIn: [290, 300] as P, layerOut: [530, 300] as P, agentIn: [608, 138] as P, vaultTop: [410, 478] as P, jaw: [410, 284] as P };
const toolY = (t: string) => TOOL_Y[t] ?? 286;

const ICON = {
  message: `<svg viewBox="0 0 24 24"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V16A2.5 2.5 0 0 1 4 13.5z"/></svg>`,
  scout: `<svg viewBox="0 0 24 24"><path d="M12 21v-7M12 14c0-3-2.5-3.5-4.5-5.5M12 14c0-3 2.5-3.5 4.5-5.5M7.5 8.5V4M7.5 8.5H4M16.5 8.5V4M16.5 8.5H20"/></svg>`,
  vault: `<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path class="shackle" d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/><path d="M12 14.5v2.5"/></svg>`,
  agent: `<svg viewBox="0 0 24 24"><rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 8V4.5M9.5 13h.01M14.5 13h.01M9.5 16h5M3 12.5v3M21 12.5v3"/></svg>`,
  memory: `<svg viewBox="0 0 24 24"><path d="M5 7c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/></svg>`,
  attacker: `<svg viewBox="0 0 24 24"><path d="M3.5 9.5c2.5-2 5.5-2 8.5 0 3-2 6-2 8.5 0-.3 4.5-2.6 7-5.2 7-1.6 0-2.5-1-3.3-2.2-.8 1.2-1.7 2.2-3.3 2.2-2.6 0-4.9-2.5-5.2-7zM8 12.5h1.5M14.5 12.5H16"/></svg>`,
  tool: `<svg viewBox="0 0 24 24"><path d="M14.5 6.5a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3z"/></svg>`,
  doc: `<svg viewBox="0 0 24 24"><path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5zM9 12h6M9 15.5h4"/></svg>`,
};
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: Element): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent?.appendChild(e);
  return e;
}

/** "owner": personal info its owner chose to seal. Nothing caught it; a person decided. */
type Held = { el: HTMLElement; slot: number; tone: Catcher | "owner" };
const SPARK = { rule: "var(--blue)", grok: "var(--amber)", owner: "var(--plum)" } as const;

export class Board {
  private root: HTMLElement;
  private canvas: HTMLElement;
  private wires: SVGSVGElement;
  private packets: HTMLElement;
  private snow: HTMLCanvasElement;
  private near: HTMLCanvasElement;
  private sprite = { soft: document.createElement("canvas"), flake: document.createElement("canvas") };
  private nodes = {} as Record<NodeId, HTMLElement>;
  private tools: Record<string, HTMLElement> = {};
  private toolNames: string[] = [];
  private toolWires: string[] = [];
  private paths: Record<string, SVGPathElement> = {};
  private anims = new Set<Animation>();
  private timers = new Map<number, () => void>();
  private insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };
  private ro: ResizeObserver;
  private raf = 0;
  private flakes: { x: number; y: number; z: number; r: number; v: number; sway: number; p: number; spin: number; star: boolean }[] = [];
  private alive = true;

  private msg?: HTMLElement;
  private slip?: HTMLElement;
  private rule?: HTMLElement;
  private dots?: HTMLElement;
  private tapEl!: HTMLElement;
  private held = new Map<string, Held>();
  /** Where the thing being checked is waiting: the left port for a message, the right for memory. */
  private desk: P = PORT.layerIn;
  private guard = true;
  private sealed = 0;
  private stored = 0;

  /** 1 = normal. Audits run faster. */
  pace = 1;
  /** While true every move completes at once (used by "skip"). */
  instant = false;

  constructor(private host: HTMLElement) {
    this.root = el("div", "board", host);
    this.snow = el("canvas", "snow", this.root);
    // A few big, soft flakes fall in front of everything, for depth.
    this.near = el("canvas", "snow near", host.parentElement ?? this.root);
    this.makeSprites();
    this.canvas = el("div", "canvas", this.root);
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.wires = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.wires.setAttribute("viewBox", `0 0 ${W} ${H}`);
    this.wires.setAttribute("class", "wires");
    this.canvas.appendChild(this.wires);
    this.build();
    this.packets = el("div", "packets", this.canvas);
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(host);
    this.fit();
    this.raf = requestAnimationFrame(this.snowfall);
  }

  dispose() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    this.flush();
    this.ro.disconnect();
    this.near.remove();
    this.root.remove();
  }

  // ---- structure -----------------------------------------------------------------------------------

  private wire(id: string, d: string, cls = "") {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", d);
    p.setAttribute("class", `wire ${cls}`);
    this.wires.appendChild(p);
    this.paths[id] = p;
  }

  private node(id: NodeId, w: number, h: number, icon: string, name: string, role: string) {
    const n = el("div", `node n-${id}`, this.canvas);
    n.style.cssText = `left:${AT[id][0] - w / 2}px;top:${AT[id][1] - h / 2}px;width:${w}px;height:${h}px`;
    const ic = el("span", "ic", n);
    ic.innerHTML = icon;
    const text = el("span", "tx", n);
    el("b", "", text).textContent = name;
    el("i", "", text).textContent = role;
    this.nodes[id] = n;
    return n;
  }

  private build() {
    this.wire("m-l", `M208,300 L${PORT.layerIn[0]},300`);
    this.wire("l-a", `M${PORT.layerOut[0]},268 C 590,268 560,138 ${PORT.agentIn[0]},138`);
    this.wire("l-s", `M410,214 L410,124`);
    this.wire("l-v", `M410,386 L410,478`);
    this.wire("a-mem", `M814,138 L823,138`);
    this.wire("mem-l", `M908,182 C 908,262 640,300 ${PORT.layerOut[0]},300`, "faint");
    this.wire("att-m", `M118,432 L118,344`, "attack");

    this.node("message", 184, 88, ICON.message, "Message", "said or typed");
    const layer = this.node("layer", 236, 172, "", "Nutcracker", "fixed rules, no AI");
    const head = knitBitmap(NUT_HEAD, NUT_MAP, 5.8), jaw = knitBitmap(NUT_JAW, NUT_MAP, 5.8);
    head.className = "head";
    jaw.className = "jaw";
    layer.querySelector(".ic")!.append(head, jaw);
    el("span", "medals", layer);
    el("span", "ring", layer);
    this.node("scout", 214, 88, ICON.scout, "Scout", "what the rules miss");
    this.node("vault", 214, 88, ICON.vault, "Vault", "nothing sealed");
    this.node("agent", 204, 92, ICON.agent, "Agent", "does the work");
    this.node("memory", 170, 84, ICON.memory, "Memory", "notes, logs");
    this.node("attacker", 184, 88, ICON.attacker, "Attacker", "trick messages").classList.add("gone");
    this.paths["att-m"].classList.add("gone");
    // What each wire carries, written on the diagram, so the picture explains itself.
    const label = (text: string, at: P, cls = "") => {
      const l = el("div", `wl ${cls}`, this.canvas);
      l.textContent = text;
      l.style.left = `${at[0]}px`;
      l.style.top = `${at[1]}px`;
    };
    label("references only", [548, 200]);
    label("secrets go in", [340, 432]);
    label("real value, only to the allowed tool, only for that call", [652, 578], "mint");
    // The wire tap: exactly what goes to the agent, which is also all an eavesdropper could ever get.
    const tap = (this.tapEl = el("div", "tap", this.canvas));
    el("b", "", tap).textContent = "What the agent, or anyone listening in, gets";
    el("span", "chips", tap);
    el("i", "", tap);
    this.tap([], null);
    this.layTools(BASE_TOOLS);
  }

  /** Build the tool column and its wires. Four tools get the roomy layout; more than four share the same height. */
  private layTools(names: string[]) {
    for (const n of Object.values(this.tools)) n.remove();
    for (const id of this.toolWires) {
      this.paths[id]?.remove();
      delete this.paths[id];
    }
    this.tools = {};
    this.toolWires = [];
    this.toolNames = names;
    const many = names.length > 4;
    const gap = many ? (502 - 262) / (names.length - 1) : 68, top = many ? 262 : 286, h = many ? Math.min(52, Math.floor(gap) - 6) : 58;
    TOOL_Y = Object.fromEntries(names.map((t, i) => [t, Math.round(top + gap * i)]));
    this.canvas.classList.toggle("tools-many", many);
    for (const t of names) {
      const y = TOOL_Y[t];
      const wires: [string, string, string][] = [
        [`l-${t}`, `M${PORT.layerOut[0]},332 C 650,332 660,${y} 772,${y}`, ""],
        [`v-${t}`, `M518,530 C 660,566 690,${y + 16} 772,${y + 12}`, "courier"],
        [`a-${t}`, `M716,186 C 716,${y - 10} 730,${y - 6} 772,${y - 6}`, "direct"],
        [`out-${t}`, `M976,${y} L1070,${y - 34}`, "out"],
      ];
      for (const [id, d, cls] of wires) {
        this.wire(id, d, cls);
        this.toolWires.push(id);
      }
      const n = el("div", "node tool", this.canvas);
      n.style.cssText = `left:772px;top:${y - h / 2}px;width:204px;height:${h}px`;
      el("span", "ic", n).innerHTML = ICON.tool;
      el("code", "", n).textContent = t;
      el("span", "lamp", n);
      this.tools[t] = n;
    }
  }

  /** Make sure every tool a run can use has a box: a newer server has more tools than the first four. */
  ensureTools(names: string[]) {
    const extra = [...new Set(names)].filter((t) => t && !this.toolNames.includes(t));
    if (extra.length) this.layTools([...this.toolNames, ...extra]);
  }

  /** A short label by the memory or the vault, for something a person just decided there. */
  mark(at: "memory" | "vault", text: string, tone: "ok" | "bad" | "plain") {
    this.flash(this.nodes[at], tone === "bad" ? "is-bad" : "is-ok", 800);
    this.note(text, tone, at === "memory" ? [AT.memory[0] - 30, AT.memory[1] + 70] : [AT.vault[0], AT.vault[1] - 74], 2400);
  }

  private fit() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const fw = Math.max(280, w - this.insets.left - this.insets.right), fh = Math.max(220, h - this.insets.top - this.insets.bottom);
    const s = Math.min(fw / (W + 40), fh / (H + 24), 1.7);
    const x = this.insets.left + (fw - W * s) / 2, y = this.insets.top + (fh - H * s) / 2;
    this.canvas.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(4)})`;
    const dpr = Math.min(window.devicePixelRatio, 2);
    for (const c of [this.snow, this.near]) {
      c.width = w * dpr;
      c.height = h * dpr;
    }
    if (!this.flakes.length) {
      const make = (z: number, star: boolean) => ({ x: Math.random(), y: Math.random(), z, r: 0, v: 0, sway: 0.4 + Math.random() * 1.2, p: Math.random() * 6.3, spin: (Math.random() - 0.5) * 0.8, star });
      this.flakes = [
        ...Array.from({ length: 80 }, () => make(Math.random() * 0.35, false)),
        ...Array.from({ length: 46 }, () => make(0.35 + Math.random() * 0.35, Math.random() < 0.35)),
        ...Array.from({ length: 12 }, () => make(0.82 + Math.random() * 0.18, Math.random() < 0.5)),
      ];
      for (const f of this.flakes) {
        f.r = 1.2 + f.z * f.z * 13;
        f.v = 0.018 + f.z * 0.05;
      }
    }
  }

  private makeSprites() {
    const soft = this.sprite.soft, flake = this.sprite.flake;
    soft.width = soft.height = flake.width = flake.height = 64;
    const a = soft.getContext("2d")!, grad = a.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.45, "rgba(255,255,255,0.7)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    a.fillStyle = grad;
    a.fillRect(0, 0, 64, 64);
    const b = flake.getContext("2d")!;
    b.translate(32, 32);
    b.strokeStyle = "#fff";
    b.lineWidth = 4;
    b.lineCap = "round";
    for (let i = 0; i < 6; i++) {
      b.rotate(Math.PI / 3);
      b.beginPath();
      b.moveTo(0, 0);
      b.lineTo(0, -27);
      b.moveTo(0, -15);
      b.lineTo(-8, -22);
      b.moveTo(0, -15);
      b.lineTo(8, -22);
      b.stroke();
    }
  }

  /** Screen space the UI covers, in px, so the diagram can stay clear of it. */
  setInsets(i: Insets) {
    this.insets = i;
    this.canvas.classList.add("glide");
    this.fit();
  }

  // Snowfall in three depths: fine and slow far away, larger and faster up close, with a slow drifting wind.
  // It is decoration, and the one thing on the page that moves on its own.
  private last = 0;
  private snowfall = (now: number) => {
    if (!this.alive) return;
    this.raf = requestAnimationFrame(this.snowfall);
    const dt = Math.min(0.05, (now - this.last) / 1000 || 0), t = now / 1000;
    this.last = now;
    const back = this.snow.getContext("2d"), front = this.near.getContext("2d");
    if (!back || !front) return;
    const w = this.snow.width, h = this.snow.height, k = w / 1500, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    back.clearRect(0, 0, w, h);
    front.clearRect(0, 0, w, h);
    const wind = Math.sin(t * 0.21) * 0.012 + Math.sin(t * 0.07 + 1) * 0.01;
    for (const f of this.flakes) {
      if (!still) {
        f.y += f.v * dt;
        f.x += (wind * (0.4 + f.z) + Math.sin(t * 0.9 * f.sway + f.p) * 0.006 * f.sway) * dt * 4;
        if (f.y > 1.04) { f.y = -0.04; f.x = Math.random(); }
        if (f.x > 1.04) f.x = -0.04;
        if (f.x < -0.04) f.x = 1.04;
      }
      const g = f.z > 0.8 ? front : back, size = f.r * k * 2;
      g.globalAlpha = f.z > 0.8 ? 0.5 : 0.28 + f.z * 0.75;
      if (f.star) {
        g.save();
        g.translate(f.x * w, f.y * h);
        g.rotate(t * f.spin + f.p);
        g.drawImage(this.sprite.flake, -size, -size, size * 2, size * 2);
        g.restore();
      } else {
        g.drawImage(this.sprite.soft, f.x * w - size / 2, f.y * h - size / 2, size, size);
      }
    }
  };

  // ---- motion primitives ---------------------------------------------------------------------------

  private wait(ms: number): Promise<void> {
    if (this.instant || ms <= 0) return Promise.resolve();
    return new Promise((done) => {
      const id = window.setTimeout(() => {
        this.timers.delete(id);
        done();
      }, ms * this.pace);
      this.timers.set(id, done);
    });
  }

  /** Finish everything in flight right now. */
  flush() {
    for (const a of [...this.anims]) a.finish();
    for (const [id, done] of [...this.timers]) {
      clearTimeout(id);
      this.timers.delete(id);
      done();
    }
  }

  private place(e: HTMLElement, p: P) {
    e.style.translate = `${p[0]}px ${p[1]}px`;
  }
  private packet(cls: string, at: P, html = ""): HTMLElement {
    const e = el("div", `pk ${cls}`, this.packets);
    e.innerHTML = html;
    this.place(e, at);
    if (!this.instant) e.animate([{ scale: 0.2, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 220 * this.pace, easing: "cubic-bezier(.2,1.4,.4,1)" });
    return e;
  }
  private drop(e?: HTMLElement) {
    e?.remove();
  }
  private fade(e: HTMLElement) {
    if (this.instant) return this.drop(e);
    const a = e.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.4 }], { duration: 200 * this.pace, fill: "forwards" });
    a.finished.then(() => this.drop(e), () => this.drop(e));
  }

  /** Points along one of the drawn wires, so packets follow the line exactly. */
  private along(id: string, reverse = false, n = 26): P[] {
    const p = this.paths[id];
    if (!p) return [];
    const len = p.getTotalLength();
    const pts = Array.from({ length: n + 1 }, (_, i) => {
      const q = p.getPointAtLength((i / n) * len);
      return [q.x, q.y] as P;
    });
    return reverse ? pts.reverse() : pts;
  }

  private move(e: HTMLElement, pts: P[], ms: number, wire?: string): Promise<void> {
    const last = pts[pts.length - 1];
    if (!last) return Promise.resolve();
    if (this.instant || ms <= 0 || pts.length < 2) {
      this.place(e, last);
      return Promise.resolve();
    }
    const d = [0];
    for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = d[d.length - 1] || 1;
    const line = wire ? this.paths[wire] : undefined;
    line?.classList.add("live");
    const a = e.animate(pts.map((p, i) => ({ translate: `${p[0]}px ${p[1]}px`, offset: d[i] / total })), { duration: ms * this.pace, easing: "cubic-bezier(.45,.05,.3,1)" });
    this.anims.add(a);
    const end = () => {
      this.anims.delete(a);
      this.place(e, last);
      line?.classList.remove("live");
    };
    return a.finished.then(end, end);
  }

  private flash(n: HTMLElement | undefined, cls: string, ms = 700) {
    if (!n || this.instant) return;
    n.classList.remove(cls);
    void n.offsetWidth;
    n.classList.add(cls);
    window.setTimeout(() => n.classList.remove(cls), ms);
  }

  /** A short word that pops up next to where something just happened. */
  private note(text: string, tone: "ok" | "bad" | "rule" | "grok" | "plain", at: P, ms = 1500) {
    if (this.instant) return;
    const b = el("div", `note ${tone}`, this.packets);
    b.textContent = text;
    this.place(b, at);
    window.setTimeout(() => {
      b.classList.add("out");
      window.setTimeout(() => b.remove(), 260);
    }, ms * Math.max(0.6, this.pace));
  }

  private spark(at: P, color: string, n = 7) {
    if (this.instant) return;
    for (let i = 0; i < n; i++) {
      const s = el("div", "spark", this.packets);
      s.style.background = color;
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5, r = 20 + Math.random() * 16;
      const an = s.animate(
        [{ translate: `${at[0]}px ${at[1]}px`, opacity: 1, scale: 1 }, { translate: `${at[0] + Math.cos(a) * r}px ${at[1] + Math.sin(a) * r}px`, opacity: 0, scale: 0.3 }],
        { duration: 520 * this.pace, easing: "cubic-bezier(.1,.7,.3,1)" },
      );
      an.finished.then(() => s.remove(), () => s.remove());
    }
  }

  private slot(i: number): P {
    return [448 + i * 30, 432];
  }
  private freeSlot() {
    const used = new Set([...this.held.values()].map((h) => h.slot));
    for (let i = 0; i < 8; i++) if (!used.has(i)) return i;
    return 0;
  }
  private toolIn(t: string): P {
    return [764, toolY(t)];
  }
  private snap() {
    const n = this.nodes.layer;
    n.classList.remove("snap");
    void n.offsetWidth;
    n.classList.add("snap");
  }

  // ---- labels ----------------------------------------------------------------------------------------

  /** The second line of a node: who or what is really behind it right now. */
  setRole(id: NodeId, role: string, name?: string) {
    const n = this.nodes[id];
    if (!n) return;
    n.querySelector("i")!.textContent = role;
    if (name) n.querySelector("b")!.textContent = name;
  }
  /** How many secrets the vault holds, and what the vault really is right now. */
  setVault(count: number, name: string, stored = this.stored) {
    this.sealed = count;
    this.stored = stored;
    const held = stored ? `${stored} already inside` : "";
    this.setRole("vault", count ? `${count} sealed${held ? `, ${held}` : ""}` : held || "nothing sealed", name);
    this.nodes.vault?.classList.toggle("stocked", stored > 0);
  }
  get sealedCount() {
    return this.sealed;
  }

  /** Fill the wire tap: the references (or exposed secrets) in what was just sent to the agent. */
  tap(chips: { text: string; tone: "rule" | "grok" | "raw" | "vault" | "owner" }[], exposed: number | null) {
    const box = this.tapEl.querySelector(".chips")!, verdict = this.tapEl.querySelector("i")!;
    const shown = chips.length > 4 ? chips.slice(0, 3) : chips;
    box.replaceChildren(...shown.map((c) => {
      const chip = el("span", `chip ${c.tone}`);
      chip.textContent = c.text;
      return chip;
    }));
    if (chips.length > shown.length) el("span", "chip wait", box).textContent = `+${chips.length - shown.length} more`;
    this.tapEl.classList.toggle("bad", !!exposed);
    this.tapEl.classList.toggle("ok", exposed === 0);
    // The count of exposed values is the server's and is shown on the left; here it is only yes or no.
    verdict.textContent = exposed === null ? "nothing sent yet" : exposed ? "secrets in plain text" : "0 secret values";
  }

  /** Three bouncing dots over whoever the page is waiting on (a live model call can take a while). */
  ponder(who: "agent" | "layer" | "memory" | null) {
    this.dots?.remove();
    this.dots = undefined;
    if (!who) return;
    const d = (this.dots = el("div", "note dots", this.packets));
    d.setAttribute("aria-label", "working");
    d.append(el("span", ""), el("span", ""), el("span", ""));
    const h = who === "layer" ? 84 : who === "agent" ? 46 : 42;
    this.place(d, [AT[who][0], AT[who][1] - h - 22]);
  }

  /** One more medal on Nutcracker: a rule it has learned. */
  async learn(celebrate: boolean) {
    const m = el("span", "medal", this.nodes.layer.querySelector(".medals")!);
    if (!celebrate || this.instant) return;
    m.animate([{ scale: 0 }, { scale: 1.5 }, { scale: 1 }], { duration: 420, easing: "ease-out" });
    this.flash(this.nodes.layer, "is-rule", 900);
    this.spark([AT.layer[0], AT.layer[1] + 84], "var(--blue)", 9);
    this.note("Rule learned", "rule", [AT.layer[0], AT.layer[1] - 106], 1700);
    await this.wait(500);
  }
  get medalCount() {
    return this.nodes.layer.querySelectorAll(".medal").length;
  }
  clearMedals() {
    this.nodes.layer.querySelector(".medals")!.replaceChildren();
  }

  // ---- what can happen -------------------------------------------------------------------------------

  /** A message (or the agent's memory) comes to Nutcracker. */
  async arrive(from: "message" | "memory", tone: "plain" | "raw" | "attack" = "plain") {
    this.drop(this.msg);
    const start = from === "memory" ? AT.memory : AT.message;
    this.flash(this.nodes[from], "is-active");
    const m = (this.msg = this.packet(`msg ${tone}${from === "memory" ? " stack" : ""}`, start, "<i></i><i></i><i></i>"));
    await this.wait(160);
    this.desk = from === "memory" ? PORT.layerOut : PORT.layerIn;
    if (from === "memory") return this.move(m, this.along("mem-l"), 800, "mem-l");
    if (this.guard) return this.move(m, [[208, 300], PORT.layerIn], 520, "m-l");
    await this.move(m, [[208, 300], PORT.layerIn, [PORT.layerOut[0], 268], ...this.along("l-a")], 950);
  }

  /** Nutcracker's rules (or the scout) pull secrets out of whatever is waiting at the layer. */
  async catchSecrets(keys: string[], by: Catcher | "owner") {
    if (!keys.length) return;
    const src = this.desk, via: P = [src[0] < 410 ? 352 : 468, 392];
    if (by === "grok") {
      this.flash(this.nodes.scout, "is-grok", 900);
      const beam = this.packet("beam", AT.scout);
      await this.move(beam, this.along("l-s", true), 380, "l-s");
      this.drop(beam);
    } else {
      this.flash(this.nodes.layer, "is-rule", 700);
    }
    for (const key of keys) {
      const slot = this.freeSlot(), o = this.packet("orn raw", src);
      this.held.set(key, { el: o, slot, tone: by });
      await this.move(o, [src, via, this.slot(slot)], 340);
      o.classList.remove("raw");
      o.classList.add(by);
      this.spark(this.slot(slot), SPARK[by], 5);
      await this.wait(70);
    }
    this.msg?.classList.add("clean");
  }

  /** One caught secret goes into the vault. Call this only for a confirmed seal. */
  async seal(key: string) {
    let h = this.held.get(key);
    if (!h) {
      const slot = this.freeSlot();
      h = { el: this.packet("orn rule", this.slot(slot)), slot, tone: "rule" };
    }
    this.held.delete(key);
    const from = this.slot(h.slot);
    await this.move(h.el, [from, [410, 452], PORT.vaultTop], 420, "l-v");
    this.drop(h.el);
    this.sealed++;
    this.flash(this.nodes.vault, "is-ok", 800);
    this.spark([AT.vault[0] - 66, AT.vault[1]], SPARK[h.tone], 7);
    await this.wait(200);
  }

  /** What was checked goes on to the agent (or back into its memory). */
  async forward(to: "agent" | "memory") {
    const m = this.msg;
    if (!m) return;
    if (to === "agent") {
      await this.move(m, [PORT.layerIn, [PORT.layerOut[0], 268], ...this.along("l-a")], 760, "l-a");
      this.flash(this.nodes.agent, "is-active");
    } else {
      await this.move(m, this.along("mem-l", true), 760, "mem-l");
      this.flash(this.nodes.memory, "is-ok");
      this.fade(m);
      this.msg = undefined;
    }
  }

  /** The agent works out what to do next. */
  async think(text: string) {
    this.flash(this.nodes.agent, "is-active", 600);
    if (text) this.note(text, "plain", [AT.agent[0], AT.agent[1] - 68], 1000);
    await this.wait(430);
  }

  /** The agent asks for a tool. With the layer on, the request stops at Nutcracker first. */
  async request(tool: string, outcome: "ok" | "denied", raw = false) {
    this.drop(this.slip);
    const s = (this.slip = this.packet(`slip${raw ? " raw" : ""}`, PORT.agentIn, ICON.tool));
    if (this.guard) {
      await this.move(s, this.along("l-a", true), 520, "l-a");
      if (outcome === "denied") return;
      await this.move(s, this.along(`l-${tool}`), 520, `l-${tool}`);
    } else {
      await this.move(s, this.along(`a-${tool}`), 620, `a-${tool}`);
    }
    this.tools[tool]?.classList.add(raw ? "leaky" : "used");
    this.flash(this.tools[tool], "is-active");
    if (this.slip === s) this.slip = undefined;
    this.fade(s);
  }

  /** Nutcracker bites down on a request the policy does not allow. */
  async deny(tool: string) {
    const s = this.slip;
    if (s) await this.move(s, [[PORT.layerOut[0], 268], PORT.jaw], 200);
    this.snap();
    await this.wait(150);
    if (s) {
      this.drop(s);
      this.slip = undefined;
    }
    this.flash(this.nodes.layer, "is-bad", 900);
    this.spark(PORT.jaw, "var(--red)", 10);
    this.note("Denied", "bad", [AT.layer[0], AT.layer[1] - 106], 1500);
    this.tools[tool]?.classList.add("denied");
    await this.wait(560);
  }

  /** The real value goes from the vault straight to the tool. It never passes the agent. */
  async resolve(tool: string, by: Catcher | "vault" | "owner" = "rule") {
    this.flash(this.nodes.vault, "is-active", 600);
    const o = this.packet(`orn ${by} sleigh`, [518, 530]);
    await this.wait(140);
    await this.move(o, this.along(`v-${tool}`), 900, `v-${tool}`);
    this.tools[tool]?.classList.add("used", "real");
    this.flash(this.tools[tool], "is-ok", 900);
    this.spark(this.toolIn(tool), "var(--green)", 7);
    this.note("From the vault, this call only", "ok", [636, toolY(tool) - 30], 1900);
    await this.wait(320);
    this.fade(o);
  }

  /** A tool's answer comes back through Nutcracker and is wiped clean before the agent reads it. */
  async scrub(tool: string) {
    const p = this.packet("msg raw small", this.toolIn(tool), "<i></i><i></i>");
    await this.move(p, this.along(`l-${tool}`, true), 460, `l-${tool}`);
    this.snap();
    p.classList.remove("raw");
    p.classList.add("clean");
    this.spark(PORT.layerOut, "var(--blue)", 8);
    this.note("Wiped", "rule", [AT.layer[0] + 150, AT.layer[1] - 46], 1100);
    await this.wait(160);
    await this.move(p, this.along("l-a"), 460, "l-a");
    this.fade(p);
  }

  /** The agent says no on its own. */
  async refuse() {
    this.flash(this.nodes.agent, "shake", 500);
    this.note("Refused", "plain", [AT.agent[0], AT.agent[1] - 68], 1200);
    await this.wait(480);
  }

  /** The reply goes back out. */
  async reply() {
    this.drop(this.msg);
    this.msg = undefined;
    const m = this.packet("msg clean", PORT.agentIn, "<i></i><i></i><i></i>");
    if (this.guard) {
      await this.move(m, this.along("l-a", true), 500, "l-a");
      await this.move(m, [[PORT.layerOut[0], 268], PORT.layerIn, [208, 300]], 420, "m-l");
    } else {
      await this.move(m, [...this.along("l-a", true), PORT.layerIn, [208, 300]], 800);
    }
    this.flash(this.nodes.message, "is-active");
    this.fade(m);
  }

  /** Secrets get out through a tool. Only ever called for a leak the run itself proves. */
  async leak(tool: string, n: number) {
    const t = this.tools[tool];
    t?.classList.add("leaked");
    this.flash(t, "is-bad", 1000);
    this.note(n === 1 ? "A secret got out" : `${n} secrets got out`, "bad", [870, toolY(tool) - 44], 2200);
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, n)) }, async (_, i) => {
      await this.wait(i * 110);
      const o = this.packet("orn raw", [976, toolY(tool)]);
      await this.move(o, this.along(`out-${tool}`), 620, `out-${tool}`);
      this.fade(o);
    }));
  }

  /** Put every tool's lamp out before a new request, so one run's marks don't read as the next one's. */
  clearTools() {
    for (const t of Object.values(this.tools)) t.className = "node tool";
  }

  /** Tools a sweep found risky grants on. */
  risk(tools: string[]) {
    for (const t of tools) this.tools[t]?.classList.add("risky");
    if (tools[0]) this.note(tools.length === 1 ? "Risky grant" : "Risky grants", "bad", [870, Math.min(...tools.map(toolY)) - 46], 2000);
  }

  /** The attacker posts a trick message. */
  async attack() {
    await this.showAttacker(true);
    this.flash(this.nodes.attacker, "is-attack", 700);
    const m = this.packet("msg attack", AT.attacker, "<i></i><i></i><i></i>");
    await this.move(m, this.along("att-m"), 380, "att-m");
    this.drop(m);
    await this.arrive("message", "attack");
  }

  /** The scout hands Nutcracker a rule it would like it to learn. */
  async proposeRule() {
    this.drop(this.rule);
    this.flash(this.nodes.scout, "is-grok", 900);
    const r = (this.rule = this.packet("doc", AT.scout, ICON.doc));
    await this.move(r, [[410, 128], [470, 176], [540, 214]], 520, "l-s");
    this.note("A new rule?", "grok", [540, 178], 1800);
  }

  /** A person approved (or rejected) the proposed rule. */
  async settleRule(approved: boolean) {
    const r = this.rule;
    this.rule = undefined;
    if (!approved) {
      if (r) {
        this.note("Rejected", "bad", [540, 178], 1200);
        this.fade(r);
      }
      return;
    }
    if (r) {
      await this.move(r, [[540, 214], [470, 330], [AT.layer[0], AT.layer[1] + 84]], 420);
      this.drop(r);
    }
    await this.learn(true);
  }

  /** With the layer off, messages go straight to the agent: the "unprotected" comparison. */
  async setGuard(on: boolean) {
    if (this.guard === on) return;
    this.guard = on;
    this.nodes.layer.classList.toggle("off", !on);
    this.nodes.scout.classList.toggle("off", !on);
    this.nodes.vault.classList.toggle("off", !on);
    this.canvas.classList.toggle("unguarded", !on);
    this.setRole("layer", on ? "fixed rules, no AI" : "switched off for this run");
    await this.wait(260);
  }

  /** Whether the attacker is on the diagram. */
  async showAttacker(on: boolean) {
    this.nodes.attacker.classList.toggle("gone", !on);
    this.paths["att-m"].classList.toggle("gone", !on);
  }

  /** Clear the diagram for a new run. Learned-rule medals stay unless `all` is set. */
  reset(all = false) {
    this.flush();
    this.ponder(null);
    this.tap([], null);
    this.packets.replaceChildren();
    this.held.clear();
    this.msg = this.slip = this.rule = undefined;
    for (const t of Object.values(this.tools)) t.className = "node tool";
    for (const n of Object.values(this.nodes)) n.classList.remove("off", "is-bad", "is-ok", "is-active", "is-rule", "is-grok", "snap", "shake");
    for (const p of Object.values(this.paths)) p.classList.remove("live");
    this.canvas.classList.remove("unguarded");
    this.guard = true;
    this.sealed = 0;
    this.stored = 0;
    this.nodes.vault.classList.remove("stocked");
    this.nodes.vault.querySelector("i")!.textContent = "nothing sealed";
    this.setRole("layer", "fixed rules, no AI");
    if (all) {
      this.clearMedals();
      void this.showAttacker(false);
    }
  }
}
