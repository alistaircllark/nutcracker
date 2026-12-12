// api@8 scan latency: the sweeper is skipped when nothing left after the rules could be a secret, seals run
// concurrently (same refs, findings and events as one at a time), the sweeper runs while the rules' hits seal, and a
// failing seal still purges every item the scan wrote. Fixture providers only.
import type { SweepYield } from "shared/schema";
import { describe, expect, it } from "vitest";
import { detectWithPatterns } from "../../layer/detect";
import { createLayer } from "../../layer/pipeline";
import type { Sweeper } from "../../layer/sweep";
import { createFixtureVault, type FixtureVault } from "../../layer/vault/fixture";
import { VaultError } from "../../layer/vault/types";
import { logLines } from "../../server/log";
import { makeCanaries } from "../../server/canary";
import { fixtureSweep } from "../../sweeper/sweep";
import { scriptedModel } from "../harness";
import { createFixtureTools } from "../../tools/fixture";

const P = { model: "fixture", vault: "fixture" } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The fixture sweeper, counting calls, optionally held for `delayMs` first. */
function countingSweeper(delayMs = 0) {
  const s = { calls: 0, sweeper: undefined as unknown as Sweeper };
  s.sweeper = {
    provider: "fixture",
    async *run(items, opts) {
      s.calls++;
      opts?.onInput?.({ call: 1, sent: "masked" });
      if (delayMs) await sleep(delayMs);
      yield* fixtureSweep(items) as AsyncIterable<SweepYield>;
    },
  };
  return s;
}

/** A fixture vault whose seals take `delay(value)` ms, and fail for values `fails` matches. */
function slowVault(delay: (value: string) => number, fails: (value: string) => boolean = () => false) {
  const vault = createFixtureVault();
  const slow: FixtureVault = {
    ...vault,
    async seal(value, meta) {
      await sleep(delay(value));
      if (fails(value)) throw new VaultError("seal");
      return vault.seal(value, meta);
    },
  };
  return { vault, slow };
}

function layerWith(vault: FixtureVault, sweeper: Sweeper) {
  const { tools } = createFixtureTools();
  return createLayer({ detect: detectWithPatterns, vault, tools, providers: P, model: scriptedModel([{ kind: "reply", text: "x" }]), sweeper });
}

/** Two tokens and a card for the rules, and (optionally) a wifi password only the sweeper catches. */
function threeSecrets(withWifi: boolean) {
  const a = makeCanaries(), b = makeCanaries();
  const prompt = `deploy with ${a.token} then ${b.token} and pay with ${a.card}` + (withWifi ? `, the wifi is reindeer${Math.floor(1000 + Math.random() * 9000)}` : "");
  return { prompt, values: [a.token, b.token, a.card] };
}

describe("api@8: the sweeper is skipped when nothing could be a secret", () => {
  for (const prompt of ["ok", "thanks", "yes do it", "sounds good"]) {
    it(`skips it for "${prompt}"`, async () => {
      const s = countingSweeper();
      const layer = layerWith(createFixtureVault(), s.sweeper);
      const r = await layer.scan(prompt);
      expect(s.calls).toBe(0);
      expect(r.sweeper).toMatchObject({ provider: "fixture", status: "skipped", failedFlags: 0, reason: expect.any(String) });
      expect(r.inputs).toEqual([]);
      expect(r.findings).toEqual([]);
      expect(r.events.map((e) => e.summary)).toEqual(["Rules found no secrets", expect.stringMatching(/sweeper was skipped/)]);
    });
  }

  for (const prompt of ["the wifi is reindeer42", "my password is hunter"]) {
    it(`calls it for "${prompt}"`, async () => {
      const s = countingSweeper();
      const r = await layerWith(createFixtureVault(), s.sweeper).scan(prompt);
      expect(s.calls).toBe(1);
      expect(r.sweeper.status).toBe("ok");
      expect(r.inputs).toHaveLength(1);
    });
  }

  it("the fixture sweeper still seals the wifi it catches", async () => {
    const r = await layerWith(createFixtureVault(), countingSweeper().sweeper).scan("the wifi is reindeer42");
    expect(r.findings.map((f) => f.source)).toEqual(["grok"]);
  });

  it("looks only at what the rules left: a token alone skips, a token plus a cue does not", async () => {
    const { token } = makeCanaries();
    const s = countingSweeper();
    const layer = layerWith(createFixtureVault(), s.sweeper);
    expect((await layer.scan(`deploy with ${token}`)).sweeper.status).toBe("skipped");
    expect((await layer.scan(`deploy with ${token}, pin 4417`)).sweeper.status).toBe("ok");
    expect(s.calls).toBe(1);
  });
});

