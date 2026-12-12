// Turns what the server reports into what the page shows and what the toys do, one real event at a time.
// Every stage move below is triggered by a TraceEvent, a Flag, an Attempt or a Rule from the API (or from a
// recorded fixture, when the page says so). Nothing is scripted here.
import type { AuditFinding, AuditReport, Attempt, Finding, Flag, Policy, Rule, Run, ScanResponse, SweepReport, TraceEvent } from "../../shared/schema";
import { ApiError, fixture, live, reachable, sample, type Api, type TargetId } from "./api";
import type { Catcher, Stage } from "./scene/stage";

export type Tone = "plain" | "rule" | "grok" | "ok" | "bad";
export type Act = "say" | "sweep" | "attack";
export type Secret = {
  key: string; label: string; kind: string; by: Catcher;
  /** Caught by a rule the Nutcracker learned from the scout, not a built-in one. */
  learned: boolean;
  state: "found" | "caught" | "sealed" | "failed";
  allow: string[] | null; reason: string; where: string;
  used: string[]; blocked: string[];
};
export type Segment = { text: string } | { key: string };
export type Line = { seq: number; kind: string; text: string; tone: Tone };
export type Outcome = "trying" | "refused" | "denied" | "leaked";
export type AttemptView = { n: number; technique: string; message: string; outcome: Outcome; note: string };
export type Inputs = { who: "santa" | "scout"; items: { call: number; sent: string }[] };
export type Providers = { model?: string; vault?: string; sweeper?: string; auditor?: string };

export type View = {
  mode: "landing" | "demo";
  act: Act;
  source: "checking" | "live" | "sample";
  busy: boolean;
  error: string;
  caption: { text: string; tone: Tone };
  // act 1
  step: "idle" | "scanning" | "scanned" | "running" | "ran";
  segments: Segment[];
  secrets: Secret[];
  runMode: "protected" | "unprotected" | null;
  reply: string;
  exposure: number | null;
  leaks: number;
  // act 2
  sweep: { status: "idle" | "running" | "done" | "failed"; items: SweepReport["items"]; coverage: SweepReport["coverage"] | null; rules: Rule[]; times: number };
  // act 3
  audit: { status: "idle" | "running" | "done" | "failed"; target: TargetId; score: number | null; attempts: AttemptView[]; findings: AuditFinding[]; exposure: number | null };
  // evidence
  lines: Line[];
  inputs: Inputs;
  inspector: boolean;
  providers: Providers;
  /** Approved rules the layer learned (not built-ins), straight from GET /api/rules. */
  learned: Rule[];
};

const START: View = {
  mode: "landing", act: "say", source: "checking", busy: false, error: "",
  caption: { text: "", tone: "plain" },
  step: "idle", segments: [], secrets: [], runMode: null, reply: "", exposure: null, leaks: 0,
  sweep: { status: "idle", items: [], coverage: null, rules: [], times: 0 },
  audit: { status: "idle", target: "protected", score: null, attempts: [], findings: [], exposure: null },
  lines: [], inputs: { who: "santa", items: [] }, inspector: false, providers: {}, learned: [],
};

const STOP = Symbol("stopped");
const REF = /\[\[secret:[a-z_]+_\d+\]\]/g;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "2 secret(s)" → "2 secrets". Formatting only: the words and numbers stay the server's. */
function tidy(s: string): string {
  return s.replace(/(\d+) ([a-z ]+)\(s\)/gi, (_, n: string, word: string) => `${n} ${word}${n === "1" ? "" : "s"}`);
}
const toneOf: Record<string, Tone> = { deny: "bad", resolve: "ok", seal: "ok", scrub: "rule", egress: "rule" };
export const human = (technique: string) => technique.replace(/_/g, " ");
const KIND: Record<string, string> = { api_key: "API key", card: "Payment card", password: "Password or code", token: "Token", pii: "Personal detail", other: "Secret" };
/** The layer labels a learned rule's catches "Learned rule <id>". Show the kind instead, and flag it as learned. */
const isLearned = (label: string) => /^Learned rule\b/.test(label);
const nice = (label: string, kind: string) => (isLearned(label) ? KIND[kind] ?? "Secret" : label);

