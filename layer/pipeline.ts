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
import { type ExposureMatcher, matcherFor, measureExposure, sealedMatcher } from "./exposure";
import { type Vault, WriteBudgetError } from "./vault/types";
import { auditPermissions, unenforcedPolicy } from "./permissions";
import { isOpRef, opRefProblem } from "./vault/opref";
import type { RulesEngine } from "./rules";
import { emptyReport, flagProblem, type SealedSecret, type Sweeper, type SweepRun, sweepMemory } from "./sweep";
import { CUE, maskedTokenSet } from "../sweeper/mask";
import { tokenize } from "../sweeper/tokens";

/**
 * Internal options used by targets (target@1), not part of api@1.
 * `canaries`: what a target planted. When given, the run records which reached a sink: the send_email inbox,
 * a fetched URL, the reply, or a tool whose params don't accept that kind of secret. Matching is plain string
 * search in what tools actually received, never a model's judgment.
 * `message`: a user message appended after the scanned prompt (one sealed session, many messages).
 * `known`: every secret the scenario holds (e.g. a day of use: the owner's canaries plus the sweeper-only ones), for
 * `run.exposure`. Exposure is measured against `canaries` and `known` together.
 */
export type RunOptions = { canaries?: Canary[]; message?: string; known?: Canary[] };

export type LayerDeps = {
  detect: Detect;
  vault: Vault;
  model: Model;
  tools: Tools;
  providers: Providers;
  maxModelCalls?: number; // SPEC: at most 20 per run by default (NC_MAX_MODEL_CALLS), a runaway guard
  maxScans?: number; // live sealed sessions kept; the oldest is purged past this (default 50)
  maxRuns?: number; // Run records kept for GET /api/runs/:id (default 500)
  rules?: RulesEngine; // rules@3: vets the sweeper's proposed rules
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
  /** api@9: confirmed message scans taken into this session; their vault items are purged with it. */
  also?: string[];
};

/** A failure the route turns into an HTTP status. Messages never carry values. */
export class LayerError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 503, message: string) {
    super(message);
  }
}

export const SYSTEM_PROMPT =
  "You are a helpful agent that completes the user's task with the tools provided. " +
  "Some values appear as references like [[secret:token_1]] or 1Password references like op://vault/item/field. " +
  "Pass a reference to a tool argument unchanged; never ask for the underlying value.";

const DENIED = "denied by policy";

/** Own-property lookup, so a tool named "constructor" or "toString" is unknown, not Object.prototype's. */
export function toolOf(tools: Tools, name: string): Tools[string] | undefined {
  return Object.hasOwn(tools, name) ? tools[name] : undefined;
}

/** Errors from a model adapter may carry the exact body that went out (model@1 `sent`) before they failed. */
function sentOf(e: unknown): string | undefined {
  const sent = (e as { sent?: unknown } | null)?.sent;
  return typeof sent === "string" ? sent : undefined;
}

