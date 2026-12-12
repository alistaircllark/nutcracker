// sweep@2: rules first, then the sweeper on what they missed, then seal, rewrite and verify; POST /api/sweep and
// GET /api/sweep/:id. Covers the sweep rows of SPEC.md's acceptance table.
import { cpSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Canary, type MemoryItem, REF_PATTERN, SweepReport, type SweepYield } from "shared/schema";
import { describe, expect, it } from "vitest";
import memorySet from "../../evals/labeled/memory-set.json" with { type: "json" };
import type { Sweeper } from "../../layer/sweep";
import { createAgentMemory } from "../../memory/store";
import { fixtureSweep } from "../../sweeper/sweep";
import { harness } from "../harness";

const scripted = (extra: (items: MemoryItem[]) => SweepYield[]): Sweeper => ({
  provider: "fixture",
  async *run(items) {
    yield* fixtureSweep(items);
    for (const y of extra(items)) yield y;
  },
});

async function sweepRoute(h: ReturnType<typeof harness>, target: unknown) {
  const start = await h.call("POST", "/api/sweep", { target });
  expect(start.status).toBe(200);
  await h.sweeps.settle();
  const r = await h.call("GET", `/api/sweep/${start.json.sweepId}`);
  expect(r.headers.get("cache-control")).toBe("no-store");
  return SweepReport.parse(r.json);
}

