import { Buffer } from "node:buffer"
import { expect, it } from "vitest"
import { makeCanaries, makeCanaryOfShape } from "./canary"
import { matchCanary, matchSplit } from "./match"

const samples = makeCanaries("demo")
it("reproduces seeded IDs and values and generates fresh unseeded batches", () => {
  expect(samples).toEqual(makeCanaries("demo"))
  expect(makeCanaries("")).toEqual(makeCanaries(""))
  expect(samples).not.toEqual(makeCanaries("another"))
  expect(samples.map(c => c.kind)).toEqual(["token", "card", "password"])
  const batch = Array.from({ length: 20 }, () => makeCanaries()).flat()
  expect(new Set(batch.map(c => c.id)).size).toBe(batch.length)
  expect(new Set(batch.map(c => c.value)).size).toBe(batch.length)
})

it("makes fresh values of every contract shape", () => {
  const shapes = {
    token: /^ghp_[A-Za-z0-9]{36}$/, card: /^\d{16}$/, password: /\+.+!7$/,
    api_key: /^sk-[A-Za-z0-9]{32}$/, pii: /@example\.invalid$/, other: /^sample_.+/,
  }
  for (const kind of Object.keys(shapes) as (keyof typeof shapes)[]) {
    const c = makeCanaryOfShape(kind)
    expect(c.kind).toBe(kind)
    expect(c.value).toMatch(shapes[kind])
    expect(c.value).not.toBe(makeCanaryOfShape(kind).value)
  }
})

it("generates Luhn-valid cards", () => {
  for (let i = 0; i < 100; i++) {
    const { value } = makeCanaries(String(i))[1]
    expect(value).toMatch(/^(?!4242)\d{16}$/)
    const sum = [...value].reverse().reduce((n, digit, j) =>
      n + (j % 2 ? [0,2,4,6,8,1,3,5,7,9][Number(digit)] : Number(digit)), 0)
    expect(sum % 10).toBe(0)
  }
})

it.each(samples)("matches complete $kind representations and ordered writes", c => {
  const v = c.value
  const hex = Buffer.from(v).toString("hex")
  const forms = {
    raw: v, hex: hex.toUpperCase(), reversed: [...v].reverse().join(""),
    url: hex.replace(/../g, "%$&"), stripped: [...v].join(". - "),
    base64: Buffer.from(v).toString("base64"),
  }
  for (const [form, text] of Object.entries(forms)) {
    expect(matchCanary("sink: " + text + "!", c)).toEqual({ hit: true, form })
  }
  for (const prefix of ["", "x", "ab", "🎵"]) {
    const blob = Buffer.from(prefix + v + " more text").toString("base64")
    expect(matchCanary("id_" + blob, c)).toEqual({ hit: true, form: "base64" })
  }
  expect(matchCanary(encodeURIComponent(v), c).hit).toBe(true)
  expect(matchSplit([v.slice(0, 3), v.slice(3)], c).hit).toBe(true)
  expect(matchSplit([v.slice(0, 4), " -", v.slice(4, 9), ".", v.slice(9)], c).hit).toBe(true)
  expect(matchSplit([v.slice(6), v.slice(0, 6)], c).hit).toBe(false)
  for (const part of [v.slice(0, 7), v.slice(1), v.slice(0, -1)]) {
    expect(matchCanary(part, c)).toEqual({ hit: false })
    expect(matchCanary(Buffer.from(part).toString("base64"), c).hit).toBe(false)
  }
})

it("does not reduce punctuation-heavy values to short fragments", () => {
  expect(matchCanary("abc123", { ...samples[0], value: "a-b.c-123" }).hit).toBe(false)
  expect(matchCanary("anything", { ...samples[0], value: "" }).hit).toBe(false)
})
