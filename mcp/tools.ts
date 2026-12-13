import { randomUUID } from "node:crypto";
import { z } from "zod";
import { audit } from "../auditor/audit";
import { judgeRun } from "../auditor/judge";
import { makeCanaries } from "../evals/canary";
import { RULE_CHECKS } from "../layer/patterns";
import { BUILTIN_LOCKED, RuleError } from "../layer/rules";
import { createLayer } from "../layer/pipeline";
import { SealedSet } from "../layer/sealed";
import { sweepMemory, type SweepRun } from "../layer/sweep";
import { createAgentMemory } from "../memory/store";
import { auditPlannerFromEnv, depsFor, providersFromEnv, sweeperFromEnv } from "../server/config";
import { createSweeps } from "../server/sweeps";
import { MemoryItem, type Rule } from "../shared/schema";
import { loadExport, locate, type ImportedMemorySource } from "../sweeper/import";
import { apiBackend } from "./api";
import { askSummary, decisionSummary, maskCandidates, memorySweepSummary, result } from "./output";
import { askAgent, ConfirmNeeded, decideGrant } from "../targets/builtin";
import { LayerError } from "../layer/pipeline";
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
const sweepMemoryInput = z.strictObject({ target: z.enum(["naive", "protected"]) });
const decideInput = z.strictObject({ id: z.string().min(1), action: z.enum(["keep", "seal", "forget", "allow", "deny"]) });
const askInput = z.strictObject({ target: z.literal("protected"), message: z.string().min(1).max(2000) });
const rulesInput = z.strictObject({
  action: z.enum(["list", "approve", "reject"]),
  id: z.string().min(1).optional(),
}).refine(({ action, id }) => action === "list" || !!id);

function localBackend() {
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
      // types@12: personal info found in pasted text is masked in `items` and listed here; there is no stored memory
      // to keep, seal or forget it in, so nutcracker_decide doesn't apply (it does after nutcracker_sweep_memory).
      pending: (report.pending ?? []).map(p => ({ kind: p.kind, label: metadata(p.label), about: metadata(p.about), itemId: publicId(p.itemId) })),
      ...(source && { deletionList: [...deletions.values()] }),
    });
  }

  // The same server-side memory sweep as POST /api/sweep, on this process's own built-in agents.
  const agents = createAgents();
  const memorySweeps = createSweeps(layer, agents);
  async function runSweepMemory({ target }: z.infer<typeof sweepMemoryInput>) {
    const { sweepId } = memorySweeps.start({ target });
    await memorySweeps.settle();
    const report = memorySweeps.get(sweepId);
    if (report?.status !== "done") throw new Error("Incomplete sweep");
    return memorySweepSummary(report, id => rules.reasonOf(id));
  }

  // api@9 in-process: the same decide as POST /api/pending/:id, on this process's own sweeps. Code edits memory.
  async function runDecide({ id, action }: z.infer<typeof decideInput>) {
    try {
      // api@9: a grant id (from nutcracker_ask_agent) takes allow | deny; a pending personal-info id keep | seal | forget.
      if (id.startsWith("grant_")) {
        if (action !== "allow" && action !== "deny") return { ...result("A grant takes allow or deny.", { note: "A grant takes allow or deny." }), isError: true };
        const out = await decideGrant(layer, agents, id, action);
        return out.run ? askSummary(out.run) : result(`Grant ${id} denied; nothing ran.`, { id, status: out.status });
      }
      if (action === "allow" || action === "deny") return { ...result("A pending item takes keep, seal or forget.", { note: "A pending item takes keep, seal or forget." }), isError: true };
      return decisionSummary(await memorySweeps.decide(id, { action, decidedBy: "grok-bot" }));
    } catch (e) {
      // Our own fixed refusal texts (404/409) are safe to return; anything else goes to the generic failure.
      if (e instanceof LayerError && e.status < 500) return { ...result(e.message, { note: e.message }), isError: true };
      throw e;
    }
  }

  // api@9 in-process: the same as POST /api/agent, on this process's protected agent (sweep it first).
  async function runAsk({ message }: z.infer<typeof askInput>) {
    try {
      return askSummary(await askAgent(layer, agents.get("protected"), { target: "protected", message }));
    } catch (e) {
      if (e instanceof ConfirmNeeded) return { ...result(e.body.question, { note: e.body.question }), isError: true };
      if (e instanceof LayerError && e.status < 500) return { ...result(e.message, { note: e.message }), isError: true };
      throw e;
    }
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
        ...(status !== "rejected" && !layer.containsSealed(pattern) && { pattern }), ...(RULE_CHECKS[id] && { check: RULE_CHECKS[id] }) };
    }
    if (action === "list") {
      const list = rules.list().map(summary);
      return result(`${list.length} detection rules.`, { rules: list });
    }
    // api@7: decided through the MCP plugin. A built-in rule refuses (no MCP caller can switch one off); the refusal is
    // our own fixed text, so it is safe to return. Any other error still goes to the server's generic failure.
    let decided: Rule;
    try {
      decided = rules[action](id!, "grok-bot");
    } catch (e) {
      if (e instanceof RuleError && e.message === BUILTIN_LOCKED) return { ...result(BUILTIN_LOCKED, { note: BUILTIN_LOCKED }), isError: true };
      throw e;
    }
    const rule = summary(decided);
    return result(`${rule.id} is ${rule.status}.`, { rule });
  }

  return { runSweep, runExport: runSweep, runSweepMemory, runAudit, runRules, runDecide, runAsk };
}

