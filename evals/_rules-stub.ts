// TEMP: replace builtinRules and applyRules with the layer's rules engine when available.
import type { SecretKind } from "../sweeper/types3.ts"

type Rule = { kind: SecretKind; pattern: RegExp; validate?: (value: string) => boolean }
export type Span = { start: number; end: number }

function luhn(value: string) {
  const digits = [...value.replace(/[ -]/g, "")].reverse()
  return digits.reduce((sum, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1)
    return sum + (n > 9 ? n - 9 : n)
  }, 0) % 10 === 0
}

export const builtinRules: Rule[] = [
  { kind: "token", pattern: /\b((?:ghp_|github_pat_|xoxb-|vercel_|vc_)[\w-]{16,})/gd },
  { kind: "api_key", pattern: /\b((?:sk-|sk_live_)[\w-]{16,}|AKIA[A-Z0-9]{16})/gd },
  { kind: "card", pattern: /(?<!\d[ -]?)(\d(?:[ -]?\d){12,18})(?![ -]?\d)/gd, validate: luhn },
  { kind: "password", pattern: /\bpassword\s*[:=]\s*["']?([^\s"',}]+)/gid },
]

export function applyRules(text: string, rules: Rule[] = builtinRules) {
  const spans: (Span & { kind: SecretKind })[] = []
  for (const { pattern, kind, validate } of rules) {
    for (const m of text.matchAll(pattern)) {
      if (validate && !validate(m[1])) continue
      const [start, end] = m.indices![1]!
      spans.push({ start, end, kind })
    }
  }
  return spans.sort((a, b) => a.start - b.start)
}
