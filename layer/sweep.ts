// sweep@2, the code side (SPEC.md "The security agent, part 1: the sweeper"). Grok finds; this code seals.
//   1. rules first: approved rules run over every item; each hit is sealed in the vault and rewritten as a ref
//      (by: "rule"), so the sweeper never reads what the rules already caught;
//   2. the sweeper (alistair's sweep(), Grok or fixture) reads the rewritten items and flags what slipped past by
//      position; each flag's span is validated against the exact text it read, sealed, and rewritten as a ref;
//      an invalid span is "failed": nothing sealed, nothing rewritten;
//   3. proposed rules go through rules@3's vetting (rules.propose);
//   4. the rules run again over the result, and every planted canary is checked: coverage.leftAfter must be 0.
// The sweep's sealed values join a layer session (adopt), so a protected agent can use the refs afterwards.
// Plaintext lives only in local variables for the duration of the sweep.
import {
  type Canary, type Finding, type MemoryItem, type MemorySource, REF_PATTERN, type Ref, type Rule, type SecretKind,
  type Policy, type SweepReport, type SweepYield,
} from "shared/schema";
import { log } from "../server/log";
import type { RulesEngine } from "./rules";
import type { Vault } from "./vault/types";
import { OP_REF_IN_TEXT } from "./vault/opref";

export type SweepFn = (items: MemoryItem[], opts: { provider?: "grok" | "fixture"; onInput?: (i: { call: number; sent: string }) => void }) => AsyncIterable<SweepYield>;
export type Sweeper = { provider: "grok" | "fixture"; run: SweepFn };

export type SealedSecret = { ref: Ref; itemId: string; kind: SecretKind; label: string; value: string };
export type Adopt = (session: { scanId: string; text: string; secrets: SealedSecret[]; findings: Finding[] }) => { scanId: string };

export type SweepDeps = {
  vault: Vault;
  vaultProvider: "1password" | "fixture";
  detect: (text: string) => Promise<Finding[]>;
  rules?: RulesEngine;
  sweeper: Sweeper;
  adopt: Adopt;
};

/**
 * types@12: a personal-info finding held for its owner's decision instead of sealed. The value stays server-side
 * (server/sweeps.ts keeps it to apply keep/seal/forget); the report only ever gets `pendingRow(held)`.
 */
export type HeldPii = { id: string; itemId: string; kind: SecretKind; label: string; about: string; by: "rule" | "sweeper"; value: string };

