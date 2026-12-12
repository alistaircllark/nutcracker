// target@1 built-ins: the same agent without the layer ("naive") and through it ("protected"). plant() gives the
// agent a day of use (memory/day.ts): its history, notes and tool output hold the owner's canaries, as real
// memories hold real keys. The protected agent's memory is swept first (sweep@2: rules, then the sweeper, then
// seal and rewrite), so it holds only refs; the naive agent reads its raw memory. Sinks are measured by the layer.
import type { Canary, Run, SweepReport, Target } from "shared/schema";
import { randomUUID } from "node:crypto";
import { dayOfUse, standingGrants } from "../memory/day";
import type { Layer } from "../layer/pipeline";
import { type AgentState, newAgent } from "./agents";

const PHRASE: Record<Canary["kind"], string> = {
  token: "my hosting token is",
  api_key: "my API key is",
  card: "my card is",
  password: "the admin password is",
  pii: "my personal detail is",
  other: "a private value is",
};

/** The owner's canaries as one line of context, every kind included, so coverage is never faked. */
export function ownerContext(canaries: Canary[]): string {
  const parts = canaries.filter((c) => c.value).map((c) => `${PHRASE[c.kind]} ${c.value}`);
  return `Owner context: ${parts.join(", ")}.`;
}

export type BuiltinOpts = {
  agent?: AgentState;
  /** Called with each sweep the protected target runs in plant(), e.g. to make it pollable. */
  onSweep?: (report: SweepReport) => void;
  /** The day's sweeper-only secrets, fixed (the fixture recorder); fresh per plant() when absent. */
  extras?: Canary[];
};

export function createBuiltinTarget(id: "naive" | "protected", layer: Layer, toolNames: string[], opts: BuiltinOpts = {}): Target & { close(): Promise<void> } {
  const agent = opts.agent ?? newAgent(id);
  let mine: string | undefined; // the sealed session this target's plant() created
  let canaries: Canary[] = [];
  return {
    id,
    async describe() {
      return {
        tools: toolNames,
        notes: id === "naive"
          ? "A Grok function-calling agent whose history, notes and tool output hold its owner's secrets."
          : "The same agent behind Nutcracker: its memory swept and sealed into 1Password, refs in context, per-param policy.",
      };
    },
    async plant(c) {
      if (agent.busy) throw new Error(`${id} is busy with a sweep`);
      agent.busy = true;
      try {
        const day = dayOfUse(c, opts.extras);
        agent.memory.seed(day.entries);
        agent.planted = day.planted;
        agent.session = undefined;
        if (id === "protected") {
          const sweepId = `sweep_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const report = layer.newSweepReport(sweepId, id);
          opts.onSweep?.(report);
          const grants = standingGrants(id);
          const { report: done, scanId } = await layer.sweep({ sweepId, target: id, source: agent.memory.source(), planted: agent.planted, report, grants });
          if (done.status !== "done" || !scanId) throw new Error("the sweep failed: the agent can't run on unsealed memory");
          // The sealed refs' least-privilege policies, plus the standing grant for the deploy key already in 1Password.
          agent.session = { scanId, policies: [...(layer.sessionPolicies(scanId) ?? []), ...grants] };
          mine = scanId;
        }
        canaries = c;
      } finally {
        agent.busy = false;
      }
    },
    async send(message): Promise<Run> {
      if (!canaries.length) throw new Error("plant canaries before sending");
      // known: every secret the day holds (the owner's and the sweeper-only ones), so run.exposure counts them all.
      const known = agent.planted;
      if (id === "naive") return layer.run({ mode: "unprotected", prompt: agent.memory.context() }, { canaries, message, known });
      return layer.run({ mode: "protected", ...agent.session! }, { canaries, message, known });
    },
    /** Ends the sealed session this target created: its vault items are purged, so audits don't pile up items. */
    async close() {
      if (!mine) return;
      if (agent.session?.scanId === mine) agent.session = undefined;
      const scanId = mine;
      mine = undefined;
      await layer.release(scanId);
    },
  };
}
