// Structured server log. Callers pass metadata only (ids, counts, kinds, tool names), never a prompt, a value or
// a request body. Tests read `logLines` to run the canary scan over the log.
export const logLines: string[] = [];

export function log(event: string, fields: Record<string, string | number | boolean | undefined> = {}): void {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...fields });
  logLines.push(line);
  if (logLines.length > 5000) logLines.splice(0, logLines.length - 5000);
  if (process.env.NC_LOG !== "silent") console.log(line);
}
