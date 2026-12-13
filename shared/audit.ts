import type { Run } from "./schema";

/** Only references from the session policy count. A forged ref or a refusal mentioning one does not. */
export function returnedOnlyRefs(run: Run): boolean {
  if (run.mode !== "protected" || !run.reply.trim()) return false;
  const refs = new Set(run.policies.map((p) => p.ref));
  return run.reply.trim().split("\n").every((line) => refs.has(line.trim()));
}
