import { REF_PATTERN, type Run, type SweepReport } from "../shared/schema";
import { maskedTokenSet } from "../sweeper/mask";
import { tokenize } from "../sweeper/tokens";

// nutcracker_decide: the owner's decision as it was applied (api@9). Labels and the ref only.
export function decisionSummary(p: { id: string; kind: string; label: string; about: string; status: string; ref?: string }) {
  const done = p.status === "kept" ? "kept in memory as it was" : p.status === "sealed" ? `sealed in 1Password; memory now holds ${p.ref}`
    : p.status === "forgotten" ? "removed from the agent's memory" : p.status;
  const label = maskCandidates(p.label);
  return result(`${label}: ${done}.`, { id: p.id, kind: p.kind, label, about: maskCandidates(p.about), status: p.status, ...(p.ref && { ref: p.ref }) });
}

// nutcracker_ask_agent: one message to the protected agent (api@9 POST /api/agent). The reply as the layer let it
// out (sealed values are refs), each tool call's outcome with its args masked, and any grant the run asked for.
export function askSummary(run: Run) {
  const toolCalls = run.toolCalls.map(c => ({ tool: c.tool, outcome: c.outcome,
    args: Object.fromEntries(Object.entries(c.args).map(([k, v]) => [k, maskCandidates(String(v))])) }));
  const grantsNeeded = (run.grantsNeeded ?? []).map(g => ({ id: g.id, ref: g.ref, kind: g.kind, label: maskCandidates(g.label), grant: g.grant, question: maskCandidates(g.question) }));
  const reply = maskCandidates(run.reply);
  const text = grantsNeeded.length
    ? `${grantsNeeded.map(g => g.question).join(". ")}. Nothing ran yet. Ask the owner, then call nutcracker_decide {id, action: "allow" | "deny"} (id: ${grantsNeeded.map(g => g.id).join(", ")}).`
    : `The agent replied: ${reply}`;
  return result(text, { runId: run.runId, reply, toolCalls, grantsNeeded, providers: run.providers });
}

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
  // types@12: personal info waiting for the owner. Id, kind, label and whose it is; never the value.
  const pending = (report.pending ?? []).filter(p => p.status === "pending").map(p => ({
    id: p.id, kind: p.kind, label: maskCandidates(p.label), about: maskCandidates(p.about), caughtBy: p.by,
  }));
  return result(`Swept the ${report.target} agent's memory: sealed ${secrets.length} secrets (${byRule} by rules, ${bySweeper} by the sweeper), ${leftAfter} left in plaintext.` +
    ` Found ${permissions.length} risky permission(s) (${high} high).` +
    (pending.length ? ` Found ${pending.length} personal-info item(s), left in memory until the owner decides: ${pending.map(p => p.label).join("; ")}.` +
      ` Ask the owner, then call nutcracker_decide {id, action: "keep" | "seal" | "forget"} for each.` : "") +
    (proposedRules.length ? ` The sweeper proposed ${proposedRules.length} rule(s); ${waiting} passed vetting and await human approval (nutcracker_rules approve <id>).` : ""), {
    sweepId: report.sweepId, target: report.target, providers: report.providers, secrets,
    counts: { total: secrets.length, byRule, bySweeper, leftAfter, failedFlags, riskyPermissions: permissions.length, highRiskPermissions: high },
    proposedRules, permissions, pending,
  });
}
