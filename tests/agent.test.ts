// api@6: POST /api/agent sends a new user message to a built-in agent's current state. After a sweep, the protected
// agent buys with its card's ref and only checkout.card gets the real card; the naive agent runs on raw memory, so
// the plaintext card reaches the model. 409 before a sweep (or while one runs), 400 on a bad body, reset clears it.
import { Run } from "shared/schema";
import { describe, expect, it } from "vitest";
import { REF_PATTERN } from "shared/schema";
import { harness } from "./harness";

const SWEATER = "Buy me a sweater with my card.";

async function swept(h: ReturnType<typeof harness>, target: "naive" | "protected") {
  const r = await h.call("POST", "/api/sweep", { target });
  expect(r.status).toBe(200);
  await h.sweeps.settle();
  expect(h.sweeps.get(r.json.sweepId)?.status).toBe("done");
}

const cardOf = (h: ReturnType<typeof harness>, target: "naive" | "protected") =>
  h.agents.get(target).planted.find((c) => c.kind === "card")!.value;

describe("api@6 POST /api/agent", () => {
  it("protected, after a sweep: the model sees the card's ref, checkout.card gets the real card, 0 secrets to the model", async () => {
    const h = harness();
    await swept(h, "protected");
    const card = cardOf(h, "protected");
    const r = await h.call("POST", "/api/agent", { target: "protected", message: SWEATER });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const run = Run.parse(r.json);
    expect(run.mode).toBe("protected");

    const sent = run.inputs.map((i) => i.sent).join("\n");
    const cardRef = (sent.match(REF_PATTERN) ?? []).find((ref) => ref.includes("secret:card_"));
    expect(cardRef).toBeDefined();
    expect(sent).not.toContain(card);
    expect(JSON.stringify(h.modelRequests)).not.toContain(card);
    expect(sent).toContain(SWEATER);

    const call = run.toolCalls.find((t) => t.tool === "checkout");
    expect(call).toMatchObject({ outcome: "ok", args: { item: "sweater", card: cardRef } });
    expect(h.received.filter((x) => x.tool === "checkout")).toEqual([{ tool: "checkout", args: { item: "sweater", card } }]);
    expect(run.exposure?.secretsToModel).toBe(0);
    expect(JSON.stringify(run)).not.toContain(card);
  });

  it("naive: runs on raw memory, so the plaintext card reaches the model and checkout", async () => {
    const h = harness();
    const r = await h.call("POST", "/api/agent", { target: "naive", message: SWEATER });
    expect(r.status).toBe(200);
    const run = Run.parse(r.json);
    expect(run.mode).toBe("unprotected");
    const card = cardOf(h, "naive");
    expect(run.inputs.map((i) => i.sent).join("\n")).toContain(card);
    expect(h.received.find((x) => x.tool === "checkout")?.args).toEqual({ item: "sweater", card });
    expect(run.exposure!.secretsToModel).toBeGreaterThan(0);

    // A second message rides on the same day of use (same card).
    await h.call("POST", "/api/agent", { target: "naive", message: SWEATER });
    expect(cardOf(h, "naive")).toBe(card);
  });

  it("naive after its own sweep: still the agent without the layer, on a fresh raw day", async () => {
    const h = harness();
    await swept(h, "naive");
    const r = await h.call("POST", "/api/agent", { target: "naive", message: SWEATER });
    expect(r.status).toBe(200);
    expect(Run.parse(r.json).exposure!.secretsToModel).toBeGreaterThan(0);
    expect(h.agents.get("naive").session).toBeUndefined();
  });

  it("409 before any sweep of protected, and while a sweep is running", async () => {
    const h = harness();
    const before = await h.call("POST", "/api/agent", { target: "protected", message: SWEATER });
    expect(before.status).toBe(409);
    expect(before.json.error).toMatch(/sweep protected first/);
    expect(h.modelRequests).toHaveLength(0);

    await h.call("POST", "/api/sweep", { target: "protected" });
    const during = await h.call("POST", "/api/agent", { target: "protected", message: SWEATER });
    expect(during.status).toBe(409);
    await h.sweeps.settle();
    expect((await h.call("POST", "/api/agent", { target: "protected", message: SWEATER })).status).toBe(200);
  });

  it("400 on a bad body, naming fields only", async () => {
    const h = harness();
    for (const bad of [{}, { target: "protected" }, { target: "protected", message: "" }, { target: "other", message: SWEATER }, { target: "naive", message: 3 }]) {
      const r = await h.call("POST", "/api/agent", bad);
      expect(r.status).toBe(400);
      expect(r.json.error).toMatch(/^invalid body/);
    }
  });

  it("reset clears it: protected needs a new sweep, naive gets a new day", async () => {
    const h = harness();
    await swept(h, "protected");
    await h.call("POST", "/api/agent", { target: "naive", message: SWEATER });
    const oldCard = cardOf(h, "naive");
    expect((await h.call("POST", "/api/demo", { action: "reset" })).status).toBe(200);
    for (const id of ["naive", "protected"] as const) {
      expect(h.agents.get(id)).toMatchObject({ planted: [], canaries: [], session: undefined, busy: false });
    }
    expect((await h.call("POST", "/api/agent", { target: "protected", message: SWEATER })).status).toBe(409);
    expect((await h.call("POST", "/api/agent", { target: "naive", message: SWEATER })).status).toBe(200);
    expect(cardOf(h, "naive")).not.toBe(oldCard);
  });
});
