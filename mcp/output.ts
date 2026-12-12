import { REF_PATTERN, type SweepReport } from "../shared/schema";
import { maskedTokenSet } from "../sweeper/mask";
import { tokenize } from "../sweeper/tokens";

export function result(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text", text }], structuredContent };
}

// Mask residual candidates defensively, preserving the layer's opaque references.
export function maskCandidates(text: string) {
  return text.split(new RegExp(`(${REF_PATTERN.source})`, "g")).map((part, i) => {
    if (i % 2) return part;
    const tokens = tokenize(part);
    const hidden = maskedTokenSet(tokens);
    let out = "", at = 0;
    for (const t of tokens) {
      if (!hidden.has(t.i)) continue;
      out += part.slice(at, t.start) + "[masked]";
      at = t.end;
    }
    return out + part.slice(at);
  }).join("");
}

// nutcracker_sweep_memory: a built-in agent's memory, swept server-side (sweep@2). Only refs, labels, counts and
// vetted rules leave: no item text, no `before` rows, no values. `reasonOf` names why a rule was rejected.
export function memorySweepSummary(report: SweepReport, reasonOf: (id: string) => string | undefined) {
  const secrets = report.flags.filter(f => f.status === "sealed").map(f => ({
    // A rule's label is written by code; a sweeper's comes from the model (the server already scrubbed its value).
    ref: f.ref, kind: f.kind, label: f.by === "rule" ? f.label : maskCandidates(f.label), caughtBy: f.by, itemId: f.itemId,
  }));
  const failedFlags = report.flags.length - secrets.length;
  // Vetted by code (rules@3: safety, its own example, a fresh value, the clean dev set, no sealed value). A rejected
  // rule's pattern and example are withheld; an accepted one keeps its pattern and only its example's shape.
  const proposedRules = report.rules.map(r => ({
    id: r.id, kind: r.kind, status: r.status, proposedBy: r.proposedBy,
    ...(r.status !== "rejected" && { pattern: r.pattern, exampleShape: maskCandidates(r.example) }),
    ...(r.status === "rejected" && { reason: maskCandidates(reasonOf(r.id) ?? r.reason ?? "failed vetting") }),
    vetting: r.status === "rejected" ? "rejected automatically" : r.status === "proposed" ? "passed vetting; awaiting human approval" : "approved",
  }));
  const { byRule, bySweeper, leftAfter } = report.coverage;
  const waiting = proposedRules.filter(r => r.status === "proposed").length;
  // sweep@3: risky permissions, found by code (layer/permissions.ts). Refs, labels and grants only.
  const permissions = (report.permissions ?? []).map(p => ({ ...p, reason: maskCandidates(p.reason), fix: maskCandidates(p.fix) }));
  const high = permissions.filter(p => p.severity === "high").length;
  return result(`Swept the ${report.target} agent's memory: sealed ${secrets.length} secrets (${byRule} by rules, ${bySweeper} by the sweeper), ${leftAfter} left in plaintext.` +
    ` Found ${permissions.length} risky permission(s) (${high} high).` +
    (proposedRules.length ? ` The sweeper proposed ${proposedRules.length} rule(s); ${waiting} passed vetting and await human approval (nutcracker_rules approve <id>).` : ""), {
    sweepId: report.sweepId, target: report.target, providers: report.providers, secrets,
    counts: { total: secrets.length, byRule, bySweeper, leftAfter, failedFlags, riskyPermissions: permissions.length, highRiskPermissions: high },
    proposedRules, permissions,
  });
}