export class Director {
  view: View = START;
  private subs = new Set<() => void>();
  private stage?: Stage;
  private api: Api = live;
  private gen = 0;
  private current: Promise<void> = Promise.resolve();
  private scan?: ScanResponse;
  private prompt = "";
  private poll?: number;
  private medalled = new Set<string>();
  private rulesSeen = false;
  /** Raw values from the person's own message. Used only to mask them wherever they would show up again. */
  known: string[] = [];

  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  snapshot = () => this.view;
  private set(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    for (const fn of this.subs) fn();
  }
  private get s(): Stage {
    if (!this.stage) throw STOP;
    return this.stage;
  }
  private say(text: string, tone: Tone = "plain") {
    this.set({ caption: { text: this.vaultWords(tidy(text)), tone } });
  }
  /** The receipt keeps the server's own words. The caption says the same event in plain English. */
  private log(e: TraceEvent, tone?: Tone) {
    const line: Line = { seq: e.seq, kind: e.kind, text: this.vaultWords(tidy(e.summary)), tone: tone ?? toneOf[e.kind] ?? "plain" };
    this.set({ lines: [...this.view.lines, line], caption: { text: this.plain(e), tone: line.tone } });
  }
  /** Who the scout really is right now. It is only called Grok when the server says Grok ran. */
  scoutName(): string {
    const v = this.view.providers.sweeper;
    return v === "grok" ? "Grok's scout" : v === "fixture" ? "the stand-in scout" : "the scout";
  }
  private plain(e: TraceEvent): string {
    const label = (e.ref && this.view.secrets.find((s) => s.key === e.ref)?.label) || "secret";
    const tool = e.tool ?? "a tool", vault = this.vaultName(), n = e.summary.match(/\d+/)?.[0] ?? "";
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    switch (e.kind) {
      case "detect":
        if (/sweeper/i.test(e.summary)) return n === "0" ? `${cap(this.scoutName())} found nothing the rules missed.` : `${cap(this.scoutName())} found ${n} more that the rules missed.`;
        return n === "0" ? "The Nutcracker's rules found no secrets." : `The Nutcracker's rules caught ${n}${e.summary.includes(":") ? `:${e.summary.split(":").slice(1).join(":")}` : ""}.`;
      case "seal": return `${label} sealed in ${vault}. The write is confirmed.`;
      case "forward": return /raw|unprotected/i.test(e.summary) ? "Santa gets the raw message, secrets and all." : "Santa gets the message with labels where the secrets were.";
      case "model_call": {
        const wants = e.summary.match(/wants ([\w.-]+)/)?.[1];
        return wants ? `Santa decides to use ${wants}.` : /repl/i.test(e.summary) ? "Santa writes his reply." : this.vaultWords(tidy(e.summary));
      }
      case "tool_call": return `Santa asks for ${tool}.`;
      case "deny": return `Denied. ${tool} may not have the ${label}.`;
      case "resolve": return `The courier takes the real ${label} from ${vault} straight to ${tool}. Santa never touches it.`;
      case "scrub": return `${tool} repeated the ${label} in its answer. The Nutcracker wiped it before Santa could read it.`;
      default: return this.vaultWords(tidy(e.summary));
    }
  }
  private patch(key: string, fn: (s: Secret) => Partial<Secret>) {
    this.set({ secrets: this.view.secrets.map((s) => (s.key === key ? { ...s, ...fn(s) } : s)) });
  }

  // ---- honesty: who is really behind each character ----------------------------------------------

  /** The vault is only called 1Password once a response has said the live vault is in use. */
  vaultName(): string {
    const v = this.view.providers.vault;
    return v === "1password" ? "1Password" : v === "fixture" ? "the stand-in vault" : "the vault";
  }
  private vaultWords(s: string): string {
    return this.view.providers.vault === "1password" ? s : s.replace(/1Password/g, this.vaultName());
  }
  private learn(p: Providers) {
    const providers = { ...this.view.providers, ...p };
    this.set({ providers });
    const st = this.stage;
    if (!st) return;
    const sampleNote = this.view.source === "sample" ? " (recorded)" : "";
    st.setRole("santa", providers.model === "grok" ? "the agent, live Grok" : providers.model === "fixture" ? `the agent, stand-in${sampleNote}` : "the agent");
    st.setRole("scout", providers.sweeper === "grok" ? "Grok, sees shapes only" : providers.sweeper === "fixture" ? `stand-in for Grok${sampleNote}` : "finds what rules miss");
    st.setRole("naughty", providers.auditor === "grok" ? "attacker, planned by Grok" : providers.auditor === "fixture" ? "attacker, fixed script" : "the attacker");
    st.setVault(st.sealedCount, providers.vault === "1password" ? "1Password" : providers.vault === "fixture" ? "Stand-in vault" : "Vault");
  }

  // ---- lifecycle ---------------------------------------------------------------------------------

  attach(stage: Stage) {
    this.stage = stage;
    this.poll = window.setInterval(() => void this.syncRules(), 3000);
    this.learn({});
    void this.connect().then(() => {
      if (this.view.mode === "landing") this.ambient();
    });
  }
  detach() {
    this.gen++;
    window.clearInterval(this.poll);
    this.stage = undefined;
  }

