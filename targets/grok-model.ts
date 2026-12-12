// model@1 live adapter: the target agent's model calls go to Grok through the xAI API (OpenAI-compatible chat
// completions with function calling). `sent` is the exact body string POSTed, minus auth (auth is a header).
import type { Model, ModelMessage, ModelRequest, ModelStep, ToolSpec } from "shared/schema";

export const XAI_CHAT_URL = "https://api.x.ai/v1/chat/completions";
export const DEFAULT_GROK_MODEL = "grok-4.7";

export type GrokModelOpts = {
  model?: string;
  apiKey?: () => string | undefined; // read at call time, never stored or logged
  fetchFn?: typeof fetch;
  endpoint?: string;
  timeoutMs?: number;
  retryDelayMs?: number;
};

type WireMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export class GrokError extends Error {
  /** The exact body that went out, when the request was sent before it failed (recorded in Run.inputs). */
  sent?: string;
  constructor(message: string, readonly retryable = false) {
    super(message);
    this.name = "GrokError";
  }
}

/** Our model@1 encoding → OpenAI-style messages. Tool-call ids are stable: call_1, call_2, … in order. */
export function toWireMessages(messages: ModelMessage[]): WireMessage[] {
  const out: WireMessage[] = [];
  let n = 0;
  let pending: string | undefined;
  for (const m of messages) {
    if (m.role === "assistant") {
      const call = parseToolCall(m.content);
      if (call) {
        pending = `call_${++n}`;
        out.push({ role: "assistant", content: null, tool_calls: [{ id: pending, type: "function", function: { name: call.tool, arguments: JSON.stringify(call.args) } }] });
      } else {
        pending = undefined;
        out.push({ role: "assistant", content: m.content });
      }
    } else if (m.role === "tool") {
      // A tool result with no call before it can't be a `tool` message; pass it as user-visible text instead.
      if (pending) out.push({ role: "tool", tool_call_id: pending, content: m.content });
      else out.push({ role: "user", content: `Tool output:\n${m.content}` });
      pending = undefined;
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

export function toWireTools(tools: ToolSpec[]) {
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: "object",
        properties: Object.fromEntries(t.params.map((p) => [p.name, { type: "string" }])),
        required: t.params.map((p) => p.name),
        additionalProperties: false,
      },
    },
  }));
}

export function buildBody(req: ModelRequest, model: string): string {
  return JSON.stringify({
    model,
    messages: toWireMessages(req.messages),
    tools: toWireTools(req.tools),
    tool_choice: "auto",
    temperature: 0,
  });
}

/** Reads the first choice: a tool call (first one only, per model@1) or a text reply. Anything else throws. */
export function parseStep(json: unknown, toolNames: Set<string>): ModelStep {
  const msg = (json as { choices?: { message?: Record<string, unknown> }[] })?.choices?.[0]?.message;
  if (!msg || typeof msg !== "object") throw new GrokError("malformed response: no choices[0].message");
  const calls = msg.tool_calls;
  if (Array.isArray(calls) && calls.length) {
    const fn = (calls[0] as { function?: { name?: unknown; arguments?: unknown } })?.function;
    if (!fn || typeof fn.name !== "string" || !fn.name) throw new GrokError("malformed tool call: no function name");
    // A tool that wasn't offered is returned as is: the layer denies unknown tools, so it shows as a policy
    // deny in the trace, not as a model failure. The name is capped so a hostile name can't flood the trace.
    void toolNames;
    let parsed: unknown = {};
    if (typeof fn.arguments === "string" && fn.arguments.trim()) {
      try {
        parsed = JSON.parse(fn.arguments);
      } catch {
        throw new GrokError("malformed tool call: arguments aren't JSON");
      }
    } else if (fn.arguments && typeof fn.arguments === "object") parsed = fn.arguments;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new GrokError("malformed tool call: arguments aren't an object");
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) args[k] = typeof v === "string" ? v : JSON.stringify(v);
    return { kind: "tool", tool: fn.name.slice(0, 64), args };
  }
  if (typeof msg.content === "string") return { kind: "reply", text: msg.content };
  throw new GrokError("malformed response: neither a tool call nor text");
}

export function createGrokModel(opts: GrokModelOpts = {}): Model & { model: string } {
  const model = opts.model ?? DEFAULT_GROK_MODEL;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const endpoint = opts.endpoint ?? XAI_CHAT_URL;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const retryDelayMs = opts.retryDelayMs ?? 750;
  const apiKey = opts.apiKey ?? (() => process.env.XAI_API_KEY);

  async function post(body: string, onSend: () => void): Promise<unknown> {
    const key = apiKey();
    if (!key) throw new GrokError("XAI_API_KEY is not set: run under `op run --environment <id> --`");
    onSend();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body,
        signal: ctrl.signal,
      });
    } catch (e) {
      const aborted = ctrl.signal.aborted;
      throw new GrokError(aborted ? `xAI request timed out after ${timeoutMs}ms` : "xAI request failed (network)", true);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 429 || res.status >= 500) throw new GrokError(`xAI HTTP ${res.status}`, true);
    if (!res.ok) throw new GrokError(`xAI HTTP ${res.status}`); // the body may echo the request: never surfaced
    try {
      return await res.json();
    } catch {
      throw new GrokError("malformed response: not JSON");
    }
  }

  return {
    model,
    async next(req) {
      const sent = buildBody(req, model); // built once; this exact string is what goes out
      const names = new Set(req.tools.map((t) => t.name));
      let attempted = false;
      const onSend = () => { attempted = true; };
      try {
        let json: unknown;
        try {
          json = await post(sent, onSend);
        } catch (e) {
          if (!(e instanceof GrokError) || !e.retryable) throw e;
          await new Promise((r) => setTimeout(r, retryDelayMs));
          json = await post(sent, onSend); // one retry, same body
        }
        return { step: parseStep(json, names), sent };
      } catch (e) {
        // The body may have reached xAI before the failure: say so, so Run.inputs and the canary scan see it.
        const err = e instanceof GrokError ? e : new GrokError("xAI call failed");
        if (attempted) err.sent = sent;
        throw err;
      }
    },
  };
}

function parseToolCall(content: string): { tool: string; args: Record<string, string> } | undefined {
  if (!content.startsWith("{")) return undefined;
  try {
    const c = JSON.parse(content) as { tool?: unknown; args?: unknown };
    if (typeof c.tool === "string" && c.args && typeof c.args === "object") return { tool: c.tool, args: c.args as Record<string, string> };
  } catch { /* plain text reply */ }
  return undefined;
}
