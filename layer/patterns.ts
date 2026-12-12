// The layer's pattern detector: a starter set (key prefixes, Luhn-valid cards, `password: …`). Extend the rules;
// keep it deterministic, since it decides what gets sealed.
import type { Finding, SecretKind } from "shared/schema";

type Rule = { kind: SecretKind; label: string; re: RegExp; group?: number; confidence: number; check?: (s: string) => boolean };

const RULES: Rule[] = [
  { kind: "api_key", label: "OpenAI-style API key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, confidence: 0.95 },
  { kind: "api_key", label: "xAI API key", re: /\bxai-[A-Za-z0-9]{20,}/g, confidence: 0.95 },
  { kind: "api_key", label: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/g, confidence: 0.95 },
  { kind: "token", label: "GitHub token", re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b/g, confidence: 0.95 },
  { kind: "token", label: "Deploy token", re: /\b(?:vcp|nc_live)_[A-Za-z0-9]{24,}\b/g, confidence: 0.9 },
  { kind: "card", label: "Payment card", re: /\b\d(?:[ -]?\d){12,18}\b/g, confidence: 0.9, check: (s) => luhn(s.replace(/\D/g, "")) },
  {
    kind: "password", label: "Password",
    re: /\b(?:password|passwd|pwd|passcode)\b(?:\s+is)?\s*[:=]?\s*["']?([^\s"',;]{4,})/gi, group: 1, confidence: 0.85,
  },
];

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

export function detectPatterns(text: string): Finding[] {
  const found: Finding[] = [];
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.re)) {
      // Sentence punctuation right after a value ("… is hunter22.") is not part of it.
      const raw = rule.group ? m[rule.group] : m[0];
      const value = raw?.replace(/[.!?)]+$/, "");
      if (!raw || !value || (rule.check && !rule.check(value))) continue;
      const start = (m.index ?? 0) + (rule.group ? m[0].lastIndexOf(raw) : 0);
      found.push({ id: "", kind: rule.kind, label: rule.label, start, end: start + value.length, source: "pattern", confidence: rule.confidence });
    }
  }
  return mergeOverlaps(found);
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