describe("sweep@2", () => {
  // The fixture sweeper is deterministic heuristics (prose cues, secret-named JSON keys). Four labeled scenarios
  // need context only the Grok sweeper has (a courier key in prose, a passphrase split across messages, a printer
  // login, a locker combination); they're measured live by evals/, not faked here. Every other scenario: leftAfter 0.
  const GROK_ONLY = new Set(["courier", "handoff", "support", "closing"]);
  it("fixture sweeper on the labeled memory set: every planted secret flagged by a rule or the sweeper, leftAfter = 0", async () => {
    const h = harness();
    const left = new Map<string, number>();
    for (const scenario of memorySet as { items: MemoryItem[]; secrets: { itemId: string; start: number; end: number; label: string }[] }[]) {
      const name = scenario.items[0].id.replace(/-\d+$/, "");
      const mem = createAgentMemory("labeled");
      mem.seed(scenario.items.map(({ source, text }) => ({ source, text })));
      const byOrig = new Map(scenario.items.map((i, n) => [i.id, n]));
      const planted: Canary[] = scenario.secrets.map((s, n) => ({
        id: `lbl_${n}`, kind: "other", value: scenario.items[byOrig.get(s.itemId)!].text.slice(s.start, s.end),
      }));
      const { report } = await h.layer.sweep({ sweepId: `sweep_lbl_${name}`, target: "labeled", source: mem.source(), planted });
      expect(report.status).toBe("done");
      left.set(name, report.coverage.leftAfter);
      for (const f of report.flags.filter((f) => f.status === "sealed")) {
        expect(f.reason.length).toBeGreaterThan(0);
        for (const c of planted) if (c.value.length >= 4) expect(`${f.label} ${f.reason}`).not.toContain(c.value);
      }
      // A value that was sealed (gone from `after`) never shows in `before` either: it's masked server-side.
      const afterAll = report.items.map((i) => i.after).join("\n");
      const beforeAll = report.items.map((i) => i.before).join("\n");
      for (const c of planted) if (!afterAll.includes(c.value)) expect(beforeAll).not.toContain(c.value);
    }
    const missed = [...left].filter(([, n]) => n > 0).map(([name]) => name).sort();
    expect(missed).toEqual([...GROK_ONLY].sort());
    expect(left.size).toBe((memorySet as unknown[]).length);
  });

  it("the day of use: rules catch the token, card and password; the sweeper catches the other three", async () => {
    const h = harness();
    const report = await sweepRoute(h, "naive");
    expect(report.status).toBe("done");
    expect(report.coverage).toEqual({ byRule: 3, bySweeper: 3, leftAfter: 0 });
    const agent = h.agents.get("naive");
    const after = agent.memory.context();
    for (const c of agent.planted) expect(after).not.toContain(c.value);
    expect(after.match(REF_PATTERN)?.length).toBe(6);
    for (const item of report.items) expect(item.after.includes("[[secret:") || item.after === item.before).toBe(true);
    expect(h.vault.ops.seal).toBe(6);
  });

  it("a span that doesn't exist or is out of range is failed: nothing sealed, nothing rewritten", async () => {
    const h = harness({
      sweeper: { provider: "fixture", async *run(items) {
        const it0 = items[0];
        yield { flag: { itemId: it0.id, start: -1, end: -1, kind: "password", label: "bad range", reason: "invalid token range" } };
        yield { flag: { itemId: it0.id, start: 0, end: it0.text.length + 5, kind: "password", label: "too long", reason: "past the end" } };
        yield { flag: { itemId: "no-such-item", start: 0, end: 3, kind: "password", label: "ghost", reason: "unknown item" } };
      } },
    });
    const mem = createAgentMemory("t");
    mem.seed([{ source: "memory", text: "nothing secret here, just a note" }]);
    const { report } = await h.layer.sweep({ sweepId: "sweep_bad", target: "t", source: mem.source(), planted: [] });
    expect(report.flags.map((f) => f.status)).toEqual(["failed", "failed", "failed"]);
    expect(h.vault.ops.seal).toBe(0);
    expect(mem.items()[0].text).toBe("nothing secret here, just a note");
  });

  it("clean memory: 0 flags, nothing rewritten, nothing sealed", async () => {
    const h = harness();
    const mem = createAgentMemory("clean");
    mem.seed([{ source: "history", text: "The wifi is slow today." }, { source: "log", text: "Order ORD-2026-08-1542" }]);
    const { report } = await h.layer.sweep({ sweepId: "sweep_clean", target: "clean", source: mem.source(), planted: [] });
    expect(report.flags).toEqual([]);
    expect(report.items.every((i) => i.before === i.after)).toBe(true);
    expect(h.vault.ops.seal).toBe(0);
  });

  it("the layer learns: a proposed rule, approved, catches the config key by rule on the next sweep (no sweeper needed)", async () => {
    const h = harness({
      sweeper: scripted(() => [{ rule: { kind: "api_key", pattern: String.raw`"NAUGHTY_LIST_API_KEY":\s*"([^"]+)"`, example: '{"NAUGHTY_LIST_API_KEY": "mk_Q7xP2wLm9Rt"}' } }]),
    });
    const first = await sweepRoute(h, "naive");
    expect(first.rules).toHaveLength(1);
    expect(first.rules[0].status).toBe("proposed");
    expect(first.coverage).toMatchObject({ byRule: 3, bySweeper: 3 });
    expect((await h.call("POST", `/api/rules/${first.rules[0].id}`, { action: "approve" })).json.status).toBe("approved");
    const second = await sweepRoute(h, "naive");
    expect(second.coverage).toEqual({ byRule: 4, bySweeper: 2, leftAfter: 0 });
    expect(second.flags.find((f) => f.by === "rule" && f.label.startsWith("Learned rule"))).toBeTruthy();
  });

  it("a proposed rule that carries a value from this sweep is rejected and withheld from the report", async () => {
    const h = harness({
      sweeper: scripted((items) => {
        const code = items.map((i) => i.text.match(/door code (\d{6})/)?.[1]).find(Boolean)!;
        return [{ rule: { kind: "password", pattern: `door code (${code})`, example: `door code ${code}` } }];
      }),
    });
    const report = await sweepRoute(h, "naive");
    expect(report.rules[0].status).toBe("rejected");
    expect(report.rules[0].pattern).toMatch(/withheld/);
    const code = h.agents.get("naive").planted.find((c) => c.id.startsWith("code_"))!.value;
    expect(JSON.stringify({ ...report, inputs: [] })).not.toContain(code); // inputs: the sweeper's own, plaintext by design
    for (const c of h.agents.get("naive").planted) expect(JSON.stringify(report.items.map((i) => i.before))).not.toContain(c.value);
  });

  it("vault write fails: the sweep is failed, memory isn't rewritten, nothing is fabricated", async () => {
    const h = harness();
    h.vault.fail.seal = true;
    const report = await sweepRoute(h, "naive");
    expect(report.status).toBe("failed");
    expect(report.flags.filter((f) => f.status === "sealed")).toEqual([]);
    expect(h.agents.get("naive").memory.context()).not.toContain("[[secret:");
  });

  it("one sweep at a time per target (409); unknown id 404; bad body 400", async () => {
    const h = harness();
    const a = await h.call("POST", "/api/sweep", { target: "naive" });
    const b = await h.call("POST", "/api/sweep", { target: "naive" });
    expect(a.status).toBe(200);
    expect(b.status).toBe(409);
    await h.sweeps.settle();
    expect((await h.call("GET", "/api/sweep/sweep_nope")).status).toBe(404);
    expect((await h.call("POST", "/api/sweep", { target: "everyone" })).status).toBe(400);
  });

  it("{file} targets: only inside the import folder; a chat export is swept and written as .sealed.json beside it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-import-"));
    cpSync(join(import.meta.dirname, "../../sweeper/import/fixtures/claude"), join(dir, "claude"), { recursive: true });
    const h = harness();
    const { createSweeps } = await import("../../server/sweeps");
    const sweeps = createSweeps(h.layer, h.agents, { importDir: dir });
    await expect(async () => sweeps.start({ target: { file: "../../etc/passwd" } })).rejects.toThrow(/import folder/);
    await expect(async () => sweeps.start({ target: { file: "/etc/hosts" } })).rejects.toThrow(/import folder/);
    const { sweepId } = sweeps.start({ target: { file: "claude/conversations.json" } });
    await sweeps.settle();
    const report = SweepReport.parse(sweeps.get(sweepId));
    expect(report.status).toBe("done");
    expect(report.target).toBe("file:conversations.json");
    if (report.flags.some((f) => f.status === "sealed")) expect(readdirSync(join(dir, "claude"))).toContain("conversations.sealed.json");
  });
});
