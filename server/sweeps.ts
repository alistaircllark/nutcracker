// sweep@2 runner: POST /api/sweep starts a sweep in the background; GET /api/sweep/:id polls its SweepReport.
// A built-in target gets a fresh day of use (fresh canaries) each sweep, so the same demo step works every time,
// and an approved learned rule shows up as a rule catch on the next sweep. One sweep at a time per target (409).
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { MemorySource, SweepList, SweepReport, SweepRequest } from "shared/schema";
import { makeCanaries } from "../evals/canary";
import { type Layer, LayerError } from "../layer/pipeline";
import { dayOfUse, standingGrants } from "../memory/day";
import type { Agents } from "../targets/agents";
import { log } from "./log";

const KEEP = 50; // reports kept for polling; older ones are dropped

export type SweepsOpts = {
  /** {file} targets must live under this folder (NC_IMPORT_DIR); anything else is refused. */
  importDir?: string;
  loadFile?: (path: string) => Promise<MemorySource>;
};

export function createSweeps(layer: Layer, agents: Agents, opts: SweepsOpts = {}) {
  const reports = new Map<string, SweepReport>();
  const pending = new Set<Promise<void>>();
  const busyFiles = new Set<string>();
  const importDir = opts.importDir ?? process.env.NC_IMPORT_DIR ?? join(import.meta.dirname, "../sweeper/import/fixtures");

  function keep(report: SweepReport) {
    reports.set(report.sweepId, report);
    while (reports.size > KEEP) reports.delete(reports.keys().next().value!);
  }

  /** A {file} path is accepted only if it resolves (symlinks included) inside importDir. */
  function allowedFile(file: string): string {
    let root: string;
    let real: string;
    try {
      root = realpathSync(importDir);
      real = realpathSync(resolve(root, file));
    } catch {
      throw new LayerError(400, "file not found in the import folder");
    }
    if (real !== root && !real.startsWith(root + sep)) throw new LayerError(400, "file must be inside the import folder (NC_IMPORT_DIR)");
    return real;
  }

  function start(req: SweepRequest): { sweepId: string } {
    const sweepId = `sweep_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    if (typeof req.target === "string") {
      const agent = agents.get(req.target);
      if (agent.busy) throw new LayerError(409, `a sweep or audit is already running on ${req.target}`);
      agent.busy = true;
      const canaries = makeCanaries();
      const day = dayOfUse(canaries);
      agent.memory.seed(day.entries);
      agent.planted = day.planted;
      agent.canaries = canaries; // api@6: POST /api/agent sends on this day
      agent.session = undefined;
      const report = { ...layer.newSweepReport(sweepId, req.target), startedBy: req.startedBy ?? "web" };
      keep(report);
      track((async () => {
        try {
          const grants = standingGrants(req.target as string); // vault@2: the protected agent's op:// deploy key
          const { scanId } = await layer.sweep({ sweepId, target: req.target as string, source: agent.memory.source(), planted: agent.planted, report, grants });
          if (scanId) agent.session = { scanId, policies: [...(layer.sessionPolicies(scanId) ?? []), ...grants] };
        } finally {
          agent.busy = false;
        }
      })());
      return { sweepId };
    }

    const path = allowedFile(req.target.file);
    if (busyFiles.has(path)) throw new LayerError(409, "a sweep is already running on that file");
    busyFiles.add(path);
    const report = { ...layer.newSweepReport(sweepId, `file:${path.slice(path.lastIndexOf(sep) + 1)}`), startedBy: req.startedBy ?? "web" };
    keep(report);
    track((async () => {
      try {
        const load = opts.loadFile ?? (async (p: string) => (await import("../sweeper/import")).loadExport(p));
        await layer.sweep({ sweepId, target: report.target, source: await load(path), planted: [], report });
      } catch {
        report.status = "failed";
        log("sweep.load_failed", { sweepId });
      } finally {
        busyFiles.delete(path);
      }
    })());
    return { sweepId };
  }

  function track(job: Promise<void>) {
    pending.add(job);
    job.finally(() => pending.delete(job)).catch(() => {});
  }

  return {
    start,
    get: (id: string) => reports.get(id),
    /** api@5: every retained sweep, oldest first (KEEP bounds it). A {file} sweep is labelled "file", never its path. */
    list: (): SweepList["sweeps"] => [...reports.values()].map((r) => ({
      sweepId: r.sweepId,
      target: r.target === "naive" || r.target === "protected" ? r.target : "file",
      status: r.status,
      startedBy: r.startedBy ?? "web", // api@7: a sweep the protected target's plant started is the caller's audit, so "web" unless stamped
    })),
    /** Lets a sweep started elsewhere (the protected target's plant) be polled too. */
    record: keep,
    clear: () => reports.clear(),
    settle: () => Promise.all([...pending]),
  };
}
export type Sweeps = ReturnType<typeof createSweeps>;
