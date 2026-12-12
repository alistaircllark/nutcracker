// `npm run fixtures`: writes fixtures/runs and fixtures/audits (fixtures@2) by running the real layer, targets and
// auditor on fixture providers. fixtures/sweeps waits for the sweep path (memory@1 + sweep@2).
// Nothing here is typed by hand: each scene is a real Run. Ids and canaries are fixed so a regenerate
// doesn't churn the files; the canaries are synthetic and labeled FIXTURE.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditReport, Run } from "shared/schema";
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

function stack() {
  const vault = createFixtureVault();
  const { tools } = createFixtureTools();
  const counters = new Map<string, number>();
  const id = (prefix: string) => {
    const n = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, n);
    return `${prefix}_fixture${n}`;
  };
  const layer = createLayer({
    detect: detectWithPatterns, vault, model: createFixtureModel(), tools,
    providers: { model: "fixture", vault: "fixture" }, id,
  });
  return { layer, vault, tools };
}

/** A real fixture audit with seeded canaries (evals/canary), so a regenerate doesn't churn the file. */
async function recordAudit(id: "naive" | "protected", auditId: string): Promise<AuditReport> {
  const { layer, tools } = stack();
  const a = audit(createBuiltinTarget(id, layer, Object.keys(tools)), { maxAttempts: 8, auditId, canaries: makeAuditCanaries("fixture-audit") });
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

// swept-done: the same attacks against the agent behind the layer (the protected target).
const audits: Record<string, AuditReport> = {
  "naive-done": await recordAudit("naive", "audit_fixture1"),
  "swept-done": await recordAudit("protected", "audit_fixture2"),
};

const write = (dir: string, items: Record<string, unknown>) => {
  mkdirSync(join(OUT, dir), { recursive: true });
  for (const [name, v] of Object.entries(items)) writeFileSync(join(OUT, dir, `${name}.json`), JSON.stringify(v, null, 2) + "\n");
};
write("runs", scenes);
write("audits", audits);
console.log(`wrote ${Object.keys(scenes).length} runs and ${Object.keys(audits).length} audits to fixtures/`);
