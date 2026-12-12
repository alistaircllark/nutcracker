import { registerHooks } from "node:module"
import type { sweep, SweeperProvider } from "../sweeper/sweep.ts"
import type { MemoryItem } from "../sweeper/types3.ts"
import dev from "./clean/dev.json" with { type: "json" }
import test from "./clean/test.json" with { type: "json" }
import { applyRules, type Span } from "./_rules-stub.ts"

type Scenario = {
  items: MemoryItem[]
  secrets: (Span & { itemId: string; label: string })[]
}
type Hit = Span & { itemId: string; by: "rule" | "sweeper" }

// Native Node needs the extension on the sweeper's relative tokens import.
async function loadSweep() {
  const parent = new URL("../sweeper/sweep.ts", import.meta.url).href
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(context.parentURL === parent && specifier === "./tokens" ? "./tokens.ts" : specifier, context)
    },
  })
  try {
    return (await import("../sweeper/sweep.ts")).sweep
  } finally {
    hook.deregister()
  }
}

function seal(item: MemoryItem, hits: Hit[]) {
  const ranges: Span[] = []
  for (const { start, end } of applyRules(item.text)) {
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

export function checkProposal({ pattern, example }: { pattern: string; example: string }) {
  let regex: RegExp
  try { regex = new RegExp(pattern, "d") } catch { return "rejected" }
  const match = regex.exec(example)
  if (!match?.[1] || dev.some(text => regex.test(text))) return "rejected"
  const [start, end] = match.indices![1]!
  const fresh = match[1].replace(/[a-zA-Z0-9]/g, c =>
    c === "9" ? "0" : c === "z" ? "a" : c === "Z" ? "A" : String.fromCharCode(c.charCodeAt(0) + 1))
  const variant = example.slice(0, start) + fresh + example.slice(end)
  const next = regex.exec(variant)
  return fresh !== match[1] && next?.indices?.[1]?.[0] === start && next![1] === fresh ? "caught" : "missed"
}

export async function coverage(set: Scenario[], provider: SweeperProvider, sweepImpl?: typeof sweep) {
  const detect = sweepImpl ?? await loadSweep()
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
