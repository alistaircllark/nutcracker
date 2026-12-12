import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryItem, type SweepYield } from "shared/schema";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureSweep } from "../sweep";
import {
  chatgptSource,
  claudeSource,
  detectExportFormat,
  filesSource,
  geminiSource,
  loadExport,
  locate,
  stripHtml,
} from "./index";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures");
const CLAUDE_FIXTURE = join(FIXTURES, "claude", "conversations.json");
const CHATGPT_FIXTURE = join(FIXTURES, "chatgpt", "conversations.json");
const GEMINI_FIXTURE = join(FIXTURES, "gemini", "MyActivity.json");
const FILES_FIXTURE = join(FIXTURES, "files");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nutcracker-import-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function collectSweep(it: AsyncIterable<SweepYield>): Promise<SweepYield[]> {
  const out: SweepYield[] = [];
  for await (const y of it) out.push(y);
  return out;
}

describe("claude importer", () => {
  it("parses messages in order with stable IDs, content fallback, and locate()", async () => {
    const src1 = await claudeSource(CLAUDE_FIXTURE);
    const src2 = await claudeSource(CLAUDE_FIXTURE);
    const items1 = await src1.list();
    const items2 = await src2.list();

    for (const item of items1) MemoryItem.parse(item);
    expect(items1.map((i) => i.id)).toEqual(items2.map((i) => i.id));
    expect(items1.map((i) => i.id)).toEqual([
      "claude:c1a2b3d4-0001-4000-8000-000000000001:0",
      "claude:c1a2b3d4-0001-4000-8000-000000000001:1",
      "claude:c1a2b3d4-0001-4000-8000-000000000001:2",
      "claude:c1a2b3d4-0002-4000-8000-000000000002:0",
      "claude:c1a2b3d4-0002-4000-8000-000000000002:2",
    ]);
    expect(items1.every((i) => i.source === "history")).toBe(true);
    expect(items1[0].text).toContain("maple4829");
    expect(items1[2].text).toContain("nc_fake_cfg_8842"); // extracted from content[] when text is ""

    expect(src1.locate(items1[0].id)).toEqual({
      provider: "claude",
      conversationTitle: "Office Printer Setup",
      url: "https://claude.ai/chat/c1a2b3d4-0001-4000-8000-000000000001",
      path: resolve(CLAUDE_FIXTURE),
    });
    expect(locate(items1[3].id)).toEqual({
      provider: "claude",
      conversationTitle: "",
      url: "https://claude.ai/chat/c1a2b3d4-0002-4000-8000-000000000002",
    });
  });

  it("rewrite writes conversations.sealed.json and leaves original untouched", async () => {
    const dir = await makeTempDir();
    const copyPath = join(dir, "conversations.json");
    await cp(CLAUDE_FIXTURE, copyPath);
    const originalBefore = await readFile(copyPath, "utf8");

    const src = await claudeSource(copyPath);
    const items = await src.list();
    const targetId = items[0].id;
    const redactedText = items[0].text.replace("maple4829", "[[secret:password_1]]");

    await src.rewrite(targetId, redactedText);

    // Original untouched
    expect(await readFile(copyPath, "utf8")).toBe(originalBefore);

    // Re-list reflects rewrite and returns copies
    const afterList = await src.list();
    expect(afterList[0].text).toContain("[[secret:password_1]]");
    expect(afterList[0].text).not.toContain("maple4829");
    afterList[0].text = "mutated by caller";
    expect((await src.list())[0].text).toBe(redactedText);

    // .sealed.json written next to original with zero plaintext secret in text or content[]
    const sealedPath = join(dir, "conversations.sealed.json");
    expect(src.sealedPath).toBe(sealedPath);
    const sealedRaw = await readFile(sealedPath, "utf8");
    expect(sealedRaw).toContain("[[secret:password_1]]");
    expect(sealedRaw).not.toContain("maple4829");

    // Sealed copy reloads cleanly with the same parser
    const reloaded = await claudeSource(sealedPath);
    expect((await reloaded.list())[0].text).toBe(redactedText);

    await expect(src.rewrite("claude:nope:0", "x")).rejects.toThrow();
  });
});

