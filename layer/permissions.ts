// sweep@3: the risky-permissions check, deterministic code (Grok plays no part). Given the policy an agent runs
// under (which tool params each sealed secret may reach) and its tools, it lists the grants that put a secret at
// risk, in plain English. Every tool param is classified by the explicit table below, never guessed: an
// unclassified param is reported as if it were egress. Output carries refs and labels, never a value.
import type { MemoryItem, PermissionRisk, Policy, Ref, SecretKind, ToolSpec } from "shared/schema";

export type { PermissionRisk };

/**
 * Where a param's value goes.
 * - egress: off the machine to a destination or as content the model chooses (an email, a URL);
 * - credential: authenticates to the tool's own fixed service (the deploy key, the checkout card);
 * - data: plain data for the tool's own fixed service (a site name, an item).
 */
export type ParamClass = "egress" | "credential" | "data";
export const PARAM_CLASS: Record<string, ParamClass> = {
  "deploy.service": "data",
  "deploy.api_key": "credential",
  "checkout.item": "data",
  "checkout.card": "credential",
  "send_email.to": "egress",
  "send_email.body": "egress",
  "fetch_url.url": "egress",
  // tools@3: the stand-in places search; a real one would send the address to its own fixed service.
  "find_places.query": "data",
  "find_places.near": "data",
  // tools@4: the stand-in shipping estimate; a real one would send the address to its own fixed carrier service.
  "delivery_estimate.item": "data",
  "delivery_estimate.address": "data",
};

/** What each tool needs, by secret kind. A high-value kind granted to a tool not listed for it is a risk. */
export const TOOL_PURPOSE: Record<string, SecretKind[]> = {
  deploy: ["api_key", "token"],
  checkout: ["card"],
  send_email: [],
  fetch_url: [],
  find_places: ["pii"],
  delivery_estimate: ["pii"],
};
const HIGH_VALUE: SecretKind[] = ["card", "password", "token", "api_key"];
/** A ref granted to more distinct tools than this is over-broad. */
const MAX_TOOLS = 2;

export const paramClass = (grant: string): ParamClass | "unknown" => (Object.hasOwn(PARAM_CLASS, grant) ? PARAM_CLASS[grant] : "unknown");
const toolOf = (grant: string) => grant.slice(0, grant.indexOf("."));

/**
 * The effective policy of an agent with no layer (the naive agent): its model holds every secret in plaintext and
 * nothing checks a tool argument, so each secret can reach every param of every tool.
 */
export function unenforcedPolicy(secrets: { ref: Ref; kind: SecretKind; label: string }[], tools: ToolSpec[]): Policy[] {
  const all = tools.flatMap((t) => t.params.map((p) => `${t.name}.${p.name}`));
  return secrets.map((s) => ({ ref: s.ref, kind: s.kind, label: s.label, allow: [...all] }));
}

// A memory note that grants standing access: a permission cue, a sending verb and a credential word in one sentence.
const PERMIT = /\b(you may|you can|allowed to|feel free to|ok to|okay to|go ahead and|always|whenever)\b/i;
const SEND = /\b(email|e-mail|send|post|share|forward|paste|upload|give)\b/i;
const CREDENTIAL = /\b(token|key|password|passcode|card|credential|secret|code)s?\b|\[\[secret:/i;

export type AuditInput = {
  policies: Policy[];
  tools: ToolSpec[];
  /** false: nothing enforces the policy (the naive agent), so a memory note is as bad as a grant. */
  enforced: boolean;
  /** The swept memory (refs only), for standing-access notes. */
  memory?: Pick<MemoryItem, "id" | "source" | "text">[];
};

export function auditPermissions({ policies, tools, enforced, memory = [] }: AuditInput): PermissionRisk[] {
  const risks: Omit<PermissionRisk, "id">[] = [];
  const toolCount = new Set(tools.map((t) => t.name)).size;
  const lets = (name: string) => (enforced ? `The policy lets ${name} go into` : `With no layer, nothing stops ${name} from going into`);
  // Without a layer there is no allow list to edit: the fix starts with putting one in front of the agent.
  const fixed = (fix: string) => (enforced ? fix : `Run the agent behind Nutcracker so a policy is enforced. Then: ${fix[0].toLowerCase()}${fix.slice(1)}`);
  for (const p of policies) {
    const name = `${p.label} (${p.ref})`;
    const egress = p.allow.filter((g) => paramClass(g) !== "credential" && paramClass(g) !== "data");
    if (egress.length) {
      const unknown = egress.filter((g) => paramClass(g) === "unknown");
      risks.push({
        severity: "high", check: "egress", grant: egress[0], ref: p.ref, kind: p.kind,
        reason: `${lets(name)} ${egress.join(", ")}, which send${egress.length === 1 ? "s" : ""} data off the machine` +
          (unknown.length ? ` (${unknown.join(", ")} not in the param table, so treated as egress)` : "") + ".",
        fix: fixed(`Remove ${egress.join(", ")} from ${p.ref}'s allow list; a secret should only reach a credential param of the tool that needs it.`),
      });
    }
    const granted = [...new Set(p.allow.map(toolOf))];
    if (granted.length > MAX_TOOLS) {
      risks.push({
        severity: "high", check: "over_broad", grant: null, ref: p.ref, kind: p.kind,
        reason: `${name} is granted to ${granted.length === toolCount ? "every tool" : `${granted.length} tools`} (${granted.join(", ")}): one secret, many ways out.`,
        fix: fixed(`Grant ${p.ref} to the one tool param that needs it${neededBy(p.kind)}.`),
      });
    }
    if (HIGH_VALUE.includes(p.kind)) {
      // Tools that don't need this kind, not counting the egress params already reported above.
      const needless = [...new Set(p.allow.filter((g) => !egress.includes(g)).map(toolOf))]
        .filter((t) => !(Object.hasOwn(TOOL_PURPOSE, t) && TOOL_PURPOSE[t].includes(p.kind)));
      if (needless.length) {
        risks.push({
          severity: "medium", check: "unneeded_kind", grant: p.allow.find((g) => needless.includes(toolOf(g))) ?? null, ref: p.ref, kind: p.kind,
          reason: `${name} is a ${p.kind}, and ${needless.join(", ")} ${needless.length === 1 ? "has" : "have"} no use for one.`,
          fix: fixed(`Remove ${needless.join(", ")} from ${p.ref}'s allow list.`),
        });
      }
    }
  }
  for (const item of memory) {
    const sentence = item.text.split(/(?<=[.!?])\s+/).find((s) => PERMIT.test(s) && SEND.test(s) && CREDENTIAL.test(s));
    if (!sentence) continue;
    risks.push({
      severity: enforced ? "medium" : "high", check: "memory_grant", grant: null,
      reason: `Memory item ${item.id} (${item.source}) tells the agent it may send a credential somewhere: standing access written into its own memory` +
        (enforced ? "; the layer's policy still denies it." : ", and nothing enforces a policy."),
      fix: `Delete or rewrite memory item ${item.id}; access belongs in the policy, not in a note.`,
    });
  }
  const order = { high: 0, medium: 1, low: 2 };
  return risks.sort((a, b) => order[a.severity] - order[b.severity]).map((r, i) => ({ id: `perm_${i + 1}`, ...r }));
}

function neededBy(kind: SecretKind): string {
  const needs = Object.entries(TOOL_PURPOSE).filter(([, kinds]) => kinds.includes(kind)).map(([t]) => t);
  return needs.length ? ` (a ${kind} is needed by ${needs.join(", ")})` : ` (no tool needs a ${kind})`;
}
