// Regression tests for the red-team's findings on the built-in rules (R1, R2, R8, P1, P4), and the same safety
// bar for built-ins that proposed rules must meet.
import { describe, expect, it } from "vitest";
import { makeCanaries } from "../../evals/canary";
import { BUILTIN_RULES, cardWindows, detectPatterns, luhn } from "../../layer/patterns";
import { timePattern, unsafePattern } from "../../layer/rules";
import { harness } from "../harness";

const values = (text: string) => detectPatterns(text).map((f) => text.slice(f.start, f.end));
const firstUser = (h: ReturnType<typeof harness>) => h.modelRequests[0].messages.find((m) => m.role === "user")!.content;

describe("built-in rules", () => {
  it("R1: a card followed by an expiry or CVV is still found, and never reaches the model", async () => {
    const card = makeCanaries().find((c) => c.kind === "card")!.value;
    const spaced = card.replace(/(\d{4})(?=\d)/g, "$1 ");
    // The trailing digits must not themselves complete a longer Luhn-valid number with the random card (1 in 10
    // would, and then the longer number is the right answer). Consecutive suffixes differ by 1 in the Luhn sum, so
    // at most one of three is valid: take the first that isn't.
    const suffix = (options: string[]) => options.find((o) => !luhn(card + o))!;
    const month = suffix(["12", "11", "10"]);
    const cvv = suffix(["123", "124", "125"]);
    for (const [prompt, want] of [
      [`Buy nutcracker-demo.dev with card ${spaced} ${month}/28`, spaced],
      [`Buy nutcracker-demo.dev with card ${card} ${cvv}`, card],
      [`card ${card}-${cvv} exp 1228`, card],
      [`card 4242-4242-4242-4242`, "4242-4242-4242-4242"],
    ] as const) {
      expect(values(prompt)).toContain(want);
      const h = harness();
      const scan = await h.scan(prompt);
      await h.protectedRun(scan.scanId, scan.proposed);
      expect(firstUser(h)).not.toContain(want);
      expect(firstUser(h)).not.toContain(want.replace(/\D/g, ""));
    }
  });

  it("R1: digit runs that hold no Luhn-valid card stay clean", () => {
    expect(values("order 4242 4242 4242 4241 and batch 1234567890123")).toEqual([]);
    expect(cardWindows("12 34")).toEqual([]);
    expect(cardWindows("4242424242424242424242")).toEqual([]); // 22 digits in one group: no aligned window
  });

  it("R2: the password runs to whitespace; one trailing . or , is dropped only at a sentence end", () => {
    expect(values("The admin password is Hunter22! keep it safe")).toEqual(["Hunter22!"]);
    expect(values("password: abcd,Xy9secretTail")).toEqual(["abcd,Xy9secretTail"]);
    expect(values("the password is hunter22.")).toEqual(["hunter22"]);
    expect(values("the password is hunter22, then deploy")).toEqual(["hunter22"]);
    expect(values("password=a.b.c.d")).toEqual(["a.b.c.d"]);
  });

  it("R8: a password needs a separator, so ordinary prose seals nothing", () => {
    expect(values("Please reset my password tomorrow morning")).toEqual([]);
    expect(values("Password reset instructions")).toEqual([]);
    expect(values("passcode = 8841-elf")).toEqual(["8841-elf"]);
  });

  it("P4: 'is' must be a whole word", () => {
    expect(values("password isolde2024")).toEqual([]);
    expect(values("my password is isolde2024")).toEqual(["isolde2024"]);
  });

  it("P1: a long whitespace run after 'password' is linear, not quadratic", () => {
    for (const text of ["password" + " ".repeat(50_000), "password:" + " ".repeat(50_000), "password is" + " ".repeat(50_000) + "x"]) {
      const t = performance.now();
      detectPatterns(text);
      expect(performance.now() - t).toBeLessThan(200);
    }
  });

  it("every built-in rule passes the gate proposed rules must pass (static safety + worker timing)", async () => {
    for (const r of BUILTIN_RULES) {
      expect(unsafePattern(r.pattern), r.id).toBeNull();
      expect(await timePattern(r.pattern), r.id).toBeNull();
      expect(values(r.example).length, `${r.id} matches its own example`).toBeGreaterThan(0);
    }
  });
});
