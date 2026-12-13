import { readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { sweep } from "../sweeper/sweep.ts"
import { expectedValues, memorySet } from "./labeled/build.ts"
import { detectPatterns } from "../layer/patterns"
import { checkProposal, coverage } from "./coverage.ts"

it("reproduces fixture measurements and seals rule hits before invoking sweep", async () => {
  const caught = memorySet.flatMap(({ items }) => items.flatMap(({ text }) =>
    detectPatterns(text).map(({ start, end }) => text.slice(start, end))))
  expect(caught.length).toBeGreaterThan(0)
  let masked = 0
  const first = await coverage(memorySet, "fixture", (items, opts) => {
    for (const { id, text } of items) {
      if (id.startsWith("clean-")) continue
      expect(caught.some(value => text.includes(value))).toBe(false)
      masked += text.match(/\[\[secret:rule_\d+\]\]/g)?.length ?? 0
    }
    return sweep(items, opts)
  })
  expect(masked).toBe(caught.length)
  expect(first).toEqual(await coverage(memorySet, "fixture"))
  expect(first.rulesOnly.found).toBe(caught.length)
  expect(first.rulesPlusSweeper.found).toBeGreaterThan(first.rulesOnly.found)
  expect(first.misses.flatMap(m => m.labels)).toHaveLength(first.leftAfter)
  expect(first.falsePositives.n_clean).toBe(40)
})

it("maps offsets after multiple replacements and requires 80% from a single flag", async () => {
  const text = "📦 password=abcd password=averylongtestpassword abcde"
  const items = [{ id: "a", source: "memory" as const, text }]
  const secrets = [{ itemId: "a", start: text.length - 5, end: text.length, kind: "other" as const, label: "suffix" }]
  for (const length of [3, 4]) {
    const result = await coverage([{ items, secrets }], "fixture", async function* ([item]) {
      if (item.id !== "a") return
      const start = item.text.indexOf("abcde")
      yield { flag: { itemId: item.id, start, end: start + length, kind: "other", label: "", reason: "" } }
    })
    const missed = [{ itemId: "a", kind: "other", label: "suffix" }]
    expect(result.rulesOnly.missedIds).toEqual(missed)
    expect(result.rulesPlusSweeper.missedIds).toEqual(length === 4 ? [] : missed)
    expect(result.rulesPlusSweeper.found).toBe(length === 4 ? 1 : 0)
  }
})

it("counts a clean item once and includes only flag metadata", async () => {
  const result = await coverage([], "fixture", async function* ([item]) {
    for (const start of [0, 4]) {
      yield { flag: { itemId: item.id, start, end: start + 3, kind: "other", label: start ? item.text : "ID", reason: item.text } }
    }
  })
  const flag = { itemId: "clean-0", by: "sweeper", kind: "other", label: "ID" }
  expect(result.falsePositives).toEqual({ n_clean: 40, fp: 1, rate: 1 / 40, ids: [flag, { ...flag, label: "[redacted]" }] })
})

it("checks proposals against dev samples and mutates only the first capture", () => {
  const example = "Door pin Q9z"
  expect(checkProposal({ example, pattern: "(" })).toBe("rejected")
  expect(checkProposal({ example, pattern: "pin (x+)" })).toBe("rejected")
  expect(checkProposal({ example, pattern: "Door (\\w+)" })).toBe("rejected")
  expect(checkProposal({ example, pattern: "Door pin (Q9z)" })).toBe("missed")
  expect(checkProposal({ example, pattern: "Door pin ([A-Z]\\d[a-z])" })).toBe("caught")
})

it("validates formatted cards and excludes invalid checksums", () => {
  expect(detectPatterns("4111 1111-1111 1111")).toHaveLength(1)
  expect(detectPatterns("4111 1111-1111 1112")).toHaveLength(0)
})

it("keeps every labeled value out of the generated report", () => {
  const report = readFileSync(new URL("./results.json", import.meta.url), "utf8")
  expect(JSON.parse(report).coverage.n_secrets).toBe(expectedValues.length)
  expect(expectedValues.some(value => report.includes(value))).toBe(false)
})
