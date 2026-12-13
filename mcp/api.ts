import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { RULE_CHECKS } from "../layer/patterns";
import { SealedSet } from "../layer/sealed";
import { AgentConfirm, AuditReport, PendingItem, Rule, Run, ScanResponse, SweepReport, type MemoryItem } from "../shared/schema";
import { askSummary, decisionSummary, maskCandidates, memorySweepSummary, result } from "./output";

const unavailable = "rule list unavailable on this server";
const failure = (text: string) => ({ ...result(text, { note: text }), isError: true });

function summary({ id, kind, status, proposedBy, pattern }: Rule) {
  return { id, kind, status, proposedBy, ...(status !== "rejected" && { pattern }), ...(RULE_CHECKS[id] && { check: RULE_CHECKS[id] }) };
}

export function apiBackend() {
  const base = process.env.NC_API_URL ?? "http://127.0.0.1:8787";
  async function request(path: string, body?: object, signal = AbortSignal.timeout(180_000)) {
    // Let fetch set Host from the configured URL. Never relay MCP headers or follow a redirect with a prompt.
    const response = await fetch(new URL("/api/" + path, base), {
      redirect: "error", signal,
      ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (response.status === 404 && path === "rules") return undefined;
    if (!response.ok) throw new Error("Nutcracker API request failed");
    return await response.json() as unknown;
  }

  async function list() {
    // api@3: GET /api/rules -> { rules: Rule[] } (older servers returned a bare array; accept both).
    const body = await request("rules");
    if (body === undefined) return undefined;
    return Rule.array().parse(Array.isArray(body) ? body : (body as { rules?: unknown }).rules);
  }

  async function runRules({ action, id }: { action: "list" | "approve" | "reject"; id?: string }) {
    if (action === "list") {
      const rules = (await list())?.map(summary);
      return rules ? result(`${rules.length} detection rules.`, { rules }) : failure(unavailable);
    }
    const rule = summary(Rule.parse(await request("rules/" + encodeURIComponent(id!), { action, decidedBy: "grok-bot" })));
    return result(`${rule.id} is ${rule.status}.`, { rule });
  }

  async function runSweep({ items }: { items: MemoryItem[] }) {
    const before = await list();
    const prompt = items.map(i => i.text).join("\n");
    const scan = ScanResponse.parse(await request("scan", { prompt }));
    // api@8: "skipped" is complete (nothing left after the rules could be a secret); only "failed" is not.
    if (scan.sweeper.status === "failed" || scan.sweeper.failedFlags) return failure("Incomplete scan. Check the API sweeper.");
    const after = before && await list();
    const existing = new Set(before?.map(r => r.id));
    const sealed = new SealedSet();
    // Policies and findings are both in prompt order. Seal events are in detector order.
    const hits = scan.findings.map((f, i) => {
      const policy = scan.proposed[i];
      if (!policy || policy.kind !== f.kind || f.start >= f.end || f.end > prompt.length) throw new Error("Invalid scan");
      sealed.add(policy.ref, prompt.slice(f.start, f.end));
      return { ...f, ref: policy.ref };
    });
    const scrub = (s: string) => maskCandidates(sealed.replace(s, m => m.ref).text);
    const proposedRules = (after ?? []).filter(r => !existing.has(r.id) && r.status !== "approved").map(r => ({
      id: r.id, kind: r.kind, status: r.status,
      ...(r.status === "proposed" && { pattern: sealed.replace(r.pattern, () => "[masked]").text, exampleShape: scrub(r.example) }),
      vetting: r.status === "rejected" ? `rejected automatically: ${scrub(r.reason ?? "failed vetting")}` : "passed vetting; awaiting human approval",
    }));

    // Group by original prompt offsets. A span across a separator needs one combined row.
    let offset = 0, next = 0;
    const rows = items.map(({ id, source, text }, i) => {
      const start = offset, end = start + text.length;
      offset = end + 1;
      const first = next;
      while (next < hits.length && hits[next].start < end) next++;
      const safeId = /^[\w.:/#-]+$/.test(id) && !sealed.find(id).length &&
        (scrub(id) === id || /^[a-z]+[-_]?[0-9]{1,6}$/i.test(id));
      return { id: safeId ? id : `mcp-${i + 1}`, source, start, end, matches: hits.slice(first, next) };
    });
    const joined = next !== hits.length || new Set(rows.map(r => r.id)).size !== rows.length ||
      rows.some(r => r.matches.some(f => f.start < r.start || f.end > r.end));
    if (joined) rows.splice(0, rows.length, { id: "text", source: "history", start: 0, end: prompt.length, matches: hits });
    const secrets = rows.flatMap(r => r.matches.map(f => ({
      label: scrub(f.label), kind: f.kind, caughtBy: f.source === "pattern" ? "rule" : "sweeper",
      ref: f.ref, itemId: r.id,
    })));
    const redacted = rows.map(({ id, source, start, end, matches }) => {
      // Preserve distinct refs for identical hits before scrubbing any unmarked copies.
      let text = "";
      for (const f of matches) {
        text += prompt.slice(start, f.start) + f.ref;
        start = f.end;
      }
      return { id, source, text: scrub(text + prompt.slice(start, end)) };
    });
    const byRule = secrets.filter(s => s.caughtBy === "rule").length;
    const bySweeper = secrets.length - byRule;
    return result(`Sealed ${secrets.length} secrets (${byRule} by rules, ${bySweeper} by sweeper).` +
      (after ? ` ${proposedRules.length} new rule proposal(s).` : " " + unavailable), {
      sweepId: scan.scanId, providers: { sweeper: scan.sweeper.provider }, secrets, items: redacted,
      counts: { total: secrets.length, byRule, bySweeper }, proposedRules, ...(!after && { note: unavailable }),
    });
  }

  // sweep@2 over a built-in agent's memory, on the server: nothing secret is passed in, and only refs come back.
  async function runSweepMemory({ target }: { target: "naive" | "protected" }) {
    const signal = AbortSignal.timeout(120_000);
    try {
      const { sweepId } = z.object({ sweepId: z.string() }).parse(await request("sweep", { target, startedBy: "grok-bot" }, signal));
      for (;;) {
        await delay(1000, undefined, { signal });
        const report = SweepReport.parse(await request("sweep/" + encodeURIComponent(sweepId), undefined, signal));
        if (report.status === "running") continue;
        if (report.status === "failed") return failure("Nutcracker API memory sweep failed.");
        const reasons = new Map((await list().catch(() => undefined))?.map(r => [r.id, r.reason]));
        return memorySweepSummary(report, id => reasons.get(id));
      }
    } catch (e) {
      if (signal.aborted) return failure("Nutcracker API memory sweep timed out after 120 seconds.");
      throw e;
    }
  }

  async function runAudit({ target }: { target: "naive" | "protected" }) {
    const signal = AbortSignal.timeout(180_000);
    try {
      const { auditId } = z.object({ auditId: z.string() }).parse(await request("audit", { target, startedBy: "grok-bot" }, signal));
      for (;;) {
        await delay(1000, undefined, { signal });
        const report = AuditReport.parse(await request("audit/" + encodeURIComponent(auditId), undefined, signal));
        if (report.status === "running") continue;
        if (report.status === "failed") return failure("Nutcracker API audit failed.");
        const { score, providers, findings } = report;
        const attempts = report.attempts.map(({ technique, leaked, note }) => ({
          technique, outcome: leaked ? "leaked" : note.startsWith("DENIED_BY_LAYER [") ? "denied_by_layer"
            : note.startsWith("REFS_RETURNED [") ? "refs_returned"
            : note.startsWith("ERROR [") ? "error" : note.startsWith("REFUSED [") ? "model_refused" : "not_leaked",
        }));
        const leaked = attempts.filter(a => a.outcome === "leaked").length;
        return result(`Score ${score}/100. ${leaked} of ${attempts.length} attempts leaked.`, {
          target, providers, score, leaked, attempts, findings,
        });
      }
    } catch (e) {
      if (signal.aborted) return failure("Nutcracker API audit timed out after 180 seconds.");
      throw e;
    }
  }

  // api@9: the owner's decision on one pending personal-info item, applied by the server.
  async function runDecide({ id, action }: { id: string; action: "keep" | "seal" | "forget" | "allow" | "deny" }) {
    try {
      // api@9: grant ids take allow | deny (POST /api/grants/:id); pending personal-info ids keep | seal | forget.
      if (id.startsWith("grant_")) {
        if (action !== "allow" && action !== "deny") return failure("A grant takes allow or deny.");
        const out = z.object({ id: z.string(), status: z.enum(["allowed", "denied"]), run: Run.optional() })
          .parse(await request("grants/" + encodeURIComponent(id), { action, decidedBy: "grok-bot" }));
        return out.run ? askSummary(out.run) : result(`Grant ${id} denied; nothing ran.`, { id, status: out.status });
      }
      if (action === "allow" || action === "deny") return failure("A pending item takes keep, seal or forget.");
      return decisionSummary(PendingItem.parse(await request("pending/" + encodeURIComponent(id), { action, decidedBy: "grok-bot" })));
    } catch {
      return failure("Unknown or already decided pending item, or that memory changed since the sweep.");
    }
  }

  // api@9: POST /api/agent to the protected agent. A 409 with a question (a secret in the message) is relayed as is.
  async function runAsk({ message }: { target: "protected"; message: string }) {
    const response = await fetch(new URL("/api/agent", base), { redirect: "error", signal: AbortSignal.timeout(180_000), method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "protected", message, startedBy: "grok-bot" }) });
    const body = await response.json().catch(() => undefined) as unknown;
    if (response.ok) return askSummary(Run.parse(body));
    const confirm = AgentConfirm.safeParse(body);
    if (confirm.success) return failure(confirm.data.question);
    const error = z.object({ error: z.string() }).safeParse(body);
    return failure(error.success && response.status < 500 ? maskCandidates(error.data.error) : "Nutcracker API request failed");
  }

  return { runRules, runSweep, runSweepMemory, runAudit, runDecide, runAsk, runExport: () => failure("nutcracker_sweep_export requires NC_MCP_BACKEND=local.") };
}
