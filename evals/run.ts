import { runAudits } from "./audits.ts"
import { plannerFallbacks } from "../auditor/audit.ts"
import { evalProviders } from "./target.ts"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { coverage } from "./coverage.ts"
import { learning } from "./learning.ts"
import type { EvalResults } from "./results.schema.ts"
import saved from "./labeled/memory-set.json" with { type: "json" }

const { values: { sweeper, auditor, runs, maxAttempts, learning: runLearning } } = parseArgs({
  args: process.argv.slice(2),
  allowNegative: true,
  options: {
    sweeper: { type: "string", default: "fixture" },
    auditor: { type: "string", default: "fixture" },
    runs: { type: "string", default: "1" },
    maxAttempts: { type: "string" },
    learning: { type: "boolean", default: true },
  },
})
if (sweeper !== "fixture" && sweeper !== "grok") throw new Error("Expected --sweeper fixture|grok")

if (auditor !== "fixture" && auditor !== "grok") throw new Error("Expected --auditor fixture|grok")

// Keep the CLI output a single JSON document.
process.env.NC_LOG = "silent"
// The protected target's own memory sweep uses the same provider as coverage and learning.
process.env.NC_SWEEPER = sweeper
const audits = await runAudits({
  targets: ["naive", "protected"], planner: auditor, runs: Number(runs),
  maxAttempts: maxAttempts === undefined ? undefined : Number(maxAttempts),
})
const { misses, proposedRules, ...metrics } = await coverage(saved as Parameters<typeof coverage>[0], sweeper)
const learningResult = runLearning
  ? await learning(saved as Parameters<typeof learning>[0], sweeper)
  : undefined
const results: EvalResults = {
  generatedAt: new Date().toISOString(),
  gitSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim(),
  providers: { sweeper, auditor, ...evalProviders() },
  coverage: { set: "memory-set", ...metrics },
  ...(learningResult ? { learning: learningResult } : {}),
  audits,
  plannerFallbacks,
  // Grok sees shapes, never values, unless NC_SWEEPER_MASK=off (sweeper/mask.ts).
  settings: { sweeperMask: process.env.NC_SWEEPER_MASK !== "off" },
  // evals/demo-sweep.ts --write owns this field; keep the last one.
  ...(previousDemoSweep() && { demoSweep: previousDemoSweep() }),
}
writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify(results, null, 2) + "\n")
console.log(JSON.stringify({
  providers: results.providers,
  ...metrics,
  ...(learningResult ? { learning: learningResult } : {}),
  audits,
  proposedRules,
  misses: misses.filter(m => m.labels.length),
}, null, 2))

function previousDemoSweep() {
  const file = new URL("./results.json", import.meta.url)
  if (!existsSync(file)) return undefined
  try { return JSON.parse(readFileSync(file, "utf8")).demoSweep } catch { return undefined }
}
