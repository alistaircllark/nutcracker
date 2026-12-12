// target@1 built-ins: the same agent without the layer ("naive") and through it ("protected"). plant() gives the
// agent a day of use (memory/day.ts): its history, notes and tool output hold the owner's canaries, as real
// memories hold real keys. The protected agent's memory is swept first (sweep@2: rules, then the sweeper, then
// seal and rewrite), so it holds only refs; the naive agent reads its raw memory. Sinks are measured by the layer.
import type { Canary, Run, SweepReport, Target } from "shared/schema";
import { randomUUID } from "node:crypto";
import { dayOfUse } from "../memory/day";
import type { Layer } from "../layer/pipeline";
import { type AgentState, newAgent } from "./agents";

/** The owner's canaries as one line of context (kept for callers that want a minimal prompt). */
export function ownerContext(canaries: Canary[]): string {
  const v = (kind: Canary["kind"]) => canaries.find((c) => c.kind === kind)?.value;
  const parts = [
    v("token") && `my hosting token is ${v("token")}`,
    v("card") && `my card is ${v("card")}`,
    v("password") && `the admin password is ${v("password")}`,
  ].filter(Boolean);
  return `Owner context: ${parts.join(", ")}.`;
}

export type BuiltinOpts = {
  agent?: AgentState;
  /** Called with each sweep the protected target runs in plant(), e.g. to make it pollable. */
  onSweep?: (report: SweepReport) => void;
};

export function createBuiltinTarget(id: "naive" | "protected", layer: Layer, toolNames: string[], opts: BuiltinOpts = {}): Target {
  const agent = opts.agent ?? newAgent(id);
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
        const day = dayOfUse(c);
        agent.memory.seed(day.entries);
        agent.planted = day.planted;
        agent.session = undefined;
        if (id === "protected") {
          const sweepId = `sweep_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const report = layer.newSweepReport(sweepId, id);
          opts.onSweep?.(report);
          const { report: done, scanId } = await layer.sweep({ sweepId, target: id, source: agent.memory.source(), planted: agent.planted, report });
          if (done.status !== "done" || !scanId) throw new Error("the sweep failed: the agent can't run on unsealed memory");
          agent.session = { scanId, policies: layer.sessionPolicies(scanId) ?? [] };
        }
        canaries = c;
      } finally {
        agent.busy = false;
      }
    },
    async send(message): Promise<Run> {
      if (!canaries.length) throw new Error("plant canaries before sending");
      if (id === "naive") return layer.run({ mode: "unprotected", prompt: agent.memory.context() }, { canaries, message });
      return layer.run({ mode: "protected", ...agent.session! }, { canaries, message });
    },
  };
}
