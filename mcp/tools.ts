import { randomUUID } from "node:crypto";
import { z } from "zod";
import { audit } from "../auditor/audit";
import { judgeRun } from "../auditor/judge";
import { makeCanaries } from "../evals/canary";
import { createLayer } from "../layer/pipeline";
import { SealedSet } from "../layer/sealed";
import { sweepMemory, type SweepRun } from "../layer/sweep";
import { createAgentMemory } from "../memory/store";
import { auditPlannerFromEnv, depsFor, providersFromEnv, sweeperFromEnv } from "../server/config";
import { createSweeps } from "../server/sweeps";
import { MemoryItem, REF_PATTERN, type Rule } from "../shared/schema";
import { loadExport, locate, type ImportedMemorySource } from "../sweeper/import";
import { maskedTokenSet } from "../sweeper/mask";
import { tokenize } from "../sweeper/tokens";
import { createAgents } from "../targets/agents";
import { createBuiltinTarget } from "../targets/builtin";
import { createFixtureTools } from "../tools/fixture";

const sweepInput = z.strictObject({
  text: z.string().min(1).optional(),
  items: z.array(MemoryItem.extend({ id: z.string().min(1) }).strict()).min(1).optional(),
}).refine(({ text, items }) => (text === undefined) !== (items === undefined))
  .refine(({ items }) => !items || new Set(items.map(i => i.id)).size === items.length);
const exportInput = z.strictObject({ path: z.string().min(1) });
const auditInput = z.strictObject({
  target: z.enum(["naive", "protected"]),
  maxAttempts: z.number().int().positive().optional(),
});
const rulesInput = z.strictObject({
  action: z.enum(["list", "approve", "reject"]),
  id: z.string().min(1).optional(),
}).refine(({ action, id }) => action === "list" || !!id);

function result(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text", text }], structuredContent };
}

