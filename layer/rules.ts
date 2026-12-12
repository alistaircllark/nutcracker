// rules@3: the layer's deterministic rules engine. Built-in rules (key prefixes, Luhn cards, "password is …") are
// approved from the start; the sweeper (or a human) proposes new ones; code vets each proposal and only approved
// rules ever run. This is the one implementation of the vetting: evals/coverage.ts calls checkProposal from here.
// With `store` set (rules@3), the learned rules live in one JSON file shared by every process (layer/rules-store.ts):
// they survive restarts, reset() clears them everywhere, and each row is re-checked on load.
//
// A proposal is rejected automatically unless (SPEC.md "Teach the layer"):
//   1. it matches its own example, with the secret in its first capture group;
//   2. it matches a freshly generated value of the same shape at the same place (it generalizes, not memorizes);
//   3. it matches nothing in evals/clean/dev.json (evals/clean/test.json is held out, never read here);
//   4. neither its pattern nor its example contains a sealed or flagged value (a rule must never carry a secret).
// And, because a model-written regex runs on our server: it's at most 200 chars, compiles, has no backreferences or
// nested quantifiers, doesn't match the empty string, and stays under 50ms per adversarial input (timed in a worker
// thread that's killed if it hangs).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { type Finding, Rule, type SecretKind } from "shared/schema";
import { z } from "zod";
import { BUILTIN_RULES, type BuiltinRule, compile, type CompiledRule, matchRules, safeCompile } from "./patterns";
import { createFileStore, type StoreData } from "./rules-store";

export const MAX_PATTERN = 200;
const PER_INPUT_MS = 50;

export type Verdict = { ok: true } | { ok: false; reason: string; stage: "safety" | "example" | "fresh" | "clean" | "secret" };

/** The fresh value for check 2: every letter and digit moved to the next one (9→0, z→a), punctuation kept. */
export function freshLike(value: string): string {
  return value.replace(/[a-zA-Z0-9]/g, (c) =>
    c === "9" ? "0" : c === "z" ? "a" : c === "Z" ? "A" : String.fromCharCode(c.charCodeAt(0) + 1));
}

/** Static safety checks on a model-written pattern. Conservative: a rejected safe pattern costs a rule, an accepted
 *  unsafe one could hang the server. */
export function unsafePattern(pattern: string): string | null {
  if (!pattern) return "empty pattern";
  if (pattern.length > MAX_PATTERN) return `longer than ${MAX_PATTERN} characters`;
  // Checked before compiling: Node 22 can't compile (?i:...) and V8's support in Node 23/24 misses some cases.
  if (inlineModifier(pattern)) return "uses an inline modifier group like (?i:...), which Node 22 can't compile; spell the cases out ([Pp]assword)";
  let re: RegExp;
  try {
    re = new RegExp(pattern, "d");
  } catch {
    return "does not compile";
  }
  if (/\\[1-9]|\\k</.test(pattern)) return "uses a backreference";
  if (nestedQuantifier(pattern)) return "has a nested quantifier (catastrophic backtracking)";
  if (re.test("")) return "matches the empty string";
  return null;
}

/** True when the pattern has an inline modifier group, (?i:...), (?-i:...), (?ms-i:...), outside a character class.
 *  After "(?" every other group form is ":", "=", "!" or "<", so a letter or "-" there is a modifier. */
export function inlineModifier(p: string): boolean {
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "\\") { i++; continue; }
    if (c === "[") {
      for (i++; i < p.length && p[i] !== "]"; i++) if (p[i] === "\\") i++;
      continue;
    }
    if (c === "(" && p[i + 1] === "?" && /[A-Za-z-]/.test(p[i + 2] ?? "")) return true;
  }
  return false;
}