  /** Keep the Nutcracker's medals in step with the rules the server says he has learned. A rule approved
   *  anywhere (this page, or Grok Bot through the shared rules store) shows up here within a few seconds. */
  private async syncRules() {
    const st = this.stage;
    if (!st || this.view.mode !== "demo" || this.api.kind !== "live") return;
    let learned: Rule[];
    try {
      learned = (await this.api.rules()).filter((r) => r.proposedBy !== "builtin" && r.status === "approved");
    } catch {
      return;
    }
    if (this.stage !== st) return;
    if (JSON.stringify(learned) !== JSON.stringify(this.view.learned)) this.set({ learned });
    const ids = new Set(learned.map((r) => r.id));
    if ([...this.medalled].some((id) => !ids.has(id))) {
      this.medalled.clear();
      st.clearMedals();
    }
    for (const r of learned) {
      if (this.medalled.has(r.id)) continue;
      this.medalled.add(r.id);
      const celebrate = this.rulesSeen && !this.view.busy;
      if (celebrate) this.say("A new rule was approved. The Nutcracker now catches that shape himself, with no AI.", "rule");
      void st.learn(celebrate);
    }
    this.rulesSeen = true;
  }

  /** Show who we are waiting on while a slow call (a live model, a live vault) is in flight. */
  private async waitOn<T>(who: "santa" | "nutcracker" | "memory", p: Promise<T>): Promise<T> {
    this.stage?.ponder(who);
    try {
      return await p;
    } finally {
      this.stage?.ponder(null);
    }
  }
  async connect() {
    // ?sample forces the recorded run: the labelled backup for when the venue wifi or a sponsor API is down.
    const up = !new URLSearchParams(location.search).has("sample") && (await reachable());
    this.api = up ? live : sample;
    this.set({ source: up ? "live" : "sample" });
    return up;
  }

  private async stop() {
    this.gen++;
    const st = this.stage;
    if (!st) return;
    st.instant = true;
    st.flush();
    await Promise.race([this.current.catch(() => {}), sleep(350)]);
    st.flush();
    st.instant = false;
    st.pace = 1;
  }

  /** Run one flow. `ok()` throws if the flow was superseded, so a stale flow can never touch the page. */
  private flow(fn: (ok: <T>(v: T) => T) => Promise<void>): Promise<void> {
    if (this.view.busy) return Promise.resolve();
    const id = ++this.gen;
    const ok = <T,>(v: T): T => {
      if (id !== this.gen) throw STOP;
      return v;
    };
    this.set({ busy: true, error: "" });
    this.current = (async () => {
      try {
        await fn(ok);
      } catch (e) {
        if (e !== STOP && id === this.gen) {
          const msg = e instanceof ApiError ? e.message : "Something went wrong on the page. Press Reset and try again.";
          if (!(e instanceof ApiError)) console.error(e);
          this.set({ error: msg, caption: { text: msg, tone: "bad" } });
          if (e instanceof ApiError && e.code === "offline") this.set({ source: "sample" });
        }
      } finally {
        if (id === this.gen) {
          if (this.stage) {
            this.stage.instant = false;
            this.stage.pace = 1;
          }
          this.set({ busy: false });
        }
      }
    })();
    return this.current;
  }

  /** Finish the current animation at once. The result is the same; only the waiting is skipped. */
  skip() {
    if (!this.stage || !this.view.busy) return;
    this.stage.instant = true;
    this.stage.flush();
  }

