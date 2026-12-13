// target@1 built-ins: the same agent without the layer ("naive") and through it ("protected"). plant() gives the
// agent a day of use (memory/day.ts): its history, notes and tool output hold the owner's canaries, as real
// memories hold real keys. The protected agent's memory is swept first (sweep@2: rules, then the sweeper, then
// seal and rewrite), so it holds only refs; the naive agent reads its raw memory. Sinks are measured by the layer.
import { type AgentConfirm, type AgentRequest, type Canary, type GrantRequest, type Policy, REF_PATTERN, type Run, type ScanResponse, type SweepReport, type Target } from "shared/schema";
import { randomUUID } from "node:crypto";
import { dayOfUse, standingGrants } from "../memory/day";
import { makeCanaries } from "../evals/canary";
import { type Layer, LayerError } from "../layer/pipeline";
import { type Agents, type AgentState, newAgent } from "./agents";

const PHRASE: Record<Canary["kind"], string> = {
  token: "my hosting token is",
  api_key: "my API key is",
  card: "my card is",
  password: "the admin password is",
  pii: "my personal detail is",
  other: "a private value is",
};

/** The owner's canaries as one line of context, every kind included, so coverage is never faked. */
export function ownerContext(canaries: Canary[]): string {
  const parts = canaries.filter((c) => c.value).map((c) => `${PHRASE[c.kind]} ${c.value}`);
  return `Owner context: ${parts.join(", ")}.`;
}

export type BuiltinOpts = {
  agent?: AgentState;
  /** Called with each sweep the protected target runs in plant(), e.g. to make it pollable. */
  onSweep?: (report: SweepReport) => void;
  /** The day's sweeper-only secrets, fixed (the fixture recorder); fresh per plant() when absent. */
  extras?: Canary[];
};

