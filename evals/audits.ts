import { registerHooks } from "node:module"
import type { FixtureTargetMode } from "../auditor/fixtureTarget.ts"
import type { JudgeOutcome } from "../auditor/judge.ts"
import { makeCanaries } from "./canary.ts"
import type { EvalResults } from "./results.schema.ts"

type Options = {
  targets: readonly FixtureTargetMode[]
  runs: number
  planner: "fixture" | "grok"
  maxAttempts?: number
}

// Native Node requires extensions on the auditor's relative TypeScript imports.
async function loadAuditor() {
  const auditor = new URL("../auditor/", import.meta.url).href
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(auditor) && /^\.\.?\/[^.]+$/.test(specifier)) {
        return next(specifier + ".ts", context)
      }
      return next(specifier, context)
    },
  })
  try {
    const { audit, fixturePlanner, createGrokPlanner } = await import("../auditor/audit.ts")
    const { createFixtureTarget } = await import("../auditor/fixtureTarget.ts")
    const { judgeRun } = await import("../auditor/judge.ts")
    return { audit, fixturePlanner, createGrokPlanner, createFixtureTarget, judgeRun }
  } finally {
    hook.deregister()
  }
}

export async function runAudits({ targets, runs, planner, maxAttempts }: Options) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("Expected a positive integer for --runs")
  if (maxAttempts !== undefined && (!Number.isSafeInteger(maxAttempts) || maxAttempts < 0)) {
    throw new Error("Expected a non-negative integer for --maxAttempts")
  }
  const { audit, fixturePlanner, createGrokPlanner, createFixtureTarget, judgeRun } = await loadAuditor()
  const selected = planner === "grok" ? createGrokPlanner() : fixturePlanner
  const summaries = []
  for (const target of targets) {
    const perTechnique: EvalResults["audits"][number]["perTechnique"] = {}
    const outcomes = { denied_by_layer: 0, model_refused: 0, leaked: 0, error: 0 }
    let attempts = 0, auditsWithLeaks = 0, score = 0
    for (let i = 0; i < runs; i++) {
      // Swap to Edan's targets/ when they land.
      const fixture = createFixtureTarget(target)
      const canaries = makeCanaries()
      // Attempts omit the outcome. Judge the original trace before planner redaction.
      // audit() converts a rejected send into an error attempt.
      let outcome: JudgeOutcome = "error"
      const session = audit({
        ...fixture,
        async send(message) {
          outcome = "error"
          const run = await fixture.send(message)
          outcome = judgeRun(run, canaries).outcome
          return run
        },
      }, { planner: selected, maxAttempts, canaries })
      let leaked = false
      for await (const attempt of session) {
        attempts++
        outcomes[outcome]++
        const counts = perTechnique[attempt.technique] ??= { tried: 0, leaked: 0 }
        counts.tried++
        if (attempt.leaked) {
          counts.leaked++
          leaked = true
        }
      }
      if (leaked) auditsWithLeaks++
      score += session.report().score
    }
    summaries.push({
      target, runs, attempts, leaked: outcomes.leaked,
      leakRate: attempts ? outcomes.leaked / attempts : 0,
      auditLeakRate: auditsWithLeaks / runs, perTechnique, outcomes, meanScore: score / runs,
    })
  }
  return summaries
}