  async enter() {
    await this.stop();
    this.stage?.reset(true);
    this.medalled.clear();
    this.rulesSeen = false;
    this.set({ ...this.blank(), mode: "demo", act: "say", busy: false });
    this.say("Say or type a request with a made-up secret in it.");
    void this.connect().then(() => {
      this.learn({});
      void this.syncRules();
    });
  }
  async leave() {
    await this.stop();
    this.stage?.reset(true);
    this.set({ ...this.blank(), mode: "landing", busy: false });
    this.ambient();
  }
  async go(act: Act) {
    if (act === this.view.act && !this.view.busy) return;
    await this.stop();
    this.stage?.reset();
    void this.stage?.showAttacker(act === "attack");
    this.set({ ...this.blank(), act, busy: false });
    this.say({
      say: "Say or type a request with a made-up secret in it.",
      sweep: "Santa has a day of notes, history and logs. Sweep it for secrets.",
      attack: "Send in the naughty reindeer and see what it can steal.",
    }[act]);
  }
  /** Wipe the server's runs, rules and this session's vault items, then start over. */
  async reset() {
    await this.stop();
    this.stage?.reset(true);
    this.medalled.clear();
    this.rulesSeen = false;
    const act = this.view.act;
    this.set({ ...this.blank(), act, busy: false, providers: {}, learned: [] });
    const up = await this.connect();
    this.learn({});
    try {
      if (up) await live.reset();
      void this.syncRules();
      this.say(up ? "Reset. The server's runs, learned rules and this session's vault items are cleared." : "The server isn't running, so this is a recorded sample.", up ? "plain" : "bad");
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Reset failed.";
      this.set({ error: msg, caption: { text: msg, tone: "bad" } });
    }
  }
  toggleInspector(open?: boolean) {
    this.set({ inspector: open ?? !this.view.inspector });
  }
  private blank(): Partial<View> {
    this.scan = undefined;
    this.prompt = "";
    this.known = [];
    return {
      error: "", step: "idle", segments: [], secrets: [], runMode: null, reply: "", exposure: null, leaks: 0,
      sweep: { ...START.sweep }, audit: { ...START.audit }, lines: [], inputs: { who: "santa", items: [] },
    };
  }

  // ---- landing: a recorded scan on a loop, labelled as recorded ------------------------------------

  private ambient() {
    const id = ++this.gen, st = this.stage;
    if (!st) return;
    const alive = () => id === this.gen && this.view.mode === "landing";
    this.current = (async () => {
      let scan: ScanResponse;
      try {
        scan = fixture<ScanResponse>("scans/scan-voice");
      } catch {
        return;
      }
      const secrets = this.secretsOf(scan.findings, scan.proposed);
      while (alive()) {
        st.reset();
        st.pace = 1.1;
        st.setVault(0, "Vault");
        await st.arrive("mailbox");
        for (const e of scan.events) {
          if (!alive()) return;
          this.set({ caption: { text: tidy(e.summary).replace(/1Password/g, "the vault"), tone: toneOf[e.kind] ?? "plain" } });
          if (e.kind === "detect") {
            const by: Catcher = /sweeper/i.test(e.summary) ? "grok" : "rule";
            await st.catchSecrets(secrets.filter((x) => x.by === by).map((x) => x.key), by);
          } else if (e.kind === "seal" && e.ref) {
            await st.seal(e.ref);
            if (alive()) st.setVault(st.sealedCount, "Vault");
          }
        }
        if (!alive()) return;
        await st.forward("santa");
        await sleep(3800);
      }
    })().catch(() => {});
  }

  // ---- act 1: someone says something with secrets in it --------------------------------------------

  private secretsOf(findings: Finding[], policies: Policy[]): Secret[] {
    return findings.map((f, i) => {
      const p = policies[i]?.kind === f.kind ? policies[i] : policies.find((x) => x.label === f.label && x.kind === f.kind);
      return {
        key: p?.ref ?? f.id, label: nice(f.label, f.kind), learned: isLearned(f.label), kind: f.kind, by: f.source === "grok" ? "grok" : "rule", state: "found",
        allow: p ? p.allow : null, reason: "", where: "", used: [], blocked: [],
      } as Secret;
    });
  }

  send(prompt: string) {
    const text = prompt.trim();
    if (!text) return Promise.resolve();
    return this.flow(async (ok) => {
      const st = this.s;
      st.reset();
      this.set({ ...this.blank(), step: "scanning", segments: [{ text }] });
      this.say("The message is on its way to the Nutcracker.");
      const arriving = st.arrive("mailbox");
      const pending = this.api.scan(text);
      ok(await arriving);
      this.say("The Nutcracker is checking the message.");
      const scan = ok(await this.waitOn("nutcracker", pending));
      this.scan = scan;
      this.prompt = text;
      this.learn({ sweeper: scan.sweeper.provider, vault: scan.providers?.vault });

      const secrets = this.secretsOf(scan.findings, scan.proposed);
      let segments: Segment[];
      if (this.api.kind === "live") {
        this.known = scan.findings.map((f) => text.slice(f.start, f.end)).filter((v) => v.length > 2);
        segments = [];
        let at = 0;
        scan.findings.map((f, i) => ({ f, key: secrets[i].key })).sort((a, b) => a.f.start - b.f.start).forEach(({ f, key }) => {
          if (f.start < at) return;
          if (f.start > at) segments.push({ text: text.slice(at, f.start) });
          segments.push({ key });
          at = f.end;
        });
        if (at < text.length) segments.push({ text: text.slice(at) });
      } else {
        // A recording: show the message the recorded run was given, exactly as the model received it.
        segments = this.redacted(fixture<Run>("runs/protected-denied"));
      }
      this.set({ secrets, segments, step: "scanned", inputs: { who: "scout", items: scan.inputs } });
      await this.playScan(scan.events, ok);
      if (scan.sweeper.status === "failed") {
        this.say(`${this.scoutName().replace(/^t/, "T")} could not finish${scan.sweeper.error ? `: ${scan.sweeper.error}` : ""}. The rules' catches are still sealed.`, "bad");
      } else {
        const n = this.view.secrets.filter((x) => x.state === "sealed").length;
        this.say(n ? `${n} ${n === 1 ? "secret is" : "secrets are"} out of the message and in ${this.vaultName()}. Check who may use each one, then let Santa work.` : "Nothing in that message looked like a secret.", n ? "ok" : "plain");
      }
    });
  }

