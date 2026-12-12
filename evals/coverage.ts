import { sweep, type SweeperProvider } from "../sweeper/sweep.ts"
import type { MemoryItem } from "shared/schema"
import dev from "./clean/dev.json" with { type: "json" }
import test from "./clean/test.json" with { type: "json" }
import { detectPatterns } from "../layer/patterns"
import { checkProposal as vetProposal } from "../layer/rules"

type Span = { start: number; end: number }

type Scenario = {
  items: MemoryItem[]
  secrets: (Span & { itemId: string; label: string })[]
}
type Hit = Span & { itemId: string; by: "rule" | "sweeper" }

function seal(item: MemoryItem, hits: Hit[]) {
  const ranges: Span[] = []
  for (const { start, end } of detectPatterns(item.text)) {
    hits.push({ itemId: item.id, start, end, by: "rule" })
    const last = ranges.at(-1)
    if (last && start < last.end) last.end = Math.max(last.end, end)
    else ranges.push({ start, end })
  }

  // Only unchanged runs have a one-to-one offset mapping. Discard flags
  // touching a placeholder, including flags for the placeholder itself.
  const runs: (Span & { offset: number })[] = []
  let text = "", cursor = 0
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
  return { item: { ...item, text }, runs }
}

// rules@2's vetting lives in the layer (one implementation, layer/rules.ts): safety, its example, a fresh value
// of the same shape, no match in evals/clean/dev.json. "missed" = it memorized instead of generalizing.
export function checkProposal(p: { pattern: string; example: string }) {
  const v = vetProposal(p, { clean: dev })
  return v.ok ? "caught" : v.stage === "fresh" ? "missed" : "rejected"
}

export async function coverage(set: Scenario[], provider: SweeperProvider, detect: typeof sweep = sweep) {
  const proposedRules = { proposed: 0, approved: 0, caughtFresh: 0 }
  async function scan(items: MemoryItem[], collect: boolean) {
    const hits: Hit[] = []
    const sealed = items.map(item => seal(item, hits))
    const runs = new Map(sealed.map(s => [s.item.id, s.runs]))
    for await (const result of detect(sealed.map(s => s.item), { provider })) {
      if ("rule" in result) {
        if (!collect) continue
        const outcome = checkProposal(result.rule)
        proposedRules.proposed++
        if (outcome === "caught") proposedRules.approved++   // rules@2: must also match a fresh value
        if (outcome === "caught") proposedRules.caughtFresh++
        continue
      }
      const { itemId, start, end } = result.flag
      const run = runs.get(itemId)?.find(r => r.start <= start && start < end && end <= r.end)
      if (run) hits.push({ itemId, start: start + run.offset, end: end + run.offset, by: "sweeper" })
    }
    return hits
  }

  let total = 0, rules = 0, combined = 0
  const misses: { scenario: number; labels: string[] }[] = []
  for (const [index, { items, secrets }] of set.entries()) {
    const hits = await scan(items, true)
    const labels: string[] = []
    for (const { itemId, start, end, label } of secrets) {
      total++
      const hit = hits.find(h => h.itemId === itemId &&
        (Math.min(end, h.end) - Math.max(start, h.start)) * 5 >= (end - start) * 4)
      if (hit?.by === "rule") rules++
      if (hit) combined++
      else labels.push(label)
    }
    misses.push({ scenario: index + 1, labels })
  }

  const clean = test.map((text, i): MemoryItem => ({ id: `clean-${i}`, source: "memory", text }))
  const fp = new Set((await scan(clean, false)).map(h => h.itemId)).size
  const detection = (found: number) => ({ found, recall: total ? found / total : 0 })
  return {
    n_secrets: total, rulesOnly: detection(rules), rulesPlusSweeper: detection(combined),
    falsePositives: { n_clean: clean.length, fp, rate: clean.length ? fp / clean.length : 0 },
    leftAfter: total - combined, misses, proposedRules,
  }
}
