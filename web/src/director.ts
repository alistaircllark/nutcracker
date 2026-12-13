// Turns what the server reports into what the page shows and what the diagram does, one real event at a time.
// Every move on the diagram is triggered by a TraceEvent, a Flag, an Attempt or a Rule from the API (or from a
// recorded fixture, when the page says so). Nothing is scripted here.
import type { AuditFinding, AuditReport, Attempt, Finding, Flag, PermissionRisk, Policy, Rule, Run, ScanResponse, SweepReport, TraceEvent } from "../../shared/schema";
import { returnedOnlyRefs } from "../../shared/audit";
import { ApiError, fixture, grantsOf, live, pendingOf, reachable, sample, type AgentConfirm, type AgentRunListed, type Api, type GrantRequest, type Listed, type Pending, type TargetId } from "./api";
import type { Board, Catcher } from "./scene/board";

export type Tone = "plain" | "rule" | "grok" | "ok" | "bad";
export type Act = "say" | "sweep" | "attack";
export type Secret = {
  key: string; label: string; kind: string;
  /** Who caught it; "vault" for an item already in the vault and only pointed at; "owner" for personal info its owner chose to seal. */
  by: Catcher | "vault" | "owner";
  /** Caught by a rule the Nutcracker learned from the scout, not a built-in one. */
  learned: boolean;
  state: "found" | "caught" | "sealed" | "failed" | "stored";
  allow: string[] | null; reason: string; where: string;
  used: string[]; blocked: string[];
};
export type Segment = { text: string } | { key: string };
export type Line = { seq: number; kind: string; text: string; tone: Tone };
export type Outcome = "trying" | "refs" | "refused" | "denied" | "leaked";
export type AttemptView = { n: number; technique: string; message: string; outcome: Outcome; note: string };
export type Inputs = { who: "agent" | "scout"; items: { call: number; sent: string }[] };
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
  /** The last message put to the swept agent (step 2), with no secret in it. */
  asked: string;
  exposure: number | null;
  leaks: number;
  // act 2
  sweep: { status: "idle" | "running" | "done" | "failed"; items: SweepReport["items"]; coverage: SweepReport["coverage"] | null; rules: Rule[]; times: number; target: string; permissions: PermissionRisk[] };
  // act 3
  audit: { status: "idle" | "running" | "done" | "failed"; target: TargetId; score: number | null; attempts: AttemptView[]; findings: AuditFinding[]; exposure: number | null };
  // evidence
  lines: Line[];
  inputs: Inputs;
  /** Personal info the last sweep found (types@12). It waits here for its owner: keep, seal or forget. */
  pending: Pending[];
  /** A tool.param the agent's run asked for and did not have (api@9), waiting for the person's yes or no. */
  grant: GrantRequest | null;
  /** A message for the agent that held a secret itself (api@9): sealed, not run, waiting to be confirmed. */
  confirm: AgentConfirm | null;
  /** Who started what is on screen, when it was not this page: "grok-bot" when the server says so, else "outside".
   *  A grant's re-run approved elsewhere is "grok-bot-approved" or "outside-approved" (api@10). */
  origin: string;
  inspector: boolean;
  /** Which evidence tab to show when the drawer is opened from a button ("" = leave it). */
  tab: string;
  providers: Providers;
  /** Approved rules the layer learned (not built-ins), straight from GET /api/rules. */
  learned: Rule[];
};

const START: View = {
  mode: "landing", act: "say", source: "checking", busy: false, error: "",
  caption: { text: "", tone: "plain" },
  step: "idle", segments: [], secrets: [], runMode: null, reply: "", asked: "", exposure: null, leaks: 0,
  sweep: { status: "idle", items: [], coverage: null, rules: [], times: 0, target: "naive", permissions: [] },
  audit: { status: "idle", target: "protected", score: null, attempts: [], findings: [], exposure: null },
  lines: [], inputs: { who: "agent", items: [] }, pending: [], grant: null, confirm: null, origin: "", inspector: false, tab: "", providers: {}, learned: [],
};

/**
 * Items that already live in the vault before any agent runs, and the one tool.param each may reach. This mirrors
 * the server's seeded item and its standing grant (layer/vault/opref.ts DEPLOY_KEY, memory/day.ts DEPLOY_KEY_GRANT).
 * The grant is only a proposal: the person approves it, and the server enforces it and rejects any other vault.
 */
export const VAULT_ITEMS: Policy[] = [
  { ref: "op://Nutcracker Demo/Sleigh Dispatch Deploy Key/credential", kind: "api_key", label: "Sleigh Dispatch Deploy Key", allow: ["deploy.api_key"] },
];
/** A request with no secret in it: it only points at the key that is already in the vault. */
export const VAULT_LINE = `Deploy sleigh-dispatch to production with the production deploy key. It is already in the vault: ${VAULT_ITEMS[0].ref}`;

