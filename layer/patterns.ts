// The layer's built-in deterministic rules (key prefixes, Luhn-valid cards, "password is …") and the one matcher
// every rule runs through. layer/rules.ts (rules@3) adds learned rules on top of these; detectPatterns is the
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
  /** Picks the secret span(s) inside a match, relative to the match (e.g. the card inside a longer digit run). */
  refine?: (match: string) => { start: number; end: number }[];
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

/**
 * What a built-in rule checks beyond its regex, in words, for anything that reads rules by their pattern alone (the
 * MCP rules list). Without it Grok read the card rule's broad digit-run pattern as "matches any two digits" and called
 * it a bug on stage, but cardWindows only seals 13-19 digits that pass the Luhn checksum.
 */
export const RULE_CHECKS: Readonly<Record<string, string>> = {
  builtin_phone: "Only a 10-digit North American number right after phone, cell, mobile, call or text; the owner decides whether to keep, seal or forget it.",
  builtin_ssn: "Only ddd-dd-dddd with a valid area (not 000, 666 or 9xx), group and serial; the owner decides whether to keep, seal or forget it.",
  builtin_card: "The pattern only finds digit runs; a match is sealed only if it holds 13-19 digits that pass the Luhn checksum, so years, door codes and phone numbers are never sealed.",
};

export const BUILTIN_RULES: BuiltinRule[] = [
  { id: "builtin_openai_key", kind: "api_key", label: "OpenAI-style API key", pattern: String.raw`\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}`, example: `key ${fake("sk-", 24)}`, confidence: 0.95 },
  { id: "builtin_xai_key", kind: "api_key", label: "xAI API key", pattern: String.raw`\bxai-[A-Za-z0-9]{20,}`, example: fake("xai-", 24), confidence: 0.95 },
  { id: "builtin_aws_key", kind: "api_key", label: "AWS access key", pattern: String.raw`\bAKIA[0-9A-Z]{16}\b`, example: fake("AKIA", 16), confidence: 0.95 },
  { id: "builtin_github_token", kind: "token", label: "GitHub token", pattern: String.raw`\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b`, example: fake("ghp_", 36), confidence: 0.95 },
  { id: "builtin_deploy_token", kind: "token", label: "Deploy token", pattern: String.raw`\b(?:vcp|nc_live)_[A-Za-z0-9]{24,}\b`, example: fake("nc_live_", 26), confidence: 0.9 },
  // A whole run of digits (spaces and dashes allowed between them), then cardWindows finds the Luhn-valid card in
  // it. A plain {12,18} regex was greedy: "4242 4242 4242 4242 12/28" or "4242424242424242 123" took the trailing
  // digits too, failed Luhn, and the card went to the model in plaintext.
  { id: "builtin_card", kind: "card", label: "Payment card", pattern: String.raw`(?<![\d])\d(?:[ -]?\d)+`, example: "4242 4242 4242 4242 12/28", confidence: 0.9, refine: cardWindows },
  {
    // Needs a separator ("password: x", "password = x", "password is x"), so "reset my password tomorrow" seals
    // nothing; "is" must be a whole word ("password isolde2024" isn't "password is olde2024"). One whitespace run
    // on each side, so "password" + 50k spaces is linear, not quadratic. The value runs to the next whitespace.
    id: "builtin_password", kind: "password", label: "Password",
    // Case-insensitive words spelled as explicit case classes, not a (?i:...) group: RegExp modifiers need Node 23+.
    pattern: String.raw`\b(?:[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Pp][Ww][Dd]|[Pp][Aa][Ss][Ss][Cc][Oo][Dd][Ee])(?:\s*[:=]|\s+[Ii][Ss]\b)\s*["']?(\S{4,})`,
    example: "the password is hunter2-elf", confidence: 0.85,
  },
  // types@12: personal info with a fixed shape. Kind "pii" is never sealed by a sweep on its own: it goes to the
  // owner's pending list (keep, seal or forget). A US SSN: area 001-899 except 666, group 01-99, serial 0001-9999.
  {
    id: "builtin_ssn", kind: "pii", label: "US Social Security number",
    pattern: String.raw`(?<![\d-])((?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4})(?![\d-])`,
    example: "SSN 078-05-1120", confidence: 0.9,
  },
  {
    // A NANP-shaped number only after a cue word, so order numbers, totals and request ids are never matched.
    id: "builtin_phone", kind: "pii", label: "Phone number",
    pattern: String.raw`\b(?:[Pp]hone|[Cc]ell|[Mm]obile|[Cc]all|[Tt]ext)\b[^\d\n(+]{0,24}((?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?[2-9]\d{2}[ .-]?\d{4})(?!\d)`,
    example: "call her at (415) 555-0199", confidence: 0.85,
  },
];

/**
 * The cards inside a digit run: the run is split into groups at spaces and dashes, and every window of whole
 * consecutive groups holding 13–19 digits is Luhn-checked; the longest valid window starting earliest wins, then
 * the search continues after it. An unseparated run is one group, so a 16-digit card followed by " 123" is found.
 */
export function cardWindows(run: string): { start: number; end: number }[] {
  const groups = [...run.matchAll(/\d+/g)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, digits: m[0] }));
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i < groups.length; i++) {
    let best = -1;
    let digits = "";
    for (let j = i; j < groups.length && digits.length + groups[j].digits.length <= 19; j++) {
      digits += groups[j].digits;
      if (digits.length >= 13 && luhn(digits)) best = j;
    }
    if (best >= 0) {
      out.push({ start: groups[i].start, end: groups[best].end });
      i = best;
    }
  }
  return out;
}

export type CompiledRule = {
  kind: SecretKind; label: string; re: RegExp; confidence: number;
  check?: (v: string) => boolean; refine?: (match: string) => { start: number; end: number }[];
};

export const MAX_SCAN = 50_000; // characters per window; longer text is scanned in overlapping windows
const OVERLAP = 512;

export const compile = (r: Omit<CompiledRule, "re"> & { pattern: string }): CompiledRule =>
  ({ kind: r.kind, label: r.label, re: new RegExp(r.pattern, "gd"), confidence: r.confidence, check: r.check, refine: r.refine });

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
        const rawStart = hasGroup ? m.indices![1]![0] : m.index!;
        const push = (start: number, end: number) =>
          found.push({ id: "", kind: r.kind, label: r.label, start: at + start, end: at + end, source: "pattern", confidence: r.confidence });
        if (r.refine) {
          for (const sub of r.refine(raw)) push(rawStart + sub.start, rawStart + sub.end);
          continue;
        }
        // One sentence-ending "." or "," right after a value ("… is hunter22.") isn't part of it, but only when
        // whitespace or the end of the text follows; anything else ("Hunter22!", "abcd,Xy9") is the value.
        const after = window[rawStart + raw.length];
        const value = /[.,]$/.test(raw) && (after === undefined || /\s/.test(after)) ? raw.slice(0, -1) : raw;
        if (!value || (r.check && !r.check(value))) continue;
        push(rawStart, rawStart + value.length);
      }
    }
    if (at + MAX_SCAN >= text.length) break;
  }
  return mergeOverlaps(found);
}

/** compile, but a pattern this Node can't compile turns that one rule off (logged by id) instead of crashing startup. */
export function safeCompile(r: Parameters<typeof compile>[0] & { id?: string }): CompiledRule | undefined {
  try {
    return compile(r);
  } catch {
    console.error(`rule ${r.id ?? r.label} does not compile on Node ${process.version}; it is off`);
    return undefined;
  }
}

const BUILTINS = BUILTIN_RULES.map(safeCompile).filter((r): r is CompiledRule => !!r);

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
