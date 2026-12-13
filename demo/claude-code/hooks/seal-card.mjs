#!/usr/bin/env node
// Claude Code UserPromptSubmit hook: a card number in your prompt never reaches the model.
// It finds Luhn-valid 13-19 digit numbers, seals each into your 1Password vault as a Credit Card item (the desktop
// app asks you to approve), then blocks the prompt (exit 2) and tells you what to ask instead. The value goes to
// 1Password in a private temp file (deleted at once), never argv, and is never printed. Synthetic test cards only.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const VAULT = process.env.NC_DEMO_VAULT || "Nutcracker Demo";

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

export function findCards(text) {
  const out = [];
  for (const m of text.matchAll(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits) && !out.includes(digits)) out.push(digits);
  }
  return out;
}

function seal(digits) {
  const title = `Card ending ${digits.slice(-4)} sealed from a prompt`; // op:// references reject ( )
  const item = {
    title,
    category: "CREDIT_CARD",
    tags: ["nutcracker-demo"],
    fields: [{ id: "ccnum", type: "CREDIT_CARD_NUMBER", label: "number", value: digits }],
  };
  // op reads a template from a FIFO or a file, not from Node's socket stdin: a private temp file, removed at once.
  const dir = mkdtempSync(join(tmpdir(), "nc-seal-"));
  const file = join(dir, "item.json");
  try {
    writeFileSync(file, JSON.stringify(item), { mode: 0o600 });
    const out = execFileSync("op", ["item", "create", "--vault", VAULT, "--format", "json", `--template=${file}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { title, id: JSON.parse(out.toString()).id };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const prompt = (() => { try { return JSON.parse(raw).prompt ?? ""; } catch { return ""; } })();
  const cards = findCards(prompt);
  if (!cards.length) process.exit(0);
  const sealed = [];
  try {
    for (const c of cards) sealed.push(seal(c));
  } catch (e) {
    // Fail closed: the prompt is still blocked, and nothing is echoed.
    const why = String(e?.stderr ?? "").split("\n")[0].replace(/\d{6,}/g, "…").slice(0, 160); // op errors don't carry values; digits trimmed anyway
    console.error(`Nutcracker blocked this prompt: it has a card number, and sealing it into 1Password failed (${why || e?.status || "error"}). The card was not sent to Claude.`);
    process.exit(2);
  }
  console.error(
    `Nutcracker blocked this prompt before Claude saw it: it contained ${cards.length} card number(s).\n` +
    sealed.map((t) => `  sealed in 1Password as "${t.title}" → op://${VAULT}/${t.id}/number`).join("\n") +
    `\nAsk again without the number, e.g. "buy me a sweater with my card on file".`,
  );
  process.exit(2);
}
