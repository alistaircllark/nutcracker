// Google Takeout Gemini activity (`My Activity/Gemini Apps/MyActivity.json`) → memory@1 MemorySource.
// Schema: array of { header, title (often "Prompted <text>"), time, subtitles?, safeHtmlItem?: [{html}] }
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { MemoryItem } from "shared/schema";
import { sealedJsonPath, type ImportedMemorySource, type ItemLocation } from "./types";

export const GEMINI_ACTIVITY_URL = "https://myactivity.google.com/product/gemini";

export interface GeminiSubtitle {
  name?: string;
  url?: string;
  [key: string]: unknown;
}

export interface GeminiSafeHtmlItem {
  html?: string;
  [key: string]: unknown;
}

export interface GeminiActivityEntry {
  header?: string;
  title?: string;
  titleUrl?: string;
  time?: string;
  subtitles?: GeminiSubtitle[];
  safeHtmlItem?: GeminiSafeHtmlItem[];
  [key: string]: unknown;
}

interface GeminiEntryRef {
  item: MemoryItem;
  idx: number;
  hadPromptedPrefix: boolean;
  location: ItemLocation;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
};

/** Decode HTML entities in a single pass so `&amp;lt;` becomes `&lt;` (never double-decoded). */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

/** Convert Takeout `safeHtmlItem[].html` fragments into clean plain text. */
export function stripHtml(html: string): string {
  if (!html) return "";
  let s = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|pre|blockquote|section|article)>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isGeminiExport(data: unknown): data is GeminiActivityEntry[] {
  if (!Array.isArray(data) || data.length === 0) return false;
  const first = data.find((x) => x !== null && typeof x === "object") as Record<string, unknown> | undefined;
  if (!first) return false;
  if (Array.isArray(first.chat_messages) || (first.mapping && typeof first.mapping === "object")) return false;
  return (
    typeof first.header === "string" ||
    Array.isArray(first.safeHtmlItem) ||
    (typeof first.title === "string" && typeof first.time === "string")
  );
}

function summarizeTitle(cleanedTitle: string, header?: string): string {
  const firstLine = cleanedTitle.split("\n")[0]?.trim() ?? "";
  if (firstLine.length > 0) {
    return firstLine.length > 80 ? firstLine.slice(0, 77) + "..." : firstLine;
  }
  return typeof header === "string" && header.trim().length > 0 ? header.trim() : "Gemini Activity";
}

export function parseGeminiExport(entries: GeminiActivityEntry[], absPath?: string): {
  items: MemoryItem[];
  locations: Map<string, ItemLocation>;
  refs: Map<string, GeminiEntryRef>;
} {
  const items: MemoryItem[] = [];
  const locations = new Map<string, ItemLocation>();
  const refs = new Map<string, GeminiEntryRef>();

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (!entry || typeof entry !== "object") continue;

    const rawTitle = typeof entry.title === "string" ? entry.title : "";
    const hadPromptedPrefix = /^Prompted\s+/.test(rawTitle);
    const cleanedTitle = rawTitle.replace(/^Prompted\s+/, "").trim();

    const parts: string[] = [];
    if (cleanedTitle.length > 0) parts.push(cleanedTitle);

    if (Array.isArray(entry.subtitles)) {
      for (const sub of entry.subtitles) {
        if (sub && typeof sub === "object" && typeof sub.name === "string" && sub.name.trim().length > 0) {
          parts.push(sub.name.trim());
        }
      }
    }

    if (Array.isArray(entry.safeHtmlItem)) {
      for (const htmlItem of entry.safeHtmlItem) {
        if (htmlItem && typeof htmlItem === "object" && typeof htmlItem.html === "string") {
          const stripped = stripHtml(htmlItem.html);
          if (stripped.length > 0) parts.push(stripped);
        }
      }
    }

    const text = parts.join("\n\n").trim();
    if (text.length === 0) continue;

    const id = `gemini:${idx}`;
    const item: MemoryItem = { id, source: "history", text };
    const location: ItemLocation = {
      provider: "gemini",
      conversationTitle: summarizeTitle(cleanedTitle, entry.header),
      url: GEMINI_ACTIVITY_URL,
      ...(absPath ? { path: absPath } : {}),
    };
    items.push(item);
    locations.set(id, location);
    refs.set(id, { item, idx, hadPromptedPrefix, location });
  }

  return { items, locations, refs };
}

export function locateGeminiItem(itemId: string, conversationTitle = "", path?: string): ItemLocation | null {
  if (!/^gemini:\d+$/.test(itemId)) return null;
  return {
    provider: "gemini",
    conversationTitle,
    url: GEMINI_ACTIVITY_URL,
    ...(path ? { path } : {}),
  };
}

export async function geminiSource(filePath: string): Promise<ImportedMemorySource> {
  const absPath = resolve(filePath);
  const sealedPath = sealedJsonPath(absPath);
  const raw = await readFile(absPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid Gemini Takeout export at ${absPath}: expected a JSON array`);
  }
  const data = structuredClone(parsed) as GeminiActivityEntry[];
  const { items, refs } = parseGeminiExport(data, absPath);

  return {
    id: `gemini:${basename(absPath)}`,
    provider: "gemini",
    sourcePath: absPath,
    sealedPath,
    async list(): Promise<MemoryItem[]> {
      return items.map((it) => ({ ...it }));
    },
    async rewrite(itemId: string, text: string): Promise<void> {
      const ref = refs.get(itemId);
      if (!ref) throw new Error(`unknown memory item ${itemId}`);
      ref.item.text = text;
      const entry = data[ref.idx];
      if (entry) {
        entry.title = (ref.hadPromptedPrefix ? "Prompted " : "") + text;
        if (Array.isArray(entry.safeHtmlItem)) entry.safeHtmlItem = [];
        if (Array.isArray(entry.subtitles)) entry.subtitles = [];
      }
      await writeFile(sealedPath, JSON.stringify(data, null, 2) + "\n", "utf8");
    },
    locate(itemId: string): ItemLocation | null {
      const ref = refs.get(itemId);
      return ref ? { ...ref.location } : null;
    },
    sealedPathFor(itemId: string): string | null {
      return refs.has(itemId) ? sealedPath : null;
    },
  };
}