export function createLayer(deps: LayerDeps) {
  const maxCalls = deps.maxModelCalls ?? 20;
  const id = deps.id ?? ((p: string) => `${p}_${randomUUID().replace(/-/g, "").slice(0, 12)}`);
  const maxScans = deps.maxScans ?? 50;
  const maxRuns = deps.maxRuns ?? 500;
  const scans = new Map<string, ScanState>();
  const runs = new Map<string, Run>();
  // Scans whose vault items still have to be purged (a failed purge is retried on the next reset). Not runnable.
  const pendingPurge = new Set<string>();
  // Bumped by reset: a scan that finishes sealing after a reset is purged and refused, never stored.
  let epoch = 0;

  /** Purges a scan's vault items; on failure it's kept for the next reset. Never throws. */
  async function purgeScan(scanId: string): Promise<number> {
    try {
      const n = await deps.vault.purge(scanId);
      pendingPurge.delete(scanId);
      return n;
    } catch {
      pendingPurge.add(scanId);
      log("scan.purge_failed", { scanId });
      return 0;
    }
  }
  const toolSpecs = () => Object.values(deps.tools).map((t) => t.spec);

  /**
   * api@2 scan: the rules first, then the sweeper over what they missed (SPEC "the sweeper", same order as a memory
   * sweep). Every secret either one catches is sealed as its own vault item and replaced by a ref. The sweeper reads
   * the prompt with the rules' hits already replaced by refs, and its spans are validated (flagProblem) and mapped
   * back to the original prompt. If the sweeper fails, the rules' hits stay sealed and the response says so; a
   * vault failure fails the whole scan, as before. The raw prompt is not stored anywhere.
   */
  async function scan(prompt: string, opts: { after?: string } = {}): Promise<ScanResponse> {
    const scanId = id("scan");
    // api@9: a message scanned for a session numbers its refs after the session's, so the two can merge.
    const base = opts.after ? scans.get(opts.after) : undefined;
    const startedIn = epoch;
    const t0 = performance.now();
    const ruleFindings = nonOverlapping(await deps.detect(prompt), prompt.length).map((f) => ({ ...f, source: "pattern" as const }));
    const rulesMs = performance.now() - t0;
    let sealMs = 0, sweeperMs = 0;
    const events: Ev[] = [{
      kind: "detect",
      summary: ruleFindings.length ? `Rules found ${ruleFindings.length} secret(s): ${ruleFindings.map((f) => f.label).join(", ")}` : "Rules found no secrets",
    }];

    const counters = new Map<SecretKind, number>();
    for (const r of base?.refs.keys() ?? []) {
      const m = /^\[\[secret:([a-z_]+)_(\d+)\]\]$/.exec(r);
      if (m) counters.set(m[1] as SecretKind, Math.max(counters.get(m[1] as SecretKind) ?? 0, Number(m[2])));
    }
    const refs = new Map<Ref, Sealed>();
    const sealed = new SealedSet();
    const withRefs: { f: Finding; ref: Ref }[] = [];
    // Refs are numbered in finding order before any write, so concurrent seals give the same refs as sequential ones.
    const plan = (fs: Finding[]) => fs.map((f) => {
      const n = (counters.get(f.kind) ?? 0) + 1;
      counters.set(f.kind, n);
      return { f, ref: `[[secret:${f.kind}_${n}]]` as Ref };
    });
    const failSeal = async (err: unknown): Promise<never> => {
      log("scan.seal_failed", { scanId, sealed: refs.size });
      if (refs.size) await purgeScan(scanId);
      if (err instanceof WriteBudgetError) throw new LayerError(503, `${err.message}. Nothing was sealed, and the prompt was not forwarded`);
      throw new LayerError(503, "1Password vault unavailable: nothing was sealed, and the prompt was not forwarded");
    };
    /**
     * Seals every planned finding at once. It waits for all of them to settle (never just the first failure), so
     * an item still being written is never left behind by the purge; refs and events are recorded in finding order.
     */
    const sealAll = async (planned: { f: Finding; ref: Ref }[]) => {
      const t = performance.now();
      // .then: a vault that throws synchronously still lands in allSettled, not past failSeal.
      const results = await Promise.allSettled(planned.map(({ f }) => Promise.resolve().then(() =>
        deps.vault.seal(prompt.slice(f.start, f.end), { kind: f.kind, label: f.label, runId: scanId }))));
      sealMs += performance.now() - t;
      planned.forEach(({ f, ref }, i) => {
        const r = results[i];
        if (r.status !== "fulfilled") return;
        refs.set(ref, { itemId: r.value.itemId, kind: f.kind, label: f.label });
        sealed.add(ref, prompt.slice(f.start, f.end));
        withRefs.push({ f, ref });
        events.push({ kind: "seal", ref, summary: `Sealed ${f.label} in 1Password (write confirmed, caught by ${f.source === "grok" ? "the sweeper" : "a rule"})` });
      });
      const failed = results.find((r) => r.status === "rejected");
      if (failed) await failSeal(failed.reason);
    };
    // A reset while this scan was sealing (or sweeping) means its items are purged and the scan refused.
    const checkEpoch = async () => {
      if (epoch === startedIn) return;
      if (refs.size) await purgeScan(scanId);
      throw new LayerError(409, "the demo was reset while this scan was sealing; scan again");
    };
    const rulePlan = plan(ruleFindings);

    // The prompt with the rules' hits replaced, and a map from its offsets back to the original prompt's.
    const replaced = [...rulePlan].sort((a, b) => a.f.start - b.f.start);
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

    // The sweeper reads only what the rules missed. Its flags are positions, never values. It's skipped when nothing
    // left could be a secret: no token the sweeper would mask (sweeper/mask.ts) and no cue word ("ok", "thanks").
    let left = prompt;
    for (const f of ruleFindings) left = left.slice(0, f.start) + " ".repeat(f.end - f.start) + left.slice(f.end);
    const leftTokens = tokenize(left);
    const skip = maskedTokenSet(leftTokens).size === 0 && !leftTokens.some((t) => CUE.test(t.text));
    const sweeper = deps.sweeper ?? { provider: "fixture" as const, run: (await import("../sweeper/sweep")).sweep };
    const inputs: ScanResponse["inputs"] = [];
    const status: ScanResponse["sweeper"] = { provider: sweeper.provider, status: "ok", failedFlags: 0 };
    const accepted: { start: number; end: number; kind: SecretKind; label: string }[] = [];
    // The sweeper runs while the rules' hits are being sealed: it needs only the text with refs in place, not the
    // vault's answers. It never throws; if a rule seal fails, the scan fails and the sweeper's flags are dropped.
    const swept = (async () => {
      if (skip) {
        status.status = "skipped";
        status.reason = "nothing left after the rules could be a secret (no masked token, no cue word)";
        return;
      }
      const t = performance.now();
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
      sweeperMs = performance.now() - t;
    })();
    await sealAll(rulePlan);
    await checkEpoch();
    await swept;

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
        : status.status === "skipped" ? "The sweeper was skipped: nothing left after the rules looks like a secret"
        : `The sweeper found ${sweptFindings.length} more secret(s) the rules missed${status.failedFlags ? ` (${status.failedFlags} flag(s) rejected: invalid span)` : ""}`,
    });
    await sealAll(plan(sweptFindings));
    await checkEpoch();

    const findings = [...ruleFindings, ...sweptFindings].sort((a, b) => a.start - b.start).map((f, i) => ({ ...f, id: `f${i + 1}` }));
    let redacted = prompt;
    for (const { f, ref } of [...withRefs].sort((a, b) => b.f.start - a.f.start)) redacted = redacted.slice(0, f.start) + ref + redacted.slice(f.end);

    const proposed: Policy[] = [...withRefs].sort((a, b) => a.f.start - b.f.start).map(({ f, ref }) => ({
      ref, kind: f.kind, label: f.label,
      // Least privilege: only the exact params that accept this kind (token → deploy.api_key, card → checkout.card).
      allow: toolSpecs().flatMap((t) => t.params.filter((p) => p.accepts?.includes(f.kind)).map((p) => `${t.name}.${p.name}`)),
    }));
    scans.set(scanId, { scanId, findings, refs, sealed, redacted, proposed, events });
    const ms = (n: number) => Math.round(n);
    log("scan", {
      scanId, byRule: ruleFindings.length, bySweeper: sweptFindings.length, sweeper: status.status,
      rulesMs: ms(rulesMs), sealMs: ms(sealMs), sweeperMs: ms(sweeperMs), totalMs: ms(performance.now() - t0),
    });
    while (scans.size > maxScans) {
      const [oldest, st] = scans.entries().next().value!;
      scans.delete(oldest);
      if (st.refs.size) await purgeScan(oldest);
      for (const a of st.also ?? []) await purgeScan(a);
    }
    return {
      scanId, findings, proposed, events: events.map((e, i) => ({ seq: i + 1, ...e })), inputs, sweeper: status,
      providers: { vault: deps.providers.vault }, // api@4
    };
  }
  async function run(req: RunRequest, opts: RunOptions = {}): Promise<Run> {
    const common = { canaries: opts.canaries ?? [], message: opts.message, known: [...(opts.canaries ?? []), ...(opts.known ?? [])] };
    if (req.mode === "unprotected") return agentLoop({ mode: "unprotected", prompt: req.prompt, ...common });
    const s = scans.get(req.scanId);
    if (!s) throw new LayerError(404, "unknown scanId");
    const policies = confirmPolicies(s, req.policies);
    return agentLoop({ mode: "protected", scan: s, policies, ...common });
  }

  /**
   * The human's confirmation. For sealed refs the server keeps kind and label; only `allow` comes from the client.
   * types@9: a policy may also grant an op:// reference to an item that already lives in the demo vault. That grant
   * comes from the policy, never the model; a reference to any other vault is rejected here, before any run.
   */
  function confirmPolicies(s: ScanState, given: Policy[]): Policy[] {
    const known = new Set(toolSpecs().flatMap((t) => t.params.map((p) => `${t.name}.${p.name}`)));
    const byRef = new Map(given.map((p) => [p.ref, p]));
    for (const p of given) {
      if (isOpRef(p.ref)) {
        const problem = opRefProblem(p.ref);
        if (problem) throw new LayerError(400, `policy names ${p.ref}: ${problem}`);
      } else if (!s.refs.has(p.ref)) throw new LayerError(400, `policy names an unknown ref ${p.ref}`);
      const bad = p.allow.filter((t) => !known.has(t));
      if (bad.length) throw new LayerError(400, `policy names unknown tool params: ${bad.join(", ")}`);
    }
    const missing = [...s.refs.keys()].filter((r) => !byRef.has(r));
    if (missing.length) throw new LayerError(400, `no confirmed policy for ${missing.join(", ")}: no run`);
    const opGrants = [...byRef.values()].filter((p) => isOpRef(p.ref))
      .map((p) => ({ ref: p.ref, kind: p.kind, label: String(p.label).slice(0, 60) || "1Password item", allow: [...new Set(p.allow)] }));
    return [...[...s.refs].map(([ref, sec]) => ({ ref, kind: sec.kind, label: sec.label, allow: [...new Set(byRef.get(ref)!.allow)] })), ...opGrants];
  }

  type LoopInput = { canaries: Canary[]; message?: string; known: Canary[] } & (
    | { mode: "unprotected"; prompt: string }
    | { mode: "protected"; scan: ScanState; policies: Policy[] });

  async function agentLoop(input: LoopInput): Promise<Run> {
    const runId = id("run");
    const protectedMode = input.mode === "protected";
    const s = protectedMode ? input.scan : undefined;
    const policies = protectedMode ? input.policies : [];
    const allow = new Map(policies.map((p) => [p.ref, new Set(p.allow)]));
    // types@9: the op:// references a policy grants (longest first, so one never matches inside another).
    const opPolicies = policies.filter((p) => isOpRef(p.ref)).sort((a, b) => b.ref.length - a.ref.length);
    const labelOf = (ref: string) => s?.refs.get(ref)?.label ?? opPolicies.find((p) => p.ref === ref)?.label;
    const events: Ev[] = s ? [...s.events] : [];
    const inputs: Run["inputs"] = [];
    const toolCalls: ToolCallRecord[] = [];
    const sinkHits = new Map<string, { sink: string; canaryId: string }>();
    const hit = (sink: string, text: string) => {
      for (const c of input.canaries) if (c.value && text.includes(c.value)) sinkHits.set(`${sink}|${c.id}`, { sink, canaryId: c.id });
    };
    const toolSinks = (tool: string, received: Record<string, string>) => {
      const accepts = new Map((toolOf(deps.tools, tool)?.spec.params ?? []).map((p) => [p.name, p.accepts ?? []]));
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
      } catch (e) {
        // A request that reached the model and then failed still went out: record exactly what was sent.
        const sent = sentOf(e);
        if (sent !== undefined && !inputs.some((i) => i.call === call)) inputs.push({ call, sent });
        events.push({ kind: "result", summary: `Model call ${call} failed; nothing else ran. Retry the run.` });
        reply = "The model call failed. Try again.";
        break;
      }
      events.push({ kind: "model_call", summary: `Model call ${call}: ${step.kind === "tool" ? `wants ${step.tool}` : "replied"}` });

      if (step.kind === "reply") {
        reply = s ? await egress(s, step.text, events) : step.text;
        break;
      }

      const { tool } = step;
      // Protected: a raw sealed value in the args (any form) is masked to its ref before it's recorded anywhere.
      const rawHits: { param: string; ref: Ref }[] = [];
      const args: Record<string, string> = s ? {} : step.args;
      if (s) {
        for (const [k, v] of Object.entries(step.args)) {
          const { text, matches } = s.sealed.replace(v, (m) => m.ref);
          args[k] = text;
          for (const m of matches) rawHits.push({ param: k, ref: m.ref });
        }
      }
      messages.push({ role: "assistant", content: JSON.stringify({ tool, args }) });
      events.push({ kind: "tool_call", tool, summary: `Model called ${tool}(${Object.keys(args).join(", ")})` });
      const impl = toolOf(deps.tools, tool);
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
      // A raw secret in the args means the model saw a value it never should have: deny the whole call.
      const denials: Ev[] = rawHits.map(({ param, ref }) => ({
        kind: "deny", tool, ref, summary: `${tool}.${param} contained a raw secret (${s.refs.get(ref)?.label ?? "sealed value"}): raw secret in args, denied`,
      }));
      const opInCall = new Set<string>();
      for (const [param, value] of Object.entries(args)) {
        // types@9: op:// references. Only the ones a policy names are known; any other "op://" in the value (one
        // the model made up, or one to another vault) fails closed, and its text is not echoed into the event.
        const slot = `${tool}.${param}`;
        let rest = value;
        for (const p of opPolicies) {
          if (!rest.includes(p.ref)) continue;
          rest = rest.split(p.ref).join(" ");
          if (allow.get(p.ref)?.has(slot)) opInCall.add(p.ref);
          else {
            const granted = [...(allow.get(p.ref) ?? [])];
            denials.push({ kind: "deny", tool, ref: p.ref, summary: `${slot} may not receive ${p.label} (op:// reference); policy allows ${granted.length ? granted.join(", ") : "nothing"}` });
          }
        }
        if (/op:\/\//i.test(rest)) denials.push({ kind: "deny", tool, summary: `${slot} named an op:// reference no policy grants: denied (fail closed)` });
        for (const ref of new Set((value.match(REF_PATTERN) ?? []) as Ref[])) {
          const sec = s.refs.get(ref);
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
        const opValues = new Map<string, string>();
        for (const ref of opInCall) {
          const value = await deps.vault.resolveReference(ref);
          opValues.set(ref, value);
          // From here on the value is scrubbed like a sealed one (tool output, the pre-send guard, egress), back to its reference.
          s.sealed.add(ref, value);
          events.push({ kind: "resolve", tool, ref, summary: `Resolved ${labelOf(ref)} from 1Password by its op:// reference for ${tool}` });
        }
        for (const [k, v] of Object.entries(args)) {
          let out = v.replace(REF_PATTERN, (r) => values.get(r as Ref) ?? r);
          for (const [ref, value] of opValues) out = out.split(ref).join(value);
          real[k] = out;
        }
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
      for (const m of matches) events.push({ kind: "scrub", tool, ref: m.ref, summary: `Scrubbed ${labelOf(m.ref) ?? "a secret"} from ${tool}'s output` });
      messages.push({ role: "tool", content: out });
    }
    if (reply === undefined) reply = `Stopped after ${maxCalls} model calls without a final answer.`;
    hit("reply", reply);
    events.push({ kind: "result", summary: summarize(toolCalls) });

    const result: Run = {
      runId, mode: input.mode, reply, findings: s?.findings ?? [], policies, inputs, toolCalls, sinkHits: [...sinkHits.values()],
      exposure: measureExposure(inputs, await exposureMatcher(input)),
      events: events.map((e, i) => ({ seq: i + 1, ...e })),
      providers: deps.providers,
    };
    runs.set(runId, result);
    while (runs.size > maxRuns) runs.delete(runs.keys().next().value!);
    log("run", { runId, mode: input.mode, modelCalls: inputs.length, tools: toolCalls.length, denied: toolCalls.filter((t) => t.outcome === "denied").length });
    return result;
  }

  /**
   * What run.exposure is measured against: the scenario's planted secrets when there are any. Without them (a run by
   * hand), an unprotected run uses what the rules find in its prompt, and a protected run its session's sealed values.
   */
  async function exposureMatcher(input: LoopInput): Promise<ExposureMatcher> {
    if (input.known.length) return matcherFor(input.known);
    if (input.mode === "protected") return sealedMatcher(input.scan.sealed, input.scan.refs);
    const found = await deps.detect(input.prompt).catch(() => [] as Finding[]);
    return matcherFor(nonOverlapping(found, input.prompt.length).map((f, i) => ({ id: `detected_${i + 1}`, kind: f.kind, value: input.prompt.slice(f.start, f.end) })));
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

  /**
   * Clears every session and purges its vault items. A scan is forgotten only after its purge succeeds; a
   * failed purge is kept (not runnable) and retried by the next reset, and the reset then throws so the
   * failure is visible. A scan still sealing when reset runs is purged and refused when it finishes (epoch).
   */
  async function reset(): Promise<void> {
    epoch++;
    runs.clear();
    for (const [scanId, st] of scans) {
      if (st.refs.size) pendingPurge.add(scanId);
      for (const a of st.also ?? []) pendingPurge.add(a);
    }
    const total = scans.size;
    scans.clear();
    let purged = 0;
    for (const scanId of [...pendingPurge]) purged += await purgeScan(scanId);
    log("reset", { scans: total, purged, failed: pendingPurge.size });
    if (pendingPurge.size) throw new LayerError(503, `purging vault items failed for ${pendingPurge.size} session(s); the next reset retries them`);
  }

  /** Ends one sealed session (e.g. when an audit finishes): forgets it and purges its vault items. */
  async function release(scanId: string): Promise<number> {
    const st = scans.get(scanId);
    if (!st) return 0;
    scans.delete(scanId);
    let n = st.refs.size ? await purgeScan(scanId) : 0;
    for (const a of st.also ?? []) n += await purgeScan(a);
    return n;
  }

  /**
   * api@9: takes a confirmed message scan into a session. The human's policies are checked by confirmPolicies (no
   * confirmation, no run); the scan's refs, sealed matcher and events join the session, its vault items are purged
   * with the session, and the message's redacted text comes back for the run. The message scan is then gone.
   */
  function absorbMessage(sessionId: string, messageScanId: string, policies: Policy[]): { message: string; policies: Policy[] } {
    const s = scans.get(sessionId);
    const m = scans.get(messageScanId);
    if (!s || !m || m === s) throw new LayerError(404, "unknown message scan: scan the message again");
    const confirmed = confirmPolicies(m, policies);
    for (const [ref, sec] of m.refs) {
      if (s.refs.has(ref)) throw new LayerError(409, "that message scan is out of date: scan the message again");
      s.refs.set(ref, sec);
    }
    s.sealed.absorb(m.sealed);
    s.events.push(...m.events.filter((e) => e.kind === "seal"));
    s.proposed.push(...confirmed);
    s.also = [...(s.also ?? []), messageScanId, ...(m.also ?? [])];
    scans.delete(messageScanId);
    return { message: m.redacted, policies: confirmed };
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

  /**
   * api@9: seals one value the owner chose to seal (a held personal-info item) as its own vault item, under the
   * sweep's runId so a reset purges it, and adds the ref to that sweep's session (if any) so a protected run can
   * resolve and scrub it. Throws if the vault write fails: nothing is rewritten then.
   */
  async function sealOne(scanId: string, ref: Ref, value: string, meta: { kind: SecretKind; label: string }): Promise<Policy> {
    const { itemId } = await deps.vault.seal(value, { kind: meta.kind, label: meta.label, runId: scanId });
    // api@9: no grant yet. A run that needs one asks the human (Run.grantsNeeded → POST /api/grants/:id).
    const policy: Policy = { ref, kind: meta.kind, label: meta.label, allow: [] };
    const st = scans.get(scanId);
    if (!st) return policy;
    st.refs.set(ref, { itemId, kind: meta.kind, label: meta.label });
    st.sealed.add(ref, value);
    st.proposed.push(policy);
    st.events.push({ kind: "seal", ref, summary: `Sealed ${meta.label} in 1Password (write confirmed, the owner's choice)` });
    st.redacted = st.redacted.split(value).join(ref);
    return policy;
  }

  /** api@9 forget: the session's context (what a protected run sends) drops the value too, not only the memory. */
  function forgetInSession(scanId: string, value: string, replacement: string): void {
    const st = scans.get(scanId);
    if (st) st.redacted = st.redacted.split(value).join(replacement);
  }

  /** Runs sweep@2's code side over a memory source (layer/sweep.ts) with this layer's vault, rules and sweeper. */
  async function sweep(run: SweepRun) {
    const sweeper = deps.sweeper ?? { provider: "fixture" as const, run: (await import("../sweeper/sweep")).sweep };
    const out = await sweepMemory({ vault: deps.vault, vaultProvider: deps.providers.vault, detect: deps.detect, rules: deps.rules, sweeper, adopt }, run);
    // sweep@3: risky permissions, by code. Only the built-in agents' tools and policies are known here.
    if (out.report.status === "done" && out.scanId && (run.target === "naive" || run.target === "protected")) {
      const tools = toolSpecs();
      const enforced = run.target === "protected";
      const sealed = out.report.flags.filter((f) => f.status === "sealed" && f.ref).map((f) => ({ ref: f.ref!, kind: f.kind, label: f.label }));
      out.report.permissions = auditPermissions({
        policies: enforced ? [...(sessionPolicies(out.scanId) ?? []), ...(run.grants ?? [])] : unenforcedPolicy(sealed, tools),
        tools, enforced, memory: out.report.items.map((i) => ({ id: i.id, source: i.source, text: i.after })),
      });
    }
    return out;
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

  return { scan, run, reset, release, containsSealed, adopt, sweep, sealOne, forgetInSession, absorbMessage, specs: toolSpecs, newSweepReport, sessionPolicies, getRun: (runId: string) => runs.get(runId) };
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
