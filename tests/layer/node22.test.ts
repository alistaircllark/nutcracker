// Node 22 support: no rule may use an inline modifier group like (?i:...). Node 22 throws "Invalid group" on it
// (the built-in password rule crashed server startup), and V8 23/24 compiles it but misses matches.
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_RULES, detectPatterns, safeCompile } from "../../layer/patterns";
import { createRules, inlineModifier, unsafePattern } from "../../layer/rules";

const values = (text: string) => detectPatterns(text).map((f) => text.slice(f.start, f.end));

describe("Node 22: no inline modifier groups", () => {
  it("no built-in pattern contains a (? + flag group", () => {
    for (const r of BUILTIN_RULES) {
      expect(r.pattern, r.id).not.toMatch(/\(\?[A-Za-z-]/);
      expect(inlineModifier(r.pattern), r.id).toBe(false);
      expect(() => new RegExp(r.pattern, "gd"), r.id).not.toThrow();
    }
  });

  it("the password rule stays case-insensitive, all caps and mixed case included", () => {
    expect(values("PASSWORD is hunter2-elf")).toEqual(["hunter2-elf"]);
    expect(values("PassCode: 8812abcd")).toEqual(["8812abcd"]);
    expect(values("PWD=abcd1234")).toEqual(["abcd1234"]);
    expect(values("Passwd IS sleigh-99")).toEqual(["sleigh-99"]);
    expect(values("the password is hunter2-elf")).toEqual(["hunter2-elf"]);
    expect(values("RESET MY PASSWORD TOMORROW")).toEqual([]);
  });

  it("vetting rejects inline modifier groups with a clear reason, and only those", () => {
    for (const p of [String.raw`(?i:token)=(\w+)`, String.raw`(?-i:Key)=(\w+)`, String.raw`(?ms-i:a.b)(\w+)`, String.raw`x((?i:pin))`]) {
      expect(unsafePattern(p), p).toMatch(/inline modifier/);
    }
    for (const p of [String.raw`(?:key)=(\w+)`, String.raw`(?<v>\w+)`, String.raw`(?<=k=)(\w+)`, String.raw`(?=k)(\w+)`, String.raw`[(?i:]x(\w+)`, String.raw`\(?i:(\w+)`]) {
      expect(inlineModifier(p), p).toBe(false);
    }
  });

  it("a proposed rule with (?i:) is rejected automatically and never runs", async () => {
    const rules = createRules({ timing: false });
    const { rule, reason } = await rules.propose({ kind: "token", pattern: String.raw`(?i:elf_token)=(\w{8,})`, example: "ELF_TOKEN=Zq81Kp0xYw" }, "sweeper");
    expect(rule.status).toBe("rejected");
    expect(reason).toMatch(/inline modifier/);
    expect(rules.detect("elf_token=Zq81Kp0xYw")).toEqual([]);
  });

  it("a built-in this Node can't compile turns that rule off instead of crashing startup", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(safeCompile({ id: "bad", kind: "token", label: "bad", pattern: "(", confidence: 0.9 })).toBeUndefined();
    const bad = { ...BUILTIN_RULES[0], id: "builtin_bad", pattern: "(" };
    const rules = createRules({ builtins: [bad, BUILTIN_RULES[1]], timing: false });
    expect(rules.list().map((r) => r.id)).toEqual(["builtin_bad", "builtin_xai_key"]);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("builtin_bad"));
    err.mockRestore();
  });
});