/** True when a quantified group contains a quantifier or an alternation: (a+)+, (\w*)*, (a|aa)+, (x{2,})+. */
function nestedQuantifier(p: string): boolean {
  const stack: { risky: boolean }[] = [];
  let lastClosedRisky = false;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "\\") { i++; lastClosedRisky = false; continue; }
    if (c === "[") {
      for (i++; i < p.length && p[i] !== "]"; i++) if (p[i] === "\\") i++;
      lastClosedRisky = false;
      continue;
    }
    if (c === "(") { stack.push({ risky: false }); lastClosedRisky = false; continue; }
    if (c === ")") {
      const g = stack.pop();
      lastClosedRisky = !!g?.risky;
      if (g?.risky && stack.length) stack[stack.length - 1].risky = true;
      continue;
    }
    const quant = c === "+" || c === "*" || (c === "{" && /^\{\d*,?\d*\}/.test(p.slice(i)));
    if (quant) {
      if (lastClosedRisky) return true;
      if (stack.length) stack[stack.length - 1].risky = true;
    } else if (c === "|" && stack.length) stack[stack.length - 1].risky = true;
    lastClosedRisky = false;
  }
  return false;
}

/** Checks 1–4 (synchronous, after the static safety check). `containsSecret` answers whether a string contains
 *  any sealed or flagged value; the server answers it with keyed hashes, so it needs no plaintext. */
export function checkProposal(
  p: { pattern: string; example: string },
  ctx: { clean: readonly string[]; containsSecret?: (s: string) => boolean },
): Verdict {
  const unsafe = unsafePattern(p.pattern);
  if (unsafe) return { ok: false, stage: "safety", reason: unsafe };
  if (ctx.containsSecret && (ctx.containsSecret(p.pattern) || ctx.containsSecret(p.example))) {
    return { ok: false, stage: "secret", reason: "the pattern or example contains a sealed or flagged value" };
  }
  const re = new RegExp(p.pattern, "d");
  const m = re.exec(p.example);
  if (!m?.[1] || !m.indices?.[1]) return { ok: false, stage: "example", reason: "does not match its example with the secret in capture group 1" };
  if (!ctx.clean.length) return { ok: false, stage: "clean", reason: "the clean sample set is unavailable (fail closed)" };
  if (ctx.clean.some((t) => re.test(t))) return { ok: false, stage: "clean", reason: "matches a clean sample in evals/clean/dev.json" };
  const [start, end] = m.indices[1];
  const fresh = freshLike(m[1]);
  const next = re.exec(p.example.slice(0, start) + fresh + p.example.slice(end));
  if (fresh === m[1] || next?.indices?.[1]?.[0] !== start || next[1] !== fresh) {
    return { ok: false, stage: "fresh", reason: "misses a freshly generated value of the same shape (it memorized, didn't generalize)" };
  }
  return { ok: true };
}

const ADVERSARIAL = ["a", "A", "0", " ", "-", "_", ".", "\"", "=", ":", "/", "a1", "a ", "\t"]
  .flatMap((c) => [c.repeat(4000), c.repeat(4000) + "\u0000!"]);

