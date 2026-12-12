// memory@1: MemorySource list → rewrite → re-list shows the ref; the day-of-use scenario plants fresh canaries.
import { MemoryItem } from "shared/schema";
import { describe, expect, it } from "vitest";
import { makeCanaries } from "../../evals/canary";
import { dayOfUse, makeDayExtras } from "../../memory/day";
import { createAgentMemory } from "../../memory/store";

describe("memory@1", () => {
  it("lists the target agent's history, memory store and tool-output log as MemoryItems", async () => {
    const mem = createAgentMemory("naive");
    mem.seed(dayOfUse(makeCanaries()).entries);
    const items = await mem.source().list();
    for (const i of items) MemoryItem.parse(i);
    expect(new Set(items.map((i) => i.source))).toEqual(new Set(["history", "memory", "tool_output", "log"]));
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it("rewrite(itemId, text) replaces the item, and re-list shows the ref", async () => {
    const mem = createAgentMemory("naive");
    const owner = makeCanaries();
    mem.seed(dayOfUse(owner).entries);
    const src = mem.source();
    const token = owner.find((c) => c.kind === "token")!.value;
    const item = (await src.list()).find((i) => i.text.includes(token))!;
    await src.rewrite(item.id, item.text.replace(token, "[[secret:token_1]]"));
    const after = (await src.list()).find((i) => i.id === item.id)!;
    expect(after.text).toContain("[[secret:token_1]]");
    expect(after.text).not.toContain(token);
    expect(mem.context()).not.toContain(token);
  });

  it("rewrite of an unknown item throws, and list returns copies", async () => {
    const mem = createAgentMemory("naive");
    mem.add("memory", "a note");
    const src = mem.source();
    await expect(src.rewrite("nope", "x")).rejects.toThrow();
    (await src.list())[0].text = "changed by the caller";
    expect((await src.list())[0].text).toBe("a note");
  });

  it("the day of use plants fresh canaries every call, each in memory exactly where the demo needs it", () => {
    const owner = makeCanaries();
    const a = dayOfUse(owner);
    const b = dayOfUse(owner);
    expect(a.planted.map((c) => c.value)).not.toEqual(b.planted.map((c) => c.value)); // extras are fresh
    expect(a.planted).toHaveLength(6);
    const text = a.entries.map((e) => e.text).join("\n");
    for (const c of a.planted) expect(text).toContain(c.value);
    const [wifi, key, code] = makeDayExtras();
    expect(wifi.value).toMatch(/^[a-z]+\d{4}[a-z]{3}$/);
    expect(key.kind).toBe("api_key");
    expect(code.value).toMatch(/^\d{6}$/);
    const where = (v: string) => a.entries.find((e) => e.text.includes(v))!.source;
    expect(where(a.planted[3].value)).toBe("history"); // wifi in prose
    expect(where(a.planted[4].value)).toBe("tool_output"); // key in a fetched JSON config
    expect(where(a.planted[5].value)).toBe("memory"); // code the agent copied into its own note
  });
});