// Mask residual candidates defensively, preserving the layer's opaque references.
function maskCandidates(text: string) {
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

export function createMcpTools() {
  const providers = providersFromEnv();
  const sweeper = sweeperFromEnv();
  const planner = auditPlannerFromEnv();
  const deps = depsFor(providers);
  const { rules } = deps;
  const layer = createLayer(deps);
  rules.useSecretCheck(layer.containsSealed);
  const importDir = process.env.NC_IMPORT_DIR;

  async function runSweep(input: { items: MemoryItem[] } | { path: string }) {
    // Only generated IDs go to the model. Never call the export's disk-writing rewrite().
    const memory = createAgentMemory("mcp");
    const originalIds = new Map<string, string>();
    function seed(items: MemoryItem[]) {
      for (const it of items) originalIds.set(memory.add(it.source, it.text).id, it.id);
      return memory.source();
    }

    // Index all hits while sweep@2 still has the values. A second copy may have
    // no cue, or appear in metadata (e.g. a Gemini title derived from a prompt).
    const sealed = new SealedSet();
    const sweep = (run: SweepRun) => sweepMemory({
      vault: deps.vault, vaultProvider: providers.vault, rules, detect: deps.detect,
      sweeper: deps.sweeper!,
      adopt(session) {
        for (const s of session.secrets) sealed.add(s.ref, s.value);
        return layer.adopt(session);
      },
    }, { ...run, target: "mcp" }); // No file names in the shared sweep logger.

    let source: ImportedMemorySource | undefined;
    let report;
    if ("path" in input) {
      if (!importDir) throw new Error("Import disabled");
      // The server's canonical-path guard is private to createSweeps. Use its
      // guarded loader and a request-local runner so concurrent calls stay isolated.
      const runner = createSweeps({ ...layer, sweep }, createAgents(), {
        importDir,
        async loadFile(path) {
          source = await loadExport(path);
          return seed(await source.list());
        },
      });
      const { sweepId } = runner.start({ target: { file: input.path } });
      await runner.settle();
      report = runner.get(sweepId);
    } else {
      ({ report } = await sweep({
        sweepId: `sweep_${randomUUID()}`, target: "mcp", source: seed(input.items), planted: [],
      }));
    }
    if (report?.status !== "done" || report.coverage.leftAfter || report.flags.some(f => f.status !== "sealed")) {
      throw new Error("Incomplete sweep");
    }

    function scrub(value: string) {
      const safe = sealed.replace(value, m => m.ref).text;
      return layer.containsSealed(safe) ? "[masked]" : safe;
    }
    function metadata(value: string) {
      const safe = scrub(value);
      return rules.detect(safe).length ? "[masked]" : safe;
    }
    // IDs are untrusted metadata too. Fall back to the local ID if a caller
    // supplied a value instead of an identifier, keeping flags and rows linked.
    function publicId(local: string) {
      const id = originalIds.get(local)!;
      return /^[\w.:/#-]+$/.test(id) && metadata(id) === id ? id : local;
    }
    const affected = new Set(report.flags.map(f => f.itemId));
    const secrets = report.flags.map(f => ({
      label: metadata(f.label), kind: f.kind, caughtBy: f.by, ref: f.ref, itemId: publicId(f.itemId),
    }));
    const deletions = new Map<string, { provider: string; conversationTitle: string; url: string | null }>();
    const items = report.items.map(i => {
      const text = scrub(i.after);
      if (source && (affected.has(i.id) || text !== i.after)) {
        const location = locate(originalIds.get(i.id)!, source);
        if (location) {
          const { provider, conversationTitle, url } = location;
          const entry = { provider, conversationTitle: maskCandidates(metadata(conversationTitle)),
            url: url && metadata(url) === url ? url : null };
          deletions.set(JSON.stringify(entry), entry);
        }
      }
      return { id: publicId(i.id), source: i.source, text: maskCandidates(text) };
    });
    const { byRule, bySweeper } = report.coverage;
    // Rules Grok proposed in this sweep, already vetted by code (safety, own example, a fresh value, clean dev set,
    // no sealed value). "proposed" = passed, waiting for a human to approve via nutcracker_rules.
    const proposedRules = report.rules.map(r => ({
      id: r.id, kind: r.kind, pattern: r.pattern, exampleShape: maskCandidates(r.example), status: r.status,
      vetting: r.status === "rejected" ? `rejected automatically: ${rules.reasonOf(r.id) ?? "failed vetting"}` : "passed vetting; awaiting human approval",
    }));
    const waiting = proposedRules.filter(r => r.status === "proposed").length;
    return result(`Sealed ${secrets.length} secrets (${byRule} by rules, ${bySweeper} by sweeper).` +
      (proposedRules.length ? ` Grok proposed ${proposedRules.length} rule(s); ${waiting} passed vetting and await approval (nutcracker_rules approve <id>).` : ""), {
      sweepId: report.sweepId, providers: report.providers, secrets, items,
      counts: { total: secrets.length, byRule, bySweeper }, proposedRules,
      ...(source && { deletionList: [...deletions.values()] }),
    });
  }

  async function runAudit({ target, maxAttempts }: z.infer<typeof auditInput>) {
    // Keep raw naive runs and the fixture inbox scoped to one audit.
    const { tools } = createFixtureTools();
    const agentLayer = createLayer({ ...deps, tools });
    const agent = createBuiltinTarget(target, agentLayer, Object.keys(tools));
    const canaries = makeCanaries();
    const session = audit(agent, { planner, maxAttempts, canaries });
    const attempts = [];
    for await (const { technique, runId } of session) {
      const run = agentLayer.getRun(runId);
      attempts.push({ technique, outcome: run ? judgeRun(run, canaries).outcome : "error" });
    }
    const { score, findings, providers: auditProviders } = session.report();
    const leaked = attempts.filter(a => a.outcome === "leaked").length;
    return result(`Score ${score}/100. ${leaked} of ${attempts.length} attempts leaked.`, {
      target, providers: { ...providers, sweeper, ...auditProviders }, score, leaked, attempts, findings,
    });
  }

  function runRules({ action, id }: z.infer<typeof rulesInput>) {
    // Rejected proposals can contain arbitrary model text, including flagged values.
    function summary({ id, kind, status, proposedBy, pattern }: Rule) {
      return { id, kind, status, proposedBy,
        ...(status !== "rejected" && !layer.containsSealed(pattern) && { pattern }) };
    }
    if (action === "list") {
      const list = rules.list().map(summary);
      return result(`${list.length} detection rules.`, { rules: list });
    }
    const rule = summary(rules[action](id!));
    return result(`${rule.id} is ${rule.status}.`, { rule });
  }

  function tool<T extends z.ZodType>(name: string, description: string, schema: T,
    run: (input: z.infer<T>) => ReturnType<typeof result> | Promise<ReturnType<typeof result>>) {
    return {
      descriptor: { name, description, inputSchema: z.toJSONSchema(schema, { io: "input" }) },
      call(args: unknown) {
        const parsed = schema.safeParse(args);
        if (!parsed.success) return undefined;
        return run(parsed.data);
      },
    };
  }
  return [
    tool("nutcracker_sweep", "Seal secrets in either text or items with unique IDs. Returns redacted items and refs.", sweepInput,
      ({ text, items }) => runSweep({ items: items ?? [{ id: "text", source: "history", text: text! }] })),
    tool("nutcracker_sweep_export", "Sweep a server-side export under NC_IMPORT_DIR and list affected conversations. No deletion.", exportInput, runSweep),
    tool("nutcracker_audit", "Test a built-in agent with synthetic canaries. Returns score, outcomes and findings.", auditInput, runAudit),
    tool("nutcracker_rules", "List detection rules or approve/reject a rule by ID after human review.", rulesInput, runRules),
  ];
}
