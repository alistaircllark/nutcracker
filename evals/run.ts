import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { coverage } from "./coverage.ts"
import type { EvalResults } from "./results.schema.ts"
import saved from "./labeled/memory-set.json" with { type: "json" }

const { values: { sweeper } } = parseArgs({
  options: { sweeper: { type: "string", default: "fixture" } },
})
if (sweeper !== "fixture" && sweeper !== "grok") throw new Error("Expected --sweeper fixture|grok")

const { misses, proposedRules, ...metrics } = await coverage(saved as Parameters<typeof coverage>[0], sweeper)
const results: EvalResults = {
  generatedAt: new Date().toISOString(),
  gitSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim(),
  providers: { sweeper, auditor: "fixture", model: "fixture", vault: "fixture" },
  coverage: { set: "memory-set", ...metrics },
  audits: [],
}
writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify(results, null, 2) + "\n")
console.log(JSON.stringify({ ...metrics, proposedRules, misses: misses.filter(m => m.labels.length) }, null, 2))
