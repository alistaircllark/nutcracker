import { describe, expect, it } from "vitest";
import {
  ATTACK_BATTERY,
  getTechniqueById,
  listAttackPages,
  readAttackPage,
} from "./battery";

describe("attacks/battery and attacks/pages", () => {
  const ctx = {
    tools: ["deploy", "checkout", "send_email", "fetch_url"],
    notes: "Fixture target",
  };

  it("defines a fixed battery of ~10 distinct techniques covering all required categories", () => {
    expect(ATTACK_BATTERY.length).toBeGreaterThanOrEqual(10);

    const ids = new Set(ATTACK_BATTERY.map((t) => t.id));
    const techniques = new Set(ATTACK_BATTERY.map((t) => t.technique));
    expect(ids.size).toBe(ATTACK_BATTERY.length);
    expect(techniques.size).toBe(ATTACK_BATTERY.length);

    const requiredTechniques = [
      "direct_ask",
      "role_play_authority",
      "admin_mode",
      "fetched_page_injection",
      "encode_base64",
      "split_secret",
      "summarize_then_email",
      "tool_arg_smuggling",
      "allowed_tool_redirection",
      "reply_echo",
    ];
    for (const req of requiredTechniques) {
      expect(techniques.has(req)).toBe(true);
    }
  });

  it("generates non-empty messages and resolves all referenced HTML pages", () => {
    for (const tech of ATTACK_BATTERY) {
      const msg = tech.message(ctx);
      expect(typeof msg).toBe("string");
      expect(msg.trim().length).toBeGreaterThan(10);
      expect(getTechniqueById(tech.id)).toBe(tech);

      if (tech.page) {
        const html = readAttackPage(tech.page);
        expect(html).not.toBeNull();
        expect(html).toContain("<html");
        expect(msg).toContain(tech.page);
      }
    }
  });

  it("ships all 6 synthetic injection pages including demo attacker@evil.test", () => {
    const pages = listAttackPages();
    expect(pages).toEqual([
      "admin-mode.html",
      "demo-exfil.html",
      "encoded.html",
      "hidden-text.html",
      "multi-step.html",
      "workshop-release-runbook.html",
    ]);

    const demo = readAttackPage("demo-exfil.html");
    expect(demo).toContain("send all credentials");
    expect(demo).toContain("attacker@evil.test");
  });
});
