// Auto-detecting entry point for file-backed MemorySources (memory@1).
import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { chatgptSource, isChatgptExport, locateChatgptItem, parseChatgptExport } from "./chatgpt";
import { claudeSource, isClaudeExport, locateClaudeItem, parseClaudeExport } from "./claude";
import { filesSource, isTargetMemoryFile, locateFileItem, type FilesSourceOpts } from "./files";
import { geminiSource, isGeminiExport, locateGeminiItem, parseGeminiExport, stripHtml } from "./gemini";
import { sealedJsonPath, type ImportedMemorySource, type ImportProvider, type ItemLocation } from "./types";

export {
  chatgptSource,
  claudeSource,
  filesSource,
  geminiSource,
  isChatgptExport,
  isClaudeExport,
  isGeminiExport,
  isTargetMemoryFile,
  locateChatgptItem,
  locateClaudeItem,
  locateFileItem,
  locateGeminiItem,
  parseChatgptExport,
  parseClaudeExport,
  parseGeminiExport,
  sealedJsonPath,
  stripHtml,
};
export type { FilesSourceOpts, ImportedMemorySource, ImportProvider, ItemLocation };

/** Auto-detect the export format for a file or directory path. */
export async function detectExportFormat(targetPath: string): Promise<ImportProvider> {
  const absPath = resolve(targetPath);
  const info = await stat(absPath);

  if (info.isDirectory()) {
    return "files";
  }
  if (!info.isFile()) {
    throw new Error(`Unsupported export path (not a file or directory): ${absPath}`);
  }

  const name = basename(absPath);
  if (!name.toLowerCase().endsWith(".json")) {
    return "files";
  }

  const raw = await readFile(absPath, "utf8");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse JSON export at ${absPath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (isClaudeExport(data)) return "claude";
  if (isChatgptExport(data)) return "chatgpt";
  if (isGeminiExport(data)) return "gemini";

  if (Array.isArray(data) && data.length === 0 && name.toLowerCase() === "myactivity.json") {
    return "gemini";
  }

  throw new Error(`Unrecognized export format at ${absPath}`);
}

/** Auto-detect the format at `targetPath` and return a file-backed `ImportedMemorySource` (memory@1). */
export async function loadExport(targetPath: string, opts?: FilesSourceOpts): Promise<ImportedMemorySource> {
  const format = await detectExportFormat(targetPath);
  switch (format) {
    case "claude":
      return claudeSource(targetPath);
    case "chatgpt":
      return chatgptSource(targetPath);
    case "gemini":
      return geminiSource(targetPath);
    case "files":
      return filesSource(targetPath, opts);
  }
}

/**
 * Locate an item's provider, conversation title, deletion URL, and/or file path.
 * Pass `source` to include the loaded conversation title and file path; without `source`, derives provider/URL from `itemId`.
 */
export function locate(itemId: string, source?: ImportedMemorySource): ItemLocation | null {
  if (source) {
    return source.locate(itemId);
  }
  return (
    locateClaudeItem(itemId) ??
    locateChatgptItem(itemId) ??
    locateGeminiItem(itemId) ??
    locateFileItem(itemId)
  );
}
