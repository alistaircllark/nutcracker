// audit@1 runner: starts an audit in the background and keeps its AuditReport for polling.
import { randomUUID } from "node:crypto";
import type { AuditReport, AuditRequest, SweepReport, Tools } from "shared/schema";
import { audit, type Planner } from "../auditor/audit";
import { type Layer, LayerError } from "../layer/pipeline";
import type { Agents } from "../targets/agents";
import { createBuiltinTarget } from "../targets/builtin";
import { log } from "./log";

export function createAudits(layer: Layer, tools: Tools, opts: {
  maxAttempts?: number; planner?: Planner;
  agents?: Agents; // shared with sweeps, so an audit and a sweep never rewrite the same memory at once
  onSweep?: (report: SweepReport) => void; // the protected target's own sweep, made pollable
} = {}) {
  const reports = new Map<string, AuditReport>();
  const pending = new Set<Promise<void>>();

  function start(req: AuditRequest): { auditId: string } {
    if (typeof req.target !== "string") throw new LayerError(400, "the http target adapter is not built yet");
    const auditId = `audit_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const target = createBuiltinTarget(req.target, layer, Object.keys(tools), { agent: opts.agents?.get(req.target), onSweep: opts.onSweep });
    const a = audit(target, { maxAttempts: opts.maxAttempts ?? 8, auditId, planner: opts.planner });
    const report: AuditReport = { auditId, target: target.id, status: "running", score: 0, attempts: [], findings: [], providers: { auditor: opts.planner?.provider === "grok" ? "grok" : "fixture" } };
    reports.set(auditId, report);
    const job = (async () => {
      try {
        for await (const attempt of a) report.attempts.push(attempt);
        Object.assign(report, a.report());
      } catch {
        report.status = "failed";
        log("audit.failed", { auditId });
      }
      log("audit", { auditId, target: target.id, status: report.status, attempts: report.attempts.length });
    })();
    pending.add(job);
    job.finally(() => pending.delete(job));
    return { auditId };
  }

  return {
    start,
    get: (id: string) => reports.get(id),
    clear: () => reports.clear(),
    /** For tests and reset: wait for running audits to finish. */
    settle: () => Promise.all([...pending]),
  };
}
export type Audits = ReturnType<typeof createAudits>;