describe("chatgpt importer", () => {
  it("walks mapping in order, skips null/system/empty messages, handles id and conversation_id", async () => {
    const src1 = await chatgptSource(CHATGPT_FIXTURE);
    const src2 = await chatgptSource(CHATGPT_FIXTURE);
    const items = await src1.list();

    for (const item of items) MemoryItem.parse(item);
    expect(items.map((i) => i.id)).toEqual((await src2.list()).map((i) => i.id));
    expect(items.map((i) => i.id)).toEqual([
      "chatgpt:67a1b2c3-0001-4000-8000-000000000010:0",
      "chatgpt:67a1b2c3-0001-4000-8000-000000000010:1",
      "chatgpt:67a1b2c3-0001-4000-8000-000000000010:2",
      "chatgpt:67a1b2c3-0002-4000-8000-000000000020:0",
    ]);
    expect(items.every((i) => i.source === "history")).toBe(true);
    expect(items[0].text).toContain("birch9031");
    expect(items[1].text).toContain("FakeDbPass99!");
    expect(items[2].text).toContain("build #44210");
    expect(items[3].text).toContain("ghp_ChatGptFake");
    expect(items.some((i) => i.text.includes("You are a helpful assistant"))).toBe(false);

    expect(src1.locate(items[0].id)).toEqual({
      provider: "chatgpt",
      conversationTitle: "Staging Deploy Notes",
      url: "https://chatgpt.com/c/67a1b2c3-0001-4000-8000-000000000010",
      path: resolve(CHATGPT_FIXTURE),
    });
    expect(locate(items[3].id, src1)).toEqual({
      provider: "chatgpt",
      conversationTitle: "Token Rotation",
      url: "https://chatgpt.com/c/67a1b2c3-0002-4000-8000-000000000020",
      path: resolve(CHATGPT_FIXTURE),
    });
  });

  it("rewrite writes conversations.sealed.json, leaves original untouched, and preserves multimodal non-text parts", async () => {
    const dir = await makeTempDir();
    const copyPath = join(dir, "conversations.json");
    await cp(CHATGPT_FIXTURE, copyPath);
    const originalBefore = await readFile(copyPath, "utf8");

    const src = await chatgptSource(copyPath);
    const items = await src.list();
    const target = items[1]; // multimodal message containing FakeDbPass99!
    const redacted = target.text.replace("FakeDbPass99!", "[[secret:password_1]]");
    await src.rewrite(target.id, redacted);

    expect(await readFile(copyPath, "utf8")).toBe(originalBefore);
    const sealedPath = join(dir, "conversations.sealed.json");
    const sealedRaw = await readFile(sealedPath, "utf8");
    expect(sealedRaw).not.toContain("FakeDbPass99!");
    expect(sealedRaw).toContain("[[secret:password_1]]");
    expect(sealedRaw).toContain("image_asset_pointer");

    const reloaded = await chatgptSource(sealedPath);
    expect((await reloaded.list())[1].text).toBe(redacted);
  });
});

