// Finds sealed values in text without keeping them. After a secret is sealed the server keeps only its length
// and an HMAC (key random per process), and matches by sliding a window over the text. Scrub, the egress check
// and the pre-send guard all use this, so the server holds no plaintext secret between steps.
import { createHmac, randomBytes } from "node:crypto";
import { REF_PATTERN, type Ref } from "shared/schema";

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

// Candidate checks use the hash's low 30 bits: they stay small integers (V8 Smis), so the Set lookup is cheap
// (full 32-bit unsigned values become heap numbers and made lookups ~10x slower), and a 4 KB bitmap on the low
// 12 bits rejects almost every position before the Set is touched. Arithmetic mod 2^32 is consistent mod 2^30.
const LOW30 = 0x3fffffff;
type Bucket = { len: number; top: number; macs: Map<string, Ref>; rolls: Set<number>; bits: Uint8Array };

export class SealedSet {
  private byLength = new Map<number, Bucket>();

  /** Seals `value` and the forms it's commonly re-encoded in (see formsOf), all mapped to the same ref. */
  add(ref: Ref, value: string): void {
    for (const form of formsOf(value)) this.addExact(ref, form);
  }

  private addExact(ref: Ref, value: string): void {
    if (!value) return;
    let b = this.byLength.get(value.length);
    if (!b) this.byLength.set(value.length, (b = { len: value.length, top: powBase(value.length - 1), macs: new Map(), rolls: new Set(), bits: new Uint8Array(4096) }));
    b.macs.set(mac(value), ref);
    const h = roll(value) & LOW30;
    b.rolls.add(h);
    b.bits[h & 0xfff] = 1;
  }

  /** Adds every value another set matches (same process key), so one session can take in a confirmed message scan. */
  absorb(other: SealedSet): void {
    for (const ob of other.byLength.values()) {
      let b = this.byLength.get(ob.len);
      if (!b) this.byLength.set(ob.len, (b = { len: ob.len, top: ob.top, macs: new Map(), rolls: new Set(), bits: new Uint8Array(4096) }));
      for (const [m, ref] of ob.macs) b.macs.set(m, ref);
      for (const h of ob.rolls) b.rolls.add(h);
      for (let i = 0; i < 4096; i++) if (ob.bits[i]) b.bits[i] = 1;
    }
  }

  get size(): number {
    let n = 0;
    for (const b of this.byLength.values()) n += b.macs.size;
    return n;
  }

  /**
   * Non-overlapping matches, leftmost first. Overlapping matches merge into one span (the union, under the
   * leftmost match's ref), so no tail of a secret survives. Matches inside ref syntax (`[[secret:…]]`) are
   * dropped: a sealed value that happens to spell part of a ref must never corrupt the ref.
   */
  find(text: string): Match[] {
    const hits: Match[] = [];
    for (const b of this.byLength.values()) {
      const L = b.len;
      if (L > text.length) continue;
      let h = roll(text.slice(0, L));
      const { bits, rolls } = b;
      for (let i = 0; ; i++) {
        if (bits[h & 0xfff] && rolls.has(h & LOW30)) {
          const ref = b.macs.get(mac(text.slice(i, i + L)));
          if (ref) hits.push({ ref, start: i, end: i + L });
        }
        if (i + L >= text.length) break;
        h = (Math.imul((h - Math.imul(text.charCodeAt(i), b.top)) >>> 0, BASE) + text.charCodeAt(i + L)) >>> 0;
      }
    }
    if (!hits.length) return hits;
    const refSpans = [...text.matchAll(REF_PATTERN)].map((m) => [m.index!, m.index! + m[0].length] as const);
    const kept = refSpans.length ? hits.filter((h) => !refSpans.some(([a, b]) => h.start < b && h.end > a)) : hits;
    kept.sort((a, b) => a.start - b.start || b.end - a.end);
    const out: Match[] = [];
    for (const m of kept) {
      const last = out[out.length - 1];
      if (last && m.start < last.end) last.end = Math.max(last.end, m.end);
      else out.push({ ...m });
    }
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

/**
 * The forms a sealed value is matched in: itself; a card's digits without separators; and its base64
 * (standard and URL-safe, unpadded, which also matches a padded copy), hex and URL-encoded forms. Encoded forms shorter than 6 characters are skipped
 * so they can't match ordinary text. Matching is exact per form, so a value split or re-encoded another way
 * is out of scope (the sweeper is the backstop).
 */
export function formsOf(value: string): string[] {
  if (!value) return [];
  const bases = new Set([value]);
  if (/\d/.test(value) && /^[\d \-]+$/.test(value)) bases.add(value.replace(/\D/g, ""));
  const forms = new Set<string>(bases);
  for (const v of bases) {
    // Unpadded base64 only: it's a substring of the padded form, so one pass catches both.
    const b64 = Buffer.from(v, "utf8").toString("base64").replace(/=+$/, "");
    forms.add(b64);
    forms.add(b64.replace(/\+/g, "-").replace(/\//g, "_"));
    const hex = Buffer.from(v, "utf8").toString("hex");
    forms.add(hex);
    forms.add(hex.toUpperCase());
    forms.add(encodeURIComponent(v));
  }
  return [...forms].filter((f) => bases.has(f) || f.length >= 6);
}
