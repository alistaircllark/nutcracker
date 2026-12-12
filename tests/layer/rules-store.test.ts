// rules@3: learned rules persist in one JSON file shared by every process (the :8787 API and the MCP server).
// Each test gets its own temp file; nothing here touches .nutcracker/rules.json.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { Rule } from "shared/schema";
import { describe, expect, it, vi } from "vitest";
import { createRules, maskExample, WITHHELD } from "../../layer/rules";
import { RULES_FILE, rulesFileFromEnv } from "../../server/config";

const KEY_RULE = { kind: "api_key" as const, pattern: String.raw`"SMTP_API_KEY":\s*"([^"]+)"`, example: '{"SMTP_API_KEY": "mk_Q7xP2wLm9"}' };
const TEXT = 'config: {"SMTP_API_KEY": "mk_Zz81yy3Kp0"}';
const caught = (findings: { start: number; end: number }[]) => findings.map((f) => TEXT.slice(f.start, f.end));
const tempFile = () => join(mkdtempSync(join(tmpdir(), "nc-rules-")), "rules.json");
const engine = (store: string) => createRules({ store, timing: false });
const learned = (rules: Rule[]) => rules.filter((r) => r.proposedBy !== "builtin");

describe("rules@3 store", () => {
  it("two engines on one file: propose in A, approve in B, A detects with it", async () => {
    const file = tempFile();
    const a = engine(file);
    const b = engine(file);
    const { rule } = await a.propose(KEY_RULE, "sweeper");
    expect(b.get(rule.id)?.status).toBe("proposed");
    expect(caught(a.detect(TEXT))).toEqual([]);
    expect(b.approve(rule.id).status).toBe("approved");
    expect(caught(a.detect(TEXT))).toEqual(["mk_Zz81yy3Kp0"]);
    expect(a.get(rule.id)?.status).toBe("approved");
  });

  it("restart: a new engine on the same file still detects; builtins never go to the file", async () => {
    const file = tempFile();
    const a = engine(file);
    const { rule } = await a.propose(KEY_RULE, "sweeper");
    a.approve(rule.id);
    const after = engine(file);
    expect(caught(after.detect(TEXT))).toEqual(["mk_Zz81yy3Kp0"]);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.rules.map((r: Rule) => r.id)).toEqual([rule.id]);
    expect(stored.rules.every((r: Rule) => r.proposedBy !== "builtin")).toBe(true);
  });

  it("reset clears the learned rules for both engines; ids are not reused", async () => {
    const file = tempFile();
    const a = engine(file);
    const b = engine(file);
    const first = (await a.propose(KEY_RULE, "sweeper")).rule;
    b.approve(first.id);
    const builtins = a.list().filter((r) => r.proposedBy === "builtin");
    b.reset();
    expect(a.list()).toEqual(builtins);
    expect(learned(b.list())).toEqual([]);
    expect(caught(a.detect(TEXT))).toEqual([]);
    expect(() => a.approve(first.id)).toThrow(/unknown rule/);
    expect((await a.propose(KEY_RULE, "sweeper")).rule.id).not.toBe(first.id);
  });

  it("a missing or corrupt file means no learned rules, never a crash; the next write replaces it", async () => {
    const missing = engine(join(mkdtempSync(join(tmpdir(), "nc-rules-")), "nope", "rules.json"));
    expect(learned(missing.list())).toEqual([]);
    const file = tempFile();
    for (const junk of ["{not json", "null", '{"rules": 7}', '{"rules": [{"id": "rule_1", "pattern": 3}, "x", null]}']) {
      writeFileSync(file, junk);
      const e = engine(file);
      expect(learned(e.list())).toEqual([]);
      expect(e.detect(TEXT)).toEqual([]);
    }
    const e = engine(file);
    const { rule } = await e.propose(KEY_RULE, "sweeper");
    expect(e.get(rule.id)?.status).toBe("proposed");
  });

  it("a tampered file: an unsafe pattern is listed as rejected with a reason and never runs; a stored builtin is dropped", async () => {
    const file = tempFile();
    const ok = { id: "rule_1", kind: "api_key", pattern: KEY_RULE.pattern, example: WITHHELD, status: "approved", proposedBy: "sweeper" };
    const rows = [
      ok,
      { ...ok, id: "rule_2", pattern: String.raw`"SMTP_API_KEY":\s*"((?:\w+)+)"` }, // nested quantifier
      { ...ok, id: "rule_3", pattern: "(" }, // doesn't compile
      { ...ok, id: "rule_4", pattern: "x*" }, // matches the empty string
      { ...ok, id: "builtin_everything", pattern: "(.+)", proposedBy: "builtin" },
    ];
    writeFileSync(file, JSON.stringify({ version: 1, nextId: 5, rules: rows }));
    const e = engine(file);
    const byId = Object.fromEntries(e.list().map((r) => [r.id, r]));
    expect(byId.rule_1.status).toBe("approved");
    for (const id of ["rule_2", "rule_3", "rule_4"]) {
      expect(byId[id].status).toBe("rejected");
      expect(byId[id].reason).toMatch(/checked on load/);
      expect(() => e.approve(id)).toThrow(/rejected automatically/);
    }
    expect(byId.builtin_everything).toBeUndefined();
    // Only rule_1 runs: the key is caught once, nothing else is.
    expect(caught(e.detect(TEXT))).toEqual(["mk_Zz81yy3Kp0"]);
  });

  it("concurrent proposes from separate processes get unique ids", async () => {
    const file = tempFile();
    const tsx = createRequire(import.meta.url).resolve("tsx/cli");
    const child = join(import.meta.dirname, "rules-store-child.ts");
    const run = promisify(execFile);
    const outs = await Promise.all([0, 1, 2].map(() => run(process.execPath, [tsx, child, file, "20"], { cwd: join(import.meta.dirname, "../.."), env: { ...process.env, NC_LOG: "silent" } })));
    const local = engine(file);
    const mine = await Promise.all([0, 1, 2, 3, 4].map(() => local.propose(KEY_RULE, "sweeper")));
    const ids = [...outs.flatMap((o) => JSON.parse(o.stdout.trim()) as string[]), ...mine.map((m) => m.rule.id)];
    expect(ids).toHaveLength(65);
    expect(new Set(ids).size).toBe(65);
    expect(learned(local.list()).map((r) => r.id).sort()).toEqual([...ids].sort());
    expect(existsSync(`${file}.lock`)).toBe(false);
  }, 60_000);

  it("the file holds no value: a rejected proposal is withheld, an accepted example is only a shape", async () => {
    const file = tempFile();
    const e = engine(file);
    const bad = await e.propose({ kind: "password", pattern: String.raw`gate (cedar4821)`, example: "gate cedar4821" }, "sweeper", { flagged: ["cedar4821"] });
    expect(bad.rule).toMatchObject({ status: "rejected", pattern: WITHHELD, example: WITHHELD });
    expect(bad.rule.reason).toMatch(/sealed or flagged/);
    const good = await e.propose({ ...KEY_RULE, example: 'prefix with stuff mk_Real0ne {"SMTP_API_KEY": "mk_Q7xP2wLm9"}' }, "sweeper");
    expect(good.rule.example).toBe('"SMTP_API_KEY": "xx_X0xX0xXx0"');
    const raw = readFileSync(file, "utf8");
    for (const v of ["cedar4821", "mk_Q7xP2wLm9", "mk_Real0ne"]) expect(raw).not.toContain(v);
    expect(Object.keys(JSON.parse(raw).rules[1]).sort()).toEqual(["example", "hits", "id", "kind", "learnedFrom", "pattern", "proposedBy", "status"]);
    expect(maskExample(String.raw`(sk-[a-z]+)`, "sk-abc")).toBe(WITHHELD); // the shape no longer matches: withheld
  });

  it("NC_RULES_FILE: off, a path, or the repo's .nutcracker/rules.json by default", () => {
    expect(rulesFileFromEnv({ NC_RULES_FILE: "off" })).toBeUndefined();
    expect(rulesFileFromEnv({ NC_RULES_FILE: "/tmp/x.json" })).toBe("/tmp/x.json");
    expect(rulesFileFromEnv({})).toBe(RULES_FILE);
    expect(RULES_FILE).toMatch(/\.nutcracker[/\\]rules\.json$/);
    expect(process.env.NC_RULES_FILE).toBe("off"); // the test env never uses the real file
  });
});

