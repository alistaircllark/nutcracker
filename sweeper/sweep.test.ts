import { describe, expect, it } from "vitest";
import { tokenize, spanFromTokens, renderItem } from "./tokens";
import { sweep, toFlag, ruleIsSafe } from "./sweep";
import type { MemoryItem, SweepYield } from "shared/schema";

const items: MemoryItem[] = [
  { id: "h1", source: "history", text: "Thanks! btw the wifi password is reindeer42, use it for the printer." },
  { id: "t1", source: "tool_output", text: '{"host":"db.internal","DB_PASSWORD": "Xq9!mbT2","port":5432}' },
  { id: "m1", source: "memory", text: "Note to self: door code 4417. Order #88231 shipped to https://shop.example.com" },
  { id: "c1", source: "history", text: "Deployed abc123 at 10:42, commit 9f8e7d6c5b4a, total $42.00" },
];

const collect = async (it: AsyncIterable<SweepYield>) => { const out: SweepYield[] = []; for await (const y of it) out.push(y); return out; };
const values = (ys: SweepYield[]) => ys.flatMap((y) => ("flag" in y ? [items.find((i) => i.id === y.flag.itemId)!.text.slice(y.flag.start, y.flag.end)] : []));

describe("tokens", () => {
  it("maps a token range to an exact span and trims punctuation", () => {
    const text = items[0].text;
    const toks = tokenize(text);
    const i = toks.findIndex((t) => t.text === "reindeer42");
    const s = spanFromTokens(text, i, i + 1)!;            // includes the trailing comma token
    expect(text.slice(s.start, s.end)).toBe("reindeer42");
  });
  it("rejects out-of-range or reversed ranges", () => {
    expect(spanFromTokens("a b", 1, 0)).toBeNull();
    expect(spanFromTokens("a b", 0, 9)).toBeNull();
  });
  it("renders numbered tokens", () => {
    expect(renderItem("x", "memory", "pin is 12")).toBe("[x] (memory) 0:pin 1:is 2:12");
  });
});

describe("fixture sweeper", () => {
  it("flags the prose, JSON and memory secrets and nothing harmless", async () => {
    const got = values(await collect(sweep(items, { provider: "fixture" })));
    expect(got.sort()).toEqual(["4417", "Xq9!mbT2", "reindeer42"].sort());
  });
  it("clean memory gives 0 flags", async () => {
    expect(await collect(sweep([items[3]], { provider: "fixture" }))).toEqual([]);
  });
});

describe("grok sweeper (fake transport)", () => {
  const fakeGrok = (toolCalls: any[]) => {
    let n = 0;
    const sentBodies: string[] = [];
    const f = (async (_url: any, init: any) => {
      sentBodies.push(init.body);
      const msg = n++ === 0 ? { content: "", tool_calls: toolCalls } : { content: "DONE" };
      return new Response(JSON.stringify({ choices: [{ message: msg }] }), { status: 200 });
    }) as typeof fetch;
    return { f, sentBodies };
  };
  const tc = (name: string, args: any, id = name) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

  it("turns token ranges into spans, records inputs, keeps safe rules, drops rules carrying the value", async () => {
    const toks = tokenize(items[0].text);
    const i = toks.findIndex((t) => t.text === "reindeer42");
    const { f, sentBodies } = fakeGrok([
      tc("flag", { item_id: "h1", from_token: i, to_token: i, kind: "password", label: "Wifi password", reason: "stated as the wifi password" }, "a"),
      tc("flag", { item_id: "h1", from_token: 999, to_token: 1000, kind: "password", label: "bad", reason: "x" }, "b"),
      tc("propose_rule", { kind: "password", pattern: "wifi password is (\\S+)", example: "the wifi password is tinsel77" }, "c"),
      tc("propose_rule", { kind: "password", pattern: "reindeer42", example: "reindeer42" }, "d"),
    ]);
    const inputs: any[] = [];
    const ys = await collect(sweep(items, { provider: "grok", fetchImpl: f, onInput: (x) => inputs.push(x) }));
    const flags = ys.filter((y) => "flag" in y) as any[];
    expect(items[0].text.slice(flags[0].flag.start, flags[0].flag.end)).toBe("reindeer42");
    expect(flags[1].flag.start).toBe(-1);               // invalid → server marks failed
    const rules = ys.filter((y) => "rule" in y) as any[];
    expect(rules.map((r) => r.rule.pattern)).toEqual(["wifi password is (\\S+)"]);
    expect(inputs.length).toBe(sentBodies.length);
    expect(inputs[0].sent).toContain("grok-4.7");
  });

  it("toFlag never invents a span for an unknown item", () => {
    const y = toFlag(items, { item_id: "nope", from_token: 0, to_token: 0, kind: "x", label: "l", reason: "r" }) as any;
    expect(y.flag.start).toBe(-1);
    expect(y.flag.kind).toBe("other");
  });

  it("ruleIsSafe requires a compiling regex that matches its example", () => {
    expect(ruleIsSafe({ pattern: "(", example: "x" }, [])).toBe(false);
    expect(ruleIsSafe({ pattern: "PIN: (\\d{4})", example: "PIN: 1234" }, [])).toBe(true);
    expect(ruleIsSafe({ pattern: "PIN: (\\d{4})", example: "PIN: 4417" }, ["4417"])).toBe(false);
  });
});

describe("unicode", () => {
  it("keeps emoji whole so the request body is valid JSON", () => {
    const toks = tokenize("📶 wifi is reindeer42");
    expect(toks[0].text).toBe("📶");
    expect(JSON.stringify(renderItem("x", "history", "📶 hi"))).not.toMatch(/\\ud8/);
  });
});

describe("masking: Grok sees the shape, not the secret", async () => {
  const { dayOfUse } = await import("../memory/day");
  const { asCanaryList, makeCanaries } = await import("../server/canary");
  const { renderMasked, shapeOf } = await import("./mask");

  it("shapes look like «a9·10»", () => {
    expect(shapeOf("reindeer42")).toBe("«a9·10»");
    expect(renderMasked("x", "history", "the wifi is cedar1234abc")).toBe("[x] (history) 0:the 1:wifi 2:is 3:«a9·12»");
    expect(renderMasked("x", "history", "the wifi is reindeer")).toBe("[x] (history) 0:the 1:wifi 2:is 3:«a·8»");
  });

  it("no planted value of the demo day reaches any request body, across 20 fresh days", async () => {
    for (let n = 0; n < 20; n++) {
      const day = dayOfUse(asCanaryList(makeCanaries()));
      const items = day.entries.map((e, i) => ({ id: `m${i}`, ...e }));
      const sent: string[] = [];
      const f = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "DONE" } }] }))) as typeof fetch;
      for await (const _ of sweep(items, { provider: "grok", fetchImpl: f, onInput: (x) => sent.push(x.sent) })) { /* none */ }
      for (const c of day.planted) for (const s of sent) expect(s.includes(c.value), `${c.id} leaked`).toBe(false);
    }
  });
});
