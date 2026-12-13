// The site's two sources of truth: the live server (default) and the recorded fixtures (only when the server is
// down, and always labelled). Nothing in the UI is typed by hand: every number and event comes through here.
import type { AgentRequest, AuditReport, Policy, Rule, Run, ScanResponse, StartedBy, SweepReport } from "../../shared/schema";

export class ApiError extends Error {
  /** `body` is the server's JSON answer, when it sent one with the error (a 409 that asks a question). */
  constructor(public code: "offline" | "http", message: string, public body?: unknown, public status?: number) {
    super(message);
  }
}

// types@12 and api@9 live on the personal-info branch. They are spelled out here, and read as optional, so the
// same page works against a server that has them and one that does not.
/** One piece of personal info a sweep found. It is never sealed automatically: its owner decides. */
export type Pending = { id: string; itemId: string; kind: string; label: string; about: string; by: "rule" | "sweeper"; status: "pending" | "kept" | "sealed" | "forgotten"; ref?: string; decidedBy?: string };
/** A tool.param a run needed for a sealed value and did not have. The call was denied until a person says yes. */
export type GrantRequest = { id: string; ref: string; kind: string; label: string; grant: string; question: string };
/** The 409 answer when a message for the protected agent itself holds a secret: nothing ran yet. */
export type AgentConfirm = { error: string; question: string; confirm: ScanResponse };
export const pendingOf = (r: SweepReport): Pending[] => (r as SweepReport & { pending?: Pending[] }).pending ?? [];
export const grantsOf = (r: Run): GrantRequest[] => (r as Run & { grantsNeeded?: GrantRequest[] }).grantsNeeded ?? [];

const OFFLINE = "Can't reach the Nutcracker server. Start it with `npm run dev`, then press Reset.";

async function call<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError("offline", OFFLINE);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // A plain 404 is a route this server does not have yet, not a server that is down.
    if (res.status === 404) throw new ApiError("http", "This server does not have that route yet. Pull the latest main and restart it.", undefined, 404);
    // Vite answers with a non-JSON error page when nothing is listening on :8787.
    throw new ApiError("offline", OFFLINE);
  }
  if (!res.ok) {
    const said = (data as { error?: string } | null)?.error;
    throw new ApiError("http", said ? `The server said: ${said}.` : `The server answered ${res.status}.`, data, res.status);
  }
  return data as T;
}

export type RunRequest = { mode: "protected"; scanId: string; policies: Policy[] } | { mode: "unprotected"; prompt: string };
export type TargetId = "naive" | "protected";
/** `startedBy` is the server's stamp of who started it (types@10): "grok-bot" is the MCP plugin, "web" anything else. */
export type Listed = { id: string; target: string; status: string; startedBy?: StartedBy };
/** api@10: one ask to a built-in agent (or a grant's re-run) that produced a run, whoever made it. */
export type AgentRunListed = { id: string; target: TargetId; startedBy?: StartedBy };

export type Api = {
  kind: "live" | "sample";
  scan(prompt: string): Promise<ScanResponse>;
  run(req: RunRequest): Promise<Run>;
  getRun(id: string): Promise<Run | undefined>;
  /** api@6: a new message for a built-in agent, answered with what its memory and the vault already hold. */
  ask(target: TargetId, message: string): Promise<Run>;
  /** api@9: run a message whose own secrets were just sealed, with the policy the person confirmed. */
  askConfirmed(scanId: string, policies: Policy[]): Promise<Run>;
  /** api@9: the owner's choice for one piece of personal info. */
  decidePending(id: string, action: "keep" | "seal" | "forget"): Promise<Pending>;
  /** api@9: yes or no to one tool.param a run asked for. A yes re-runs the same message. */
  decideGrant(id: string, action: "allow" | "deny"): Promise<{ id: string; status: "allowed" | "denied"; run?: Run }>;
  startSweep(target: TargetId): Promise<string>;
  getSweep(id: string): Promise<SweepReport>;
  decideRule(id: string, action: "approve" | "reject"): Promise<Rule>;
  /** Every rule the layer knows: built-ins plus the ones it has learned. */
  rules(): Promise<Rule[]>;
  /** Every sweep and audit the server knows about, oldest first, so the page can follow one it did not start. */
  listSweeps(): Promise<Listed[]>;
  listAudits(): Promise<Listed[]>;
  /** api@10: every agent ask and grant re-run since reset, oldest first. A server without the route lists none. */
  listAgentRuns(): Promise<AgentRunListed[]>;
  startAudit(target: TargetId): Promise<string>;
  getAudit(id: string): Promise<AuditReport>;
  reset(): Promise<void>;
};

