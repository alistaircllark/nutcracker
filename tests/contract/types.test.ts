// types@7 + fixtures@3: every fixture in fixtures/ parses, and every scene the UI needs exists.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AuditReport, Run, ScanResponse, SweepReport } from "shared/schema";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

const ROOT = join(import.meta.dirname, "../../fixtures");
const KINDS: { dir: string; schema: z.ZodType; scenes: string[] }[] = [
  { dir: "runs", schema: Run, scenes: ["unprotected-leak", "protected-denied", "protected-ok", "vault-unavailable"] },
  { dir: "scans", schema: ScanResponse, scenes: ["scan-voice"] },
  { dir: "sweeps", schema: SweepReport, scenes: ["sweep-running", "sweep-done", "sweep-with-rule", "sweep-protected"] },
  { dir: "audits", schema: AuditReport, scenes: ["naive-done", "swept-done"] },
];
const jsonIn = (dir: string) => (existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".json")) : []);

describe("types@7", () => {
  for (const k of KINDS) {
    if (!existsSync(join(ROOT, k.dir))) {
      // Generated from a real run, never typed by hand, so they wait for the code that produces them.
      it.todo(`fixtures/${k.dir} (${k.scenes.join(", ")}): not built yet, the sweep path (memory@1 + sweep@2 route) doesn't exist`);
      continue;
    }
    it(`fixtures/${k.dir} has every fixtures@3 scene`, () => {
      expect(jsonIn(k.dir).map((f) => f.replace(/\.json$/, ""))).toEqual(expect.arrayContaining(k.scenes));
    });
    for (const file of jsonIn(k.dir)) {
      it(`${k.dir}/${file} parses`, () => {
        const parsed = k.schema.safeParse(JSON.parse(readFileSync(join(ROOT, k.dir, file), "utf8")));
        expect(parsed.error?.issues ?? []).toEqual([]);
      });
    }
  }
});

// types@5: the recorded scenes carry run.exposure (the headline "secrets sent to the model in plaintext").
describe("fixtures carry exposure", () => {
  const read = (dir: string, name: string) => JSON.parse(readFileSync(join(ROOT, dir, `${name}.json`), "utf8"));
  it("naive scenes sent secrets to the model; protected scenes sent 0", () => {
    expect(read("runs", "unprotected-leak").exposure.secretsToModel).toBeGreaterThan(0);
    expect(read("audits", "naive-done").exposure.secretsToModel).toBeGreaterThan(0);
    for (const name of ["protected-denied", "protected-ok", "vault-unavailable"]) expect(read("runs", name).exposure.secretsToModel).toBe(0);
    expect(read("audits", "swept-done").exposure.secretsToModel).toBe(0);
  });
});
