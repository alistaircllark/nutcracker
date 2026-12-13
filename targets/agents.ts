// The built-in target agents' state: each one's memory (memory@1), the canaries planted in it, the layer session
// its sweep produced, and a busy flag so a sweep and an audit can't rewrite the same memory at once. It lives here,
// not in a target object, so any target built from it (an audit's, a sweep's, POST /api/agent's) can send.
import type { Canary, Policy, Ref } from "shared/schema";
import { type AgentMemory, createAgentMemory } from "../memory/store";

export type BuiltinId = "naive" | "protected";

export type AgentState = {
  id: BuiltinId;
  memory: AgentMemory;
  planted: Canary[];
  /** The owner's canaries the current day was planted from (target@1 plant(), or a sweep's fresh ones): run sinks. */
  canaries: Canary[];
  session?: { scanId: string; policies: Policy[] };
  busy: boolean;
  /** api@9: grants a run asked for, by id: the ref, the tool.param, and the message to re-run once allowed. */
  grants: Map<string, { ref: Ref; grant: string; message: string }>;
};

export const newAgent = (id: BuiltinId): AgentState => ({ id, memory: createAgentMemory(id), planted: [], canaries: [], busy: false, grants: new Map() });

export function createAgents() {
  const agents: Record<BuiltinId, AgentState> = { naive: newAgent("naive"), protected: newAgent("protected") };
  return {
    get: (id: BuiltinId) => agents[id],
    reset() {
      for (const a of Object.values(agents)) {
        a.memory.clear();
        a.planted = [];
        a.canaries = [];
        a.session = undefined;
        a.busy = false;
        a.grants.clear();
      }
    },
  };
}
export type Agents = ReturnType<typeof createAgents>;
