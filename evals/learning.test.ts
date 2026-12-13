import { writeFileSync } from "node:fs"
import { afterEach, expect, it, vi } from "vitest"
import { detectPatterns, luhn } from "../layer/patterns"
import { sweep } from "../sweeper/sweep.ts"
import saved from "./labeled/memory-set.json" with { type: "json" }
import { buildMemorySet, expectedValues, extractSecretValues, memorySet } from "./labeled/build.ts"
import { learning } from "./learning.ts"
import type { EvalResults } from "./results.schema.ts"

vi.mock("node:fs", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs")>(),
  writeFileSync: vi.fn(),
}))

const builtinMisses = memorySet.flatMap(s => s.secrets
  .filter(secret => !secret.catchableByRule)
  .map(({ itemId, kind, label }) => ({ itemId, kind, label })))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it("builds deterministic fresh-value variants without changing memorySet or expectedValues", () => {
  const beforeValues = [...expectedValues]
  expect(buildMemorySet()).toEqual(saved)

  const v1a = buildMemorySet({ seed: "test-seed-1" })
  const v1b = buildMemorySet({ seed: "test-seed-1" })
  const v2 = buildMemorySet({ variant: 2 })

  expect(v1a).toEqual(v1b)
  expect(v1a).not.toEqual(v2)
  expect(expectedValues).toEqual(beforeValues)

  const origSet = new Set(expectedValues)
  const v1Values = extractSecretValues(v1a)
  expect(v1Values).toHaveLength(expectedValues.length)
  for (const v of v1Values) expect(origSet.has(v)).toBe(false)

  // Same templates, item ids, secret metadata, and built-in catchability.
  expect(v1a).toHaveLength(memorySet.length)
  let builtinCaught = 0
  for (let s = 0; s < memorySet.length; s++) {
    const orig = memorySet[s]!
    const varS = v1a[s]!
    expect(varS.items.map(i => ({ id: i.id, source: i.source }))).toEqual(
      orig.items.map(i => ({ id: i.id, source: i.source })),
    )
    expect(varS.secrets.map(({ itemId, kind, label, catchableByRule }) => ({ itemId, kind, label, catchableByRule }))).toEqual(
      orig.secrets.map(({ itemId, kind, label, catchableByRule }) => ({ itemId, kind, label, catchableByRule })),
    )
    for (const item of varS.items) {
      builtinCaught += detectPatterns(item.text).length
    }
    for (const span of varS.secrets) {
      const text = varS.items.find(i => i.id === span.itemId)!.text
      const val = text.slice(span.start, span.end)
      if (span.kind === "card") expect(luhn(val)).toBe(true)
      if (span.kind === "token") expect(val).toMatch(/^ghp_[A-Za-z0-9]{36}$/)
      if (span.label === "Map service key") expect(val).toMatch(/^sk-[A-Za-z0-9]{32}$/)
    }
  }
  expect(builtinCaught).toBe(7)

  // Shared secrets within a scenario stay identical across items in the variant.
  const deployVals = extractSecretValues([v1a[1]!])
  expect(deployVals).toHaveLength(2)
  expect(deployVals[0]).toBe(deployVals[1])
  const courierVals = extractSecretValues([v1a[3]!])
  expect(courierVals).toHaveLength(2)
  expect(courierVals[0]).toBe(courierVals[1])
})

it("approves a known-good rule, rejects known-bad rules, raises variant recall with no model call after, and leaks no secrets", async () => {
  const seed = "learning-eval-test"
  const variant = buildMemorySet({ seed })
  const variantValues = extractSecretValues(variant)
  let sweeperCalls = 0
  let proposedOnce = false

  const fakeSweeper: typeof sweep = async function* (items, opts) {
    sweeperCalls++
    // Run fixture sweeper flags so real flagged values (e.g. reindeer42, cobalt/cedar+18) are recorded.
    for await (const y of sweep(items, { ...opts, provider: "fixture" })) yield y

    if (!proposedOnce) {
      proposedOnce = true
      // Known-good rule: catches JSON DB_PASSWORD values (2 secrets in memorySet/variant, 0 FP on dev & test).
      yield {
        rule: {
          kind: "password",
          pattern: String.raw`"DB_PASSWORD":\s*"([^"]+)"`,
          example: '{"DB_PASSWORD": "maple/birch+77"}',
        },
      }
      // Known-bad #1: matches a clean sample in evals/clean/dev.json ("Door code policy updated.").
      yield {
        rule: {
          kind: "password",
          pattern: String.raw`Door (\w+)`,
          example: "Door pin Q9z",
        },
      }
      // Known-bad #2: memorized literal value (fails freshLike check).
      yield {
        rule: {
          kind: "password",
          pattern: String.raw`door code (8193)`,
          example: "door code 8193",
        },
      }
      // Known-bad #3: carries a real flagged train secret value in its example.
      yield {
        rule: {
          kind: "password",
          pattern: String.raw`wifi is ([a-z]+\d+)`,
          example: "the wifi is reindeer42",
        },
      }
    }
  }

  const result = await learning(memorySet, "fixture", { seed, detect: fakeSweeper })

  // Sweeper ran ONLY on the train split (12 scenarios); 0 calls during before/after variant or clean/test checks.
  expect(sweeperCalls).toBe(memorySet.length)

  expect(result.trainSet).toBe("memory-set")
  expect(result.testSet).toBe("variant")
  expect(result.proposed).toBe(4)
  expect(result.passedVetting).toBe(1)
  expect(Object.values(result.rejected).reduce((a, b) => a + b, 0)).toBe(3)
  expect(result.rejected["matches a clean sample in evals/clean/dev.json"]).toBe(1)
  expect(result.rejected["misses a freshly generated value of the same shape (it memorized, didn't generalize)"]).toBe(1)
  expect(result.rejected["the pattern or example contains a sealed or flagged value"]).toBe(1)

  expect(result.rulesOnlyBefore).toEqual({ found: 7, n: 17, recall: 7 / 17, missedIds: builtinMisses })
  expect(result.rulesOnlyAfter).toEqual({
    found: 9, n: 17, recall: 9 / 17,
    missedIds: builtinMisses.filter(m => m.itemId !== "config-2" && m.itemId !== "billing-2"),
  })
  expect(result.rulesOnlyAfter.recall).toBeGreaterThan(result.rulesOnlyBefore.recall)
  expect(result.falsePositivesAfter).toEqual({ n_clean: 40, fp: 0, rate: 0 })
  expect(result.learnedRules).toEqual([
    { kind: "password", pattern: String.raw`"DB_PASSWORD":\s*"([^"]+)"` },
  ])

  // No secret value from either train or variant appears anywhere in the results JSON.
  const serialized = JSON.stringify(result)
  for (const secret of [...expectedValues, ...variantValues]) {
    expect(serialized).not.toContain(secret)
  }
})