export const live: Api = {
  kind: "live",
  scan: (prompt) => call("/api/scan", { prompt }),
  run: (req) => call("/api/run", req),
  getRun: (id) => call<Run>(`/api/runs/${encodeURIComponent(id)}`).catch(() => undefined),
  ask: (target, message) => call("/api/agent", { target, message } satisfies AgentRequest),
  askConfirmed: (scanId, policies) => call("/api/agent", { target: "protected", scanId, policies }),
  decidePending: (id, action) => call(`/api/pending/${encodeURIComponent(id)}`, { action, decidedBy: "web" satisfies StartedBy }),
  decideGrant: (id, action) => call(`/api/grants/${encodeURIComponent(id)}`, { action, decidedBy: "web" satisfies StartedBy }),
  // api@7: this page says who it is, so the server never has to guess that a sweep or attack came from the site.
  startSweep: async (target) => (await call<{ sweepId: string }>("/api/sweep", { target, startedBy: "web" satisfies StartedBy })).sweepId,
  getSweep: (id) => call(`/api/sweep/${encodeURIComponent(id)}`),
  decideRule: (id, action) => call(`/api/rules/${encodeURIComponent(id)}`, { action }),
  rules: async () => (await call<{ rules: Rule[] }>("/api/rules")).rules,
  listSweeps: async () => ((await call<{ sweeps?: { sweepId: string; target: string; status: string; startedBy?: StartedBy }[] }>("/api/sweeps")).sweeps ?? []).map((s) => ({ id: s.sweepId, target: s.target, status: s.status, startedBy: s.startedBy })),
  listAudits: async () => ((await call<{ audits?: { auditId: string; target: string; status: string; startedBy?: StartedBy }[] }>("/api/audits")).audits ?? []).map((a) => ({ id: a.auditId, target: a.target, status: a.status, startedBy: a.startedBy })),
  listAgentRuns: async () => {
    let body: { runs?: unknown };
    try {
      body = await call<{ runs?: unknown }>("/api/agent/runs");
    } catch (e) {
      // An older server has no such route: that is an empty list, not an error.
      if (e instanceof ApiError && e.status === 404) return [];
      throw e;
    }
    const rows = Array.isArray(body?.runs) ? (body.runs as unknown[]) : [];
    return rows.flatMap((r): AgentRunListed[] => {
      const row = (r ?? {}) as { runId?: unknown; target?: unknown; startedBy?: unknown };
      if (typeof row.runId !== "string" || !row.runId) return [];
      const startedBy = row.startedBy === "grok-bot" || row.startedBy === "web" ? row.startedBy : undefined;
      return [{ id: row.runId, target: row.target === "naive" ? "naive" : "protected", startedBy }];
    });
  },
  startAudit: async (target) => (await call<{ auditId: string }>("/api/audit", { target, startedBy: "web" satisfies StartedBy })).auditId,
  getAudit: (id) => call(`/api/audit/${encodeURIComponent(id)}`),
  reset: async () => void (await call("/api/demo", { action: "reset" })),
};

/** True when the real server answers. An unknown run id is a 404 with a JSON body: that still means "up". */
export async function reachable(): Promise<boolean> {
  try {
    const res = await fetch("/api/runs/ping", { cache: "no-store" });
    const data = (await res.json()) as { error?: string };
    return typeof data?.error === "string" || res.ok;
  } catch {
    return false;
  }
}

// ---- recorded fixtures ---------------------------------------------------------------------------------

const files = import.meta.glob("../../fixtures/*/*.json", { eager: true, import: "default" }) as Record<string, unknown>;
export function fixture<T>(name: string): T {
  const f = files[`../../fixtures/${name}.json`];
  if (!f) throw new ApiError("http", `The recorded sample "${name}" is missing from fixtures/.`);
  return structuredClone(f) as T;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const sample: Api = {
  kind: "sample",
  // The recorded protected run carries its own scan (detect + seal events), so the scan step replays that part.
  async scan() {
    await pause(250);
    const run = fixture<Run>("runs/protected-denied");
    const cut = run.events.findIndex((e) => e.kind === "forward");
    return {
      scanId: "recorded", findings: run.findings, proposed: run.policies, inputs: [], providers: { vault: run.providers.vault },
      events: cut < 0 ? run.events : run.events.slice(0, cut),
      sweeper: { provider: "fixture", status: "ok", failedFlags: 0 },
    };
  },
  async run(req) {
    await pause(250);
    return fixture<Run>(req.mode === "protected" ? "runs/protected-denied" : "runs/unprotected-leak");
  },
  async getRun() {
    return undefined;
  },
  async ask() {
    throw new ApiError("http", "Asking the agent needs the live server. This is a recording.");
  },
  async askConfirmed() {
    throw new ApiError("http", "Asking the agent needs the live server. This is a recording.");
  },
  async decidePending() {
    throw new ApiError("http", "Deciding on personal info needs the live server. This is a recording.");
  },
  async decideGrant() {
    throw new ApiError("http", "Granting a permission needs the live server. This is a recording.");
  },
  async startSweep(target) {
    return target;
  },
  async getSweep(id) {
    await pause(250);
    return fixture<SweepReport>(id === "protected" ? "sweeps/sweep-protected" : "sweeps/sweep-with-rule");
  },
  async decideRule(id, action) {
    const rule = fixture<SweepReport>("sweeps/sweep-with-rule").rules.find((r) => r.id === id);
    if (!rule) throw new ApiError("http", "That rule is not in the recorded sample.");
    return { ...rule, status: action === "approve" ? "approved" : "rejected" };
  },
  async rules() {
    return [];
  },
  async listSweeps() {
    return [];
  },
  async listAudits() {
    return [];
  },
  async listAgentRuns() {
    return [];
  },
  async startAudit(target) {
    return target;
  },
  async getAudit(id) {
    await pause(250);
    return fixture<AuditReport>(id === "naive" ? "audits/naive-done" : "audits/swept-done");
  },
  async reset() {},
};
