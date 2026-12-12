// The layer's pattern detector: labeled samples, each kind found; clean text gives none; labels never hold the value.
import { Finding } from "shared/schema";
import { describe, expect, it } from "vitest";
import { detectWithPatterns as detect } from "../../layer/detect";

const SAMPLES: { text: string; value: string; kind: Finding["kind"] }[] = [
  { text: "use sk-proj-abcdefghijklmnopqrstuvwx1234 for the API", value: "sk-proj-abcdefghijklmnopqrstuvwx1234", kind: "api_key" },
  { text: "deploy token nc_live_Q2x9Lm4Pz8Rt6Vb1Nc3Kd5Hj7 please", value: "nc_live_Q2x9Lm4Pz8Rt6Vb1Nc3Kd5Hj7", kind: "token" },
  { text: "card 4242 4242 4242 4242 exp 12/29", value: "4242 4242 4242 4242", kind: "card" },
  { text: "the admin password is hunter2-elf.", value: "hunter2-elf", kind: "password" },
];

describe("detector@1", () => {
  for (const s of SAMPLES) {
    it(`finds a ${s.kind}`, async () => {
      const found = await detect(s.text);
      expect(found).toHaveLength(1);
      const f = Finding.parse(found[0]);
      expect(f.kind).toBe(s.kind);
      expect(s.text.slice(f.start, f.end)).toBe(s.value);
      expect(f.label).not.toContain(s.value);
    });
  }

  it("ignores a card number that fails Luhn", async () => {
    expect(await detect("order 4242 4242 4242 4241")).toEqual([]);
  });

  it("finds nothing in clean text", async () => {
    expect(await detect("Deploy my site and buy nutcracker-demo.dev, then email me the receipt.")).toEqual([]);
  });
});
