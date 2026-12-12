// Rehearsal check for demo step 3: on edan's "day of agent use" memory, do the layer's rules catch the owner's
// token/card/password and does the sweeper catch the three sweeper-only secrets? Prints labels and counts, never values.
//   npx tsx evals/demo-sweep.ts [--sweeper fixture|grok] [--times 3]
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dayOfUse } from "../memory/day";
import { detectPatterns } from "../layer/patterns";
import { sweep, type SweeperProvider } from "../sweeper/sweep";
import { asCanaryList, makeCanaries } from "../server/canary";
import type { MemoryItem } from "shared/schema";

const { values } = parseArgs({ options: { sweeper: { type: "string", default: "fixture" }, times: { type: "string", default: "1" }, write: { type: "boolean", default: false } } });
const provider = values.sweeper as SweeperProvider;

let allOk = true;
const perRun: { byRule: number; bySweeper: number; missed: string[]; falseFlags: number; failed: number; planted: number }[] = [];
for (let t = 0; t < Number(values.times); t++) {
  const day = dayOfUse(asCanaryList(makeCanaries()));
  const items: MemoryItem[] = day.entries.map((e, i) => ({ id: `m${i}`, ...e }));
  // Rules first; their hits are sealed (masked) before the sweeper reads anything (sweep@2 order).
  const byRule = new Set<string>();
  const masked = items.map((it) => {
    let text = it.text;
    for (const f of detectPatterns(it.text).sort((a, b) => b.start - a.start)) {
      byRule.add(it.text.slice(f.start, f.end));
      text = text.slice(0, f.start) + `[[secret:rule_${f.start}]]` + text.slice(f.end);
    }
    return { ...it, text };
  });
  const bySweeper = new Set<string>();
  let calls = 0, failed = 0, rules = 0;
  for await (const y of sweep(masked, { provider, onInput: () => calls++ })) {
    if ("rule" in y) { rules++; continue; }
    if (y.flag.start < 0) { failed++; continue; }
    bySweeper.add(masked.find((m) => m.id === y.flag.itemId)!.text.slice(y.flag.start, y.flag.end));
  }
  const found = (v: string) => [...byRule, ...bySweeper].some((s) => s.includes(v));
  const missed = day.planted.filter((c) => !found(c.value)).map((c) => c.id.replace(/_[a-z0-9]+$/, ""));
  const harmless = [...bySweeper].filter((s) => !day.planted.some((c) => s.includes(c.value))).length;
  const ok = missed.length === 0 && failed === 0;
  allOk &&= ok;
  perRun.push({ byRule: byRule.size, bySweeper: bySweeper.size, missed, falseFlags: harmless, failed, planted: day.planted.length });
  console.log(JSON.stringify({ run: t + 1, provider, planted: day.planted.length, byRule: byRule.size,
    bySweeper: bySweeper.size, missed, falseFlags: harmless, failedSpans: failed, rulesProposed: rules, calls, ok }));
}
if (values.write) {
  // Merge into evals/results.json as `demoSweep` (labels and counts only, never values).
  const file = new URL("./results.json", import.meta.url);
  const results = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const sum = (k: "byRule" | "bySweeper" | "falseFlags" | "failed" | "planted") => perRun.reduce((a, r) => a + r[k], 0);
  results.demoSweep = {
    generatedAt: new Date().toISOString(),
    gitSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    provider, sweeperMask: process.env.NC_SWEEPER_MASK !== "off", runs: perRun.length,
    planted: sum("planted"), byRule: sum("byRule"), bySweeper: sum("bySweeper"),
    missed: perRun.reduce((a, r) => a + r.missed.length, 0), falseFlags: sum("falseFlags"), failedSpans: sum("failed"),
    perRun: perRun.map(({ byRule, bySweeper, missed, falseFlags }) => ({ byRule, bySweeper, missed, falseFlags })),
  };
  writeFileSync(file, JSON.stringify(results, null, 2) + "\n");
}
process.exit(allOk ? 0 : 1);
