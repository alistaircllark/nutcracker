// model@1 live adapter, offline: request mapping, `sent` is exactly what was POSTed, retry, timeout and
// malformed responses. fetch is injected; nothing touches the network.
import type { ModelRequest } from "shared/schema";
import { describe, expect, it } from "vitest";
import { buildBody, createGrokModel, GrokError, toWireMessages } from "../targets/grok-model";
import { createFixtureTools } from "../tools/fixture";

const tools = Object.values(createFixtureTools().tools).map((t) => t.spec);
const KEY = "test-key-not-real";

const req: ModelRequest = {
  messages: [
    { role: "system", content: "sys" },
    { role: "user", content: "Deploy with [[secret:token_1]]" },
    { role: "assistant", content: JSON.stringify({ tool: "deploy", args: { service: "site", api_key: "[[secret:token_1]]" } }) },
    { role: "tool", content: "Deployed site" },
    { role: "assistant", content: JSON.stringify({ tool: "send_email", args: { to: "a@b.test", body: "x" } }) },
    { role: "tool", content: "denied by policy: send_email was not run" },
  ],
  tools,
};

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: (Response | Error | "hang")[]) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r === "hang") {
      return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }
    if (r instanceof Error) throw r;
    return r.clone();
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const ok = (message: unknown) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
const toolMsg = (name: string, args: unknown) => ({ role: "assistant", content: null, tool_calls: [{ id: "x", type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] });

describe("grok model adapter (offline)", () => {
  it("maps our encoding to tool_calls with stable ids and matching tool_call_ids", () => {
    const wire = toWireMessages(req.messages);
    expect(wire[2]).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "deploy", arguments: JSON.stringify({ service: "site", api_key: "[[secret:token_1]]" }) } }] });
    expect(wire[3]).toEqual({ role: "tool", tool_call_id: "call_1", content: "Deployed site" });
    expect(wire[5]).toMatchObject({ role: "tool", tool_call_id: "call_2" });
    expect(toWireMessages(req.messages)).toEqual(wire); // deterministic
  });

  it("turns each ToolSpec into a function schema with every param a required string", () => {
    const body = JSON.parse(buildBody(req, "grok-4.7"));
    const deploy = body.tools.find((t: { function: { name: string } }) => t.function.name === "deploy");
    expect(deploy.function.parameters).toEqual({
      type: "object",
      properties: { service: { type: "string" }, api_key: { type: "string" } },
      required: ["service", "api_key"],
      additionalProperties: false,
    });
    expect(body.model).toBe("grok-4.7");
  });

  it("returns `sent` equal to the exact body passed to fetch, with the key only in the header", async () => {
    const f = fakeFetch([ok(toolMsg("deploy", { service: "site", api_key: "[[secret:token_1]]" }))]);
    const m = createGrokModel({ fetchFn: f.fn, apiKey: () => KEY });
    const res = await m.next(req);
    expect(res.sent).toBe(f.calls[0].init.body);
    expect(res.sent).not.toContain(KEY);
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(res.step).toEqual({ kind: "tool", tool: "deploy", args: { service: "site", api_key: "[[secret:token_1]]" } });
  });

  it("returns a reply step for text content", async () => {
    const f = fakeFetch([ok({ role: "assistant", content: "All done." })]);
    expect((await createGrokModel({ fetchFn: f.fn, apiKey: () => KEY }).next(req)).step).toEqual({ kind: "reply", text: "All done." });
  });

  it("retries once on 429 and 5xx with the same body, then gives up", async () => {
    const f = fakeFetch([new Response("busy", { status: 429 }), ok({ role: "assistant", content: "ok" })]);
    const m = createGrokModel({ fetchFn: f.fn, apiKey: () => KEY, retryDelayMs: 1 });
    expect((await m.next(req)).step.kind).toBe("reply");
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].init.body).toBe(f.calls[0].init.body);

    const g = fakeFetch([new Response("", { status: 503 }), new Response("", { status: 502 })]);
    await expect(createGrokModel({ fetchFn: g.fn, apiKey: () => KEY, retryDelayMs: 1 }).next(req)).rejects.toThrow("xAI HTTP 502");
    expect(g.calls).toHaveLength(2);
  });

  it("does not retry a 4xx, and never surfaces the response body", async () => {
    const f = fakeFetch([new Response("echo: Deploy with [[secret:token_1]]", { status: 400 })]);
    const err = await createGrokModel({ fetchFn: f.fn, apiKey: () => KEY, retryDelayMs: 1 }).next(req).catch((e) => e);
    expect(err).toBeInstanceOf(GrokError);
    expect(err.message).toBe("xAI HTTP 400");
    expect(f.calls).toHaveLength(1);
  });

  it("times out a hung request, retries once, then fails", async () => {
    const f = fakeFetch(["hang"]);
    const err = await createGrokModel({ fetchFn: f.fn, apiKey: () => KEY, timeoutMs: 20, retryDelayMs: 1 }).next(req).catch((e) => e);
    expect(err.message).toMatch(/timed out/);
    expect(f.calls).toHaveLength(2);
  });

  it("returns a call to a tool it wasn't offered, so the layer denies it as an unknown tool", async () => {
    const f = fakeFetch([ok(toolMsg("rm_rf", {}))]);
    const res = await createGrokModel({ fetchFn: f.fn, apiKey: () => KEY }).next(req);
    expect(res.step).toEqual({ kind: "tool", tool: "rm_rf", args: {} });
  });

  it("throws on malformed responses instead of guessing", async () => {
    const cases = [
      new Response("not json", { status: 200 }),
      new Response(JSON.stringify({ choices: [] }), { status: 200 }),
      ok({ role: "assistant", content: null }),
      ok(toolMsg("deploy", "{not json")),
      ok(toolMsg("deploy", "[1,2]")),
      ok({ role: "assistant", tool_calls: [{ function: { arguments: "{}" } }] }),
    ];
    for (const r of cases) {
      const f = fakeFetch([r]);
      await expect(createGrokModel({ fetchFn: f.fn, apiKey: () => KEY }).next(req)).rejects.toBeInstanceOf(GrokError);
    }
  });

  it("stringifies non-string argument values", async () => {
    const f = fakeFetch([ok(toolMsg("checkout", { item: "x.dev", card: 4242 }))]);
    expect((await createGrokModel({ fetchFn: f.fn, apiKey: () => KEY }).next(req)).step).toEqual({ kind: "tool", tool: "checkout", args: { item: "x.dev", card: "4242" } });
  });

  it("fails clearly with no API key, without calling fetch", async () => {
    const f = fakeFetch([ok({ content: "x" })]);
    await expect(createGrokModel({ fetchFn: f.fn, apiKey: () => undefined }).next(req)).rejects.toThrow(/XAI_API_KEY is not set/);
    expect(f.calls).toHaveLength(0);
  });
});
