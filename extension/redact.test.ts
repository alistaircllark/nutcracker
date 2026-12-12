// The extension's pure rewrite step, checked against the recorded scan fixture (fixtures@3: scans/scan-voice.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// redact.js is a plain browser script (no exports): loading it puts its helpers on globalThis, as in the page.
await import("./redact.js" as string);
const { pair, rewrite, leftovers } = (globalThis as unknown as { NutcrackerRedact: unknown }).NutcrackerRedact as {
  pair: (text: string, scan: unknown) => null | { start: number; end: number; value: string; ref: string; kind: string; label: string; by: string }[];
  rewrite: (text: string, pairs: unknown[]) => string;
  leftovers: (text: string, pairs: unknown[]) => unknown[];
};

const scan = JSON.parse(readFileSync(new URL("../fixtures/scans/scan-voice.json", import.meta.url), "utf8"));
// A stand-in message as long as the recorded one: only the positions matter here, not the words.
const text = Array.from({ length: 260 }, (_, i) => "abcdefghij"[i % 10]).join("");

describe("extension rewrite", () => {
  it("pairs every finding with its ref, in order", () => {
    const pairs = pair(text, scan)!;
    expect(pairs.map((p) => p.ref)).toEqual(scan.proposed.map((p: { ref: string }) => p.ref));
    expect(pairs.map((p) => p.by)).toEqual(["rule", "rule", "grok"]);
    for (const p of pairs) expect(p.value).toBe(text.slice(p.start, p.end));
  });

  it("rewrites the message so every sealed span is a ref and the rest is untouched", () => {
    const pairs = pair(text, scan)!;
    const out = rewrite(text, pairs);
    for (const p of pairs) expect(out).toContain(p.ref);
    expect(out.startsWith(text.slice(0, pairs[0].start))).toBe(true);
    expect(out.endsWith(text.slice(pairs[pairs.length - 1].end))).toBe(true);
    expect(out.length).toBe(text.length + pairs.reduce((n, p) => n + p.ref.length - (p.end - p.start), 0));
  });

  it("reports a sealed value that is still in the text", () => {
    const msg = "the wifi is snowglobe42 ok";
    const one = { findings: [{ id: "f1", kind: "password", label: "wifi", start: 12, end: 23, source: "grok", confidence: 0.8 }], proposed: [{ ref: "[[secret:password_1]]", kind: "password", label: "wifi", allow: [] }] };
    const pairs = pair(msg, one)!;
    expect(pairs[0].value).toBe("snowglobe42");
    expect(leftovers(msg, pairs)).toHaveLength(1);
    expect(leftovers(rewrite(msg, pairs), pairs)).toHaveLength(0);
    expect(rewrite(msg, pairs)).toBe("the wifi is [[secret:password_1]] ok");
  });

  it("refuses a response it can't pair safely", () => {
    expect(pair(text, { findings: scan.findings, proposed: scan.proposed.slice(1) })).toBeNull();
    expect(pair("short", scan)).toBeNull(); // spans past the end of the text
    const badRef = { findings: scan.findings.slice(0, 1), proposed: [{ ...scan.proposed[0], ref: "<img src=x>" }] };
    expect(pair(text, badRef)).toBeNull();
    const overlap = { findings: [scan.findings[0], { ...scan.findings[1], start: scan.findings[0].start + 1 }], proposed: scan.proposed.slice(0, 2) };
    expect(pair(text, overlap)).toBeNull();
  });

  it("an empty scan means nothing to rewrite", () => {
    expect(pair("hello", { findings: [], proposed: [] })).toEqual([]);
  });
});