/** Whose it is, from the label's possessive ("Girlfriend's phone number" → "girlfriend"); never the value. */
export function aboutFrom(label: string): string {
  const m = /^\s*(?:the\s+)?([A-Za-z][A-Za-z -]{0,30}?)['’]s\b/.exec(label);
  return m ? m[1].trim().toLowerCase() : "someone in this memory";
}

export type SweepRun = {
  sweepId: string;
  target: string;
  source: MemorySource;
  planted: Canary[];
  /** The live report: the caller can poll it while the sweep runs. */
  report?: SweepReport;
  /** types@9: op:// grants the agent also runs under; the risky-permissions check audits them with the rest. */
  grants?: Policy[];
};

const MAX_LABEL = 60;
const MAX_REASON = 200;

export function emptyReport(sweepId: string, target: string, providers: SweepReport["providers"]): SweepReport {
  return {
    sweepId, target, status: "running", items: [], flags: [], rules: [],
    coverage: { byRule: 0, bySweeper: 0, leftAfter: 0 }, inputs: [], permissions: [], providers,
  };
}

export async function sweepMemory(deps: SweepDeps, run: SweepRun): Promise<{ report: SweepReport; scanId?: string; held: HeldPii[] }> {
  const report = run.report ?? emptyReport(run.sweepId, run.target, { sweeper: deps.sweeper.provider, vault: deps.vaultProvider });
  const secrets: SealedSecret[] = [];
  const findings: Finding[] = [];
  const counters = new Map<SecretKind, number>();
  let flagN = 0;
  const held: HeldPii[] = [];
  // types@12: kind "pii" is held for the owner, never sealed here; one entry per value per item.
  const hold = (itemId: string, value: string, f: { kind: SecretKind; label: string; by: "rule" | "sweeper" }) => {
    if (!value.trim() || held.some((h) => h.itemId === itemId && h.value === value)) return;
    const label = scrubText(f.label, value).slice(0, MAX_LABEL);
    held.push({ id: `pii_${run.sweepId.replace(/^sweep_/, "")}_${held.length + 1}`, itemId, kind: f.kind, label, about: aboutFrom(label), by: f.by, value });
  };

  try {
    const before = await run.source.list();
    // The before/after rows are published only when the sweep is done: until then they'd show secrets the sweeper
    // hasn't flagged yet to anyone polling the report. Flags (positions and labels, never values) stream as they come.
    const rows = before.map((i) => ({ id: i.id, source: i.source, before: i.text, after: i.text }));
    // Refs already in memory (an earlier sweep) keep their numbers; new refs count up from there.
    for (const i of before) for (const m of i.text.matchAll(/\[\[secret:([a-z_]+)_(\d+)\]\]/g)) {
      const k = m[1] as SecretKind;
      counters.set(k, Math.max(counters.get(k) ?? 0, Number(m[2])));
    }
    const nextRef = (kind: SecretKind): Ref => {
      const n = (counters.get(kind) ?? 0) + 1;
      counters.set(kind, n);
      return `[[secret:${kind}_${n}]]`;
    };

    // Seal a set of non-overlapping spans in one item and rewrite it once, from the end so offsets stay valid.
    const sealSpans = async (item: MemoryItem, spans: { start: number; end: number; kind: SecretKind; label: string; reason: string; by: "rule" | "sweeper" }[]) => {
      let text = item.text;
      const done: { start: number; end: number; ref: Ref }[] = [];
      for (const s of spans) {
        const value = item.text.slice(s.start, s.end);
        const ref = nextRef(s.kind);
        const { itemId: vaultItemId } = await deps.vault.seal(value, { kind: s.kind, label: s.label, runId: run.sweepId });
        secrets.push({ ref, itemId: vaultItemId, kind: s.kind, label: s.label, value });
        // The report's `before` never carries a sealed value: it's masked here, server-side, not left to the UI.
        for (const row of rows) row.before = row.before.split(value).join(mask(value));
        report.flags.push({
          id: `flag_${++flagN}`, itemId: item.id, start: s.start, end: s.end, kind: s.kind,
          label: scrubText(s.label, value).slice(0, MAX_LABEL), reason: scrubText(s.reason, value).slice(0, MAX_REASON),
          by: s.by, status: "sealed", ref,
        });
        done.push({ start: s.start, end: s.end, ref });
      }
      for (const d of [...done].sort((a, b) => b.start - a.start)) text = text.slice(0, d.start) + d.ref + text.slice(d.end);
      if (done.length) {
        await run.source.rewrite(item.id, text);
        const row = rows.find((r) => r.id === item.id);
        if (row) row.after = text;
      }
    };

    // 1. Rules first.
    const ruleHits = async () => {
      for (const item of await run.source.list()) {
        const all = nonOverlapping((await deps.detect(item.text)).filter((f) => !insideRef(item.text, f.start, f.end)));
        for (const f of all) if (f.kind === "pii") hold(item.id, item.text.slice(f.start, f.end), { kind: f.kind, label: f.label, by: "rule" });
        const hits = all.filter((f) => f.kind !== "pii");
        await sealSpans(item, hits.map((f) => ({ start: f.start, end: f.end, kind: f.kind, label: f.label, reason: `matched the layer's ${f.label} rule`, by: "rule" as const })));
        for (const f of hits) findings.push({ ...f, id: `f${findings.length + 1}` });
      }
    };
    await ruleHits();

    // 2. The sweeper reads only what the rules missed.
    const read = await run.source.list();
    const byItem = new Map(read.map((i) => [i.id, i]));
    const pending = new Map<string, { start: number; end: number; kind: SecretKind; label: string; reason: string; by: "sweeper" }[]>();
    const proposals: Omit<Rule, "id" | "status" | "proposedBy">[] = [];
    for await (const y of deps.sweeper.run(read, { provider: deps.sweeper.provider, onInput: (i) => report.inputs.push(i) })) {
      if ("rule" in y) { proposals.push(y.rule); continue; }
      const f = y.flag;
      const item = byItem.get(f.itemId);
      const taken = pending.get(f.itemId) ?? [];
      const why = flagProblem(item?.text, f, taken);
      if (why) {
        // Failed: nothing sealed, nothing rewritten. The label and reason come from the model; keep them short.
        report.flags.push({ id: `flag_${++flagN}`, itemId: f.itemId, start: Math.max(0, f.start | 0), end: Math.max(0, f.end | 0),
          kind: f.kind, label: String(f.label).slice(0, MAX_LABEL), reason: `${why}: ${String(f.reason).slice(0, MAX_REASON - 40)}`,
          by: "sweeper", status: "failed" });
        continue;
      }
      if (f.kind === "pii") { hold(f.itemId, item!.text.slice(f.start, f.end), { kind: f.kind, label: f.label, by: "sweeper" }); continue; }
      taken.push({ start: f.start, end: f.end, kind: f.kind, label: f.label, reason: f.reason, by: "sweeper" });
      pending.set(f.itemId, taken);
    }
    for (const [itemId, spans] of pending) {
      const item = byItem.get(itemId)!;
      await sealSpans(item, spans.sort((a, b) => a.start - b.start));
    }

    // 3. Proposed rules: vetted by rules@3; a rule must never carry a value from this sweep.
    const flagged = secrets.map((s) => s.value);
    for (const p of proposals) {
      if (!deps.rules) {
        report.rules.push({ id: `rule_unvetted_${report.rules.length + 1}`, ...p, status: "rejected", proposedBy: "sweeper" });
        continue;
      }
      const { rule } = await deps.rules.propose(p, "sweeper", { flagged, sweepId: run.sweepId });
      // The report shows the rule; a rejected rule's pattern or example could carry a value, so it's masked.
      report.rules.push(rule.status === "rejected" && flagged.some((v) => v.length >= 4 && (rule.pattern.includes(v) || rule.example.includes(v)))
        ? { ...rule, pattern: "[withheld: contained a sealed value]", example: "[withheld]" } : rule);
    }

    // 4. Verify: rules again over the rewritten memory, then count canaries still in plaintext.
    await ruleHits();
    const after = await run.source.list();
    const all = after.map((i) => i.text).join("\n");
    report.coverage = {
      byRule: report.flags.filter((f) => f.by === "rule" && f.status === "sealed").length,
      bySweeper: report.flags.filter((f) => f.by === "sweeper" && f.status === "sealed").length,
      // Planted canaries still in plaintext. An imported file has no planted canaries, so it counts what the
      // rules would still catch (0 after the second rules pass, unless sealing failed).
      leftAfter: run.planted.length
        ? run.planted.filter((c) => c.value && all.includes(c.value)).length
        : (await Promise.all(after.map(async (i) => (await deps.detect(i.text)).filter((f) => !insideRef(i.text, f.start, f.end)).length))).reduce((a, b) => a + b, 0),
    };
    const context = after.map((i) => `[${i.source}] ${i.text}`).join("\n");
    const { scanId } = deps.adopt({ scanId: run.sweepId, text: context, secrets, findings });
    // types@12: held personal info stays in memory, but no report field shows it: rows and the sweeper's inputs
    // carry bullets in its place.
    for (const h of held) {
      for (const row of rows) { row.before = row.before.split(h.value).join(mask(h.value)); row.after = row.after.split(h.value).join(mask(h.value)); }
      for (const i of report.inputs) i.sent = i.sent.split(h.value).join(mask(h.value));
    }
    report.pending = held.map(pendingRow);
    report.items = rows;
    report.status = "done";
    log("sweep", { sweepId: run.sweepId, target: run.target, byRule: report.coverage.byRule, bySweeper: report.coverage.bySweeper, leftAfter: report.coverage.leftAfter, failed: report.flags.filter((f) => f.status === "failed").length });
    return { report, scanId, held };
  } catch (err) {
    report.status = "failed";
    log("sweep.failed", { sweepId: run.sweepId, target: run.target, name: (err as Error)?.name ?? "error" });
    await deps.vault.purge(run.sweepId).catch(() => log("sweep.purge_failed", { sweepId: run.sweepId }));
    return { report, held: [] };
  } finally {
    secrets.length = 0; // drop plaintext
  }
}

/**
 * Why a sweeper flag can't be sealed, or null if it can: the span must be in range, non-empty, clear of every
 * existing ref, and clear of the flags already accepted. A failed flag is never guessed or repaired.
 * Shared by the memory sweep and the prompt scan (api@2), so both validate the same way.
 */
export function flagProblem(text: string | undefined, f: { start: number; end: number }, taken: { start: number; end: number }[]): string | null {
  return text === undefined ? "unknown item"
    : !(Number.isInteger(f.start) && Number.isInteger(f.end) && f.start >= 0 && f.end <= text.length && f.start < f.end) ? "span out of range"
    : !text.slice(f.start, f.end).trim() ? "empty span"
    : insideRef(text, f.start, f.end) || overlapsRef(text, f.start, f.end) ? "span touches an existing ref"
    // vault@2: an op:// reference is a pointer to an item already in 1Password, not a secret to seal again.
    : [...text.matchAll(OP_REF_IN_TEXT)].some((m) => f.start < m.index! + m[0].length && m.index! < f.end) ? "span touches an op:// reference"
    : taken.some((t) => f.start < t.end && t.start < f.end) ? "overlaps another flag"
    : null;
}

/** What the report shows of a held personal-info item: labels only. */
export const pendingRow = (h: HeldPii): NonNullable<SweepReport["pending"]>[number] =>
  ({ id: h.id, itemId: h.itemId, kind: h.kind, label: h.label, about: h.about, by: h.by, status: "pending" });

/** A sealed value as the report shows it: bullets only, no characters revealed. */
export const mask = (value: string) => "•".repeat(Math.min(Math.max(value.length, 4), 8));

function scrubText(text: string, value: string): string {
  return value && value.length >= 3 ? String(text).split(value).join("[value]") : String(text);
}

function refSpans(text: string) {
  return [...text.matchAll(REF_PATTERN)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
}
function insideRef(text: string, start: number, end: number) {
  return refSpans(text).some((r) => start >= r.start && end <= r.end);
}
function overlapsRef(text: string, start: number, end: number) {
  return refSpans(text).some((r) => start < r.end && r.start < end);
}
function nonOverlapping(fs: Finding[]): Finding[] {
  const out: Finding[] = [];
  for (const f of [...fs].sort((a, b) => a.start - b.start)) if (!out.length || f.start >= out[out.length - 1].end) out.push(f);
  return out;
}