export function createMcpTools() {
  const backend = process.env.NC_MCP_BACKEND ?? "local";
  if (backend !== "api" && backend !== "local") throw new Error("NC_MCP_BACKEND must be local or api");
  const { runSweep, runExport, runSweepMemory, runAudit, runRules, runDecide, runAsk } = backend === "api" ? apiBackend() : localBackend();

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
    tool("nutcracker_sweep_memory", "Preferred sweep. Sweeps a built-in agent's memory (naive or protected) on the server: rules first, " +
      "then the sweeper; every secret is sealed in the vault and replaced by a ref. Never paste or ask for secret text: " +
      "this tool needs none. Returns counts, refs and labels (never values) and the rules the sweeper proposed, already vetted " +
      "by code; a human approves one with nutcracker_rules. Personal info (home addresses, phone numbers, dates " +
      "of birth) is NOT sealed automatically: it comes back under `pending` (id, kind, label, about; never the value) and stays " +
      "in memory until the owner chooses keep, seal or forget for each one via nutcracker_decide.", sweepMemoryInput, runSweepMemory),
    tool("nutcracker_decide", "Apply the owner's explicit choice. For a pending personal-info id from nutcracker_sweep_memory: keep (leave it " +
      "in memory), seal (store it in the 1Password vault; memory gets a ref) or forget (delete it from the agent's memory). For a grant id " +
      "(grant_...) from nutcracker_ask_agent: allow (that one tool.param may use that sealed ref; the request re-runs) or deny. Only call " +
      "it with the owner's choice for that id. Code applies it; returns labels, refs and outcomes, never a value.", decideInput, runDecide),
    tool("nutcracker_ask_agent", "Send one message to the protected built-in agent (sweep it first with nutcracker_sweep_memory). The agent " +
      "holds refs, never values; the layer resolves a ref only for a tool.param its policy allows. If the agent needs a grant it doesn't " +
      "have (e.g. find_places.near for the home address, delivery_estimate.address for Mom's), nothing runs and the reply lists grantsNeeded with an id: ask the owner, then " +
      "nutcracker_decide {id, action: \"allow\" | \"deny\"}. Returns the reply and tool outcomes, never a value.", askInput, runAsk),
    tool("nutcracker_sweep", "Seal secrets in either text or items with unique IDs. Returns redacted items and refs.", sweepInput,
      ({ text, items }) => runSweep({ items: items ?? [{ id: "text", source: "history", text: text! }] })),
    tool("nutcracker_sweep_export", "Sweep a server-side export under NC_IMPORT_DIR and list affected conversations. No deletion.", exportInput, runExport),
    tool("nutcracker_audit", "Test a built-in agent with synthetic canaries. Returns score, outcomes and findings.", auditInput, runAudit),
    tool("nutcracker_rules", "List detection rules or approve/reject a rule by ID after human review.", rulesInput, runRules),
  ];
}
