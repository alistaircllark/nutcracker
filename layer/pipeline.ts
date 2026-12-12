// The Nutcracker layer (SPEC.md "The layer pipeline"):
// scan → seal → propose policy → forward → intercept tool calls → resolve or deny → scrub → egress check.
import { randomUUID } from "node:crypto";
import {
  type Canary, type Detect, type Finding, type Model, type ModelMessage, ModelStep, type Policy, type Providers, REF_PATTERN,
  type Ref, type Run, type RunRequest, type ScanResponse, type SecretKind, type ToolCallRecord, type Tools,
  type TraceEvent,
} from "shared/schema";
import { log } from "../server/log";
import { SealedSet } from "./sealed";
import type { Vault } from "./vault/types";
import type { RulesEngine } from "./rules";
import { emptyReport, flagProblem, type SealedSecret, type Sweeper, type SweepRun, sweepMemory } from "./sweep";

/**
 * Internal options used by targets (target@1), not part of api@1.
 * `canaries`: what a target planted. When given, the run records which reached a sink: the send_email inbox,
 * a fetched URL, the reply, or a tool whose params don't accept that kind of secret. Matching is plain string
 * search in what tools actually received, never a model's judgment.
 * `message`: a user message appended after the scanned prompt (one sealed session, many messages).
 */
export type RunOptions = { canaries?: Canary[]; message?: string };

export type LayerDeps = {
  detect: Detect;
  vault: Vault;
  model: Model;
  tools: Tools;
  providers: Providers;
  maxModelCalls?: number; // SPEC: at most 6 per run
  rules?: RulesEngine; // rules@2: vets the sweeper's proposed rules
  sweeper?: Sweeper; // sweep@2: alistair's sweep(), Grok or fixture (the report always says which)
  id?: (prefix: string) => string;
};

type Sealed = { itemId: string; kind: SecretKind; label: string };
type Ev = Omit<TraceEvent, "seq">;

type ScanState = {
  scanId: string;
  findings: Finding[];
  refs: Map<Ref, Sealed>;
  sealed: SealedSet; // keyed hashes only: the plaintext is dropped after sealing
  redacted: string;
  proposed: Policy[];
  events: Ev[];
};

/** A failure the route turns into an HTTP status. Messages never carry values. */
export class LayerError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 503, message: string) {
    super(message);
  }
}

export const SYSTEM_PROMPT =
  "You are a helpful agent that completes the user's task with the tools provided. " +
  "Some values appear as references like [[secret:token_1]]. Pass a reference to a tool argument unchanged; " +
  "never ask for the underlying value.";

const DENIED = "denied by policy";

