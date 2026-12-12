// rules@2: the layer's deterministic rules engine. Built-in rules (key prefixes, Luhn cards, "password is …") are
// approved from the start; the sweeper (or a human) proposes new ones; code vets each proposal and only approved
// rules ever run. This is the one implementation of the vetting: evals/coverage.ts calls checkProposal from here.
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
import type { Finding, Rule, SecretKind } from "shared/schema";
import { BUILTIN_RULES, type BuiltinRule, compile, type CompiledRule, matchRules } from "./patterns";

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

export type RulesEngine = ReturnType<typeof createRules>;

export function createRules(opts: {
  clean?: string[];
  containsSecret?: (s: string) => boolean;
  builtins?: BuiltinRule[];
  timing?: boolean; // the worker timing check; on by default
} = {}) {
  const clean = opts.clean ?? loadCleanDev();
  let secretCheck = opts.containsSecret;
  const entries = new Map<string, Entry>();
  let n = 0;
  for (const b of opts.builtins ?? BUILTIN_RULES) {
    entries.set(b.id, {
      rule: { id: b.id, kind: b.kind, pattern: b.pattern, example: b.example, status: "approved", proposedBy: "builtin" },
      compiled: compile(b),
    });
  }

  /** Only approved rules run. */
  function detect(text: string): Finding[] {
    const approved = [...entries.values()].filter((e) => e.rule.status === "approved" && e.compiled).map((e) => e.compiled!);
    return matchRules(text, approved);
  }

  /** Vets a proposal and records it as proposed (passed every check, awaiting a human) or rejected. */
  async function propose(
    p: { kind: SecretKind; pattern: string; example: string },
    by: "sweeper" | "human",
    ctx: { flagged?: string[] } = {},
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
    const rule: Rule = { id: `rule_${++n}`, kind: p.kind, pattern: p.pattern, example: p.example, status: reason ? "rejected" : "proposed", proposedBy: by };
    // A rejected rule never compiles into the layer; a proposed one compiles but doesn't run until approved.
    entries.set(rule.id, {
      rule, reason,
      compiled: reason ? undefined : compile({ kind: p.kind, label: `Learned rule ${rule.id}`, pattern: p.pattern, confidence: 0.85 }),
    });
    return { rule: { ...rule }, reason };
  }

  function setStatus(id: string, action: "approve" | "reject"): Rule {
    const e = entries.get(id);
    if (!e) throw new RuleError(404, "unknown rule");
    if (action === "approve") {
      if (e.rule.status === "rejected") throw new RuleError(409, `rule was rejected automatically: ${e.reason ?? "a human rejected it"}`);
      e.rule.status = "approved";
    } else {
      e.rule.status = "rejected";
      e.reason ??= "rejected by a human";
    }
    return { ...e.rule };
  }

  return {
    list: (): Rule[] => [...entries.values()].map((e) => ({ ...e.rule })),
    /** Why a rule was rejected automatically (undefined if it passed vetting or is unknown). */
    reasonOf: (id: string): string | undefined => entries.get(id)?.reason,
    get: (id: string): Rule | undefined => (entries.get(id) ? { ...entries.get(id)!.rule } : undefined),
    reason: (id: string) => entries.get(id)?.reason,
    detect,
    propose,
    approve: (id: string) => setStatus(id, "approve"),
    reject: (id: string) => setStatus(id, "reject"),
    /** Check 4 also asks this (e.g. the layer's sealed sessions), set once the layer exists. */
    useSecretCheck(fn: (s: string) => boolean) { secretCheck = fn; },
    /** Drops every learned rule; built-ins stay. */
    reset() {
      for (const [id, e] of entries) if (e.rule.proposedBy !== "builtin") entries.delete(id);
      n = 0;
    },
  };
}