describe("gemini importer", () => {
  it("strips HTML and entities, extracts titles and subtitles, and locates activity URL", async () => {
    expect(stripHtml("<p>Hello &amp;lt;world&amp;gt; &lt;b&gt;!</p><br/><script>bad()</script><div>Line 2 &#39;ok&#39;</div>"))
      .toBe("Hello &lt;world&gt; <b>!\n\nLine 2 'ok'");

    const src1 = await geminiSource(GEMINI_FIXTURE);
    const src2 = await geminiSource(GEMINI_FIXTURE);
    const items = await src1.list();

    for (const item of items) MemoryItem.parse(item);
    expect(items.map((i) => i.id)).toEqual((await src2.list()).map((i) => i.id));
    expect(items.map((i) => i.id)).toEqual(["gemini:0", "gemini:1", "gemini:2"]);
    expect(items.every((i) => i.source === "history")).toBe(true);
    expect(items[0].text).toContain("spruce6154");
    expect(items[0].text).toContain("gem_fake_key_7721");
    expect(items[0].text).toContain("<https://docs.example.com/router> & order #55102.");
    expect(items[0].text).not.toContain("<p>");
    expect(items[1].text).toContain("door code 4417");

    expect(src1.locate("gemini:0")).toEqual({
      provider: "gemini",
      conversationTitle: "Remind me how to configure the office router; the wifi password is spruce6154.",
      url: "https://myactivity.google.com/product/gemini",
      path: resolve(GEMINI_FIXTURE),
    });
    expect(locate("gemini:2")).toEqual({
      provider: "gemini",
      conversationTitle: "",
      url: "https://myactivity.google.com/product/gemini",
    });
  });

  it("rewrite writes MyActivity.sealed.json, clears secrets from safeHtmlItem/subtitles, leaves original untouched", async () => {
    const dir = await makeTempDir();
    const copyPath = join(dir, "MyActivity.json");
    await cp(GEMINI_FIXTURE, copyPath);
    const originalBefore = await readFile(copyPath, "utf8");

    const src = await geminiSource(copyPath);
    const items = await src.list();
    const redacted = items[0].text
      .replace("spruce6154", "[[secret:password_1]]")
      .replace("gem_fake_key_7721", "[[secret:api_key_1]]");
    await src.rewrite("gemini:0", redacted);

    expect(await readFile(copyPath, "utf8")).toBe(originalBefore);
    const sealedPath = join(dir, "MyActivity.sealed.json");
    const sealedRaw = await readFile(sealedPath, "utf8");
    expect(sealedRaw).not.toContain("spruce6154");
    expect(sealedRaw).not.toContain("gem_fake_key_7721");
    expect(sealedRaw).toContain("[[secret:password_1]]");
    expect(sealedRaw).toContain("[[secret:api_key_1]]");

    const reloaded = await geminiSource(sealedPath);
    expect((await reloaded.list())[0].text).toBe(redacted);
  });
});

describe("files importer", () => {
  it("recursively scans agent memory files in deterministic order and skips non-matching files", async () => {
    const src1 = await filesSource(FILES_FIXTURE);
    const src2 = await filesSource(FILES_FIXTURE);
    const items = await src1.list();

    for (const item of items) MemoryItem.parse(item);
    expect(items.map((i) => i.id)).toEqual((await src2.list()).map((i) => i.id));
    expect(items.map((i) => i.id)).toEqual([
      "file:.claude/notes.md",
      "file:AGENTS.md",
      "file:CLAUDE.md",
      "file:context.md",
      "file:env.notes",
    ]);
    expect(items.every((i) => i.source === "memory")).toBe(true);
    expect(items.some((i) => i.id.includes("README.md"))).toBe(false);

    expect(src1.locate("file:CLAUDE.md")).toEqual({
      provider: "files",
      conversationTitle: "CLAUDE.md",
      path: resolve(FILES_FIXTURE, "CLAUDE.md"),
    });
  });

  it("skips node_modules/.git and >200KB files, supports .env* and paragraph splitting, and writes .sealed.json", async () => {
    const dir = await makeTempDir();
    await cp(FILES_FIXTURE, dir, { recursive: true });
    // Add skipped directories, .env.local, an oversized file (>200KB), and a large multi-paragraph file
    await mkdir(join(dir, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(dir, "node_modules", "pkg", "CLAUDE.md"), "wifi password is skip1111", "utf8");
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, ".git", "CLAUDE.md"), "wifi password is skip2222", "utf8");
    await writeFile(join(dir, ".env.local"), "LOCAL_SECRET=local_fake_9999\n", "utf8");
    await mkdir(join(dir, "oversized"), { recursive: true });
    await writeFile(join(dir, "oversized", "CLAUDE.md"), "A".repeat(201 * 1024), "utf8");
    await mkdir(join(dir, "large"), { recursive: true });
    await writeFile(
      join(dir, "large", "CLAUDE.md"),
      `${"Paragraph one text. ".repeat(30)}\n\nParagraph two wifi password is pine4488.\n\nParagraph three end.`,
      "utf8",
    );

    const src = await filesSource(dir, { splitChars: 200 });
    const items = await src.list();
    const ids = items.map((i) => i.id);

    expect(ids).toContain("file:.env.local");
    expect(ids).toContain("file:large/CLAUDE.md#p0");
    expect(ids).toContain("file:large/CLAUDE.md#p1");
    expect(ids).toContain("file:large/CLAUDE.md#p2");
    expect(ids.some((id) => id.includes("node_modules"))).toBe(false);
    expect(ids.some((id) => id.includes(".git"))).toBe(false);
    expect(ids.some((id) => id.includes("oversized"))).toBe(false);

    // Rewrite a single paragraph; writes large/CLAUDE.md.sealed.json and leaves large/CLAUDE.md untouched
    const origLarge = await readFile(join(dir, "large", "CLAUDE.md"), "utf8");
    await src.rewrite("file:large/CLAUDE.md#p1", "Paragraph two wifi password is [[secret:password_1]].");

    expect(await readFile(join(dir, "large", "CLAUDE.md"), "utf8")).toBe(origLarge);
    const sealedFile = src.sealedPathFor("file:large/CLAUDE.md#p1")!;
    expect(sealedFile).toBe(join(dir, "large", "CLAUDE.md.sealed.json"));
    const sealedJson = JSON.parse(await readFile(sealedFile, "utf8"));
    expect(sealedJson.text).toContain("[[secret:password_1]]");
    expect(sealedJson.text).not.toContain("pine4488");

    // Re-scanning the directory must NOT ingest the newly written .sealed.json file
    const rescan = await filesSource(dir, { splitChars: 200 });
    expect((await rescan.list()).some((i) => i.id.includes(".sealed.json"))).toBe(false);
  });
});