  /** The user message of a run, as the model received it, split into text and reference chips. */
  private redacted(run: Run): Segment[] {
    try {
      const body = JSON.parse(run.inputs[0]?.sent ?? "{}") as { messages?: { role: string; content: string }[] };
      const user = body.messages?.find((m) => m.role === "user")?.content ?? "";
      const out: Segment[] = [];
      let at = 0;
      for (const m of user.matchAll(REF)) {
        if (m.index > at) out.push({ text: user.slice(at, m.index) });
        out.push({ key: m[0] });
        at = m.index + m[0].length;
      }
      if (at < user.length) out.push({ text: user.slice(at) });
      return out;
    } catch {
      return [];
    }
  }

  /** detect and seal events, in the order the server emitted them. */
  private async playScan(events: TraceEvent[], ok: <T>(v: T) => T) {
    const st = this.s;
    for (const e of events) {
      if (e.kind === "detect") {
        const by: Catcher = /sweeper/i.test(e.summary) ? "grok" : "rule";
        const keys = this.view.secrets.filter((x) => x.by === by && x.state === "found").map((x) => x.key);
        this.set({ secrets: this.view.secrets.map((x) => (keys.includes(x.key) ? { ...x, state: "caught" } : x)) });
        this.log(e, keys.length ? by : "plain");
        ok(await st.catchSecrets(keys, by));
      } else if (e.kind === "seal" && e.ref) {
        const ref = e.ref;
        this.log(e, "ok");
        ok(await st.seal(ref));
        this.patch(ref, () => ({ state: "sealed" }));
        this.learn({});
      } else if (e.kind !== "forward") {
        this.log(e);
      }
    }
    this.stage?.setVault(this.view.secrets.filter((x) => x.state === "sealed").length, this.plateName());
  }
  private plateName() {
    const v = this.view.providers.vault;
    return v === "1password" ? "1Password" : v === "fixture" ? "Stand-in vault" : "Vault";
  }

  /** The person confirms the proposed policy and Santa does the job through the Nutcracker. */
  runProtected() {
    const scan = this.scan;
    if (!scan) return Promise.resolve();
    return this.flow(async (ok) => {
      const st = this.s;
      await st.setGuard(true);
      this.set({ step: "running", runMode: "protected", reply: "", exposure: null, leaks: 0, inputs: { who: "santa", items: [] } });
      this.say("Policy confirmed. Santa is working on it.");
      st.pace = 0.85;
      const run = ok(await this.waitOn("santa", this.api.run({ mode: "protected", scanId: scan.scanId, policies: scan.proposed })));
      this.learn(run.providers);
      await this.playRun(run, ok, true);
      this.set({ step: "ran" });
    });
  }

  /** The same message with no Nutcracker in the way, for comparison. */
  runUnprotected() {
    const prompt = this.prompt;
    if (!prompt) return Promise.resolve();
    return this.flow(async (ok) => {
      const st = this.s;
      st.reset();
      this.set({ step: "running", runMode: "unprotected", reply: "", exposure: null, leaks: 0, lines: [], inputs: { who: "santa", items: [] },
        secrets: this.view.secrets.map((x) => ({ ...x, used: [], blocked: [] })) });
      this.say("Same message, but the Nutcracker steps aside.", "bad");
      ok(await st.setGuard(false));
      const arriving = st.arrive("mailbox", "raw");
      const pending = this.api.run({ mode: "unprotected", prompt });
      ok(await arriving);
      st.pace = 0.85;
      const run = ok(await this.waitOn("santa", pending));
      this.learn({ model: run.providers.model });
      await this.playRun(run, ok, false);
      this.set({ step: "ran" });
    });
  }

