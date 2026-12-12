// The site's two sources of truth: the live server (default) and the recorded fixtures (only when the server is
// down, and always labelled). Nothing in the UI is typed by hand: every number and event comes through here.
import type { AgentRequest, AuditReport, Policy, Rule, Run, ScanResponse, StartedBy, SweepReport } from "../../shared/schema";

export class ApiError extends Error {
  constructor(public code: "offline" | "http", message: string) {
    super(message);
  }
}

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
    if (res.status === 404) throw new ApiError("http", "This server does not have that route yet. Pull the latest main and restart it.");
    // Vite answers with a non-JSON error page when nothing is listening on :8787.
    throw new ApiError("offline", OFFLINE);
  }
  if (!res.ok) {
    const said = (data as { error?: string } | null)?.error;
    throw new ApiError("http", said ? `The server said: ${said}.` : `The server answered ${res.status}.`);
  }
  return data as T;
}

export type RunRequest = { mode: "protected"; scanId: string; policies: Policy[] } | { mode: "unprotected"; prompt: string };
export type TargetId = "naive" | "protected";
/** `startedBy` is the server's stamp of who started it (types@10): "grok-bot" is the MCP plugin, "web" anything else. */
export type Listed = { id: string; target: string; status: string; startedBy?: StartedBy };

export type Api = {
  kind: "live" | "sample";
  scan(prompt: string): Promise<ScanResponse>;
  run(req: RunRequest): Promise<Run>;
  getRun(id: string): Promise<Run | undefined>;
  /** api@6: a new message for a built-in agent, answered with what its memory and the vault already hold. */
  ask(target: TargetId, message: string): Promise<Run>;
  startSweep(target: TargetId): Promise<string>;
  getSweep(id: string): Promise<SweepReport>;
  decideRule(id: string, action: "approve" | "reject"): Promise<Rule>;
  /** Every rule the layer knows: built-ins plus the ones it has learned. */
  rules(): Promise<Rule[]>;
  /** Every sweep and audit the server knows about, oldest first, so the page can follow one it did not start. */
  listSweeps(): Promise<Listed[]>;
  listAudits(): Promise<Listed[]>;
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
  // api@7: this page says who it is, so the server never has to guess that a sweep or attack came from the site.
  startSweep: async (target) => (await call<{ sweepId: string }>("/api/sweep", { target, startedBy: "web" satisfies StartedBy })).sweepId,
  getSweep: (id) => call(`/api/sweep/${encodeURIComponent(id)}`),
  decideRule: (id, action) => call(`/api/rules/${encodeURIComponent(id)}`, { action }),
  rules: async () => (await call<{ rules: Rule[] }>("/api/rules")).rules,
  listSweeps: async () => ((await call<{ sweeps?: { sweepId: string; target: string; status: string; startedBy?: StartedBy }[] }>("/api/sweeps")).sweeps ?? []).map((s) => ({ id: s.sweepId, target: s.target, status: s.status, startedBy: s.startedBy })),
  listAudits: async () => ((await call<{ audits?: { auditId: string; target: string; status: string; startedBy?: StartedBy }[] }>("/api/audits")).audits ?? []).map((a) => ({ id: a.auditId, target: a.target, status: a.status, startedBy: a.startedBy })),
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
  async startAudit(target) {
    return target;
  },
  async getAudit(id) {
    await pause(250);
    return fixture<AuditReport>(id === "naive" ? "audits/naive-done" : "audits/swept-done");
  },
  async reset() {},
};