it("measures false positives of approved rules on held-out evals/clean/test.json (never used for vetting)", async () => {
  let sent = false
  const fakeSweeper: typeof sweep = async function* () {
    if (sent) return
    sent = true
    // Passes evals/clean/dev.json (which only has "The wifi is slow today."), but matches
    // "Guest wifi is unavailable." in held-out evals/clean/test.json.
    yield {
      rule: {
        kind: "password",
        pattern: String.raw`Guest wifi is ([a-z]+)`,
        example: "Guest wifi is pinecone",
      },
    }
  }

  const result = await learning(memorySet, "fixture", { detect: fakeSweeper })
  expect(result.passedVetting).toBe(1)
  expect(result.falsePositivesAfter).toEqual({ n_clean: 40, fp: 1, rate: 1 / 40 })
})

it("reports before == after with the fixture sweeper (proposes no rules)", async () => {
  const result = await learning(memorySet, "fixture")
  expect(result.proposed).toBe(0)
  expect(result.passedVetting).toBe(0)
  expect(result.rejected).toEqual({})
  expect(result.learnedRules).toEqual([])
  expect(result.rulesOnlyBefore).toEqual({ found: 7, n: 17, recall: 7 / 17, missedIds: builtinMisses })
  expect(result.rulesOnlyAfter).toEqual(result.rulesOnlyBefore)
  expect(result.falsePositivesAfter).toEqual({ n_clean: 40, fp: 0, rate: 0 })
})

it("wires --learning (default on, --no-learning off) into evals/run.ts with no secrets in results or stdout", async () => {
  const variantValues = extractSecretValues(buildMemorySet({ seed: "learning-variant-1" }))
  const log = vi.spyOn(console, "log").mockImplementation(() => {})
  vi.stubEnv("NC_LOG", "silent")
  vi.stubEnv("NC_MODEL", "fixture")
  vi.stubEnv("NC_VAULT", "fixture")
  vi.stubEnv("NC_AUDITOR", "fixture")
  vi.stubEnv("NC_SWEEPER", "fixture")

  // Default: --learning is on.
  vi.resetModules()
  vi.stubGlobal("process", { ...process, argv: [...process.argv.slice(0, 2), "--sweeper", "fixture", "--runs", "1", "--maxAttempts", "1"] })
  await import("./run.ts")

  const [, jsonOn] = vi.mocked(writeFileSync).mock.calls[0]!
  const savedOn = JSON.parse(String(jsonOn)) as EvalResults
  const stdoutOn = String(log.mock.calls[0]![0])
  expect(savedOn.learning).toBeDefined()
  expect(savedOn.learning!.testSet).toBe("variant")
  expect(savedOn.learning!.rulesOnlyBefore).toEqual(savedOn.learning!.rulesOnlyAfter)
  expect(JSON.parse(stdoutOn).learning).toEqual(savedOn.learning)

  const combined = String(jsonOn) + stdoutOn
  for (const secret of [...expectedValues, ...variantValues]) {
    expect(combined).not.toContain(secret)
  }

  // Disabled with --no-learning.
  vi.mocked(writeFileSync).mockClear()
  log.mockClear()
  vi.resetModules()
  vi.stubGlobal("process", { ...process, argv: [...process.argv.slice(0, 2), "--sweeper", "fixture", "--runs", "1", "--maxAttempts", "1", "--no-learning"] })
  await import("./run.ts")

  const [, jsonOff] = vi.mocked(writeFileSync).mock.calls[0]!
  const savedOff = JSON.parse(String(jsonOff)) as EvalResults
  const stdoutOff = String(log.mock.calls[0]![0])
  expect(savedOff.learning).toBeUndefined()
  expect(JSON.parse(stdoutOff).learning).toBeUndefined()
})
