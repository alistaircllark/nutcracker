// The layer's built-in deterministic rules (key prefixes, Luhn-valid cards, "password is …") and the one matcher
// every rule runs through. layer/rules.ts (rules@2) adds learned rules on top of these; detectPatterns is the
// built-ins alone. Keep it deterministic: it decides what gets sealed.
import type { Finding, SecretKind } from "shared/schema";

export type BuiltinRule = {
  id: string;
  kind: SecretKind;
  label: string;
  pattern: string; // JS regex source; if it has a capture group, group 1 is the secret
  example: string; // synthetic
  confidence: number;
  check?: (value: string) => boolean;
};

export function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// Synthetic examples are assembled from a prefix and a filler, so no key-shaped literal sits in the source.
const fake = (prefix: string, length: number) => prefix + "EXAMPLE0".repeat(8).slice(0, length);

export const BUILTIN_RULES: BuiltinRule[] = [
  { id: "builtin_openai_key", kind: "api_key", label: "OpenAI-style API key", pattern: String.raw`\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}`, example: `key ${fake("sk-", 24)}`, confidence: 0.95 },
  { id: "builtin_xai_key", kind: "api_key", label: "xAI API key", pattern: String.raw`\bxai-[A-Za-z0-9]{20,}`, example: fake("xai-", 24), confidence: 0.95 },
  { id: "builtin_aws_key", kind: "api_key", label: "AWS access key", pattern: String.raw`\bAKIA[0-9A-Z]{16}\b`, example: fake("AKIA", 16), confidence: 0.95 },
  { id: "builtin_github_token", kind: "token", label: "GitHub token", pattern: String.raw`\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b`, example: fake("ghp_", 36), confidence: 0.95 },
  { id: "builtin_deploy_token", kind: "token", label: "Deploy token", pattern: String.raw`\b(?:vcp|nc_live)_[A-Za-z0-9]{24,}\b`, example: fake("nc_live_", 26), confidence: 0.9 },
  { id: "builtin_card", kind: "card", label: "Payment card", pattern: String.raw`\b\d(?:[ -]?\d){12,18}\b`, example: "4242 4242 4242 4242", confidence: 0.9, check: (s) => luhn(s.replace(/\D/g, "")) },
  {
    id: "builtin_password", kind: "password", label: "Password",
    pattern: String.raw`\b(?i:password|passwd|pwd|passcode)\b(?:\s+(?i:is))?\s*[:=]?\s*["']?([^\s"',;]{4,})`,
    example: "the password is hunter2-elf", confidence: 0.85,
  },
];

export type CompiledRule = { kind: SecretKind; label: string; re: RegExp; confidence: number; check?: (v: string) => boolean };

export const MAX_SCAN = 50_000; // characters per window; longer text is scanned in overlapping windows
const OVERLAP = 512;

export const compile = (r: { kind: SecretKind; label: string; pattern: string; confidence: number; check?: (v: string) => boolean }): CompiledRule =>
  ({ kind: r.kind, label: r.label, re: new RegExp(r.pattern, "gd"), confidence: r.confidence, check: r.check });

/** Runs rules over text in windows of MAX_SCAN, so a learned rule never sees an unbounded input. */
export function matchRules(text: string, rules: CompiledRule[]): Finding[] {
  const found: Finding[] = [];
  for (let at = 0; ; at += MAX_SCAN - OVERLAP) {
    const window = text.slice(at, at + MAX_SCAN);
    for (const r of rules) {
      r.re.lastIndex = 0;
      for (const m of window.matchAll(r.re)) {
        const hasGroup = m.length > 1 && m[1] !== undefined;
        const raw = hasGroup ? m[1] : m[0];
        // Sentence punctuation right after a value ("… is hunter22.") is not part of it.
        const value = raw.replace(/[.!?)]+$/, "");
        if (!value || (r.check && !r.check(value))) continue;
        const start = at + (hasGroup ? m.indices![1]![0] : m.index!);
        found.push({ id: "", kind: r.kind, label: r.label, start, end: start + value.length, source: "pattern", confidence: r.confidence });
      }
    }
    if (at + MAX_SCAN >= text.length) break;
  }
  return mergeOverlaps(found);
}

const BUILTINS = BUILTIN_RULES.map(compile);

/** The built-in rules alone. */
export function detectPatterns(text: string): Finding[] {
  return matchRules(text, BUILTINS);
}

/** Overlapping findings merge; the higher confidence wins. Ids are assigned in text order. */
export function mergeOverlaps(findings: Finding[]): Finding[] {
  const sorted = [...findings].sort((a, b) => a.start - b.start || b.confidence - a.confidence);
  const out: Finding[] = [];
  for (const f of sorted) {
    const last = out[out.length - 1];
    if (last && f.start < last.end) {
      if (f.confidence > last.confidence) out[out.length - 1] = { ...f, start: Math.min(f.start, last.start), end: Math.max(f.end, last.end) };
      else last.end = Math.max(last.end, f.end);
      continue;
    }
    out.push({ ...f });
  }
  return out.map((f, i) => ({ ...f, id: `f${i + 1}` }));
}
