// "Grok sees the shape, not the secret." Before anything leaves the machine, every token that could be a secret
// is replaced by its shape (character classes + length): "the wifi is «a9·12»". Token numbering is unchanged, so
// Grok still answers with token ranges and code maps them back to the real text locally.
import { tokenize, type Token } from "./tokens";

export const CUE = /^(password|passwd|pass|pwd|passcode|passphrase|wifi|code|pin|secret|token|key|apikey|otp|login|credential|credentials|ssn)$/i;
const FILLER = /^(is|was|are|=|:|-|the|my|our|your|for|to|now|its|it|s|'|"|a|an|of|on|use|at|here|be)$/i;

/** Compact shape: a = lowercase, A = uppercase, 9 = digit, then the length. */
export function shapeOf(text: string): string {
  const cls = (/[a-z]/.test(text) ? "a" : "") + (/[A-Z]/.test(text) ? "A" : "") + (/[0-9]/.test(text) ? "9" : "");
  return `«${cls || "?"}·${text.length}»`;
}

/** A token that could be a secret on its own: any digit, mixed case inside the word, or very long. */
export function looksSensitive(t: string): boolean {
  if (!/[A-Za-z0-9]/.test(t)) return false;
  if (/[0-9]/.test(t)) return true;
  if (t.length >= 8 && /[a-z]/.test(t) && /[A-Z]/.test(t.slice(1))) return true;
  return t.length >= 20;
}

/** Which token indices get masked: sensitive-looking ones, plus the first 2 words after a cue ("wifi is reindeer"). */
export function maskedTokenSet(tokens: Token[]): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].text;
    if (looksSensitive(t)) out.add(i);
    if (!CUE.test(t)) continue;
    let taken = 0;
    for (let j = i + 1; j < tokens.length && j <= i + 6 && taken < 2; j++) {
      const w = tokens[j].text;
      if (FILLER.test(w) || CUE.test(w) || !/[A-Za-z0-9]/.test(w)) { if (taken) break; continue; }
      out.add(j); taken++;
    }
  }
  return out;
}

/** Render an item with masked tokens: `[itemId] (source) 0:the 1:wifi 2:is 3:«a9·10»`. */
export function renderMasked(itemId: string, source: string, text: string): string {
  const toks = tokenize(text);
  const masked = maskedTokenSet(toks);
  return `[${itemId}] (${source}) ${toks.map((t) => `${t.i}:${masked.has(t.i) ? shapeOf(t.text) : t.text}`).join(" ")}`;
}