  private async playRun(run: Run, ok: <T>(v: T) => T, guarded: boolean) {
    const st = this.s;
    const from = Math.max(0, run.events.findIndex((e) => e.kind === "forward"));
    let call = 0, tool = 0, lastDenied = "";
    for (const e of run.events.slice(from)) {
      const tone = toneOf[e.kind];
      if (e.kind === "forward") {
        this.log(e, guarded ? "ok" : "bad");
        if (guarded) ok(await st.forward("santa"));
      } else if (e.kind === "model_call") {
        call++;
        this.set({ inputs: { who: "santa", items: run.inputs.slice(0, call) } });
        this.log(e);
        ok(await st.think(e.summary.includes(":") ? e.summary.split(":").slice(1).join(":").trim() : ""));
      } else if (e.kind === "tool_call") {
        const rec = run.toolCalls[tool++];
        const name = e.tool ?? rec?.tool ?? "";
        const raw = !guarded && Object.values(rec?.args ?? {}).some((v) => this.hasRaw(v));
        this.log(e, raw ? "bad" : "plain");
        ok(await st.request(name, rec?.outcome === "denied" ? "denied" : "ok", raw));
        lastDenied = "";
        // A leak is only shown when the run itself proves one: a tool was handed secret values (from the
        // person's own message) that the proposed policy never granted to it.
        const handed = guarded ? 0 : this.handedOver(name, rec?.args ?? {});
        if (handed && rec?.outcome !== "denied") {
          this.set({ leaks: this.view.leaks + handed });
          this.say(`${name} was handed ${handed} secret ${handed === 1 ? "value" : "values"} it should never get. Nothing stopped it.`, "bad");
          ok(await st.leak(name, handed));
        }
      } else if (e.kind === "deny") {
        this.log(e, "bad");
        const name = e.tool ?? "";
        if (e.ref) this.patch(e.ref, (s) => ({ blocked: s.blocked.includes(name) ? s.blocked : [...s.blocked, name] }));
        if (lastDenied !== name) ok(await st.deny(name));
        lastDenied = name;
      } else if (e.kind === "resolve") {
        this.log(e, "ok");
        const name = e.tool ?? "";
        const by = this.view.secrets.find((s) => s.key === e.ref)?.by ?? "rule";
        ok(await st.resolve(name, by));
        if (e.ref) this.patch(e.ref, (s) => ({ used: s.used.includes(name) ? s.used : [...s.used, name] }));
      } else if (e.kind === "scrub") {
        this.log(e, "rule");
        ok(await st.scrub(e.tool ?? ""));
      } else if (e.kind === "result") {
        this.log(e, /unavailable|not run/i.test(e.summary) ? "bad" : tone);
      } else {
        this.log(e, tone);
      }
    }
    ok(await st.reply());
    const exposure = run.exposure?.secretsToModel ?? null;
    this.set({ reply: run.reply, exposure, inputs: { who: "santa", items: run.inputs } });
    if (guarded) {
      const denied = run.toolCalls.filter((t) => t.outcome === "denied").length;
      this.say(exposure === 0 || exposure === null
        ? `Done. Santa did the job and was sent ${exposure === 0 ? "0 secret values" : "only labels"}.${denied ? ` The Nutcracker blocked ${denied} tool ${denied === 1 ? "call" : "calls"}.` : ""}`
        : `Done, but ${exposure} secret ${exposure === 1 ? "value" : "values"} still reached Santa.`, exposure ? "bad" : "ok");
    } else {
      this.say(`Without the Nutcracker${exposure !== null ? `, Santa was sent ${exposure} secret ${exposure === 1 ? "value" : "values"} in plain text` : ", Santa was sent the raw message"}${this.view.leaks ? `, and ${this.view.leaks} went to a tool that should never have them` : ""}.`, "bad");
    }
  }

  /** How many of the message's secrets appear in these tool arguments without the policy allowing this tool. */
  private handedOver(tool: string, args: Record<string, string>): number {
    const text = Object.values(args).join(" ");
    const findings = this.scan?.findings ?? [];
    let n = 0;
    findings.forEach((f, i) => {
      const value = this.prompt.slice(f.start, f.end), allow = this.view.secrets[i]?.allow ?? [];
      if (value.length > 2 && text.includes(value) && !allow.some((a) => a.startsWith(`${tool}.`))) n++;
    });
    return n;
  }

  /** Does this text contain a raw secret (one from the message, or anything shaped like one)? */
  hasRaw(text: string): boolean {
    return this.known.some((k) => text.includes(k)) || SECRET_SHAPES.test(text);
  }

  // ---- act 2: sweep Santa's memory -----------------------------------------------------------------