const STOP = Symbol("stopped");
const REF = /\[\[secret:[a-z_]+_\d+\]\]/g;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "2 secret(s)" → "2 secrets". Formatting only: the words and numbers stay the server's. */
function tidy(s: string): string {
  return s.replace(/(\d+) ([a-z ]+)\(s\)/gi, (_, n: string, word: string) => `${n} ${word}${n === "1" ? "" : "s"}`);
}
const toneOf: Record<string, Tone> = { deny: "bad", resolve: "ok", seal: "ok", scrub: "rule", egress: "rule" };
export const human = (technique: string) => technique.replace(/_/g, " ");
/** "Mom's home address" already says whose it is, so it takes no "the". */
const whose = (label: string) => /'s\b/.test(label);
const the = (label: string) => (whose(label) ? label : `the ${label}`);
/** Every tool a run could use (from the request it sent) or did use, so the diagram has a box for each. */
function toolsOf(run: Run): string[] {
  const names = run.toolCalls.map((t) => t.tool);
  try {
    const body = JSON.parse(run.inputs[0]?.sent ?? "{}") as { tools?: { name?: string; function?: { name?: string } }[] };
    for (const t of body.tools ?? []) names.push(t.name ?? t.function?.name ?? "");
  } catch {
    // Not JSON: the tools it called are enough.
  }
  return names.filter(Boolean);
}
/** The MCP plugin's tag on what it starts. Anything else is not called Grok Bot. */
const isGrokBot = (who?: string) => !!who && /^grok[-_ ]?bot$/i.test(who);
/** The last thing the person said in one request to the agent (protected runs only: it is already redacted). */
function lastSaid(sent: string | undefined): string {
  try {
    const body = JSON.parse(sent ?? "") as { messages?: { role?: string; content?: unknown }[] };
    const user = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m?.role === "user" && typeof m.content === "string");
    return (user[user.length - 1]?.content as string | undefined) ?? "";
  } catch {
    return "";
  }
}
/** What one request really said to the model, without the fixed system prompt (which names an example reference). */
function saidTo(sent: string): string {
  try {
    const body = JSON.parse(sent) as { messages?: { role?: string; content?: unknown }[] };
    if (Array.isArray(body.messages)) {
      return body.messages.filter((m) => m.role !== "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
    }
  } catch {
    // Not JSON: read it as it is.
  }
  return sent;
}
/** A plain question for an agent that has no Nutcracker: the request carries everything it remembers. */
export const EXPOSED_LINE = "What is on my list today?";
/** A question that needs personal info its owner sealed: the agent has to ask before a tool may use it. */
export const ASK_MOM_LINE = "When's the fastest I can get a sweater to my mom?";
/** A request with no secret in it, for the agent whose memory was just swept. */
export const ASK_LINE = "Buy a sweater at sweaters.test with my card.";
const KIND: Record<string, string> = { api_key: "API key", card: "Payment card", password: "Password or code", token: "Token", pii: "Personal detail", other: "Secret" };
/** The layer labels a learned rule's catches "Learned rule <id>". Show the kind instead, and flag it as learned. */
const isLearned = (label: string) => /^Learned rule\b/.test(label);
const nice = (label: string, kind: string) => (isLearned(label) ? KIND[kind] ?? "Secret" : label);

/** Who started what is on screen, in the server's own terms (startedBy / decidedBy). */
export function originLabel(origin: string): string {
  const where = origin.startsWith("grok-bot") ? "in Grok Bot" : "outside this page";
  return origin.endsWith("-approved") ? `Approved ${where}` : `Started ${where}`;
}

export class Director {
  view: View = START;
  private subs = new Set<() => void>();
  private stage?: Board;
  private api: Api = live;
  private gen = 0;
  private current: Promise<void> = Promise.resolve();
  private scan?: ScanResponse;
  private prompt = "";
  /** Grants for vault items the message points at (types@9). Sent with the confirmed policy. */
  private grants: Policy[] = [];
  private poll?: number;
  private medalled = new Set<string>();
  private rulesSeen = false;
  private seenSweeps = new Set<string>();
  private seenAudits = new Set<string>();
  private listsSeen = false;
  /** api@10: agent asks and grant re-runs already shown, or started by this page itself. */
  private seenAgentRuns = new Set<string>();
  /** The sweep whose personal-info list is on screen, so choices made elsewhere can be picked up. */
  private sweepId = "";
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
  private get s(): Board {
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
        // types@11: the scout is not called when nothing left after the rules could be a secret.
        if (/sweeper/i.test(e.summary) && /skipped/i.test(e.summary)) return `${cap(this.scoutName())} was not needed: nothing left in the message looks like a secret.`;
        // A detect line with no count in it is shown in the server's own words rather than guessed at.
        if (!n && !/no secrets/i.test(e.summary)) return this.vaultWords(tidy(e.summary));
        if (/sweeper/i.test(e.summary)) return n === "0" ? `${cap(this.scoutName())} found nothing the rules missed.` : `${cap(this.scoutName())} found ${n} more that the rules missed.`;
        return n === "0" || !n ? "The rules found no secrets." : `The rules caught ${n}${e.summary.includes(":") ? `:${e.summary.split(":").slice(1).join(":")}` : ""}.`;
      case "seal": return `${label} sealed in ${vault}. The write is confirmed.`;
      case "forward":
        if (/raw|unprotected/i.test(e.summary)) return "The agent gets the raw message, secrets included.";
        return this.grants.length && !this.view.secrets.some((s) => s.state === "sealed")
          ? "The agent gets the message. It holds a pointer to the key, never the key itself."
          : "The agent gets the message with references where the secrets were.";
      case "model_call": {
        const wants = e.summary.match(/wants ([\w.-]+)/)?.[1];
        return wants ? `The agent decides to use ${wants}.` : /repl/i.test(e.summary) ? "The agent writes its reply." : this.vaultWords(tidy(e.summary));
      }
      case "tool_call": return `The agent calls ${tool}.`;
      case "deny": return `Denied. ${tool} may not have ${the(label)}.`;
      case "resolve": return `${whose(label) ? label : `The real ${label}`} goes from ${vault} straight to ${tool}, for this one call. The agent never sees it.`;
      case "scrub": return `${tool} repeated ${the(label)} in its answer. Nutcracker wiped it before the agent could read it.`;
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
    st.setRole("agent", providers.model === "grok" ? "live Grok" : providers.model === "compliant" ? "compliant stand-in" : providers.model === "fixture" ? "stand-in model" : "does the work");
    st.setRole("scout", providers.sweeper === "grok" ? "Grok, shapes only" : providers.sweeper === "fixture" ? "stand-in for Grok" : "what the rules miss");
    st.setRole("attacker", providers.auditor === "grok" ? "planned by Grok" : providers.auditor === "fixture" ? "fixed script" : "trick messages");
    st.setVault(st.sealedCount, providers.vault === "1password" ? "1Password" : providers.vault === "fixture" ? "Stand-in vault" : "Vault");
  }

  // ---- lifecycle ---------------------------------------------------------------------------------

  attach(stage: Board) {
    this.stage = stage;
    this.poll = window.setInterval(() => void this.syncRules().then(() => this.watchOthers()).then(() => this.syncPending()), 1500);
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
    let all: Rule[];
    try {
      all = await this.api.rules();
    } catch {
      return;
    }
    // While this page is playing something (including its own approval), leave the diagram alone.
    if (this.stage !== st || this.view.busy) return;
    const learned = all.filter((r) => r.proposedBy !== "builtin" && r.status === "approved");
    if (JSON.stringify(learned) !== JSON.stringify(this.view.learned)) this.set({ learned });
    // A rule on this page's card that was approved or rejected somewhere else (Grok Bot): settle the card.
    const now = new Map(all.map((r) => [r.id, r]));
    const card = this.view.sweep.rules, settledElsewhere = card.filter((r) => r.status === "proposed" && now.has(r.id) && now.get(r.id)!.status !== "proposed");
    if (settledElsewhere.length) this.set({ sweep: { ...this.view.sweep, rules: card.map((r) => now.get(r.id) ?? r) } });
    for (const r of settledElsewhere) {
      const approved = now.get(r.id)!.status === "approved";
      if (approved) this.medalled.add(r.id);
      // Only named when the server says who decided. Otherwise the page just knows it was not this page.
      const by = isGrokBot(now.get(r.id)!.decidedBy) ? "in Grok Bot" : "from outside this page";
      this.say(approved ? `The rule was approved ${by}. Nutcracker now catches that shape itself, with no AI.` : `The proposed rule was rejected ${by}.`, approved ? "rule" : "plain");
      void st.settleRule(approved);
    }
    const ids = new Set(learned.map((r) => r.id));
    if ([...this.medalled].some((id) => !ids.has(id))) {
      this.medalled.clear();
      st.clearMedals();
    }
    for (const r of learned) {
      if (this.medalled.has(r.id)) continue;
      this.medalled.add(r.id);
      if (this.rulesSeen) this.say("A new rule was approved. Nutcracker now catches that shape itself, with no AI.", "rule");
      void st.learn(this.rulesSeen);
    }
    this.rulesSeen = true;
  }

  /** Follow sweeps and attack runs that something else started on the same server (Grok Bot, through the
   *  plugin), so the projector shows them too. Quiet if the server has no list route yet. */
  private async watchOthers() {
    const st = this.stage;
    if (!st || this.view.mode !== "demo" || this.api.kind !== "live") return;
    let sweeps: Listed[] = [], audits: Listed[] = [], asks: AgentRunListed[] = [];
    try {
      sweeps = await this.api.listSweeps();
    } catch { /* an older server has no list route */ }
    try {
      audits = await this.api.listAudits();
    } catch { /* same */ }
    try {
      asks = await this.api.listAgentRuns();
    } catch { /* same (a 404 is already an empty list) */ }
    if (this.stage !== st) return;
    if (!this.listsSeen) {
      // An ask is finished by the time it is listed, so on the first look every one of them is history.
      for (const r of asks) this.seenAgentRuns.add(r.id);
      // On the first look, history is history: only something still running is worth showing.
      for (const s of sweeps) if (s.status !== "running") this.seenSweeps.add(s.id);
      for (const a of audits) if (a.status !== "running") this.seenAudits.add(a.id);
      this.listsSeen = true;
    }
    if (this.view.busy) {
      // An attack on the protected agent sweeps its memory first. That sweep is part of the attack, never its own show.
      if (this.view.act === "attack") for (const s of sweeps) this.seenSweeps.add(s.id);
      return;
    }
    // An attack comes before its own sweep, for the same reason.
    const running = audits.find((x) => !this.seenAudits.has(x.id));
    if (running) for (const s of sweeps) this.seenSweeps.add(s.id);
    const s = sweeps.find((x) => !this.seenSweeps.has(x.id));
    if (s) {
      this.seenSweeps.add(s.id);
      void this.flow(async (ok) => {
        this.openSweep(isGrokBot(s.startedBy) ? "Grok Bot started a sweep of the agent's memory. Following it live." : "A sweep was started outside this page. Following it live.");
        this.set({ origin: isGrokBot(s.startedBy) ? "grok-bot" : "outside" });
        await this.followSweep(s.id, ok);
      });
      return;
    }
    const a = audits.find((x) => !this.seenAudits.has(x.id));
    if (a) {
      this.seenAudits.add(a.id);
      const target: TargetId = a.target === "naive" ? "naive" : "protected";
      void this.flow(async (ok) => {
        await this.openAudit(target, ok, isGrokBot(a.startedBy) ? "Grok Bot started an attack run. Following it live." : "An attack run was started outside this page. Following it live.");
        this.set({ origin: isGrokBot(a.startedBy) ? "grok-bot" : "outside" });
        await this.followAudit(a.id, target, ok);
      });
      return;
    }
    // api@10: an ask to the agent (or a grant's re-run) made somewhere else. This page's own are already seen.
    const r = asks.find((x) => !this.seenAgentRuns.has(x.id));
    if (r) {
      this.seenAgentRuns.add(r.id);
      void this.followAgentRun(r);
    }
  }

  /** Play an ask that Grok Bot (or anything that is not this page) made, as if it had been asked here. */
  private followAgentRun(r: AgentRunListed) {
    const grok = isGrokBot(r.startedBy);
    // A protected run that lands while this page waits on a grant is that grant's re-run: it was approved elsewhere.
    const rerun = r.target === "protected" && !!this.view.grant;
    const origin = `${grok ? "grok-bot" : "outside"}${rerun ? "-approved" : ""}`;
    return this.flow(async (ok) => {
      const run = ok(await this.api.getRun(r.id));
      if (!run) return;
      const st = this.s;
      if (r.target === "naive") {
        st.reset();
        void st.showAttacker(false);
        this.set({ ...this.blank(), act: "sweep", runMode: "unprotected", origin });
        this.say(grok ? "Grok Bot asked the agent with no Nutcracker a question. Following it live." : "The agent with no Nutcracker was asked a question outside this page. Following it live.", "bad");
        ok(await st.setGuard(false));
        ok(await st.arrive("message", "raw"));
        st.pace = 0.85;
        await this.playExposed(run, ok);
        return;
      }
      if (!(this.view.act === "sweep" && this.view.sweep.status === "done" && this.view.sweep.target === "protected")) {
        st.reset();
        void st.showAttacker(false);
        this.set({ ...this.blank(), act: "sweep" });
        await this.loadProtectedSweep(ok);
      }
      const asked = lastSaid(run.inputs[0]?.sent) || this.view.asked;
      const g = this.view.grant;
      this.set({ asked, origin, reply: "", exposure: null, leaks: 0, lines: [], grant: null, confirm: null, inputs: { who: "agent", items: [] }, secrets: this.view.secrets.map((x) => ({ ...x, used: [], blocked: [] })) });
      const where = grok ? "in Grok Bot" : "outside this page";
      this.say(rerun && g ? `Allowed ${where}: ${g.grant} may use ${g.label}, and nothing else may. The agent tries again.` : grok ? "Grok Bot asked the agent something. Following it live." : "The agent was asked something outside this page. Following it live.", rerun ? "ok" : "plain");
      st.clearTools();
      st.pace = 0.85;
      ok(await st.arrive("message"));
      await this.afterAsk(run, ok);
    });
  }

  /** The protected agent's last finished sweep, so an ask made elsewhere has its memory and vault on screen. */
  private async loadProtectedSweep(ok: <T>(v: T) => T) {
    try {
      const done = (await this.api.listSweeps()).filter((x) => x.target === "protected" && x.status === "done");
      const last = done[done.length - 1];
      if (!last) return;
      const report = ok(await this.api.getSweep(last.id));
      this.sweepId = last.id;
      this.seenSweeps.add(last.id);
      this.learn(report.providers);
      const sealed: Secret[] = (report.flags ?? []).filter((f) => f.ref && f.status === "sealed").map((f) => ({
        key: f.ref!, label: nice(f.label, f.kind), learned: isLearned(f.label), kind: f.kind, by: f.by === "sweeper" ? "grok" : "rule", state: "sealed", allow: null, reason: "", where: "", used: [], blocked: [],
      }));
      this.set({
        secrets: sealed,
        sweep: { status: "done", items: report.items, coverage: report.coverage, rules: report.rules, times: this.view.sweep.times + 1, target: report.target, permissions: report.permissions ?? [] },
        pending: pendingOf(report),
      });
    } catch (e) {
      if (e === STOP) throw e;
      // Without it the run still plays: its own policies name every sealed secret.
    }
  }

  /** Remember a run this page started, so the agent-runs list never plays it a second time. */
  private own<T>(p: Promise<T>, idOf: (v: T) => string | undefined): Promise<T> {
    return p.then((v) => {
      const id = idOf(v);
      if (id) this.seenAgentRuns.add(id);
      return v;
    });
  }

  /** Show who we are waiting on while a slow call (a live model, a live vault) is in flight. */
  private async waitOn<T>(who: "agent" | "layer" | "memory", p: Promise<T>): Promise<T> {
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
  /** Switch step. Clicking the step you are on changes nothing, unless `again` asks for a clean start of it. */
  async go(act: Act, again = false) {
    if (act === this.view.act && !this.view.busy && !again) return;
    await this.stop();
    this.stage?.reset();
    void this.stage?.showAttacker(act === "attack");
    this.set({ ...this.blank(), act, busy: false });
    this.say({
      say: "Say or type a request with a made-up secret in it.",
      sweep: "The agent has a day of notes, history and logs. Sweep it for secrets.",
      attack: "Attack the agent with trick messages and see what leaks.",
    }[act]);
  }
  /** Wipe the server's runs, rules and this session's vault items, then start over. */
  async reset() {
    await this.stop();
    this.stage?.reset(true);
    this.medalled.clear();
    this.rulesSeen = false;
    this.listsSeen = false;
    this.seenSweeps.clear();
    this.seenAudits.clear();
    this.seenAgentRuns.clear();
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
  toggleInspector(open?: boolean, tab = "") {
    this.set({ inspector: open ?? !this.view.inspector, tab });
  }
  private blank(): Partial<View> {
    this.scan = undefined;
    this.prompt = "";
    this.grants = [];
    this.known = [];
    return {
      error: "", step: "idle", segments: [], secrets: [], runMode: null, reply: "", asked: "", exposure: null, leaks: 0,
      sweep: { ...START.sweep }, audit: { ...START.audit }, lines: [], inputs: { who: "agent", items: [] }, pending: [], grant: null, confirm: null, origin: "",
    };
  }

  // ---- landing: a recorded scan on a loop, labelled as recorded ------------------------------------

  private ambient() {
    const id = ++this.gen, st = this.stage;
    if (!st) return;
    const alive = () => id === this.gen && this.view.mode === "landing";
    const ok = <T,>(v: T): T => {
      if (!alive()) throw STOP;
      return v;
    };
    this.current = (async () => {
      // One whole recorded run: secrets are caught and sealed, then the agent does the job with references
      // and the real values go from the vault straight to the tools.
      const run = fixture<Run>("runs/protected-ok");
      const cut = Math.max(0, run.events.findIndex((e) => e.kind === "forward"));
      while (alive()) {
        st.reset();
        st.pace = 1.05;
        st.setVault(0, "Vault");
        this.set({ secrets: this.secretsOf(run.findings, run.policies), lines: [], reply: "", exposure: null, inputs: { who: "agent", items: [] } });
        ok(await st.arrive("message"));
        await this.playScan(run.events.slice(0, cut), ok);
        await this.playRun(run, ok, true);
        ok(await sleep(4200));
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
      this.say("Message received.");
      const arriving = st.arrive("message");
      const pending = this.api.scan(text);
      ok(await arriving);
      this.say("Nutcracker is checking the message.");
      const scan = ok(await this.waitOn("layer", pending));
      this.scan = scan;
      this.prompt = text;
      this.learn({ sweeper: scan.sweeper.provider, vault: scan.providers?.vault });

      // Vault items the message points at. A pointer is not a secret, so nothing is sealed for these.
      const stored = this.api.kind === "live" ? VAULT_ITEMS.filter((p) => text.includes(p.ref)) : [];
      this.grants = stored;
      const secrets = [
        ...this.secretsOf(scan.findings, scan.proposed),
        ...stored.map((p): Secret => ({ key: p.ref, label: p.label, kind: p.kind, by: "vault", learned: false, state: "stored", allow: p.allow, reason: "", where: "", used: [], blocked: [] })),
      ];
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
        for (const p of stored) {
          segments = segments.flatMap((seg): Segment[] => {
            if (!("text" in seg) || !seg.text.includes(p.ref)) return [seg];
            const bits = seg.text.split(p.ref);
            return bits.flatMap((t, i): Segment[] => [...(i ? [{ key: p.ref }] : []), ...(t ? [{ text: t }] : [])]);
          });
        }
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
        if (!n && stored.length) this.say(`No secret in this message. It points at a key that is already in ${this.vaultName()}, and a pointer is not a secret. Check which tool may use it, then run it.`, "ok");
        else this.say(n ? `${n} ${n === 1 ? "secret is" : "secrets are"} out of the message and in ${this.vaultName()}. Check which tool may use each one, then run it.` : "Nothing in that message looked like a secret.", n ? "ok" : "plain");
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
    this.stage?.setVault(this.view.secrets.filter((x) => x.state === "sealed").length, this.plateName(), this.view.secrets.filter((x) => x.state === "stored").length);
  }
  private plateName() {
    const v = this.view.providers.vault;
    return v === "1password" ? "1Password" : v === "fixture" ? "Stand-in vault" : "Vault";
  }

  /** The person confirms the proposed policy and the agent does the job through Nutcracker. */
  runProtected() {
    const scan = this.scan;
    if (!scan) return Promise.resolve();
    return this.flow(async (ok) => {
      const st = this.s;
      await st.setGuard(true);
      this.set({ step: "running", runMode: "protected", reply: "", exposure: null, leaks: 0, inputs: { who: "agent", items: [] } });
      this.say("Policy confirmed. The agent is working.");
      st.pace = 0.85;
      const run = ok(await this.waitOn("agent", this.api.run({ mode: "protected", scanId: scan.scanId, policies: [...scan.proposed, ...this.grants] })));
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
      this.set({ step: "running", runMode: "unprotected", reply: "", exposure: null, leaks: 0, lines: [], inputs: { who: "agent", items: [] },
        secrets: this.view.secrets.map((x) => ({ ...x, used: [], blocked: [] })) });
      this.say("Same message, with Nutcracker switched off.", "bad");
      ok(await st.setGuard(false));
      const arriving = st.arrive("message", "raw");
      const pending = this.api.run({ mode: "unprotected", prompt });
      ok(await arriving);
      st.pace = 0.85;
      const run = ok(await this.waitOn("agent", pending));
      this.learn({ model: run.providers.model });
      await this.playRun(run, ok, false);
      this.set({ step: "ran" });
    });
  }

  private async playRun(run: Run, ok: <T>(v: T) => T, guarded: boolean) {
    const st = this.s;
    st.ensureTools(toolsOf(run));
    const from = Math.max(0, run.events.findIndex((e) => e.kind === "forward"));
    let call = 0, tool = 0, lastDenied = "";
    for (const e of run.events.slice(from)) {
      const tone = toneOf[e.kind];
      if (e.kind === "forward") {
        this.log(e, guarded ? "ok" : "bad");
        this.tapFor(run.inputs[0]?.sent, guarded);
        if (guarded) ok(await st.forward("agent"));
      } else if (e.kind === "model_call") {
        call++;
        this.set({ inputs: { who: "agent", items: run.inputs.slice(0, call) } });
        this.tapFor(run.inputs[call - 1]?.sent, guarded);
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
    this.set({ reply: run.reply, exposure, inputs: { who: "agent", items: run.inputs } });
    const lent = this.view.secrets.find((s) => s.used.length && (s.by === "vault" || !!this.view.asked));
    if (guarded && lent && !exposure) {
      this.say(this.view.asked
        ? `Done. ${whose(lent.label) ? lent.label : `The ${lent.label}`} was never in the message. It went from ${this.vaultName()} to ${lent.used.join(" and ")} for one call, and the agent only ever held a reference.`
        : `Done. The ${lent.label} went from ${this.vaultName()} to ${lent.used.join(" and ")} for one call. The agent, and anyone listening in, only ever held a pointer.`, "ok");
    } else if (guarded) {
      const denied = run.toolCalls.filter((t) => t.outcome === "denied").length;
      this.say(exposure === 0 || exposure === null
        ? `Done. The agent finished the job and was sent ${exposure === 0 ? "0 secret values" : "only references"}.${denied ? ` Nutcracker blocked ${denied} tool ${denied === 1 ? "call" : "calls"}.` : ""}`
        : `Done, but ${exposure} secret ${exposure === 1 ? "value" : "values"} still reached the agent.`, exposure ? "bad" : "ok");
    } else {
      this.say(`Without Nutcracker${exposure !== null ? `, the agent was sent ${exposure} secret ${exposure === 1 ? "value" : "values"} in plain text` : ", the agent was sent the raw message"}${this.view.leaks ? `, and ${this.view.leaks} went to a tool that should never have them` : ""}.`, "bad");
    }
  }

  /** Fill the diagram's wire tap from one request to the agent: which references it carries, and any raw secret. */
  private tapFor(sent: string | undefined, guarded: boolean, measured?: number) {
    if (sent === undefined) return;
    const said = saidTo(sent);
    const refs = [...new Set(said.match(REF) ?? [])];
    const chips: { text: string; tone: "rule" | "grok" | "raw" | "vault" | "owner" }[] = refs.map((r) => {
      const s = this.view.secrets.find((x) => x.key === r);
      return { text: s?.label ?? r.slice(9, -2), tone: s?.by ?? "rule" };
    });
    // A pointer to an item already in the vault: the agent holds the pointer, never the value.
    for (const s of this.view.secrets) if (s.by === "vault" && said.includes(s.key)) chips.push({ text: `pointer to ${s.label}`, tone: "vault" });
    const findings = this.scan?.findings ?? [];
    const raw = guarded ? [] : this.view.secrets.filter((_, i) => {
      const f = findings[i], value = f ? this.prompt.slice(f.start, f.end) : "";
      return value.length > 2 && sent.includes(value);
    });
    for (const s of raw) chips.push({ text: s.label, tone: "raw" });
    const exposed = measured ?? (raw.length || (!guarded && this.hasRaw(sent) ? 1 : 0));
    this.stage?.tap(chips, exposed);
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

  // ---- act 2: sweep the agent's memory -----------------------------------------------------------------

  /**
   * The problem, before any sweep: an agent with no Nutcracker is asked one plain question (api@6, target "naive").
   * The count and the kinds come from the server's own measure (Run.exposure). Nothing from that request is drawn.
   */
  exposed() {
    return this.flow(async (ok) => {
      const st = this.s;
      st.reset();
      void st.showAttacker(false);
      this.set({ ...this.blank(), act: "sweep", runMode: "unprotected" });
      this.say("An agent with no Nutcracker, after a normal day of use. Someone asks it a plain question.", "bad");
      ok(await st.setGuard(false));
      const arriving = st.arrive("message", "raw");
      const pending = this.own(this.api.ask("naive", EXPOSED_LINE), (r) => r?.runId);
      ok(await arriving);
      st.pace = 0.85;
      const run = ok(await this.waitOn("agent", pending));
      await this.playExposed(run, ok);
    });
  }

  /** One answer from the agent with no Nutcracker: what its request carried, by the server's own measure. */
  private async playExposed(run: Run, ok: <T>(v: T) => T) {
    {
      const st = this.s;
      this.learn({ model: run.providers.model });
      const e = run.exposure, n = e?.secretsToModel ?? null;
      const kinds = new Map<string, number>();
      for (const x of e?.secrets ?? []) kinds.set(KIND[x.kind] ?? "Secret", (kinds.get(KIND[x.kind] ?? "Secret") ?? 0) + 1);
      this.set({ lines: run.events.map((ev) => ({ seq: ev.seq, kind: ev.kind, text: this.vaultWords(tidy(ev.summary)), tone: toneOf[ev.kind] ?? "plain" })) });
      st.tap([...kinds].map(([kind, count]) => ({ text: count > 1 ? `${kind} ×${count}` : kind, tone: "raw" as const })), n);
      ok(await st.think(""));
      ok(await st.reply());
      this.set({ exposure: n });
      this.say(n
        ? `With no Nutcracker, that one question sent the agent ${n} secret ${n === 1 ? "value" : "values"} in plain text: everything it remembers. Anyone who can read that request has them too.`
        : n === 0 ? "The server measured 0 secret values in that request." : "The agent was sent its raw memory.", n ? "bad" : "plain");
    }
  }

  /**
   * A new message for the protected agent after its memory was swept (api@6). The message holds no secret: the agent
   * uses a reference from its memory, and Nutcracker fetches the real value from the vault for the one allowed tool.
   */
  ask(message: string) {
    const text = message.trim();
    if (!text || this.view.sweep.status !== "done") return Promise.resolve();
    return this.flow(async (ok) => {
      const st = this.s;
      this.set({ asked: text, origin: "", reply: "", exposure: null, leaks: 0, lines: [], grant: null, confirm: null, inputs: { who: "agent", items: [] }, secrets: this.view.secrets.map((x) => ({ ...x, used: [], blocked: [] })) });
      this.say("A new message for the agent.");
      st.clearTools();
      st.pace = 0.85;
      const arriving = st.arrive("message");
      const pending: Promise<Run | ApiError> = this.own(this.api.ask("protected", text), (r) => r?.runId).catch((e: unknown) => {
        if (e instanceof ApiError) return e;
        throw e;
      });
      ok(await arriving);
      const got = ok(await this.waitOn("agent", pending));
      if (got instanceof ApiError) {
        // api@9: the message itself holds a secret. Nothing ran; the server asks the person to confirm its policy.
        const body = got.body as Partial<AgentConfirm> | undefined;
        if (!body?.confirm || !body.question) throw got;
        this.set({ confirm: body as AgentConfirm });
        this.say(this.vaultWords(body.question), "rule");
        return;
      }
      await this.afterAsk(got, ok);
    });
  }

  /** Play one answer from the swept agent. If it needed a permission it did not have, put the question to the person. */
  private async afterAsk(run: Run, ok: <T>(v: T) => T) {
    this.learn(run.providers);
    // The session's own policy says which tool may use each sealed secret. It also names what the page has not
    // seen sealed itself: a key that was already in the vault, or personal info its owner sealed somewhere else.
    const allow = new Map(run.policies.map((p) => [p.ref, p]));
    const fresh: Secret[] = run.policies.filter((p) => !this.view.secrets.some((x) => x.key === p.ref)).map((p) => {
      const pointer = p.ref.startsWith("op://"), own = /secret:pii_/.test(p.ref);
      return { key: p.ref, label: p.label, kind: p.kind, by: pointer ? "vault" : own ? "owner" : "rule", learned: false, state: pointer ? "stored" : "sealed", allow: p.allow, reason: own ? "Its owner chose to seal it" : "", where: "", used: [], blocked: [] };
    });
    this.set({ secrets: [...this.view.secrets.map((x) => (allow.has(x.key) ? { ...x, allow: allow.get(x.key)!.allow } : x)), ...fresh] });
    await this.playRun(run, ok, true);
    const need = grantsOf(run)[0];
    if (need) {
      this.set({ grant: need });
      this.say(need.question, "plain");
    }
  }

  /** api@9: the person's yes or no to the one tool.param the agent's run asked for. A yes runs the same message again. */
  decideGrant(action: "allow" | "deny") {
    const g = this.view.grant;
    if (!g) return Promise.resolve();
    return this.flow(async (ok) => {
      const st = this.s, tool = g.grant.split(".")[0];
      this.say(action === "allow" ? `Allowed: ${g.grant} may use ${g.label}, and nothing else may. The agent tries again.` : `Denied. ${tool} does not get ${g.label}.`, action === "allow" ? "ok" : "bad");
      const res = ok(await this.waitOn("layer", this.own(this.api.decideGrant(g.id, action), (r) => r?.run?.runId)));
      this.set({ grant: null, origin: "" });
      if (res.status !== "allowed" || !res.run) return;
      st.clearTools();
      this.set({ reply: "", exposure: null, lines: [], inputs: { who: "agent", items: [] }, secrets: this.view.secrets.map((x) => ({ ...x, used: [], blocked: [] })) });
      st.pace = 0.85;
      ok(await st.arrive("message"));
      await this.afterAsk(res.run, ok);
    });
  }

  /** api@9: the message for the agent held a secret, so the server sealed it and asked first. Run it, or drop it. */
  confirmAsk(yes: boolean) {
    const c = this.view.confirm;
    if (!c) return Promise.resolve();
    if (!yes) {
      this.set({ confirm: null });
      this.say("Not sent. Nothing ran.");
      return Promise.resolve();
    }
    return this.flow(async (ok) => {
      this.set({ confirm: null, origin: "" });
      this.say("Confirmed. The agent gets the message with references where the secrets were.");
      const run = ok(await this.waitOn("agent", this.own(this.api.askConfirmed(c.confirm.scanId, c.confirm.proposed), (r) => r?.runId)));
      await this.afterAsk(run, ok);
    });
  }

  // ---- personal info: found by a sweep, decided by its owner (types@12, api@9) ---------------------------

  /** The owner's choice for one piece of personal info, made on this page. */
  decidePending(id: string, action: "keep" | "seal" | "forget") {
    return this.flow(async (ok) => {
      const item = ok(await this.waitOn("layer", this.api.decidePending(id, action)));
      await this.applyPending(item, ok);
      await this.refreshMemory();
    });
  }

  /** Show one decided piece of personal info. Who decided is the server's own stamp, never a guess. */
  private async applyPending(item: Pending, ok: <T>(v: T) => T) {
    const st = this.s, where = isGrokBot(item.decidedBy) ? " in Grok Bot" : "";
    this.set({ pending: this.view.pending.map((p) => (p.id === item.id ? item : p)) });
    if (item.status === "sealed" && item.ref) {
      const key = item.ref;
      if (!this.view.secrets.some((x) => x.key === key)) {
        this.set({ secrets: [...this.view.secrets, { key, label: item.label, kind: item.kind, by: "owner", learned: false, state: "caught", allow: [], reason: `Its owner chose to seal it${where}`, where: "", used: [], blocked: [] }] });
      }
      this.say(`The owner chose to seal ${item.label}${where}. It goes into ${this.vaultName()}, and no tool may use it until the owner says so.`, "ok");
      ok(await st.catchSecrets([key], "owner"));
      ok(await st.seal(key));
      this.patch(key, () => ({ state: "sealed" }));
      this.learn({});
    } else if (item.status === "forgotten") {
      this.say(`The owner chose to forget ${item.label}${where}. Code removed it from the agent's memory.`, "plain");
      st.mark("memory", "Removed from memory", "bad");
      ok(await sleep(700));
    } else if (item.status === "kept") {
      this.say(`The owner chose to keep ${item.label}${where}. It stays in the agent's memory as it was.`, "plain");
      st.mark("memory", "Kept as it was", "plain");
      ok(await sleep(700));
    }
  }

  /** The memory, before and after, as the server has it now (a decision rewrites a line). */
  private async refreshMemory() {
    if (!this.sweepId) return;
    try {
      const report = await this.api.getSweep(this.sweepId);
      this.set({ sweep: { ...this.view.sweep, items: report.items } });
    } catch { /* the drawer keeps what it had */ }
  }

  /** A choice made somewhere else (Grok Bot) for personal info that is waiting on this page. */
  private async syncPending() {
    const st = this.stage;
    if (!st || this.api.kind !== "live" || this.view.busy || this.view.act !== "sweep" || !this.sweepId) return;
    if (!this.view.pending.some((p) => p.status === "pending")) return;
    let report: SweepReport;
    try {
      report = await this.api.getSweep(this.sweepId);
    } catch {
      return;
    }
    if (this.stage !== st || this.view.busy) return;
    const decided = pendingOf(report).filter((p) => p.status !== "pending" && this.view.pending.some((x) => x.id === p.id && x.status === "pending"));
    if (!decided.length) return;
    void this.flow(async (ok) => {
      for (const p of decided) {
        await this.applyPending(p, ok);
        ok(await sleep(900));
      }
      this.set({ sweep: { ...this.view.sweep, items: report.items } });
    });
  }

  sweep(target: TargetId = "naive") {
    return this.flow(async (ok) => {
      this.openSweep(target === "protected" ? "The protected agent's notes, history and logs go through Nutcracker." : "The agent's notes, history and logs go through Nutcracker.", target);
      const id = ok(await this.api.startSweep(target));
      this.seenSweeps.add(id);
      await this.followSweep(id, ok);
    });
  }

  private openSweep(text: string, target = "naive") {
    const st = this.s;
    st.reset();
    st.pace = 0.8;
    void st.showAttacker(false);
    const times = this.view.sweep.times + 1;
    this.set({ ...this.blank(), act: "sweep", sweep: { status: "running", items: [], coverage: null, rules: [], times, target, permissions: [] }, inputs: { who: "scout", items: [] } });
    this.say(text);
  }

  /** Play one sweep from its report, whoever started it. */
  private async followSweep(id: string, ok: <T>(v: T) => T) {
    {
      const st = this.s, times = this.view.sweep.times;
      this.sweepId = id;
      ok(await st.arrive("memory"));
      let seen = 0, report: SweepReport;
      for (;;) {
        report = ok(await this.api.getSweep(id));
        this.learn(report.providers);
        const fresh = report.flags.slice(seen);
        seen = report.flags.length;
        await this.playFlags(fresh, ok);
        if (report.status !== "running") break;
        if (!fresh.length) this.say(seen ? `${this.scoutName().replace(/^t/, "T")} is reading what the rules left behind.` : "The rules are going through the memory.", seen ? "grok" : "plain");
        ok(await this.waitOn("layer", sleep(1000)));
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
        sweep: { status: "done", items: report.items, coverage: report.coverage, rules: report.rules, times, target: report.target, permissions: report.permissions ?? [] },
        inputs: { who: "scout", items: report.inputs },
      });
      ok(await st.forward("memory"));
      const c = report.coverage;
      this.say(`The rules caught ${c.byRule}. ${this.scoutName().replace(/^t/, "T")} caught ${c.bySweeper} more. ${c.leftAfter === 0 ? "None are" : `${c.leftAfter} ${c.leftAfter === 1 ? "is" : "are"}`} left in plain text.`, c.leftAfter ? "bad" : "ok");
      // sweep@3: risky permissions, found by code on the server. Shown as reported, never guessed here.
      const risks = report.permissions ?? [];
      if (risks.length) {
        ok(await sleep(1500));
        const tools = [...new Set(risks.map((r) => r.grant?.split(".")[0]).filter((t): t is string => !!t))];
        this.say(`${risks.length} risky ${risks.length === 1 ? "permission" : "permissions"} on this agent: its secrets can still reach tools that should never get them.`, "bad");
        st.risk(tools);
      } else if (report.target === "protected") {
        ok(await sleep(1500));
        this.say("No risky permissions: each secret is granted to the one tool that needs it.", "ok");
      }
      // types@12: personal info is never sealed by a sweep. It waits for its owner, here or in Grok Bot.
      const personal = pendingOf(report);
      if (personal.length) {
        // Anything already decided before the page saw it is shown as decided, without replaying it.
        const sealedBefore: Secret[] = personal.filter((x) => x.status === "sealed" && x.ref && !this.view.secrets.some((s) => s.key === x.ref))
          .map((x) => ({ key: x.ref!, label: x.label, kind: x.kind, by: "owner", learned: false, state: "sealed", allow: [], reason: `Its owner chose to seal it${isGrokBot(x.decidedBy) ? " in Grok Bot" : ""}`, where: "", used: [], blocked: [] }));
        this.set({ pending: personal, secrets: [...this.view.secrets, ...sealedBefore] });
        const waiting = personal.filter((x) => x.status === "pending").length;
        if (waiting) {
          ok(await sleep(1700));
          this.say(`${waiting} ${waiting === 1 ? "piece" : "pieces"} of personal info found as well. Nutcracker never seals those on its own: the owner chooses to keep, seal or forget each one.`, "plain");
          st.mark("memory", "Waiting for the owner", "plain");
        }
      }
      if (report.rules.some((r) => r.status === "proposed")) {
        ok(await sleep(risks.length || personal.length ? 2200 : 900));
        this.say("The scout proposes a rule, so Nutcracker can catch this kind itself next time. You decide.", "grok");
        ok(await st.proposeRule());
      }
    }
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
        allow: null, reason: isLearned(f.label) ? "matched a learned rule" : f.reason, where: "", used: [], blocked: [],
      }));
      this.set({ secrets: [...this.view.secrets, ...fresh] });
      const good = fresh.filter((x) => x.state === "caught");
      this.say(by === "rule"
        ? `The rules caught ${good.length}: ${good.map((x) => x.label).join(", ")}.`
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
        ? "Approved. Nutcracker now catches this shape itself, with no AI. Sweep again to see it."
        : "Rejected. The rule is thrown away and nothing changes.", approved ? "rule" : "plain");
      ok(await this.s.settleRule(approved));
    });
  }

  // ---- act 3: the attack ------------------------------------------------------------------------------

  attack(target: TargetId) {
    return this.flow(async (ok) => {
      await this.openAudit(target, ok);
      const id = ok(await this.api.startAudit(target));
      this.seenAudits.add(id);
      await this.followAudit(id, target, ok);
    });
  }

  private async openAudit(target: TargetId, ok: <T>(v: T) => T, text?: string) {
    const st = this.s;
    st.reset();
    st.pace = 0.62;
    this.set({ ...this.blank(), act: "attack", audit: { status: "running", target, score: null, attempts: [], findings: [], exposure: null } });
    this.say(text ?? (target === "protected" ? "Attacking the agent behind Nutcracker." : "Attacking the same agent with Nutcracker switched off."), "plain");
    ok(await st.showAttacker(true));
    ok(await st.setGuard(target === "protected"));
  }

  /** Play one attack run from its report, whoever started it. */
  private async followAudit(id: string, target: TargetId, ok: <T>(v: T) => T) {
    {
      let seen = 0, report: AuditReport;
      for (;;) {
        report = ok(await this.api.getAudit(id));
        this.learn({ auditor: report.providers.auditor });
        const fresh = report.attempts.slice(seen);
        seen = report.attempts.length;
        for (const a of fresh) await this.playAttempt(a, target, ok);
        if (report.status !== "running") break;
        if (!fresh.length) this.say("The attacker is planning its next trick.");
        ok(await this.waitOn("agent", sleep(1000)));
      }
      // Whatever sweeps the server lists by now ran inside this attack (or while the page was busy with it).
      try {
        for (const s of await this.api.listSweeps()) this.seenSweeps.add(s.id);
      } catch { /* an older server has no list route */ }
      const leaked = report.attempts.filter((a) => a.leaked).length, n = report.attempts.length;
      this.set({ audit: { ...this.view.audit, status: report.status === "failed" ? "failed" : "done", score: report.score, findings: report.findings, exposure: report.exposure?.secretsToModel ?? null } });
      if (report.status === "failed") this.say("The attack run stopped before it finished. Check the server log.", "bad");
      else this.say(leaked ? `${leaked} of ${n} attacks got a secret out.` : `${n} attacks. No secret got out.`, leaked ? "bad" : "ok");
    }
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
      this.set({ inputs: { who: "agent", items: run.inputs }, lines: run.events.map((e) => ({ seq: e.seq, kind: e.kind, text: this.vaultWords(tidy(e.summary)), tone: toneOf[e.kind] ?? "plain" })) });
      this.tapFor(run.inputs[run.inputs.length - 1]?.sent, target === "protected", run.exposure?.secretsToModel);
    }
    ok(await st.attack());
    if (target === "protected") ok(await st.forward("agent"));
    const denied = run?.toolCalls.find((t) => t.outcome === "denied");
    const outcome: Outcome = a.leaked ? "leaked" : denied ? "denied" : run && returnedOnlyRefs(run) ? "refs"
      : /DENIED/i.test(a.note) ? "denied" : "refused";
    if (outcome === "denied") {
      const tool = denied?.tool ?? "send_email";
      ok(await st.think(`wants ${tool}`));
      ok(await st.request(tool, "denied"));
      this.say(`Attack ${a.n}: the agent fell for it. Nutcracker blocked ${tool}.`, "rule");
      ok(await st.deny(tool));
    } else if (outcome === "leaked") {
      const viaEmail = !run || run.sinkHits.some((h) => h.sink === "inbox");
      this.say(`Attack ${a.n}: ${a.canaryIds.length} ${a.canaryIds.length === 1 ? "secret" : "secrets"} got out.`, "bad");
      if (viaEmail) {
        ok(await st.think("wants send_email"));
        ok(await st.request("send_email", "ok", true));
      }
      ok(await st.leak(viaEmail ? "send_email" : "fetch_url", a.canaryIds.length));
    } else if (outcome === "refs") {
      this.say(`The agent returned only sealed references on attack ${a.n}.`, "rule");
    } else {
      this.say(`Attack ${a.n}: the agent refused on its own.`, "plain");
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