describe("auto-detect loadExport() and sweeper integration", () => {
  it("auto-detects claude, chatgpt, gemini, and files exports", async () => {
    expect(await detectExportFormat(CLAUDE_FIXTURE)).toBe("claude");
    expect(await detectExportFormat(CHATGPT_FIXTURE)).toBe("chatgpt");
    expect(await detectExportFormat(GEMINI_FIXTURE)).toBe("gemini");
    expect(await detectExportFormat(FILES_FIXTURE)).toBe("files");

    const loaded = await Promise.all([
      loadExport(CLAUDE_FIXTURE),
      loadExport(CHATGPT_FIXTURE),
      loadExport(GEMINI_FIXTURE),
      loadExport(FILES_FIXTURE),
    ]);
    expect(loaded.map((s) => s.provider)).toEqual(["claude", "chatgpt", "gemini", "files"]);
    for (const s of loaded) {
      expect((await s.list()).length).toBeGreaterThan(0);
    }

    const dir = await makeTempDir();
    const badJson = join(dir, "unknown.json");
    await writeFile(badJson, JSON.stringify({ hello: "world" }), "utf8");
    await expect(loadExport(badJson)).rejects.toThrow(/Unrecognized export format/);
  });

  it("running sweeper/sweep.ts fixtureSweep over the claude fixture flags the prose secret", async () => {
    const src = await loadExport(CLAUDE_FIXTURE);
    const items = await src.list();
    const yields = await collectSweep(fixtureSweep(items));

    const flagged = yields.flatMap((y) => {
      if (!("flag" in y)) return [];
      const item = items.find((i) => i.id === y.flag.itemId)!;
      return [{ itemId: y.flag.itemId, value: item.text.slice(y.flag.start, y.flag.end), kind: y.flag.kind }];
    });

    // Prose wifi password and JSON config key are flagged
    expect(flagged.some((f) => f.value === "maple4829" && f.itemId === "claude:c1a2b3d4-0001-4000-8000-000000000001:0")).toBe(true);
    expect(flagged.some((f) => f.value === "nc_fake_cfg_8842" && f.itemId === "claude:c1a2b3d4-0001-4000-8000-000000000001:2")).toBe(true);

    // Harmless lookalike messages produce zero flags
    expect(flagged.some((f) => f.itemId === "claude:c1a2b3d4-0001-4000-8000-000000000001:1")).toBe(false);
    expect(flagged.some((f) => f.itemId === "claude:c1a2b3d4-0002-4000-8000-000000000002:2")).toBe(false);
  });
});
