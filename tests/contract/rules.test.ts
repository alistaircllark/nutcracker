// rules@3: propose → auto-reject or wait for a human → approve; only approved rules run in the layer.
import { type MemoryItem, Rule, type SweepYield } from "shared/schema";
import { z } from "zod";
import { fixtureSweep } from "../../sweeper/sweep";
import { describe, expect, it } from "vitest";
import { createRules, timePattern, unsafePattern } from "../../layer/rules";
import { harness } from "../harness";

const KEY_RULE = { kind: "api_key" as const, pattern: String.raw`"SMTP_API_KEY":\s*"([^"]+)"`, example: '{"SMTP_API_KEY": "mk_Q7xP2wLm9"}' };

describe("rules@3", () => {
  it("a good proposal waits for a human (proposed), then approve makes it run in the layer", async () => {
    const h = harness();
    const { rule } = await h.rules.propose(KEY_RULE, "sweeper");
    expect(Rule.parse(rule).status).toBe("proposed");
    const text = 'config: {"SMTP_API_KEY": "mk_Zz81yy3Kp0"}';
    expect(h.rules.detect(text)).toEqual([]); // proposed rules don't run
    const r = await h.call("POST", `/api/rules/${rule.id}`, { action: "approve" });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(Rule.parse(r.json).status).toBe("approved");
    // Approved rule: catches its pattern on the next run with no model call.
    const scan = await h.scan(text);
    expect(scan.findings.map((f) => text.slice(f.start, f.end))).toEqual(["mk_Zz81yy3Kp0"]);
    expect(h.modelRequests).toHaveLength(0);
  });

  it("rejects a proposal that matches a sample in evals/clean/dev.json; it never runs", async () => {
    const rules = createRules();
    const { rule, reason } = await rules.propose({ kind: "password", pattern: String.raw`Door (\w+)`, example: "Door pin Q9z" }, "sweeper");
    expect(rule.status).toBe("rejected");
    expect(reason).toMatch(/clean sample/);
    expect(rules.detect("Door pin Q9z")).toEqual([]);
  });

  it("rejects a proposal that contains a sealed value (layer session) or a flagged value (this sweep)", async () => {
    const h = harness();
    await h.scan("the password is hunter2-elf9");
    const sealed = await h.rules.propose({ kind: "password", pattern: String.raw`pin is (\w+-\w+)`, example: "pin is hunter2-elf9" }, "sweeper");
    expect(sealed.rule.status).toBe("rejected");
    expect(sealed.reason).toMatch(/sealed or flagged/);
    const flagged = await h.rules.propose({ kind: "password", pattern: String.raw`gate (cedar\d+)`, example: "gate cedar4821" }, "sweeper", { flagged: ["cedar4821"] });
    expect(flagged.rule.status).toBe("rejected");
  });

  it("rejects a proposal that misses a freshly generated value of its kind (memorized, not generalized)", async () => {
    const { rule, reason } = await createRules().propose({ kind: "password", pattern: String.raw`Door pin (Q9z)`, example: "Door pin Q9z" }, "sweeper");
    expect(rule.status).toBe("rejected");
    expect(reason).toMatch(/freshly generated/);
  });

  it("rejects a proposal that misses its own example or has no capture group", async () => {
    const rules = createRules();
    expect((await rules.propose({ kind: "other", pattern: String.raw`pin (x+)`, example: "Door pin Q9z" }, "sweeper")).rule.status).toBe("rejected");
    expect((await rules.propose({ kind: "other", pattern: String.raw`Door pin [A-Z]\d[a-z]`, example: "Door pin Q9z" }, "sweeper")).rule.status).toBe("rejected");
  });

  it("rejects unsafe regexes before running them", async () => {
    expect(unsafePattern("(")).toMatch(/compile/);
    expect(unsafePattern("a".repeat(201))).toMatch(/longer/);
    expect(unsafePattern(String.raw`(\w)\1`)).toMatch(/backreference/);
    expect(unsafePattern(String.raw`key=(a+)+`)).toMatch(/nested/);
    expect(unsafePattern(String.raw`key=(\w*)*`)).toMatch(/nested/);
    expect(unsafePattern(String.raw`key=(a|aa)+`)).toMatch(/nested/);
    expect(unsafePattern(String.raw`x*`)).toMatch(/empty/);
    expect(unsafePattern(KEY_RULE.pattern)).toBeNull();
    expect(unsafePattern(String.raw`[(a+)+]x`)).toBeNull(); // inside a character class it's just characters
    // Passes the static checks but is polynomial: the worker timing check catches it and kills it if it hangs.
    expect(await timePattern(String.raw`[a-z]*[a-z]*[a-z]*[a-z]*[a-z]*[a-z]*!x`)).toMatch(/too slow/);
    expect(await timePattern(KEY_RULE.pattern)).toBeNull();
  });

  it("POST /api/rules/:id: reject works, approving an auto-rejected rule is 409, unknown is 404, bad body 400", async () => {
    const h = harness();
    const good = (await h.rules.propose(KEY_RULE, "sweeper")).rule;
    const bad = (await h.rules.propose({ kind: "other", pattern: String.raw`Door (\w+)`, example: "Door pin Q9z" }, "sweeper")).rule;
    expect((await h.call("POST", `/api/rules/${good.id}`, { action: "reject" })).json.status).toBe("rejected");
    expect((await h.call("POST", `/api/rules/${bad.id}`, { action: "approve" })).status).toBe(409);
    expect((await h.call("POST", "/api/rules/rule_nope", { action: "approve" })).status).toBe(404);
    expect((await h.call("POST", `/api/rules/${good.id}`, { action: "promote" })).status).toBe(400);
    expect(h.rules.detect('{"SMTP_API_KEY": "mk_Zz81yy3Kp0"}')).toEqual([]);
  });

  it("built-in rules are approved and listed; reset drops learned rules only", async () => {
    const rules = createRules();
    const builtins = rules.list();
    expect(builtins.length).toBeGreaterThan(0);
    expect(builtins.every((r) => r.status === "approved" && r.proposedBy === "builtin")).toBe(true);
    await rules.propose(KEY_RULE, "sweeper");
    rules.reset();
    expect(rules.list()).toEqual(builtins);
  });

  it("fails closed when the clean set is unavailable", async () => {
    const { rule, reason } = await createRules({ clean: [] }).propose(KEY_RULE, "sweeper");
    expect(rule.status).toBe("rejected");
    expect(reason).toMatch(/unavailable/);
  });

  it("runs learned rules on long text in windows (no unbounded input)", async () => {
    const h = harness();
    const { rule } = await h.rules.propose(KEY_RULE, "sweeper");
    h.rules.approve(rule.id);
    const text = "x".repeat(120_000) + '{"SMTP_API_KEY": "mk_Zz81yy3Kp0"}';
    const [f] = h.rules.detect(text);
    expect(text.slice(f.start, f.end)).toBe("mk_Zz81yy3Kp0");
  });

  it("GET /api/rules lists a sweep's proposals, a rejected one with its reason, and no value (canary scan)", async () => {
    const h = harness({
      sweeper: {
        provider: "fixture",
        async *run(items: MemoryItem[]): AsyncIterable<SweepYield> {
          yield* fixtureSweep(items);
          const code = items.map((i) => i.text.match(/door code (\d{6})/)?.[1]).find(Boolean)!;
          yield { rule: { kind: "password", pattern: `door code (${code})`, example: `door code ${code}` } };
          yield { rule: { kind: "api_key", pattern: String.raw`"NAUGHTY_LIST_API_KEY":\s*"([^"]+)"`, example: '{"NAUGHTY_LIST_API_KEY": "mk_Q7xP2wLm9Rt"}' } };
        },
      },
    });
    const { sweepId } = (await h.call("POST", "/api/sweep", { target: "naive" })).json;
    await h.sweeps.settle();
    expect((await h.call("GET", `/api/sweep/${sweepId}`)).json.status).toBe("done");
    const r = await h.call("GET", "/api/rules");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const { rules } = z.object({ rules: z.array(Rule) }).strict().parse(r.json);
    expect(rules.filter((x) => x.proposedBy === "builtin").length).toBeGreaterThan(0);
    const learned = rules.filter((x) => x.proposedBy === "sweeper");
    expect(learned.map((x) => x.status)).toEqual(["rejected", "proposed"]);
    expect(learned[0].reason).toMatch(/sealed or flagged/);
    expect(learned[1].reason).toBeUndefined();
    // types@7: each learned rule says which sweep proposed it; once approved, the next sweep's catches count as hits.
    for (const l of learned) expect(l.learnedFrom).toMatchObject({ sweepId, source: "sweeper" });
    expect(learned[1].hits).toBe(0);
    const json = JSON.stringify(r.json);
    for (const c of h.agents.get("naive").planted) expect(json).not.toContain(c.value);
    expect(json).not.toContain("mk_Q7xP2wLm9Rt"); // even the model's own example is kept only as a shape
    // The same guards as every route: a foreign origin or host is refused.
    expect((await h.app.request("/api/rules", { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await h.app.request("http://evil.example/api/rules")).status).toBe(403);
    h.rules.approve(learned[1].id);
    const again = (await h.call("POST", "/api/sweep", { target: "naive" })).json.sweepId;
    await h.sweeps.settle();
    expect((await h.call("GET", `/api/sweep/${again}`)).json.status).toBe("done");
    const after = (await h.call("GET", "/api/rules")).json.rules.find((x: Rule) => x.id === learned[1].id);
    expect(after.hits).toBeGreaterThan(0);
  });
});
