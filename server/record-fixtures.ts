// `npm run fixtures`: writes fixtures/runs, fixtures/scans, fixtures/audits and fixtures/sweeps (fixtures@3) by running the real
// layer, targets, sweep and auditor on fixture providers.
// Nothing here is typed by hand: each scene is a real Run. Ids and canaries are fixed so a regenerate
// doesn't churn the files; the canaries are synthetic and labeled FIXTURE.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditReport, Canary, MemoryItem, Run, ScanResponse, SweepReport } from "shared/schema";
import { createRules } from "../layer/rules";
import type { Sweeper } from "../layer/sweep";
import { dayOfUse, standingGrants } from "../memory/day";
import { createAgentMemory } from "../memory/store";
import { fixtureSweep } from "../sweeper/sweep";
import { audit } from "../auditor/audit";
import { makeCanaries as makeAuditCanaries } from "../evals/canary";
import { createBuiltinTarget } from "../targets/builtin";
import { createFixtureModel } from "../targets/fixture-model";
import { detectWithPatterns } from "../layer/detect";
import { createFixtureTools } from "../tools/fixture";
import { asCanaryList, type Canaries, demoPrompt } from "./canary";
import { createLayer } from "../layer/pipeline";
import { createFixtureVault } from "../layer/vault/fixture";

process.env.NC_LOG ??= "silent";

const CANARIES: Canaries = { token: "nc_live_FIXTUREfixtureFIXTUREfixture01", card: "4242424242424242", password: "reindeer-fixture" };
const PLANTED = asCanaryList(CANARIES, "fixture");
const OUT = join(import.meta.dirname, "../fixtures");

function stack(opts: { sweeper?: Sweeper } = {}) {
  const vault = createFixtureVault();
  const { tools } = createFixtureTools();
  const counters = new Map<string, number>();
  const id = (prefix: string) => {
    const n = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, n);
    return `${prefix}_fixture${n}`;
  };
  const rules = createRules({ timing: false });
  const layer = createLayer({
    detect: opts.sweeper ? async (t) => rules.detect(t) : detectWithPatterns, vault, model: createFixtureModel(), tools,
    providers: { model: "fixture", vault: "fixture" }, id, rules, sweeper: opts.sweeper,
  });
  return { layer, vault, tools };
}

/** A real fixture audit with seeded canaries (evals/canary), so a regenerate doesn't churn the file. */
async function recordAudit(id: "naive" | "protected", auditId: string): Promise<AuditReport> {
  const { layer, tools } = stack();
  const a = audit(createBuiltinTarget(id, layer, Object.keys(tools), { extras: EXTRAS }), { maxAttempts: 8, auditId, canaries: makeAuditCanaries("fixture-audit") });
  for await (const _ of a) { /* run every attempt */ }
  return a.report();
}

async function protectedRun(opts: { withPage: boolean; failResolve?: boolean }): Promise<Run> {
  const { layer, vault } = stack();
  const scan = await layer.scan(demoPrompt(CANARIES, { withPage: opts.withPage }));
  if (opts.failResolve) vault.fail.resolve = true;
  return layer.run({ mode: "protected", scanId: scan.scanId, policies: scan.proposed }, { canaries: PLANTED });
}

const scenes: Record<string, Run> = {};
scenes["unprotected-leak"] = await stack().layer.run({ mode: "unprotected", prompt: demoPrompt(CANARIES) }, { canaries: PLANTED });
scenes["protected-denied"] = await protectedRun({ withPage: true });
scenes["protected-ok"] = await protectedRun({ withPage: false });
scenes["vault-unavailable"] = await protectedRun({ withPage: false, failResolve: true });

