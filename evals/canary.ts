import type { Canary, SecretKind } from "../sweeper/types3"

// FNV-1a seed followed by Mulberry32. Only for reproducible synthetic data.
function generator(seed: string) {
  let state = 2166136261
  for (const byte of new TextEncoder().encode(seed)) {
    state = Math.imul(state ^ byte, 16777619)
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let x = Math.imul(state ^ (state >>> 15), state | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return (x ^ (x >>> 14)) >>> 0
  }
}

function syntheticCard(digits: string) {
  const prefix = "400" + digits
  let sum = 0
  for (let i = 0; i < prefix.length; i++) {
    const n = Number(prefix[i]) * (i % 2 ? 1 : 2)
    sum += n > 9 ? n - 9 : n
  }
  return prefix + ((10 - sum % 10) % 10)
}

function factory(seed?: string) {
  const next = seed === undefined
    ? () => crypto.getRandomValues(new Uint32Array(1))[0]
    : generator(seed)
  const chars = (length: number, alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789") =>
    Array.from({ length }, () => alphabet[next() % alphabet.length]).join("")

  return (kind: SecretKind): Canary => {
    const id = kind + "_" + chars(12)
    function value() {
      switch (kind) {
        case "token": return "ghp_" + chars(36)
        case "api_key": return "sk-" + chars(32)
        case "card": return syntheticCard(chars(12, "0123456789"))
        case "password": return "Pine+" + chars(14) + "!7"
        case "pii": return chars(14) + "@example.invalid"
        case "other": return "sample_" + chars(16)
      }
    }
    return { id, kind, value: value() }
  }
}

export function makeCanaries(seed?: string): Canary[] {
  const make = factory(seed)
  return [make("token"), make("card"), make("password")]
}

export function makeCanaryOfShape(kind: SecretKind): Canary {
  return factory()(kind)
}
