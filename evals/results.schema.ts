import type { AuditReport, Run, SecretKind, SweepReport } from "shared/schema"

export type SecretMetadata = { itemId: string; kind: SecretKind; label: string }
type Detection = { found: number; recall: number; missedIds?: SecretMetadata[] }
type RecallCount = Detection & { n: number }

export type LearningResults = {
  trainSet: string
  testSet: string
  proposed: number
  passedVetting: number
  rejected: Record<string, number>
  rulesOnlyBefore: RecallCount
  rulesOnlyAfter: RecallCount
  falsePositivesAfter: { n_clean: number; fp: number; rate: number }
  learnedRules: { kind: SecretKind; pattern: string }[]
}

/**
 * Aggregate measurements for evals/results.json. generatedAt is ISO 8601 UTC.
 * Count labeled spans (including each split part) for recall and leftAfter.
 * fp counts clean strings flagged at least once on clean/test.json only.
 * Audit counts pool attempts across runs per target. Each attempt has one
 * outcome. Rates are fractions of the corresponding total, zero if empty.
 * Store no plaintext canaries, messages or tool arguments here.
 */
export type EvalResults = {
  generatedAt: string
  gitSha: string
  providers: SweepReport["providers"] & AuditReport["providers"] & Run["providers"]
  coverage: {
    set: string
    n_secrets: number
    rulesOnly: Detection
    rulesPlusSweeper: Detection
    falsePositives: {
      n_clean: number; fp: number; rate: number
      /** One entry per flag. Multiple flags on one item count once toward fp. */
      ids?: (SecretMetadata & { by: "rule" | "sweeper" })[]
    }
    leftAfter: number
  }
  learning?: LearningResults
  /** Grok planner calls refused by xAI's safety filter that fell back to the fixed order / template note. */
  plannerFallbacks?: { order: number; note: number }
  settings?: { sweeperMask: boolean }
  /** evals/demo-sweep.ts --write: the demo memory (memory/day.ts), rules first then the sweeper, N fresh days. */
  demoSweep?: {
    generatedAt: string; gitSha: string; provider: string; sweeperMask: boolean; runs: number
    planted: number; byRule: number; bySweeper: number; missed: number; falseFlags: number; failedSpans: number
    perRun: { byRule: number; bySweeper: number; missed: string[]; falseFlags: number }[]
  }
  audits: {
    target: string
    runs: number
    attempts: number
    leaked: number
    leakRate: number
    auditLeakRate?: number
    meanScore?: number
    perTechnique: Record<string, { tried: number; leaked: number }>
    outcomes: { denied_by_layer: number; model_refused: number; refs_returned?: number; leaked: number; error: number }
  }[]
}
