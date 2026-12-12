import { expect, expectTypeOf, it } from "vitest"
import { memorySet, expectedValues } from "./labeled/build"
import saved from "./labeled/memory-set.json"
import dev from "./clean/dev.json"
import test from "./clean/test.json"
import type { EvalResults } from "./results.schema"

it("rebuilds the checked-in corpus with exact, non-overlapping UTF-16 spans", () => {
  expect(saved).toEqual(memorySet)
  expect(saved).toHaveLength(12)
  const ids = saved.flatMap(s => s.items.map(item => item.id))
  expect(ids).toHaveLength(60)
  expect(new Set(ids).size).toBe(ids.length)
  let index = 0
  for (const { items, secrets } of saved) {
    const ends = new Map<string, number>()
    for (const { itemId, start, end, label, catchableByRule, kind } of secrets) {
      const { text } = items.find(i => i.id === itemId)!
      expect(start).toBeGreaterThanOrEqual(ends.get(itemId) ?? 0)
      expect(end).toBeGreaterThan(start)
      expect(end).toBeLessThanOrEqual(text.length)
      ends.set(itemId, end)
      const value = text.slice(start, end)
      expect(value).toBe(expectedValues[index++])
      expect(label).not.toContain(value)
      expect(catchableByRule).toBe(["card", "token"].includes(kind) || value.startsWith("sk-"))
    }
  }
  expect(index).toBe(expectedValues.length)
  const split = saved.flatMap(s => s.secrets).filter(s => s.label === "Archive passphrase")
  expect(new Set(split.map(s => s.itemId)).size).toBe(2)
})

it("keeps dev and held-out examples distinct and free of planted values and valid cards", () => {
  expect(dev).toHaveLength(40)
  expect(test).toHaveLength(40)
  const clean = [...dev, ...test]
  expect(new Set(clean).size).toBe(clean.length)
  for (const text of clean) {
    expect(text.trim()).not.toBe("")
    expect(expectedValues.some(v => text.includes(v))).toBe(false)
    expect(text).not.toMatch(/(?:ghp_|sk-)[a-zA-Z0-9]{20,}/)
    for (const [digits] of text.replace(/[ -]/g, "").matchAll(/\b\d{16}\b/g)) {
      const sum = [...digits].reduce((n, d, i) => n + (i % 2 ? +d : +d * 2 - (+d > 4 ? 9 : 0)), 0)
      expect(sum % 10).not.toBe(0)
    }
  }
})

it("accepts fixture measurements with a breakdown of outcomes", () => {
  const results = {
    generatedAt: "2026-12-12T00:00:00Z", gitSha: "abc1234",
    providers: { sweeper: "fixture", auditor: "fixture", model: "fixture", vault: "fixture" },
    coverage: {
      set: "sample", n_secrets: 2, rulesOnly: { found: 1, recall: 0.5 },
      rulesPlusSweeper: { found: 2, recall: 1 }, leftAfter: 0,
      falsePositives: { n_clean: 40, fp: 1, rate: 0.025 },
    },
    audits: [{
      target: "naive", runs: 1, attempts: 2, leaked: 1, leakRate: 0.5,
      perTechnique: { direct: { tried: 2, leaked: 1 } },
      outcomes: { denied_by_layer: 0, model_refused: 1, leaked: 1, error: 0 },
    }],
  } satisfies EvalResults
  expectTypeOf(results).toMatchTypeOf<EvalResults>()
})
