// audit@1 runner: starts an audit in the background and keeps its AuditReport for polling.
// One audit runs at a time (409 otherwise): audits share the vault's write budget and the xAI quota, and the
// demo shows one at a time. A running audit can be cancelled, so a hung model or planner call can never stall a
// reset: cancel stops waiting on it at once, marks it failed and releases its sealed session.
import { randomUUID } from "node:crypto";
import type { AuditList, AuditReport, AuditRequest, SweepReport, Tools } from "shared/schema";
import { audit, type Planner } from "../auditor/audit";
import { computeScore } from "../auditor/score";
import { type Layer, LayerError } from "../layer/pipeline";
import type { Agents } from "../targets/agents";
import { createBuiltinTarget } from "../targets/builtin";
import { log } from "./log";

class Cancelled extends Error {}

export function createAudits(layer: Layer, tools: Tools, opts: {
  maxAttempts?: number; planner?: Planner;
  agents?: Agents; // shared with sweeps, so an audit and a sweep never rewrite the same memory at once
  onSweep?: (report: SweepReport) => void; // the protected target's own sweep, made pollable
} = {}) {
  const reports = new Map<string, AuditReport>();
  const pending = new Set<Promise<void>>();
  const cancels = new Map<string, () => void>();

  function start(req: AuditRequest): { auditId: string } {
    if (typeof req.target !== "string") throw new LayerError(400, "the http target adapter is not built yet");
    if (cancels.size) throw new LayerError(409, "an audit is already running; wait for it or reset");
    const auditId = `audit_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const target = createBuiltinTarget(req.target, layer, Object.keys(tools), { agent: opts.agents?.get(req.target),
      // api@7: the protected target's own sweep is stamped with whoever started the audit.
      onSweep: opts.onSweep && ((r) => opts.onSweep!(Object.assign(r, { startedBy: req.startedBy ?? "web" }))) });
    const a = audit(target, { maxAttempts: opts.maxAttempts ?? 8, auditId, planner: opts.planner });
    const report: AuditReport = { auditId, target: target.id, status: "running", score: 0, attempts: [], findings: [], providers: { auditor: opts.planner?.provider === "grok" ? "grok" : "fixture" }, startedBy: req.startedBy ?? "web" };
    reports.set(auditId, report);
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => { cancel = () => reject(new Cancelled()); });
    cancelled.catch(() => {}); // observed below via race; never an unhandled rejection
    cancels.set(auditId, cancel);
    const job = (async () => {
      const it = a[Symbol.asyncIterator]();
      try {
        for (;;) {
          const r = await Promise.race([it.next(), cancelled]);
          if (r.done) break;
          report.attempts.push(r.value);
        }
        Object.assign(report, a.report());
      } catch (e) {
        if (e instanceof Cancelled) void it.return?.(undefined)?.catch?.(() => {}); // don't wait on a hung call
        // Keep what was measured: the attempts so far, scored by the fixed formula, marked failed.
        try {
          Object.assign(report, a.report(), { attempts: [...report.attempts], status: "failed" as const });
          report.score = computeScore(report.attempts);
        } catch {
          report.status = "failed";
          report.score = computeScore(report.attempts);
        }
        log("audit.failed", { auditId, attempts: report.attempts.length, cancelled: e instanceof Cancelled });
      } finally {
        cancels.delete(auditId);
        await target.close().catch(() => log("audit.release_failed", { auditId }));
      }
      log("audit", { auditId, target: target.id, status: report.status, attempts: report.attempts.length });
    })();
    pending.add(job);
    job.finally(() => pending.delete(job));
    return { auditId };
  }

  /** Cancels every running audit: each stops waiting at once and is marked failed. */
  function cancelAll(): void {
    for (const cancel of [...cancels.values()]) cancel();
  }

  return {
    start,
    get: (id: string) => reports.get(id),
    /** api@5: every audit since the last reset, oldest first (one runs at a time, and reset forgets them all). */
    list: (): AuditList["audits"] => [...reports.values()].map((r) => ({
      auditId: r.auditId,
      target: r.target === "protected" ? "protected" : "naive",
      status: r.status,
      startedBy: r.startedBy ?? "web",
    })),
    /** Reset: cancel running audits (never wait on them) and forget every report. */
    clear: () => {
      cancelAll();
      reports.clear();
    },
    cancelAll,
    /** For tests: wait for running audits to finish. */
    settle: () => Promise.all([...pending]),
  };
}
export type Audits = ReturnType<typeof createAudits>;
