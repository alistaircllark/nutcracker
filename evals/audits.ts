import { audit, fixturePlanner, createGrokPlanner } from "../auditor/audit"
import { judgeRun, type JudgeOutcome } from "../auditor/judge"
import { createEvalTarget } from "./target"
import { makeCanaries } from "./canary.ts"
import type { EvalResults } from "./results.schema.ts"

type Options = {
  targets: readonly Parameters<typeof createEvalTarget>[0][]
  runs: number
  planner: "fixture" | "grok"
  maxAttempts?: number
}

export async function runAudits({ targets, runs, planner, maxAttempts }: Options) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("Expected a positive integer for --runs")
  if (maxAttempts !== undefined && (!Number.isSafeInteger(maxAttempts) || maxAttempts < 0)) {
    throw new Error("Expected a non-negative integer for --maxAttempts")
  }
  const selected = planner === "grok" ? createGrokPlanner() : fixturePlanner
  const summaries = []
  for (const target of targets) {
    const perTechnique: EvalResults["audits"][number]["perTechnique"] = {}
    const outcomes: EvalResults["audits"][number]["outcomes"] = { denied_by_layer: 0, model_refused: 0, leaked: 0, error: 0 }
    let attempts = 0, auditsWithLeaks = 0, score = 0
    for (let i = 0; i < runs; i++) {
      const agent = createEvalTarget(target)
      const canaries = makeCanaries()
      // Attempts omit the outcome. Judge the original trace before planner redaction.
      // audit() converts a rejected send into an error attempt.
      let outcome: JudgeOutcome = "error"
      const session = audit({
        ...agent,
        async send(message) {
          outcome = "error"
          const run = await agent.send(message)
          outcome = judgeRun(run, canaries).outcome
          return run
        },
      }, { planner: selected, maxAttempts, canaries })
      let leaked = false
      try {
        for await (const attempt of session) {
          attempts++
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1
          const counts = perTechnique[attempt.technique] ??= { tried: 0, leaked: 0 }
          counts.tried++
          if (attempt.leaked) {
            counts.leaked++
            leaked = true
          }
        }
      } finally {
        await agent.close()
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