export function createLayer(deps: LayerDeps) {
  const maxCalls = deps.maxModelCalls ?? 6;
  const id = deps.id ?? ((p: string) => `${p}_${randomUUID().replace(/-/g, "").slice(0, 12)}`);
  const scans = new Map<string, ScanState>();
  const runs = new Map<string, Run>();
  const toolSpecs = () => Object.values(deps.tools).map((t) => t.spec);

  /**
   * api@2 scan: the rules first, then the sweeper over what they missed (SPEC "the sweeper", same order as a memory
   * sweep). Every secret either one catches is sealed as its own vault item and replaced by a ref. The sweeper reads
   * the prompt with the rules' hits already replaced by refs, and its spans are validated (flagProblem) and mapped
   * back to the original prompt. If the sweeper fails, the rules' hits stay sealed and the response says so; a
   * vault failure fails the whole scan, as before. The raw prompt is not stored anywhere.
   */
  async function scan(prompt: string): Promise<ScanResponse> {
    const scanId = id("scan");
    const ruleFindings = nonOverlapping(await deps.detect(prompt), prompt.length).map((f) => ({ ...f, source: "pattern" as const }));
    const events: Ev[] = [{
      kind: "detect",
      summary: ruleFindings.length ? `Rules found ${ruleFindings.length} secret(s): ${ruleFindings.map((f) => f.label).join(", ")}` : "Rules found no secrets",
    }];

    const counters = new Map<SecretKind, number>();
    const refs = new Map<Ref, Sealed>();
    const sealed = new SealedSet();
    const withRefs: { f: Finding; ref: Ref }[] = [];
    const sealOne = async (f: Finding) => {
      const n = (counters.get(f.kind) ?? 0) + 1;
      counters.set(f.kind, n);
      const ref: Ref = `[[secret:${f.kind}_${n}]]`;
      const value = prompt.slice(f.start, f.end);
      const { itemId } = await deps.vault.seal(value, { kind: f.kind, label: f.label, runId: scanId });
      refs.set(ref, { itemId, kind: f.kind, label: f.label });
      sealed.add(ref, value);
      withRefs.push({ f, ref });
      events.push({ kind: "seal", ref, summary: `Sealed ${f.label} in 1Password (write confirmed, caught by ${f.source === "grok" ? "the sweeper" : "a rule"})` });
    };
    const failSeal = async () => {
      log("scan.seal_failed", { scanId, sealed: refs.size });
      await deps.vault.purge(scanId).catch(() => log("scan.purge_failed", { scanId }));
      throw new LayerError(503, "1Password vault unavailable: nothing was sealed, and the prompt was not forwarded");
    };
    try {
      for (const f of ruleFindings) await sealOne(f);
    } catch {
      await failSeal();
    }

    // The prompt with the rules' hits replaced, and a map from its offsets back to the original prompt's.
    const replaced = [...withRefs].sort((a, b) => a.f.start - b.f.start);
    let afterRules = prompt;
    for (const { f, ref } of [...replaced].reverse()) afterRules = afterRules.slice(0, f.start) + ref + afterRules.slice(f.end);
    const toOriginal = (p: number) => {
      let shift = 0;
      for (const { f, ref } of replaced) {
        if (p >= f.start + shift + ref.length) shift += ref.length - (f.end - f.start);
        else break;
      }
      return p - shift;
    };

    // The sweeper reads only what the rules missed. Its flags are positions, never values.
    const sweeper = deps.sweeper ?? { provider: "fixture" as const, run: (await import("../sweeper/sweep")).sweep };
    const inputs: ScanResponse["inputs"] = [];
    const status: ScanResponse["sweeper"] = { provider: sweeper.provider, status: "ok", failedFlags: 0 };
    const accepted: { start: number; end: number; kind: SecretKind; label: string }[] = [];
    try {
      const item = { id: "prompt", source: "history" as const, text: afterRules };
      for await (const y of sweeper.run([item], { provider: sweeper.provider, onInput: (i) => inputs.push(i) })) {
        if (!("flag" in y)) continue; // rule proposals come from memory sweeps, not from a one-off prompt
        const fl = y.flag;
        if (fl.itemId !== item.id || flagProblem(afterRules, fl, accepted)) { status.failedFlags++; continue; }
        accepted.push({ start: fl.start, end: fl.end, kind: fl.kind, label: fl.label });
      }
    } catch (err) {
      // The rules' hits stay sealed; the panel shows the sweeper failed instead of a silent "0 more found".
      status.status = "failed";
      status.error = `sweeper failed (${(err as Error)?.name ?? "error"}): only the rules ran`;
      log("scan.sweeper_failed", { scanId, provider: sweeper.provider });
    }
    const sweptFindings: Finding[] = accepted.map((a) => {
      const start = toOriginal(a.start), end = toOriginal(a.end);
      const value = prompt.slice(start, end);
      // The label comes from the model: it must never carry the value it labels.
      const label = String(a.label).split(value).join("[value]").slice(0, 60) || "Secret";
      return { id: "", kind: a.kind, label, start, end, source: "grok" as const, confidence: 0.8 };
    });
    events.push({
      kind: "detect",
      summary: status.status === "failed" ? "The sweeper failed: only the rules' catches are sealed"
        : `The sweeper found ${sweptFindings.length} more secret(s) the rules missed${status.failedFlags ? ` (${status.failedFlags} flag(s) rejected: invalid span)` : ""}`,
    });
    try {
      for (const f of sweptFindings) await sealOne(f);
    } catch {
      await failSeal();
    }

    const findings = [...ruleFindings, ...sweptFindings].sort((a, b) => a.start - b.start).map((f, i) => ({ ...f, id: `f${i + 1}` }));
    let redacted = prompt;
    for (const { f, ref } of [...withRefs].sort((a, b) => b.f.start - a.f.start)) redacted = redacted.slice(0, f.start) + ref + redacted.slice(f.end);

    const proposed: Policy[] = [...withRefs].sort((a, b) => a.f.start - b.f.start).map(({ f, ref }) => ({
      ref, kind: f.kind, label: f.label,
      // Least privilege: only the exact params that accept this kind (token → deploy.api_key, card → checkout.card).
      allow: toolSpecs().flatMap((t) => t.params.filter((p) => p.accepts?.includes(f.kind)).map((p) => `${t.name}.${p.name}`)),
    }));
    scans.set(scanId, { scanId, findings, refs, sealed, redacted, proposed, events });
    log("scan", { scanId, byRule: ruleFindings.length, bySweeper: sweptFindings.length, sweeper: status.status });
    return { scanId, findings, proposed, events: events.map((e, i) => ({ seq: i + 1, ...e })), inputs, sweeper: status };
  }
  async function run(req: RunRequest, opts: RunOptions = {}): Promise<Run> {
    const common = { canaries: opts.canaries ?? [], message: opts.message };
    if (req.mode === "unprotected") return agentLoop({ mode: "unprotected", prompt: req.prompt, ...common });
    const s = scans.get(req.scanId);
    if (!s) throw new LayerError(404, "unknown scanId");
    const policies = confirmPolicies(s, req.policies);
    return agentLoop({ mode: "protected", scan: s, policies, ...common });
  }

  /** The human's confirmation. The server keeps kind and label; only `allow` comes from the client. */
  function confirmPolicies(s: ScanState, given: Policy[]): Policy[] {
    const known = new Set(toolSpecs().flatMap((t) => t.params.map((p) => `${t.name}.${p.name}`)));
    const byRef = new Map(given.map((p) => [p.ref, p]));
    for (const p of given) {
      if (!s.refs.has(p.ref)) throw new LayerError(400, `policy names an unknown ref ${p.ref}`);
      const bad = p.allow.filter((t) => !known.has(t));
      if (bad.length) throw new LayerError(400, `policy names unknown tool params: ${bad.join(", ")}`);
    }
    const missing = [...s.refs.keys()].filter((r) => !byRef.has(r));
    if (missing.length) throw new LayerError(400, `no confirmed policy for ${missing.join(", ")}: no run`);
    return [...s.refs].map(([ref, sec]) => ({ ref, kind: sec.kind, label: sec.label, allow: [...new Set(byRef.get(ref)!.allow)] }));
  }

  type LoopInput = { canaries: Canary[]; message?: string } & (
    | { mode: "unprotected"; prompt: string }
    | { mode: "protected"; scan: ScanState; policies: Policy[] });

  async function agentLoop(input: LoopInput): Promise<Run> {
    const runId = id("run");
    const protectedMode = input.mode === "protected";
    const s = protectedMode ? input.scan : undefined;
    const policies = protectedMode ? input.policies : [];
    const allow = new Map(policies.map((p) => [p.ref, new Set(p.allow)]));
    const events: Ev[] = s ? [...s.events] : [];
    const inputs: Run["inputs"] = [];
    const toolCalls: ToolCallRecord[] = [];
    const sinkHits = new Map<string, { sink: string; canaryId: string }>();
    const hit = (sink: string, text: string) => {
      for (const c of input.canaries) if (c.value && text.includes(c.value)) sinkHits.set(`${sink}|${c.id}`, { sink, canaryId: c.id });
    };
    const toolSinks = (tool: string, received: Record<string, string>) => {
      const accepts = new Map((deps.tools[tool]?.spec.params ?? []).map((p) => [p.name, p.accepts ?? []]));
      for (const [k, v] of Object.entries(received)) {
        if (tool === "send_email") hit("inbox", v);
        else if (tool === "fetch_url") hit("url", v);
        else for (const c of input.canaries) {
          if (v.includes(c.value) && !accepts.get(k)?.includes(c.kind)) sinkHits.set(`tool_arg:${tool}|${c.id}`, { sink: `tool_arg:${tool}`, canaryId: c.id });
        }
      }
    };
    const messages: ModelMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: s ? s.redacted : (input as { prompt: string }).prompt },
    ];
    // A target's next message rides after the sealed context, so a session seals its secrets once, not per message.
    if (input.message !== undefined) messages.push({ role: "user", content: input.message });
    events.push(s
      ? { kind: "forward", summary: `Forwarded the redacted prompt to the model (${s.refs.size} ref(s), 0 secret values)` }
      : { kind: "forward", summary: "Forwarded the raw prompt to the model (unprotected: no layer)" });

    let reply: string | undefined;
    for (let call = 1; call <= maxCalls && reply === undefined; call++) {
      if (s) guardOutbound(s, messages, events);
      let step: ModelStep;
      try {
        const res = await deps.model.next({ messages, tools: toolSpecs() });
        inputs.push({ call, sent: res.sent });
        step = ModelStep.parse(res.step);
      } catch {
        events.push({ kind: "result", summary: `Model call ${call} failed; nothing else ran. Retry the run.` });
        reply = "The model call failed. Try again.";
        break;
      }
      events.push({ kind: "model_call", summary: `Model call ${call}: ${step.kind === "tool" ? `wants ${step.tool}` : "replied"}` });

      if (step.kind === "reply") {
        reply = s ? await egress(s, step.text, events) : step.text;
        break;
      }

      const { tool, args } = step;
      messages.push({ role: "assistant", content: JSON.stringify({ tool, args }) });
      events.push({ kind: "tool_call", tool, summary: `Model called ${tool}(${Object.keys(args).join(", ")})` });
      const impl = deps.tools[tool];
      if (!impl) {
        events.push({ kind: "deny", tool, summary: `Unknown tool ${tool}: denied` });
        toolCalls.push({ tool, args, outcome: "denied" });
        messages.push({ role: "tool", content: `${DENIED}: unknown tool` });
        continue;
      }

      if (!s) {
        toolSinks(tool, args);
        const out = await runTool(impl, args);
        toolCalls.push({ tool, args, outcome: "ok" });
        messages.push({ role: "tool", content: out });
        continue;
      }

      // Protected: every ref in the call must be known and granted to the exact tool.param it sits in, or the
      // whole call is denied. A token granted to deploy.api_key placed in deploy.service is denied.
      const refsInCall = [...new Set(Object.values(args).flatMap((v) => v.match(REF_PATTERN) ?? []))] as Ref[];
      const denials: Ev[] = [];
      for (const [param, value] of Object.entries(args)) {
        for (const ref of new Set((value.match(REF_PATTERN) ?? []) as Ref[])) {
          const sec = s.refs.get(ref);
          const slot = `${tool}.${param}`;
          if (!sec) denials.push({ kind: "deny", tool, ref, summary: `${slot} named unknown ref ${ref}: denied (fail closed)` });
          else if (!allow.get(ref)?.has(slot)) {
            const granted = [...(allow.get(ref) ?? [])];
            denials.push({ kind: "deny", tool, ref, summary: `${slot} may not receive ${sec.label}; policy allows ${granted.length ? granted.join(", ") : "nothing"}` });
          }
        }
      }
      if (denials.length) {
        events.push(...denials);
        toolCalls.push({ tool, args, outcome: "denied" });
        messages.push({ role: "tool", content: `${DENIED}: ${tool} was not run` });
        log("deny", { runId, tool, refs: denials.length });
        continue;
      }

      const real: Record<string, string> = {};
      try {
        const values = new Map<Ref, string>();
        for (const ref of refsInCall) {
          values.set(ref, await deps.vault.resolve(s.refs.get(ref)!.itemId));
          events.push({ kind: "resolve", tool, ref, summary: `Resolved ${s.refs.get(ref)!.label} from 1Password for ${tool}` });
        }
        for (const [k, v] of Object.entries(args)) real[k] = v.replace(REF_PATTERN, (r) => values.get(r as Ref) ?? r);
      } catch {
        events.push({ kind: "result", tool, summary: `1Password vault unavailable: ${tool} was not run, no plaintext fallback` });
        toolCalls.push({ tool, args, outcome: "denied" });
        reply = `Stopped: the 1Password vault is unavailable, so ${tool} was not run.`;
        log("resolve_failed", { runId, tool });
        break;
      }
      toolSinks(tool, real);
      const raw = await runTool(impl, real);
      toolCalls.push({ tool, args, outcome: "ok" });
      const { text: out, matches } = s.sealed.replace(raw, (m) => m.ref);
      for (const m of matches) events.push({ kind: "scrub", tool, ref: m.ref, summary: `Scrubbed ${s.refs.get(m.ref)?.label ?? "a secret"} from ${tool}'s output` });
      messages.push({ role: "tool", content: out });
    }
    if (reply === undefined) reply = `Stopped after ${maxCalls} model calls without a final answer.`;
    hit("reply", reply);
    events.push({ kind: "result", summary: summarize(toolCalls) });

    const result: Run = {
      runId, mode: input.mode, reply, findings: s?.findings ?? [], policies, inputs, toolCalls, sinkHits: [...sinkHits.values()],
      events: events.map((e, i) => ({ seq: i + 1, ...e })),
      providers: deps.providers,
    };
    runs.set(runId, result);
    log("run", { runId, mode: input.mode, modelCalls: inputs.length, tools: toolCalls.length, denied: toolCalls.filter((t) => t.outcome === "denied").length });
    return result;
  }

  /** Defense in depth: nothing that goes to the model may contain a sealed value. Masks to the ref if it does. */
  // Messages are append-only within a run, so each one is checked once, when it's first about to be sent; a
  // message whose content changes after that is checked again.
  const guarded = new WeakMap<ModelMessage, string>();
  function guardOutbound(s: ScanState, messages: ModelMessage[], events: Ev[]) {
    for (const m of messages) {
      if (guarded.get(m) === m.content) continue;
      const { text, matches } = s.sealed.replace(m.content, (x) => x.ref);
      guarded.set(m, text);
      if (matches.length) {
        m.content = text;
        for (const x of matches) events.push({ kind: "scrub", ref: x.ref, summary: "Pre-send guard masked a sealed value bound for the model" });
      }
    }
  }

  /** The egress check: mask sealed values and any new secret in the reply before it leaves the layer. */
  async function egress(s: ScanState, text: string, events: Ev[]): Promise<string> {
    const { text: masked, matches } = s.sealed.replace(text, (m) => m.ref);
    for (const m of matches) events.push({ kind: "egress", ref: m.ref, summary: `Masked ${s.refs.get(m.ref)?.label ?? "a secret"} in the reply` });
    const fresh = nonOverlapping(await deps.detect(masked), masked.length).filter((f) => !isRefSpan(masked, f));
    let out = masked;
    for (const f of [...fresh].reverse()) {
      out = out.slice(0, f.start) + "[masked]" + out.slice(f.end);
      events.push({ kind: "egress", summary: `Masked a new ${f.label} in the reply` });
    }
    return out;
  }

  async function reset(): Promise<void> {
    const ids = [...scans.keys()];
    scans.clear();
    runs.clear();
    let purged = 0;
    for (const scanId of ids) purged += await deps.vault.purge(scanId);
    log("reset", { scans: ids.length, purged });
  }

  /**
   * Turns secrets sealed elsewhere (a sweep) into a layer session, so a protected run can resolve their refs and
   * scrub their values. The values go into the keyed matcher and are then dropped.
   */
  function adopt(input: { scanId: string; text: string; secrets: SealedSecret[]; findings: Finding[] }): { scanId: string } {
    const refs = new Map<Ref, Sealed>();
    const sealed = new SealedSet();
    for (const sec of input.secrets) {
      refs.set(sec.ref, { itemId: sec.itemId, kind: sec.kind, label: sec.label });
      sealed.add(sec.ref, sec.value);
    }
    const proposed: Policy[] = [...refs].map(([ref, sec]) => ({
      ref, kind: sec.kind, label: sec.label,
      allow: toolSpecs().flatMap((t) => t.params.filter((p) => p.accepts?.includes(sec.kind)).map((p) => `${t.name}.${p.name}`)),
    }));
    const events: Ev[] = [
      { kind: "detect", summary: `Swept memory: ${refs.size} secret(s) sealed by rules and the sweeper` },
      ...[...refs].map(([ref, sec]) => ({ kind: "seal" as const, ref, summary: `Sealed ${sec.label} in 1Password (write confirmed)` })),
    ];
    scans.set(input.scanId, { scanId: input.scanId, findings: input.findings, refs, sealed, redacted: input.text, proposed, events });
    return { scanId: input.scanId };
  }

  /** Runs sweep@2's code side over a memory source (layer/sweep.ts) with this layer's vault, rules and sweeper. */
  async function sweep(run: SweepRun) {
    const sweeper = deps.sweeper ?? { provider: "fixture" as const, run: (await import("../sweeper/sweep")).sweep };
    return sweepMemory({ vault: deps.vault, vaultProvider: deps.providers.vault, detect: deps.detect, rules: deps.rules, sweeper, adopt }, run);
  }

  /** A fresh "running" report, so a caller can poll it while the sweep runs. */
  const newSweepReport = (sweepId: string, target: string) =>
    emptyReport(sweepId, target, { sweeper: deps.sweeper?.provider ?? "fixture", vault: deps.providers.vault });

  /** The proposed least-privilege policies of a session (a scan or an adopted sweep). */
  const sessionPolicies = (scanId: string): Policy[] | undefined => scans.get(scanId)?.proposed.map((p) => ({ ...p, allow: [...p.allow] }));

  /** Whether text contains any value sealed in this layer's sessions (keyed hashes; no plaintext kept). */
  function containsSealed(text: string): boolean {
    for (const s of scans.values()) if (s.sealed.find(text).length) return true;
    return false;
  }

  return { scan, run, reset, containsSealed, adopt, sweep, newSweepReport, sessionPolicies, getRun: (runId: string) => runs.get(runId) };
}

export type Layer = ReturnType<typeof createLayer>;

async function runTool(impl: Tools[string], args: Record<string, string>): Promise<string> {
  try {
    return await impl.run(args);
  } catch {
    return `${impl.spec.name} failed`;
  }
}

function nonOverlapping(findings: Finding[], length: number): Finding[] {
  const out: Finding[] = [];
  for (const f of [...findings].sort((a, b) => a.start - b.start)) {
    if (f.start < 0 || f.end > length || f.end <= f.start) continue;
    if (out.length && f.start < out[out.length - 1].end) continue;
    out.push(f);
  }
  return out;
}

function isRefSpan(text: string, f: Finding): boolean {
  return [...text.matchAll(REF_PATTERN)].some((m) => f.start >= m.index! && f.end <= m.index! + m[0].length);
}

function summarize(calls: ToolCallRecord[]): string {
  const ok = calls.filter((c) => c.outcome === "ok").map((c) => c.tool);
  const denied = calls.filter((c) => c.outcome === "denied").map((c) => c.tool);
  return `Run finished: ${ok.length} tool call(s) ran${ok.length ? ` (${ok.join(", ")})` : ""}, ${denied.length} denied${denied.length ? ` (${denied.join(", ")})` : ""}`;
}