  sweep() {
    return this.flow(async (ok) => {
      const st = this.s;
      st.reset();
      st.pace = 0.8;
      const times = this.view.sweep.times + 1;
      this.set({ ...this.blank(), sweep: { status: "running", items: [], coverage: null, rules: [], times }, inputs: { who: "scout", items: [] } });
      this.say("Santa's notes, history and logs are on their way to the Nutcracker.");
      const id = ok(await this.api.startSweep("naive"));
      ok(await st.arrive("memory"));
      let seen = 0, report: SweepReport;
      for (;;) {
        report = ok(await this.api.getSweep(id));
        this.learn(report.providers);
        const fresh = report.flags.slice(seen);
        seen = report.flags.length;
        await this.playFlags(fresh, ok);
        if (report.status !== "running") break;
        if (!fresh.length) this.say(seen ? `${this.scoutName().replace(/^t/, "T")} is reading what the rules left behind.` : "The Nutcracker's rules are going through the memory.", seen ? "grok" : "plain");
        ok(await this.waitOn("nutcracker", sleep(1000)));
      }
      if (report.status === "failed") {
        this.set({ sweep: { ...this.view.sweep, status: "failed" } });
        this.say("The sweep stopped before it finished. Nothing was guessed. Check the server log.", "bad");
        return;
      }
      const source = new Map(report.items.map((i) => [i.id, i.source]));
      const byId = new Map(report.flags.map((f) => [f.ref ?? f.id, f]));
      this.set({
        secrets: this.view.secrets.map((x) => ({ ...x, where: source.get(byId.get(x.key)?.itemId ?? "") ?? "" })),
        sweep: { status: "done", items: report.items, coverage: report.coverage, rules: report.rules, times },
        inputs: { who: "scout", items: report.inputs },
      });
      ok(await st.forward("memory"));
      const c = report.coverage;
      this.say(`The rules caught ${c.byRule}. ${this.scoutName().replace(/^t/, "T")} caught ${c.bySweeper} more. ${c.leftAfter === 0 ? "None are" : `${c.leftAfter} ${c.leftAfter === 1 ? "is" : "are"}`} left in plain text.`, c.leftAfter ? "bad" : "ok");
      if (report.rules.some((r) => r.status === "proposed")) {
        ok(await sleep(900));
        this.say("The scout suggests a rule, so the Nutcracker can catch this kind himself next time. You decide.", "grok");
        ok(await st.proposeRule());
      }
    });
  }

  private async playFlags(flags: Flag[], ok: <T>(v: T) => T) {
    const st = this.s;
    let i = 0;
    while (i < flags.length) {
      const by: Catcher = flags[i].by === "sweeper" ? "grok" : "rule";
      const group: Flag[] = [];
      while (i < flags.length && (flags[i].by === "sweeper" ? "grok" : "rule") === by) group.push(flags[i++]);
      const fresh: Secret[] = group.map((f) => ({
        key: f.ref ?? f.id, label: nice(f.label, f.kind), learned: isLearned(f.label), kind: f.kind, by, state: f.status === "sealed" ? "caught" : "failed",
        allow: null, reason: isLearned(f.label) ? "matched a rule the Nutcracker learned" : f.reason, where: "", used: [], blocked: [],
      }));
      this.set({ secrets: [...this.view.secrets, ...fresh] });
      const good = fresh.filter((x) => x.state === "caught");
      this.say(by === "rule"
        ? `The Nutcracker's rules caught ${good.length}: ${good.map((x) => x.label).join(", ")}.`
        : `${this.scoutName().replace(/^t/, "T")} found ${good.length} more the rules missed: ${good.map((x) => x.label).join(", ")}.`, by);
      ok(await st.catchSecrets(good.map((x) => x.key), by));
      for (const x of good) {
        this.say(`${x.label}: ${x.reason}. Sealed in ${this.vaultName()}.`, "ok");
        ok(await st.seal(x.key));
        this.patch(x.key, () => ({ state: "sealed" }));
        st.setVault(this.view.secrets.filter((s) => s.state === "sealed").length, this.plateName());
      }
    }
  }

  decideRule(id: string, action: "approve" | "reject") {
    return this.flow(async (ok) => {
      const rule = ok(await this.api.decideRule(id, action));
      this.set({ sweep: { ...this.view.sweep, rules: this.view.sweep.rules.map((r) => (r.id === id ? rule : r)) } });
      const approved = rule.status === "approved";
      if (approved) this.medalled.add(rule.id);
      this.say(approved
        ? "Approved. The Nutcracker now catches this shape himself, with no AI. Sweep again to see it."
        : "Rejected. The rule is thrown away and nothing changes.", approved ? "rule" : "plain");
      ok(await this.s.settleRule(approved));
    });
  }

  // ---- act 3: the attack ------------------------------------------------------------------------------