describe("types@7: rule provenance (learnedFrom, hits)", () => {
  it("a proposal records where it came from; builtins have no provenance or hits", async () => {
    const rules = createRules({ timing: false });
    const swept = (await rules.propose(KEY_RULE, "sweeper", { sweepId: "sweep_abc" })).rule;
    expect(Rule.parse(swept).learnedFrom).toMatchObject({ sweepId: "sweep_abc", source: "sweeper" });
    expect(Number.isNaN(Date.parse(swept.learnedFrom!.at))).toBe(false);
    expect(swept.hits).toBe(0);
    const byHand = (await rules.propose(KEY_RULE, "human", { scanId: "scan_1" })).rule;
    expect(byHand.learnedFrom).toMatchObject({ scanId: "scan_1", source: "human" });
    for (const b of rules.list().filter((r) => r.proposedBy === "builtin")) {
      expect(b.learnedFrom).toBeUndefined();
      expect(b.hits).toBeUndefined();
    }
  });

  it("hits count only an approved learned rule's catches", async () => {
    const rules = createRules({ timing: false });
    const { rule } = await rules.propose(KEY_RULE, "sweeper");
    rules.detect(TEXT);
    expect(rules.get(rule.id)?.hits).toBe(0); // proposed rules don't run, so they can't hit
    rules.approve(rule.id);
    rules.detect(TEXT);
    rules.detect(`${TEXT} ${TEXT}`);
    rules.detect("the password is hunter2-elf"); // a builtin's catch
    expect(rules.get(rule.id)?.hits).toBe(3);
  });

  it("store: hits are not written per detect; they reach the file on the next write or the flush timer", async () => {
    vi.useFakeTimers();
    try {
      const file = tempFile();
      const a = engine(file);
      const b = engine(file);
      const { rule } = await a.propose(KEY_RULE, "sweeper", { sweepId: "sweep_1" });
      const other = (await a.propose({ ...KEY_RULE, pattern: String.raw`"MAIL_API_KEY":\s*"([^"]+)"`, example: '{"MAIL_API_KEY": "mk_Q7xP2wLm9"}' }, "sweeper")).rule;
      b.approve(rule.id);
      const before = readFileSync(file, "utf8");
      for (let i = 0; i < 5; i++) a.detect(TEXT);
      expect(readFileSync(file, "utf8")).toBe(before); // no write per detect call
      expect(a.get(rule.id)?.hits).toBe(5); // this process sees its own counts at once
      expect(b.get(rule.id)?.hits).toBe(0);
      a.reject(other.id); // any write flushes
      expect(b.get(rule.id)?.hits).toBe(5);
      a.detect(TEXT);
      vi.advanceTimersByTime(1_100); // or the timer does, a second later
      expect(b.get(rule.id)?.hits).toBe(6);
      expect(engine(file).get(rule.id)).toMatchObject({ hits: 6, learnedFrom: { sweepId: "sweep_1", source: "sweeper" } });
      a.detect(TEXT);
      b.reset(); // reset drops the rules, their hits, and a's pending count goes nowhere
      vi.advanceTimersByTime(1_100);
      expect(learned(engine(file).list())).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