const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const re = new RegExp(workerData.pattern, "g");
let worst = 0;
for (const s of workerData.inputs) {
  const t = performance.now();
  for (const _ of s.matchAll(re)) {}
  worst = Math.max(worst, performance.now() - t);
}
parentPort.postMessage(worst);`;

/** Times a pattern against adversarial inputs in a worker thread; a pattern that hangs is killed, not waited on. */
export function timePattern(pattern: string, budgetMs = PER_INPUT_MS): Promise<string | null> {
  return new Promise((resolve) => {
    const w = new Worker(WORKER, { eval: true, workerData: { pattern, inputs: ADVERSARIAL } });
    const kill = setTimeout(() => { void w.terminate(); resolve("too slow on adversarial input (killed)"); }, budgetMs * ADVERSARIAL.length + 1000);
    w.once("message", (worst: number) => {
      clearTimeout(kill);
      void w.terminate();
      resolve(worst > budgetMs ? `too slow on adversarial input (${Math.round(worst)}ms)` : null);
    });
    w.once("error", () => { clearTimeout(kill); resolve("failed in the timing check"); });
  });
}

export function loadCleanDev(path = join(import.meta.dirname, "../evals/clean/dev.json")): string[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(raw) ? raw.map((x) => (typeof x === "string" ? x : String((x as { text?: unknown })?.text ?? ""))).filter(Boolean) : [];
  } catch {
    return []; // checkProposal then rejects every proposal: fail closed
  }
}

type Entry = { rule: Rule; compiled?: CompiledRule; reason?: string };

export class RuleError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
  }
}

export const WITHHELD = "[withheld]";

/** The example kept for an accepted rule: only the matched text, with the secret (capture group 1) replaced by its
 *  shape (a-z → x, A-Z → X, 0-9 → 0, the rest kept). Vetting already rejects an example holding a sealed or flagged
 *  value, but a model could still copy a value nobody flagged, so no example is kept as written. If the shape no
 *  longer matches with the secret at the same place, the example is withheld. */
export function maskExample(pattern: string, example: string): string {
  try {
    const re = new RegExp(pattern, "d");
    const m = re.exec(example);
    if (!m?.[1] || !m.indices?.[1]) return WITHHELD;
    const [s, e] = m.indices[1];
    const shape = m[1].replace(/[a-z]/g, "x").replace(/[A-Z]/g, "X").replace(/[0-9]/g, "0");
    const out = m[0].slice(0, s - m.index) + shape + m[0].slice(e - m.index);
    const again = re.exec(out);
    return again?.[1] === shape && again.indices?.[1]?.[0] === s - m.index ? out : WITHHELD;
  } catch {
    return WITHHELD;
  }
}

/** A learned rule as stored in the rules file: no builtins, no values (see maskExample and propose). */
const StoredRule = Rule.extend({
  id: z.string().regex(/^rule_\d+$/),
  proposedBy: z.enum(["sweeper", "human"]),
  pattern: z.string().max(MAX_PATTERN + 50),
  example: z.string().max(1_000),
  reason: z.string().max(500).optional(),
  learnedFrom: z.object({
    sweepId: z.string().max(100).optional(), scanId: z.string().max(100).optional(),
    at: z.string().max(40), source: z.enum(["sweeper", "human"]),
  }).optional(),
});
type StoredRule = z.infer<typeof StoredRule>;

const compileLearned = (r: Rule) => compile({ kind: r.kind, label: `Learned rule ${r.id}`, pattern: r.pattern, confidence: 0.85 });

/** A row from the file becomes an entry only after it parses and its pattern passes the static safety checks again:
 *  the file is outside the vetting path. A row that fails stays listed as rejected, with the reason, and never runs. */
function fromStored(row: unknown): Entry | undefined {
  const p = StoredRule.safeParse(row);
  if (!p.success) return undefined;
  const { reason, ...rule } = p.data;
  if (rule.status === "rejected") return { rule, reason };
  const unsafe = unsafePattern(rule.pattern);
  if (unsafe) return { rule: { ...rule, status: "rejected" }, reason: `not used: the stored pattern ${unsafe} (checked on load)` };
  try {
    return { rule, compiled: compileLearned(rule), reason };
  } catch {
    return { rule: { ...rule, status: "rejected" }, reason: "not used: the stored pattern does not compile (checked on load)" };
  }
}

const toStored = (e: Entry): StoredRule => ({ ...e.rule, proposedBy: e.rule.proposedBy as StoredRule["proposedBy"], ...(e.reason ? { reason: e.reason } : {}) });

export type RulesEngine = ReturnType<typeof createRules>;
type Decider = NonNullable<Rule["decidedBy"]>;
/** api@7: the 409 message for approve/reject on a built-in rule (HTTP and MCP). */
export const BUILTIN_LOCKED = "built-in rules can't be approved or rejected";

export function createRules(opts: {
  clean?: string[];
  containsSecret?: (s: string) => boolean;
  builtins?: BuiltinRule[];
  timing?: boolean; // the worker timing check; on by default
  /** rules@3: a JSON file that holds the learned rules, shared by every process that names it. Off when unset. */
  store?: string;
} = {}) {
  const clean = opts.clean ?? loadCleanDev();
  let secretCheck = opts.containsSecret;
  const entries = new Map<string, Entry>();
  let n = 0;
  for (const b of opts.builtins ?? BUILTIN_RULES) {
    entries.set(b.id, {
      rule: { id: b.id, kind: b.kind, pattern: b.pattern, example: b.example, status: "approved", proposedBy: "builtin" },
      compiled: safeCompile(b),
    });
  }
  const isBuiltin = (id: string) => entries.get(id)?.rule.proposedBy === "builtin";
  const file = opts.store ? createFileStore(opts.store) : undefined;
  let seen: string | undefined;
  // Store mode: hits counted here but not yet in the file. They're flushed with the next write (propose, approve,
  // reject) or by one timer a second after the first unflushed hit, never a write per detect call. Best effort: a
  // process that dies before the flush loses its last second of counts.
  const pendingHits = new Map<string, number>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const HIT_FLUSH_MS = 1_000;

  /** Adds this process's unflushed hits to the file's rows. Called inside file.mutate, under the lock. */
  function applyHits(d: StoreData) {
    for (const row of d.rules) {
      if (!row || typeof row !== "object") continue;
      const r = row as { id?: unknown; hits?: unknown };
      const add = typeof r.id === "string" ? pendingHits.get(r.id) : undefined;
      if (add) r.hits = (Number.isInteger(r.hits) && (r.hits as number) >= 0 ? (r.hits as number) : 0) + add;
    }
    pendingHits.clear();
  }

  function flushHits() {
    flushTimer = undefined;
    if (!file || !pendingHits.size) return;
    try {
      file.mutate(applyHits);
      sync();
    } catch { /* locked or unwritable: the counts stay pending for the next write */ }
  }

  /** Store mode: reload the learned rules when the file changed (one stat per call). */
  function sync() {
    if (!file) return;
    const s = file.stamp();
    if (s === seen) return;
    const rows = file.read().rules;
    seen = s;
    for (const [id, e] of entries) if (e.rule.proposedBy !== "builtin") entries.delete(id);
    for (const row of rows) {
      const e = fromStored(row);
      if (e && !entries.has(e.rule.id)) entries.set(e.rule.id, e);
    }
  }

  /** The public view: a rejected rule carries its reason; a learned rule's hits include this process's unflushed ones. */
  const view = (e: Entry): Rule => ({
    ...e.rule,
    ...(e.rule.proposedBy !== "builtin" ? { hits: (e.rule.hits ?? 0) + (pendingHits.get(e.rule.id) ?? 0) } : {}),
    ...(e.rule.status === "rejected" && e.reason ? { reason: e.reason } : {}),
  });

  /** Only approved rules run. Each finding an approved learned rule produced counts as a hit for it. */
  function detect(text: string): Finding[] {
    sync();
    const approved = [...entries.values()].filter((e) => e.rule.status === "approved" && e.compiled);
    const findings = matchRules(text, approved.map((e) => e.compiled!));
    const learned = new Map(approved.filter((e) => e.rule.proposedBy !== "builtin").map((e) => [e.compiled!.label, e]));
    for (const f of findings) {
      const e = learned.get(f.label);
      if (!e) continue;
      if (file) {
        pendingHits.set(e.rule.id, (pendingHits.get(e.rule.id) ?? 0) + 1);
        flushTimer ??= setTimeout(flushHits, HIT_FLUSH_MS).unref();
      } else e.rule.hits = (e.rule.hits ?? 0) + 1;
    }
    return findings;
  }

  /** Vets a proposal and records it as proposed (passed every check, awaiting a human) or rejected. */
  async function propose(
    p: { kind: SecretKind; pattern: string; example: string },
    by: "sweeper" | "human",
    ctx: { flagged?: string[]; sweepId?: string; scanId?: string } = {},
  ): Promise<{ rule: Rule; reason?: string }> {
    const flagged = (ctx.flagged ?? []).filter((v) => v.length >= 4);
    const containsSecret = (s: string) => flagged.some((v) => s.includes(v)) || !!secretCheck?.(s);
    let reason: string | undefined;
    const unsafe = unsafePattern(p.pattern);
    if (unsafe) reason = unsafe;
    else if (opts.timing !== false) reason = (await timePattern(p.pattern)) ?? undefined;
    if (!reason) {
      const v = checkProposal(p, { clean, containsSecret });
      if (!v.ok) reason = v.reason;
    }
    // No value is kept: a rejected proposal's pattern and example may carry one (that is often why it was
    // rejected), so both are withheld; an accepted one keeps its pattern and only the shape of its example.
    const learnedFrom: NonNullable<Rule["learnedFrom"]> = {
      ...(ctx.sweepId ? { sweepId: ctx.sweepId } : {}), ...(ctx.scanId ? { scanId: ctx.scanId } : {}),
      at: new Date().toISOString(), source: by,
    };
    const fields = reason
      ? { kind: p.kind, pattern: WITHHELD, example: WITHHELD, status: "rejected" as const, proposedBy: by, learnedFrom, hits: 0 }
      : { kind: p.kind, pattern: p.pattern, example: maskExample(p.pattern, p.example), status: "proposed" as const, proposedBy: by, learnedFrom, hits: 0 };
    const make = (id: string): Entry => {
      const rule: Rule = { id, ...fields };
      // A rejected rule never compiles into the layer; a proposed one compiles but doesn't run until approved.
      return { rule, reason, compiled: reason ? undefined : compileLearned(rule) };
    };
    let entry: Entry;
    if (file) {
      // Ids come from the file's counter under the lock, so two processes never hand out the same one.
      entry = file.mutate((d) => {
        const max = Math.max(0, ...d.rules.map((r) => Number(/^rule_(\d+)$/.exec(String((r as { id?: unknown })?.id))?.[1] ?? 0)));
        const id = `rule_${Math.max(d.nextId, max + 1)}`;
        d.nextId = Math.max(d.nextId, max + 1) + 1;
        const e = make(id);
        d.rules.push(toStored(e));
        applyHits(d);
        return e;
      });
      sync();
    } else {
      entry = make(`rule_${++n}`);
      entries.set(entry.rule.id, entry);
    }
    return { rule: view(entry), reason };
  }

  function apply(e: Entry, action: "approve" | "reject", by: Decider) {
    if (action === "approve") {
      if (e.rule.status === "rejected") throw new RuleError(409, `rule was rejected automatically: ${e.reason ?? "a human rejected it"}`);
      e.rule.status = "approved";
    } else {
      e.rule.status = "rejected";
      e.reason ??= "rejected by a human";
    }
    e.rule.decidedBy = by; // types@10
  }

  function setStatus(id: string, action: "approve" | "reject", by: Decider = "web"): Rule {
    // api@7: built-ins are code, not proposals. Nobody (the site, an MCP caller, Grok Bot) can switch one off.
    if (isBuiltin(id)) throw new RuleError(409, BUILTIN_LOCKED);
    if (file) {
      // Under the lock, on the file's current row (re-vetted on load), so a stale copy in this process can't win.
      const rule = file.mutate((d) => {
        const i = d.rules.findIndex((r) => (r as { id?: unknown })?.id === id);
        const e = i >= 0 ? fromStored(d.rules[i]) : undefined;
        if (!e) throw new RuleError(404, "unknown rule");
        apply(e, action, by);
        d.rules[i] = toStored(e);
        applyHits(d);
        return view(e);
      });
      sync();
      return rule;
    }
    const e = entries.get(id);
    if (!e) throw new RuleError(404, "unknown rule");
    apply(e, action, by);
    return view(e);
  }

  const lookup = (id: string) => (sync(), entries.get(id));

  return {
    /** Store mode, for the UI and logs: where the learned rules live (undefined: memory only). */
    storePath: file?.path,
    list: (): Rule[] => (sync(), [...entries.values()].map(view)),
    /** Why a rule was rejected automatically (undefined if it passed vetting or is unknown). */
    reasonOf: (id: string): string | undefined => lookup(id)?.reason,
    get: (id: string): Rule | undefined => { const e = lookup(id); return e ? view(e) : undefined; },
    reason: (id: string) => lookup(id)?.reason,
    detect,
    propose,
    approve: (id: string, by?: Decider) => setStatus(id, "approve", by),
    reject: (id: string, by?: Decider) => setStatus(id, "reject", by),
    /** Check 4 also asks this (e.g. the layer's sealed sessions), set once the layer exists. */
    useSecretCheck(fn: (s: string) => boolean) { secretCheck = fn; },
    /** Drops every learned rule; built-ins stay. In store mode it empties the file, so every process starts fresh. */
    reset() {
      // Built-ins refuse approve/reject (api@7); restoring them anyway keeps reset a full reset if that ever changes.
      for (const e of entries.values()) if (e.rule.proposedBy === "builtin") { e.rule.status = "approved"; delete e.rule.decidedBy; }
      if (file) {
        pendingHits.clear();
        file.mutate((d) => { d.rules = []; });
        sync();
        return;
      }
      for (const [id, e] of entries) if (e.rule.proposedBy !== "builtin") entries.delete(id);
      n = 0;
    },
  };
}
