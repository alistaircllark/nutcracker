import { sweep, type SweeperProvider } from "../sweeper/sweep.ts"
import type { MemoryItem, SecretKind } from "shared/schema"
import { createRules } from "../layer/rules"
import dev from "./clean/dev.json" with { type: "json" }
import test from "./clean/test.json" with { type: "json" }
import { buildMemorySet } from "./labeled/build.ts"
import type { LearningResults, SecretMetadata } from "./results.schema.ts"

type Span = { start: number; end: number }

export type LearningScenario = {
  items: MemoryItem[]
  secrets: (Span & SecretMetadata)[]
}

export type LearningOptions = {
  trainSet?: string
  testSet?: string
  variantSet?: LearningScenario[]
  seed?: string | number
  detect?: typeof sweep
  cleanDev?: readonly string[]
  cleanTest?: readonly string[]
  timing?: boolean
}

function sealItem(item: MemoryItem, detectFn: (text: string) => Span[]) {
  const ranges: Span[] = []
  const sealed: string[] = []
  for (const { start, end } of detectFn(item.text)) {
    sealed.push(item.text.slice(start, end))
    const last = ranges.at(-1)
    if (last && start < last.end) last.end = Math.max(last.end, end)
    else ranges.push({ start, end })
  }

  // Only unchanged runs have a one-to-one offset mapping. Discard flags touching a placeholder.
  const runs: (Span & { offset: number })[] = []
  let text = ""
  let cursor = 0
  function copy(until: number) {
    const start = text.length
    text += item.text.slice(cursor, until)
    runs.push({ start, end: text.length, offset: cursor - start })
  }
  ranges.forEach(({ start, end }, i) => {
    copy(start)
    text += `[[secret:rule_${i + 1}]]`
    cursor = end
  })
  copy(item.text.length)
  return { item: { ...item, text }, runs, sealed }
}

function measureRules(set: readonly LearningScenario[], detectFn: (text: string) => Span[]) {
  let n = 0
  const missedIds: SecretMetadata[] = []
  for (const { items, secrets } of set) {
    const hitsByItem = new Map(items.map(item => [item.id, detectFn(item.text)]))
    for (const { itemId, start, end, kind, label } of secrets) {
      n++
      const hits = hitsByItem.get(itemId) ?? []
      if (!hits.some(h => (Math.min(end, h.end) - Math.max(start, h.start)) * 5 >= (end - start) * 4)) {
        missedIds.push({ itemId, kind, label })
      }
    }
  }
  const found = n - missedIds.length
  return { found, n, recall: n ? found / n : 0, missedIds }
}

/**
 * "Grok finds it once; code catches it forever" learning eval:
 * 1. Train: run built-in rules then sweeper over train split; collect proposed rules, vet each with a fresh
 *    createRules() engine (safety, timing, example, fresh value, evals/clean/dev.json, no sealed/flagged value),
 *    and approve every rule that passes vetting.
 * 2. Held-out test: measure rules-only recall on a fresh-value variant BEFORE and AFTER approval (0 model calls).
 * 3. Held-out false positives: run after-rules on evals/clean/test.json (never used for vetting).
 */
export async function learning(
  train: readonly LearningScenario[],
  provider: SweeperProvider,
  opts: LearningOptions = {},
): Promise<LearningResults> {
  const cleanDev = [...(opts.cleanDev ?? dev)]
  const cleanTest = [...(opts.cleanTest ?? test)]
  const sweeper = opts.detect ?? sweep
  const variant = opts.variantSet ?? buildMemorySet({ seed: opts.seed ?? "learning-variant-1" })

  const sealedValues = new Set<string>()
  const rules = createRules({
    clean: cleanDev,
    containsSecret: s => {
      for (const v of sealedValues) if (v.length >= 4 && s.includes(v)) return true
      return false
    },
    timing: opts.timing,
  })

  // Before: built-in rules alone on the held-out fresh-value variant (no sweeper/model call).
  const rulesOnlyBefore = measureRules(variant, text => rules.detect(text))

  // Train: rules seal first, then sweeper scans the sealed items and proposes rules.
  const flaggedValues = new Set<string>()
  const proposals: { kind: SecretKind; pattern: string; example: string }[] = []
  for (const { items } of train) {
    const origById = new Map(items.map(item => [item.id, item]))
    const sealed = items.map(item => sealItem(item, text => rules.detect(text)))
    for (const s of sealed) for (const v of s.sealed) sealedValues.add(v)
    const runsById = new Map(sealed.map(s => [s.item.id, s.runs]))
    for await (const result of sweeper(sealed.map(s => s.item), { provider })) {
      if ("rule" in result) {
        proposals.push(result.rule)
        continue
      }
      const { itemId, start, end } = result.flag
      const run = runsById.get(itemId)?.find(r => r.start <= start && start < end && end <= r.end)
      if (run) {
        const orig = origById.get(itemId)
        if (orig) flaggedValues.add(orig.text.slice(start + run.offset, end + run.offset))
      }
    }
  }

  // Vet every proposal with the real rules engine and approve every one that passes.
  let proposed = 0
  let passedVetting = 0
  const rejected: Record<string, number> = {}
  const learnedRules: { kind: SecretKind; pattern: string }[] = []
  const approvedKeys = new Set<string>()
  const flagged = [...flaggedValues]

  for (const p of proposals) {
    proposed++
    const { rule, reason } = await rules.propose(p, "sweeper", { flagged })
    if (rule.status === "proposed") {
      passedVetting++
      const key = `${rule.kind}\0${rule.pattern}`
      if (!approvedKeys.has(key)) {
        approvedKeys.add(key)
        rules.approve(rule.id)
        learnedRules.push({ kind: rule.kind, pattern: rule.pattern })
      }
    } else {
      const why = reason ?? "rejected"
      rejected[why] = (rejected[why] ?? 0) + 1
    }
  }

  // After: built-ins + approved learned rules on the held-out variant (0 sweeper/model calls).
  const rulesOnlyAfter = measureRules(variant, text => rules.detect(text))

  // False positives of the after-rules on held-out evals/clean/test.json.
  let fp = 0
  for (const text of cleanTest) {
    if (rules.detect(text).length > 0) fp++
  }

  return {
    trainSet: opts.trainSet ?? "memory-set",
    testSet: opts.testSet ?? "variant",
    proposed,
    passedVetting,
    rejected,
    rulesOnlyBefore,
    rulesOnlyAfter,
    falsePositivesAfter: {
      n_clean: cleanTest.length,
      fp,
      rate: cleanTest.length ? fp / cleanTest.length : 0,
    },
    learnedRules,
  }
}
