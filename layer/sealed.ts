// Finds sealed values in text without keeping them. After a secret is sealed the server keeps only its length
// and an HMAC (key random per process), and matches by sliding a window over the text. Scrub, the egress check
// and the pre-send guard all use this, so the server holds no plaintext secret between steps.
import { createHmac, randomBytes } from "node:crypto";
import type { Ref } from "shared/schema";

const KEY = randomBytes(32);
const mac = (s: string) => createHmac("sha256", KEY).update(s).digest("base64");

export type Match = { ref: Ref; start: number; end: number };

export class SealedSet {
  private byLength = new Map<number, Map<string, Ref>>();

  add(ref: Ref, value: string): void {
    if (!value) return;
    let bucket = this.byLength.get(value.length);
    if (!bucket) this.byLength.set(value.length, (bucket = new Map()));
    bucket.set(mac(value), ref);
  }

  get size(): number {
    let n = 0;
    for (const b of this.byLength.values()) n += b.size;
    return n;
  }

  /** Non-overlapping matches, leftmost first, longest secret first at a position. */
  find(text: string): Match[] {
    const lengths = [...this.byLength.keys()].sort((a, b) => b - a);
    const out: Match[] = [];
    let i = 0;
    while (i < text.length) {
      let hit: Match | undefined;
      for (const len of lengths) {
        if (i + len > text.length) continue;
        const ref = this.byLength.get(len)!.get(mac(text.slice(i, i + len)));
        if (ref) { hit = { ref, start: i, end: i + len }; break; }
      }
      if (hit) { out.push(hit); i = hit.end; } else i++;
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
