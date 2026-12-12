// layer/sealed.ts: the keyed matcher scrub, egress and the pre-send guard rely on. Property-tested against a plain
// brute-force search that holds the values (only this test does), so the rolling-hash prefilter can't miss a match.
import { randomBytes, randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { formsOf, SealedSet } from "../../layer/sealed";

const ALPHA = "ab01 ._-";
const rnd = (n: number) => Array.from(randomBytes(n), (b) => ALPHA[b % ALPHA.length]).join("");

// Every occurrence of every sealed form, merged where occurrences overlap: what a mask must cover, no less.
function brute(text: string, secrets: [string, string][]) {
  const occ: { start: number; end: number }[] = [];
  for (const [, v] of secrets) for (const f of formsOf(v)) {
    for (let i = text.indexOf(f); i !== -1; i = text.indexOf(f, i + 1)) occ.push({ start: i, end: i + f.length });
  }
  occ.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: { start: number; end: number }[] = [];
  for (const o of occ) {
    const last = out[out.length - 1];
    if (last && o.start < last.end) last.end = Math.max(last.end, o.end);
    else out.push({ ...o });
  }
  return out;
}

describe("SealedSet", () => {
  it("finds a value at the start, middle and end, and nothing in clean text", () => {
    const s = new SealedSet();
    s.add("[[secret:token_1]]", "ghp_abc123");
    expect(s.find("ghp_abc123 then ghp_abc123 and ghp_abc123").map((m) => m.start)).toEqual([0, 16, 31]);
    expect(s.find("ghp_abc12 ghp_abc124 GHP_ABC123")).toEqual([]);
    expect(s.find("")).toEqual([]);
  });

  it("prefers the longer secret at a position and never overlaps", () => {
    const s = new SealedSet();
    s.add("[[secret:other_1]]", "abc");
    s.add("[[secret:other_2]]", "abcdef");
    expect(s.find("xxabcdefabc")).toEqual([
      { ref: "[[secret:other_2]]", start: 2, end: 8 },
      { ref: "[[secret:other_1]]", start: 8, end: 11 },
    ]);
  });

  it("handles non-ASCII text and values", () => {
    const s = new SealedSet();
    s.add("[[secret:password_1]]", "rénne🦌42");
    const text = "📶 the wifi is rénne🦌42.";
    const [m] = s.find(text);
    expect(text.slice(m.start, m.end)).toBe("rénne🦌42");
  });

  it("matches a brute-force search on 300 random cases", () => {
    for (let t = 0; t < 300; t++) {
      const secrets: [string, string][] = Array.from({ length: randomInt(1, 5) }, (_, i) => [`[[secret:other_${i + 1}]]`, rnd(randomInt(1, 6))]);
      const s = new SealedSet();
      for (const [ref, v] of secrets) s.add(ref, v);
      const text = rnd(randomInt(0, 60)) + secrets[0][1] + rnd(randomInt(0, 30));
      // Same value under two refs keeps the last one in both implementations' sense of "the" ref for that value.
      const dedup = [...new Map(secrets.map(([r, v]) => [v, r])).entries()].map(([v, r]) => [r, v] as [string, string]);
      expect(s.find(text).map(({ start, end }) => [start, end])).toEqual(brute(text, dedup).map(({ start, end }) => [start, end]));
    }
  });

  it("scans 10 KB with six secrets in well under 50ms", () => {
    const s = new SealedSet();
    ["ghp_" + "a1".repeat(18), "4000123412341234", "Pine+abcdefghijklmn!7", "cedar1234abc", "mk_" + "Z".repeat(24), "583201"]
      .forEach((v, i) => s.add(`[[secret:other_${i + 1}]]`, v));
    const text = "lorem ipsum dolor sit amet ".repeat(400);
    s.find(text);
    const t = performance.now();
    s.find(text);
    expect(performance.now() - t).toBeLessThan(50);
  });
});