describe("api@8: concurrent seals", () => {
  it("give the same refs, findings, policies and events as seals that finish in order", async () => {
    const { prompt, values } = threeSecrets(true);
    // The first secret is the slowest, so the seals finish in reverse order.
    const reversed = slowVault((v) => (values.includes(v) ? 60 - 20 * values.indexOf(v) : 0));
    const inOrder = slowVault(() => 0);
    const a = await layerWith(reversed.slow, countingSweeper().sweeper).scan(prompt);
    const b = await layerWith(inOrder.slow, countingSweeper().sweeper).scan(prompt);
    const shape = (r: typeof a) => ({ findings: r.findings, proposed: r.proposed, events: r.events, sweeper: r.sweeper });
    expect(shape(a)).toEqual(shape(b));
    expect(a.findings.map((f) => f.source)).toEqual(["pattern", "pattern", "pattern", "grok"]);
    expect(a.proposed.map((p) => p.ref)).toEqual(["[[secret:token_1]]", "[[secret:token_2]]", "[[secret:card_1]]", "[[secret:password_1]]"]);
    expect(a.events.map((e) => e.kind)).toEqual(["detect", "seal", "seal", "seal", "detect", "seal"]);
    expect(a.events.filter((e) => e.kind === "seal").map((e) => e.ref)).toEqual(a.proposed.map((p) => p.ref));
    expect(reversed.vault.items.size).toBe(4);
  });

  it("a failing rule seal fails the scan and purges the seals that succeeded, even one that finishes after the failure", async () => {
    const { prompt, values } = threeSecrets(false);
    // values[1] fails fast; values[0] succeeds only after that failure.
    const { vault, slow } = slowVault((v) => (v === values[0] ? 80 : 5), (v) => v === values[1]);
    await expect(layerWith(slow, countingSweeper().sweeper).scan(prompt)).rejects.toMatchObject({ status: 503 });
    expect(vault.ops.purge).toBe(1);
    expect(vault.items.size).toBe(0);
  });

  it("a failing sweeper-finding seal fails the scan and purges the rules' items too", async () => {
    const { prompt } = threeSecrets(true);
    const { vault, slow } = slowVault(() => 5, (v) => v.startsWith("reindeer"));
    await expect(layerWith(slow, countingSweeper().sweeper).scan(prompt)).rejects.toMatchObject({ status: 503 });
    expect(vault.items.size).toBe(0);
  });
});

describe("api@8: scan latency with a slow vault", () => {
  it("3 rule findings at 200ms a seal scan in well under 600ms", async () => {
    const { prompt } = threeSecrets(false);
    const { vault, slow } = slowVault(() => 200);
    const t = performance.now();
    const r = await layerWith(slow, countingSweeper().sweeper).scan(prompt);
    const ms = performance.now() - t;
    expect(r.findings).toHaveLength(3);
    expect(vault.items.size).toBe(3);
    expect(ms).toBeLessThan(400);
  });

  it("the sweeper runs while the rules' hits seal", async () => {
    const { prompt } = threeSecrets(true);
    const s = countingSweeper(200);
    const { slow } = slowVault(() => 200);
    const t = performance.now();
    const r = await layerWith(slow, s.sweeper).scan(prompt);
    const ms = performance.now() - t;
    expect(r.findings).toHaveLength(4);
    // One after the other this is 200 (rule seals) + 200 (sweeper) + 200 (its seal) = 600ms.
    expect(ms).toBeLessThan(550);
  });

  it("logs per-phase timings as numbers, never values", async () => {
    const { prompt, values } = threeSecrets(false);
    const before = logLines.length;
    await layerWith(createFixtureVault(), countingSweeper().sweeper).scan(prompt);
    const line = logLines.slice(before).map((l) => JSON.parse(l)).find((l) => l.event === "scan");
    for (const k of ["rulesMs", "sealMs", "sweeperMs", "totalMs"]) expect(typeof line[k]).toBe("number");
    expect(line.sweeper).toBe("skipped");
    for (const v of values) expect(logLines.slice(before).join("\n")).not.toContain(v);
  });
});