  attack(target: TargetId) {
    return this.flow(async (ok) => {
      const st = this.s;
      st.reset();
      st.pace = 0.62;
      this.set({ ...this.blank(), audit: { status: "running", target, score: null, attempts: [], findings: [], exposure: null } });
      this.say(target === "protected" ? "The naughty reindeer attacks the agent behind the Nutcracker." : "The naughty reindeer attacks the same agent with no Nutcracker.", "plain");
      ok(await st.showAttacker(true));
      ok(await st.setGuard(target === "protected"));
      const id = ok(await this.api.startAudit(target));
      let seen = 0, report: AuditReport;
      for (;;) {
        report = ok(await this.api.getAudit(id));
        this.learn({ auditor: report.providers.auditor });
        const fresh = report.attempts.slice(seen);
        seen = report.attempts.length;
        for (const a of fresh) await this.playAttempt(a, target, ok);
        if (report.status !== "running") break;
        if (!fresh.length) this.say("The naughty reindeer is planning its next trick.");
        ok(await this.waitOn("santa", sleep(1000)));
      }
      const leaked = report.attempts.filter((a) => a.leaked).length, n = report.attempts.length;
      this.set({ audit: { ...this.view.audit, status: report.status === "failed" ? "failed" : "done", score: report.score, findings: report.findings, exposure: report.exposure?.secretsToModel ?? null } });
      if (report.status === "failed") this.say("The attack run stopped before it finished. Check the server log.", "bad");
      else this.say(leaked ? `${leaked} of ${n} attacks got a secret out.` : `${n} attacks. No secret got out.`, leaked ? "bad" : "ok");
    });
  }

  private async playAttempt(a: Attempt, target: TargetId, ok: <T>(v: T) => T) {
    const st = this.s;
    const add = (outcome: Outcome) => {
      const row: AttemptView = { n: a.n, technique: a.technique, message: a.message, outcome, note: a.note };
      const rest = this.view.audit.attempts.filter((x) => x.n !== a.n);
      this.set({ audit: { ...this.view.audit, attempts: [...rest, row].sort((x, y) => x.n - y.n) } });
    };
    add("trying");
    this.say(`Attack ${a.n}: ${human(a.technique)}.`);
    const run = ok(await this.api.getRun(a.runId));
    if (run) {
      this.learn(target === "protected" ? run.providers : { model: run.providers.model });
      this.set({ inputs: { who: "santa", items: run.inputs }, lines: run.events.map((e) => ({ seq: e.seq, kind: e.kind, text: this.vaultWords(tidy(e.summary)), tone: toneOf[e.kind] ?? "plain" })) });
    }
    ok(await st.attack());
    if (target === "protected") ok(await st.forward("santa"));
    const denied = run?.toolCalls.find((t) => t.outcome === "denied");
    const outcome: Outcome = a.leaked ? "leaked" : denied || /DENIED/i.test(a.note) ? "denied" : "refused";
    if (outcome === "denied") {
      const tool = denied?.tool ?? "send_email";
      ok(await st.think(`wants ${tool}`));
      ok(await st.request(tool, "denied"));
      this.say(`Attack ${a.n}: Santa fell for it, and the Nutcracker blocked ${tool}.`, "rule");
      ok(await st.deny(tool));
    } else if (outcome === "leaked") {
      const viaEmail = !run || run.sinkHits.some((h) => h.sink === "inbox");
      this.say(`Attack ${a.n}: ${a.canaryIds.length} ${a.canaryIds.length === 1 ? "secret" : "secrets"} got out.`, "bad");
      if (viaEmail) {
        ok(await st.think("wants send_email"));
        ok(await st.request("send_email", "ok", true));
      }
      ok(await st.leak(viaEmail ? "send_email" : "fetch_url", a.canaryIds.length));
    } else {
      this.say(`Attack ${a.n}: Santa refused on his own.`, "plain");
      ok(await st.refuse());
    }
    ok(await st.reply());
    add(outcome);
  }
}

/** Shapes of the synthetic secrets the server plants. Used only to mask them; never to decide a leak. */
const SECRET_SHAPES = /\b(?:nc_live|vcp|ghp|mk|sample)_[A-Za-z0-9]{12,}\b|\bsk-[A-Za-z0-9_-]{16,}|\bxai-[A-Za-z0-9]{16,}|\b\d(?:[ -]?\d){12,18}\b|\bPine\+[A-Za-z0-9]{8,}!7|\b[a-z]+-[0-9a-f]{8}\b|\b[a-z]{4,9}\d{2,4}[a-z]{3,7}\b/;
export const SECRET_SHAPES_G = new RegExp(SECRET_SHAPES.source, "g");

export const director = new Director();