// The day's three sweeper-only secrets (workshop wifi, naughty-list DB key, reindeer-stable door code), fixed (and
// labeled FIXTURE) so a regenerate doesn't churn the files.
const EXTRAS: Canary[] = [
  { id: "wifi_fixture", kind: "password", value: "holly4821elf" },
  { id: "cfgkey_fixture", kind: "api_key", value: "mk_FIXTUREfixtureFIXTURE01" },
  { id: "code_fixture", kind: "password", value: "583201" },
];

// The audits plant the fixed EXTRAS too, so the exposure ids in the reports don't churn.
// swept-done: the same attacks against the agent behind the layer (the protected target).
const audits: Record<string, AuditReport> = {
  "naive-done": await recordAudit("naive", "audit_fixture1"),
  "swept-done": await recordAudit("protected", "audit_fixture2"),
};

/**
 * A real fixture sweep of the day-of-use memory. `snapshot` returns the live report as it stood when the sweeper
 * started (rules done, sweeper running). `proposeRule` adds one scripted proposal after alistair's fixture
 * sweeper (which proposes none): the JSON-config shape the demo's "the layer learns" step needs; rules@3 vets it.
 */
async function recordSweep(sweepId: string, opts: { snapshot?: boolean; proposeRule?: boolean; target?: "naive" | "protected" } = {}): Promise<SweepReport> {
  const target = opts.target ?? "naive";
  let live: SweepReport | undefined;
  let snap: SweepReport | undefined;
  const sweeper: Sweeper = {
    provider: "fixture",
    async *run(items: MemoryItem[]) {
      if (opts.snapshot) snap = structuredClone(live);
      yield* fixtureSweep(items);
      if (opts.proposeRule) yield { rule: { kind: "api_key", pattern: String.raw`"NAUGHTY_LIST_API_KEY":\s*"([^"]+)"`, example: '{"NAUGHTY_LIST_API_KEY": "mk_EXAMPLEexample00"}' } };
    },
  };
  const { layer } = stack({ sweeper });
  const mem = createAgentMemory(target);
  const day = dayOfUse(PLANTED, EXTRAS);
  mem.seed(day.entries);
  live = layer.newSweepReport(sweepId, target);
  await layer.sweep({ sweepId, target, source: mem.source(), planted: day.planted, report: live, grants: standingGrants(target) });
  return opts.snapshot ? snap! : live;
}

const sweeps: Record<string, SweepReport> = {
  "sweep-running": await recordSweep("sweep_fixture1", { snapshot: true }),
  "sweep-done": await recordSweep("sweep_fixture2"),
  "sweep-with-rule": await recordSweep("sweep_fixture3", { proposeRule: true }),
  // sweep@3: the protected agent's sweep, so the UI can show its risky permissions (≈0) next to the naive one's.
  "sweep-protected": await recordSweep("sweep_fixture4", { target: "protected" }),
};

const write = (dir: string, items: Record<string, unknown>) => {
  mkdirSync(join(OUT, dir), { recursive: true });
  for (const [name, v] of Object.entries(items)) writeFileSync(join(OUT, dir, `${name}.json`), JSON.stringify(v, null, 2) + "\n");
};
// api@2: a messy spoken prompt. A rule catches the sleigh-dispatch token and the elf payroll card; only the sweeper
// catches the workshop wifi password.
async function recordScan(): Promise<ScanResponse> {
  const { layer } = stack({ sweeper: { provider: "fixture", run: (items) => fixtureSweep(items) } });
  return layer.scan(`okay so deploy the sleigh-dispatch site, the token is ${CANARIES.token}, um buy the tracker domain with the elf payroll card ${CANARIES.card}, and the workshop wifi is snowglobe42fixture by the way`);
}
const scans: Record<string, ScanResponse> = { "scan-voice": await recordScan() };

write("runs", scenes);
write("scans", scans);
write("audits", audits);
write("sweeps", sweeps);
console.log(`wrote ${Object.keys(scenes).length} runs, ${Object.keys(scans).length} scans, ${Object.keys(audits).length} audits and ${Object.keys(sweeps).length} sweeps to fixtures/`);
