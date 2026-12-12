// Local agent/context memory files scanner → memory@1 MemorySource.
// Scans a directory recursively for CLAUDE.md, AGENTS.md, context.md, *.md under .claude/, and .env-like notes.
// Skips node_modules and .git, caps files at 200KB, and splits large files by paragraph.
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { MemoryItem } from "shared/schema";
import { sealedJsonPath, type ImportedMemorySource, type ItemLocation } from "./types";

export const DEFAULT_MAX_FILE_BYTES = 200 * 1024;
export const DEFAULT_PARAGRAPH_SPLIT_CHARS = 4000;

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const NAMED_MEMORY_FILES = new Set(["claude.md", "agents.md", "context.md"]);

export interface FilesSourceOpts {
  maxFileBytes?: number;
  splitChars?: number;
}

interface FileRecord {
  relPath: string;
  absPath: string;
  sealedPath: string;
  itemIds: string[];
}

interface FileEntryRef {
  item: MemoryItem;
  file: FileRecord;
  location: ItemLocation;
}

function toPosix(p: string): string {
  return sep === "/" ? p : p.split(sep).join("/");
}

/** Determine whether a file at `relPath` (POSIX relative path) is a target agent-memory/notes file. */
export function isTargetMemoryFile(relPath: string): boolean {
  const posix = toPosix(relPath);
  const name = basename(posix);
  const lower = name.toLowerCase();

  // Never re-ingest our own sealed outputs.
  if (lower.endsWith(".sealed.json")) return false;

  if (NAMED_MEMORY_FILES.has(lower)) return true;

  // Any *.md inside a .claude/ directory at any nesting depth.
  const segments = posix.split("/");
  if (lower.endsWith(".md") && segments.slice(0, -1).some((s) => s === ".claude")) {
    return true;
  }

  // .env and .env-like notes (.env, .env.local, .env.notes, prod.env, env.notes, env.local.txt, etc.)
  if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env")) {
    return true;
  }
  if (/^env[._-].*\.(notes|txt|md|local)$/i.test(name) || lower === "env.notes") {
    return true;
  }

  return false;
}

async function collectFiles(
  rootDir: string,
  curDir: string,
  maxFileBytes: number,
  out: { relPath: string; absPath: string }[],
): Promise<void> {
  const entries = await readdir(curDir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const absPath = join(curDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await collectFiles(rootDir, absPath, maxFileBytes, out);
    } else if (entry.isFile()) {
      const relPath = toPosix(relative(rootDir, absPath));
      if (!isTargetMemoryFile(relPath)) continue;
      const info = await stat(absPath);
      if (info.size > maxFileBytes) continue;
      out.push({ relPath, absPath });
    }
  }
}

function splitIntoChunks(relPath: string, content: string, splitChars: number): { id: string; text: string }[] {
  if (content.trim().length === 0) return [];
  if (content.length <= splitChars) {
    return [{ id: `file:${relPath}`, text: content }];
  }
  const paragraphs = content
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length <= 1) {
    return [{ id: `file:${relPath}`, text: content }];
  }
  return paragraphs.map((text, idx) => ({
    id: `file:${relPath}#p${idx}`,
    text,
  }));
}

export function locateFileItem(itemId: string, rootDir?: string): ItemLocation | null {
  if (!itemId.startsWith("file:")) return null;
  const raw = itemId.slice("file:".length);
  const relPath = raw.replace(/#p\d+$/, "");
  if (!relPath) return null;
  return {
    provider: "files",
    conversationTitle: relPath,
    path: rootDir ? resolve(rootDir, relPath) : relPath,
  };
}

export async function filesSource(targetPath: string, opts: FilesSourceOpts = {}): Promise<ImportedMemorySource> {
  const absTarget = resolve(targetPath);
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const splitChars = opts.splitChars ?? DEFAULT_PARAGRAPH_SPLIT_CHARS;
  const targetStat = await stat(absTarget);

  const candidates: { relPath: string; absPath: string }[] = [];
  let rootDir: string;

  if (targetStat.isDirectory()) {
    rootDir = absTarget;
    await collectFiles(rootDir, rootDir, maxFileBytes, candidates);
  } else if (targetStat.isFile()) {
    rootDir = dirname(absTarget);
    if (targetStat.size <= maxFileBytes) {
      candidates.push({ relPath: basename(absTarget), absPath: absTarget });
    }
  } else {
    throw new Error(`Unsupported path for filesSource: ${absTarget}`);
  }

  candidates.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const items: MemoryItem[] = [];
  const refs = new Map<string, FileEntryRef>();
  const fileItemsMap = new Map<string, MemoryItem[]>();

  for (const cand of candidates) {
    const content = await readFile(cand.absPath, "utf8");
    const chunks = splitIntoChunks(cand.relPath, content, splitChars);
    if (chunks.length === 0) continue;

    const record: FileRecord = {
      relPath: cand.relPath,
      absPath: cand.absPath,
      sealedPath: sealedJsonPath(cand.absPath),
      itemIds: chunks.map((c) => c.id),
    };
    const recordItems: MemoryItem[] = [];
    fileItemsMap.set(cand.absPath, recordItems);

    for (const chunk of chunks) {
      const item: MemoryItem = { id: chunk.id, source: "memory", text: chunk.text };
      const location: ItemLocation = {
        provider: "files",
        conversationTitle: cand.relPath,
        path: cand.absPath,
      };
      items.push(item);
      recordItems.push(item);
      refs.set(chunk.id, { item, file: record, location });
    }
  }

  return {
    id: `files:${basename(absTarget)}`,
    provider: "files",
    sourcePath: absTarget,
    sealedPath: targetStat.isFile() ? sealedJsonPath(absTarget) : absTarget,
    async list(): Promise<MemoryItem[]> {
      return items.map((it) => ({ ...it }));
    },
    async rewrite(itemId: string, text: string): Promise<void> {
      const ref = refs.get(itemId);
      if (!ref) throw new Error(`unknown memory item ${itemId}`);
      ref.item.text = text;
      const fileItems = fileItemsMap.get(ref.file.absPath) ?? [ref.item];
      const payload = {
        provider: "files",
        relPath: ref.file.relPath,
        originalPath: ref.file.absPath,
        text: fileItems.map((it) => it.text).join("\n\n"),
        items: fileItems.map((it) => ({ id: it.id, text: it.text })),
      };
      await writeFile(ref.file.sealedPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    },
    locate(itemId: string): ItemLocation | null {
      const ref = refs.get(itemId);
      return ref ? { ...ref.location } : null;
    },
    sealedPathFor(itemId: string): string | null {
      const ref = refs.get(itemId);
      return ref ? ref.file.sealedPath : null;
    },
  };
}
