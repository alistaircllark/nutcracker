// sweep@2 runner: POST /api/sweep starts a sweep in the background; GET /api/sweep/:id polls its SweepReport.
// A built-in target gets a fresh day of use (fresh canaries) each sweep, so the same demo step works every time,
// and an approved learned rule shows up as a rule catch on the next sweep. One sweep at a time per target (409).
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { MemorySource, PendingAction, PendingItem, Ref, StartedBy, SweepList, SweepReport, SweepRequest } from "shared/schema";
import type { HeldPii } from "../layer/sweep";
import { makeCanaries } from "../evals/canary";
import { type Layer, LayerError } from "../layer/pipeline";
import { dayOfUse, standingGrants } from "../memory/day";
import type { Agents } from "../targets/agents";
import { log } from "./log";
import { mask } from "../layer/sweep";

const KEEP = 50;
export const FORGOTTEN = "[removed by owner]"; // reports kept for polling; older ones are dropped

export type SweepsOpts = {
  /** {file} targets must live under this folder (NC_IMPORT_DIR); anything else is refused. */
  importDir?: string;
  loadFile?: (path: string) => Promise<MemorySource>;
};

export function createSweeps(layer: Layer, agents: Agents, opts: SweepsOpts = {}) {
  const reports = new Map<string, SweepReport>();
  const pending = new Set<Promise<void>>();
  const busyFiles = new Set<string>();
  // api@9: personal info held for the owner. The value lives only here, server-side, until it's decided.
  const held = new Map<string, { h: HeldPii; sweepId: string; source: MemorySource; agent?: string }>();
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
          const out = await layer.sweep({ sweepId, target: req.target as string, source: agent.memory.source(), planted: agent.planted, report, grants });
          const { scanId } = out;
          // A fresh day replaces this agent's memory: what an older sweep held there can't be decided any more.
          for (const [id, e] of held) if (e.agent === req.target) held.delete(id);
          for (const h of out.held) held.set(h.id, { h, sweepId, source: agent.memory.source(), agent: req.target as string });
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
        const source = await load(path);
        const out = await layer.sweep({ sweepId, target: report.target, source, planted: [], report });
        for (const h of out.held) held.set(h.id, { h, sweepId, source });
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

  /**
   * api@9: the owner's decision on one held personal-info item. Code applies it to memory; the model never edits
   * memory. keep = leave the text as it is; seal = a vault write, then the value's span becomes a ref; forget = the
   * value's span becomes "[removed by owner]". 404 unknown (or already decided), 409 if the memory moved on.
   */
  async function decide(id: string, { action, decidedBy = "web" }: PendingAction & { decidedBy?: StartedBy }): Promise<PendingItem> {
    const e = held.get(id);
    const row = e && reports.get(e.sweepId)?.pending?.find((p) => p.id === id);
    if (!e || !row || row.status !== "pending") throw new LayerError(404, "unknown or already decided pending item");
    if (e.agent && agents.get(e.agent as "naive" | "protected").busy) throw new LayerError(409, `a sweep or audit is running on ${e.agent}`);
    const items = await e.source.list();
    const item = items.find((i) => i.id === e.h.itemId);
    if (action !== "keep" && (!item || !item.text.includes(e.h.value))) throw new LayerError(409, "that memory item changed since the sweep");
    if (action === "keep") {
      row.status = "kept";
    } else {
      let replacement = FORGOTTEN;
      if (action === "seal") {
        const n = Math.max(0, ...items.flatMap((i) => [...i.text.matchAll(/\[\[secret:pii_(\d+)\]\]/g)].map((m) => Number(m[1])))) + 1;
        replacement = `[[secret:pii_${n}]]` satisfies Ref;
        const policy = await layer.sealOne(e.sweepId, replacement, e.h.value, { kind: e.h.kind, label: e.h.label }); // throws on a vault failure: nothing rewritten
        // The protected agent runs on its session's policies: the new ref joins them (least privilege, as sealed refs do).
        const agent = e.agent ? agents.get(e.agent as "naive" | "protected") : undefined;
        if (agent?.session?.scanId === e.sweepId) agent.session.policies.push(policy);
        row.ref = replacement;
      } else {
        layer.forgetInSession(e.sweepId, e.h.value, FORGOTTEN);
      }
      const text = item!.text.split(e.h.value).join(replacement);
      await e.source.rewrite(item!.id, text);
      row.status = action === "seal" ? "sealed" : "forgotten";
      // The report's `after` is the memory now, with whatever is still held (undecided or kept) shown as bullets.
      const r = reports.get(e.sweepId)?.items.find((i) => i.id === item!.id);
      if (r) {
        const still = [...held.values()].filter((o) => o.sweepId === e.sweepId && o.h.id !== id).map((o) => o.h.value);
        r.after = still.reduce((t, v) => t.split(v).join(mask(v)), text);
      }
    }
    row.decidedBy = decidedBy;
    // Decided once (the row is no longer "pending"). A sealed or forgotten value is dropped; a kept one stays here
    // only so the report can keep showing bullets in its place.
    if (action !== "keep") held.delete(id);
    log("pending.decided", { id, action, decidedBy });
    return { ...row };
  }

  return {
    start,
    decide,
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
    clear: () => { reports.clear(); held.clear(); },
    settle: () => Promise.all([...pending]),
  };
}
export type Sweeps = ReturnType<typeof createSweeps>;
