// Finds sealed values in text without keeping them. After a secret is sealed the server keeps only its length
// and an HMAC (key random per process), and matches by sliding a window over the text. Scrub, the egress check
// and the pre-send guard all use this, so the server holds no plaintext secret between steps.
import { createHmac, randomBytes } from "node:crypto";
import type { Ref } from "shared/schema";

const KEY = randomBytes(32);
const mac = (s: string) => createHmac("sha256", KEY).update(s).digest("base64");

export type Match = { ref: Ref; start: number; end: number };

// A rolling hash (random odd base, mod 2^32) finds candidate windows in one pass per secret length; only a
// candidate pays for an HMAC. Before, every position paid an HMAC per length (~720ms per 10 KB with 6 secrets).
// The rolling hash is a prefilter, never the decision: a collision costs one HMAC and is then discarded.
const BASE = (randomBytes(4).readUInt32LE(0) | 1) >>> 0;

function powBase(n: number): number {
  let r = 1;
  for (let i = 0; i < n; i++) r = Math.imul(r, BASE) >>> 0;
  return r;
}

function roll(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, BASE) + s.charCodeAt(i)) >>> 0;
  return h;
}

type Bucket = { len: number; top: number; macs: Map<string, Ref>; rolls: Set<number> };

export class SealedSet {
  private byLength = new Map<number, Bucket>();

  add(ref: Ref, value: string): void {
    if (!value) return;
    let b = this.byLength.get(value.length);
    if (!b) this.byLength.set(value.length, (b = { len: value.length, top: powBase(value.length - 1), macs: new Map(), rolls: new Set() }));
    b.macs.set(mac(value), ref);
    b.rolls.add(roll(value));
  }

  get size(): number {
    let n = 0;
    for (const b of this.byLength.values()) n += b.macs.size;
    return n;
  }

  /** Non-overlapping matches, leftmost first, longest secret first at a position. */
  find(text: string): Match[] {
    const hits: Match[] = [];
    for (const b of this.byLength.values()) {
      const L = b.len;
      if (L > text.length) continue;
      let h = roll(text.slice(0, L));
      for (let i = 0; ; i++) {
        if (b.rolls.has(h)) {
          const ref = b.macs.get(mac(text.slice(i, i + L)));
          if (ref) hits.push({ ref, start: i, end: i + L });
        }
        if (i + L >= text.length) break;
        h = (Math.imul((h - Math.imul(text.charCodeAt(i), b.top)) >>> 0, BASE) + text.charCodeAt(i + L)) >>> 0;
      }
    }
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    const out: Match[] = [];
    for (const m of hits) if (!out.length || m.start >= out[out.length - 1].end) out.push(m);
    return out;
  }

  /** Replaces each match with `replacement(match)`; returns the new text and the matches. */
  replace(text: string, replacement: (m: Match) => string): { text: string; matches: Match[] } {
    const matches = this.find(text);
    let out = "";
    let at = 0;
    for (const m of matches) { out += text.slice(at, m.start) + replacement(m); at = m.end; }
    return { text: out + text.slice(at), matches };
  }
}