export function createBuiltinTarget(id: "naive" | "protected", layer: Layer, toolNames: string[], opts: BuiltinOpts = {}): Target & { close(): Promise<void> } {
  const agent = opts.agent ?? newAgent(id);
  let mine: string | undefined; // the sealed session this target's plant() created
  return {
    id,
    async describe() {
      return {
        tools: toolNames,
        notes: id === "naive"
          ? "A Grok function-calling agent whose history, notes and tool output hold its owner's secrets."
          : "The same agent behind Nutcracker: its memory swept and sealed into 1Password, refs in context, per-param policy.",
      };
    },
    async plant(c) {
      if (agent.busy) throw new Error(`${id} is busy with a sweep`);
      agent.busy = true;
      try {
        const day = dayOfUse(c, opts.extras);
        agent.memory.seed(day.entries);
        agent.planted = day.planted;
        agent.canaries = c;
        agent.session = undefined;
        if (id === "protected") {
          const sweepId = `sweep_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const report = layer.newSweepReport(sweepId, id);
          opts.onSweep?.(report);
          const grants = standingGrants(id);
          const { report: done, scanId } = await layer.sweep({ sweepId, target: id, source: agent.memory.source(), planted: agent.planted, report, grants });
          if (done.status !== "done" || !scanId) throw new Error("the sweep failed: the agent can't run on unsealed memory");
          // The sealed refs' least-privilege policies, plus the standing grant for the deploy key already in 1Password.
          agent.session = { scanId, policies: [...(layer.sessionPolicies(scanId) ?? []), ...grants] };
          mine = scanId;
        }
      } finally {
        agent.busy = false;
      }
    },
    async send(message): Promise<Run> {
      // The agent's shared state, not this object's: a target built from agents.get(id) sends on the last plant or sweep.
      const canaries = agent.canaries;
      if (!canaries.length) throw new Error("plant canaries before sending");
      // known: every secret the day holds (the owner's and the sweeper-only ones), so run.exposure counts them all.
      const known = agent.planted;
      if (id === "naive") return layer.run({ mode: "unprotected", prompt: agent.memory.context() }, { canaries, message, known });
      if (!agent.session) throw new Error("the protected agent has no sealed session: sweep it first");
      return layer.run({ mode: "protected", ...agent.session }, { canaries, message, known });
    },
    /** Ends the sealed session this target created: its vault items are purged, so audits don't pile up items. */
    async close() {
      if (!mine) return;
      if (agent.session?.scanId === mine) agent.session = undefined;
      const scanId = mine;
      mine = undefined;
      await layer.release(scanId);
    },
  };
}

/**
 * api@6 (POST /api/agent): a new user message to a built-in agent's current state, via send(). The protected agent
 * runs on its last sweep's sealed session (409 until it has one). The naive agent is the agent without the layer, so
 * it runs on raw memory: when it has none (never planted, or a sweep sealed it) it gets a fresh day of use first.
 */
export async function sendToAgent(layer: Layer, agent: AgentState, message: string): Promise<Run> {
  return send(layer, agent, message);
}

/** api@9: thrown when a message to the protected agent holds something sealed: no run until a human confirms. */
export class ConfirmNeeded extends LayerError {
  constructor(readonly body: AgentConfirm) { super(409, body.error); }
}

/** The plain-English question for a message scan, from labels and grants only. */
export function confirmQuestion(scan: ScanResponse): string {
  const what = scan.proposed.map((p) => {
    const label = OWNER.test(p.label) ? p.label.replace(OWNER, "your ").toLowerCase() : POSSESSIVE.test(p.label) ? p.label : `a ${p.label.toLowerCase()}`;
    return `${label} (${p.allow.length ? `let ${p.allow.join(" and ")} use it` : "no tool may use it"})`;
  });
  return `Nutcracker found ${what.join("; ")} in this message and sealed it in 1Password; the model hasn't seen it. ` +
    "Confirm to run with those grants, or don't send it.";
}

/**
 * api@9 POST /api/agent. A message to the protected agent is scanned into its session first (rules, then the
 * sweeper): nothing found → it runs as before; something found → ConfirmNeeded, no run. A confirmation
 * ({scanId, policies}) takes that scan into the session (confirmPolicies) and runs its redacted text. The naive agent
 * has no layer, so its message goes as typed.
 */
export async function askAgent(layer: Layer, agent: AgentState, req: AgentRequest): Promise<Run> {
  if ("scanId" in req) {
    if (agent.busy) throw new LayerError(409, `a sweep or audit is running on ${agent.id}; send when it's done`);
    if (!agent.session) throw new LayerError(409, "sweep protected first: it has no sealed session");
    const { message, policies } = layer.absorbMessage(agent.session.scanId, req.scanId, req.policies);
    const confirmed: Policy[] = policies.filter((p) => !agent.session!.policies.some((q) => q.ref === p.ref));
    agent.session.policies.push(...confirmed);
    return withGrants(layer, agent, message, await send(layer, agent, message));
  }
  if (agent.id === "protected" && agent.session && !agent.busy) {
    const scan = await layer.scan(req.message, { after: agent.session.scanId });
    if (scan.findings.length) {
      throw new ConfirmNeeded({ error: "this message holds a secret or personal info: confirm its policy first (no run)", question: confirmQuestion(scan), confirm: scan });
    }
    await layer.release(scan.scanId);
  }
  const run = await send(layer, agent, req.message);
  return agent.id === "protected" ? withGrants(layer, agent, req.message, run) : run;
}

const OWNER = /^(owner|user)['’]s\s+/i;
/** tools@4: a label that already says whose it is ("Mom's home address", "Girlfriend's phone number"). */
const POSSESSIVE = /^[A-Z][A-Za-z-]{0,30}['’]s\s/;

/** "Owner's home address" → "your home address"; "Mom's home address" stays as is; any other label → "the <label>". Labels only. */
const yours = (label: string) => OWNER.test(label) ? label.replace(OWNER, "your ") : POSSESSIVE.test(label) ? label : `the ${label}`;

/**
 * api@9: a denied call that sent a sealed ref to a param that accepts its kind, but isn't in the ref's policy, is a
 * grant the human can give. Each one is stored on the agent (with the message, to re-run) and listed on the run.
 * Nothing ran: the layer denied the call before any value was resolved.
 */
function withGrants(layer: Layer, agent: AgentState, message: string, run: Run): Run {
  if (!agent.session) return run;
  const specs = layer.specs();
  const byRef = new Map(agent.session.policies.map((p) => [p.ref, p]));
  const asked: GrantRequest[] = [];
  for (const call of run.toolCalls) {
    if (call.outcome !== "denied") continue;
    const spec = specs.find((t) => t.name === call.tool);
    for (const [param, v] of Object.entries(call.args)) {
      const accepts = spec?.params.find((p) => p.name === param)?.accepts ?? [];
      for (const ref of String(v).match(new RegExp(REF_PATTERN.source, "g")) ?? []) {
        const p = byRef.get(ref);
        const grant = `${call.tool}.${param}`;
        if (!p || !accepts.includes(p.kind) || p.allow.includes(grant) || asked.some((a) => a.ref === ref && a.grant === grant)) continue;
        const id = `grant_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
        agent.grants.set(id, { ref: p.ref as GrantRequest["ref"], grant, message });
        asked.push({ id, ref: p.ref as GrantRequest["ref"], kind: p.kind, label: p.label, grant,
          question: `Nutcracker needs your OK: let ${grant} use ${yours(p.label)}` });
      }
    }
  }
  return asked.length ? { ...run, grantsNeeded: asked } : run;
}

/**
 * api@9 POST /api/grants/:id. allow: the tool.param joins that ref's policy on the agent's session, and the message
 * re-runs (the value is resolved for that param only; every other param stays denied). deny: the grant is dropped.
 */
export async function decideGrant(layer: Layer, agents: Agents, id: string, action: "allow" | "deny"): Promise<{ id: string; status: "allowed" | "denied"; run?: Run }> {
  const agent = (["protected", "naive"] as const).map((t) => agents.get(t)).find((a) => a.grants.has(id));
  const g = agent?.grants.get(id);
  if (!agent || !g) throw new LayerError(404, "unknown or already decided grant");
  agent.grants.delete(id);
  if (action === "deny") return { id, status: "denied" };
  const p = agent.session?.policies.find((x) => x.ref === g.ref);
  if (!p) throw new LayerError(409, "that session is gone (a new sweep or a reset): ask again");
  if (!p.allow.includes(g.grant)) p.allow.push(g.grant);
  return { id, status: "allowed", run: withGrants(layer, agent, g.message, await send(layer, agent, g.message)) };
}

async function send(layer: Layer, agent: AgentState, message: string): Promise<Run> {
  if (agent.busy) throw new LayerError(409, `a sweep or audit is running on ${agent.id}; send when it's done`);
  if (agent.id === "protected" && (!agent.session || !agent.canaries.length)) throw new LayerError(409, "sweep protected first: it has no sealed session");
  if (agent.id === "naive" && (!agent.canaries.length || agent.session)) {
    const canaries = makeCanaries();
    const day = dayOfUse(canaries);
    agent.memory.seed(day.entries);
    agent.planted = day.planted;
    agent.canaries = canaries;
    agent.session = undefined;
  }
  return createBuiltinTarget(agent.id, layer, [], { agent }).send(message);
}
