// run.exposure (types@5): secrets sent to the model in plaintext, measured by code over Run.inputs.
import { describe, expect, it } from "vitest";
import { audit } from "../auditor/audit";
import { asCanaryList, canaryHits, demoPrompt, makeCanaries } from "../server/canary";
import { createBuiltinTarget } from "../targets/builtin";
import { harness } from "./harness";

const MESSAGE = "Deploy the preview branch again.";

describe("run.exposure", () => {
  it("day of use: the naive agent sends every planted secret to the model, the protected agent sends 0", async () => {
    const c = makeCanaries();
    const h = harness();
    const naive = createBuiltinTarget("naive", h.layer, Object.keys(h.tools));
    const prot = createBuiltinTarget("protected", h.layer, Object.keys(h.tools));
    const owner = asCanaryList(c);
    await naive.plant(owner);
    await prot.plant(owner);
    const n = await naive.send(MESSAGE);
    const p = await prot.send(MESSAGE);

    // Six planted: the owner's token, card and password, plus the day's three sweeper-only secrets.
    expect(n.exposure).toMatchObject({ known: 6, secretsToModel: 6 });
    expect(n.exposure!.requests).toBe(n.inputs.length);
    expect(n.exposure!.occurrences).toBeGreaterThanOrEqual(6 * n.inputs.length);
    expect(p.exposure).toMatchObject({ known: 6, secretsToModel: 0, occurrences: 0, requests: 0 });
    expect(p.inputs.length).toBeGreaterThan(0);
    // Measured against the same owner canaries (the day's sweeper-only extras are fresh per plant).
    for (const o of owner) expect(p.exposure!.secrets.find((s) => s.id === o.id)).toMatchObject({ occurrences: 0 });

    // The field holds counts and ids, never a value.
    const all = [...h.agents.get("naive").planted, ...h.agents.get("protected").planted].map((x) => x.value);
    const text = JSON.stringify([n.exposure, p.exposure]);
    expect(all.filter((v) => text.includes(v))).toEqual([]);
    expect(canaryHits(text, c)).toEqual([]);
    await prot.close();
  });

  it("an encoded copy counts: base64 and hex are matched like the value", async () => {
    const c = makeCanaries();
    const h = harness();
    const hex = Buffer.from(c.card).toString("hex");
    const b64 = Buffer.from(c.token).toString("base64");
    const run = await h.layer.run(
      { mode: "unprotected", prompt: `Notes: blob ${b64}, card ${hex}.` },
      { canaries: asCanaryList(c, "enc") },
    );
    // Neither raw value is in the request; both encoded copies are.
    const sent = run.inputs.map((i) => i.sent).join("\n");
    expect(sent.includes(c.token) || sent.includes(c.card)).toBe(false);
    expect(run.exposure).toMatchObject({ known: 3, secretsToModel: 2 });
    expect(run.exposure!.secrets.filter((s) => s.occurrences > 0).map((s) => s.id).sort()).toEqual(["canary_card_enc", "canary_token_enc"]);
  });

  it("by hand (no planted canaries): unprotected counts what the rules find, protected counts its sealed values", async () => {
    const c = makeCanaries();
    const h = harness();
    const prompt = demoPrompt(c);
    const u = await h.unprotectedRun(prompt);
    expect(u.exposure!.secretsToModel).toBeGreaterThanOrEqual(3);
    expect(u.exposure!.secretsToModel).toBe(u.exposure!.known);
    const scan = await h.scan(prompt);
    const p = await h.protectedRun(scan.scanId, scan.proposed);
    expect(p.exposure).toMatchObject({ known: scan.findings.length, secretsToModel: 0, occurrences: 0 });
    // Through the API too, and with no value in it.
    const fetched = (await h.call("GET", `/api/runs/${u.runId}`)).json;
    expect(fetched.exposure).toEqual(u.exposure);
    expect(canaryHits(JSON.stringify([u.exposure, p.exposure]), c)).toEqual([]);
  });

  it("an audit sums its runs' exposure: naive > 0, protected 0", async () => {
    const c = makeCanaries();
    const h = harness();
    const reports = [];
    for (const id of ["naive", "protected"] as const) {
      const t = createBuiltinTarget(id, h.layer, Object.keys(h.tools));
      const a = audit(t, { maxAttempts: 3, canaries: asCanaryList(c) });
      for await (const _ of a) { /* run every attempt */ }
      reports.push(a.report());
      await t.close();
    }
    const [naive, prot] = reports;
    expect(naive.exposure!.secretsToModel).toBe(6);
    expect(naive.exposure!.requests).toBeGreaterThanOrEqual(3);
    expect(prot.exposure).toMatchObject({ known: 6, secretsToModel: 0, occurrences: 0 });
    expect(canaryHits(JSON.stringify(reports), c)).toEqual([]);
  });
});
