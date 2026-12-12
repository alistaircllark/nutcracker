// ChatGPT data export (`conversations.json`) → memory@1 MemorySource.
// Schema: array of { id | conversation_id, title, create_time, mapping: { nodeId: { message, parent, children } } }
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { MemoryItem } from "shared/schema";
import { sealedJsonPath, type ImportedMemorySource, type ItemLocation } from "./types";

export interface ChatGPTContent {
  content_type?: string;
  parts?: Array<string | Record<string, unknown>>;
  text?: string;
  [key: string]: unknown;
}

export interface ChatGPTMessage {
  id?: string;
  author?: { role?: string; [key: string]: unknown };
  content?: ChatGPTContent;
  create_time?: number | null;
  [key: string]: unknown;
}

export interface ChatGPTNode {
  id?: string;
  message?: ChatGPTMessage | null;
  parent?: string | null;
  children?: string[];
  [key: string]: unknown;
}

export interface ChatGPTConversation {
  id?: string;
  conversation_id?: string;
  title?: string | null;
  create_time?: number | null;
  mapping?: Record<string, ChatGPTNode>;
  [key: string]: unknown;
}

interface ChatGPTEntryRef {
  item: MemoryItem;
  convIdx: number;
  nodeId: string;
  location: ItemLocation;
}

export function isChatgptExport(data: unknown): data is ChatGPTConversation[] {
  if (!Array.isArray(data) || data.length === 0) return false;
  const first = data.find((x) => x !== null && typeof x === "object") as Record<string, unknown> | undefined;
  return Boolean(first && first.mapping && typeof first.mapping === "object" && !Array.isArray(first.mapping));
}

function walkMapping(mapping: Record<string, ChatGPTNode>): string[] {
  const keys = Object.keys(mapping);
  const roots = keys.filter((k) => {
    const parent = mapping[k]?.parent;
    return !parent || !(parent in mapping);
  });

  const visited = new Set<string>();
  const ordered: string[] = [];

  const visit = (nodeId: string) => {
    if (visited.has(nodeId) || !(nodeId in mapping)) return;
    visited.add(nodeId);
    ordered.push(nodeId);
    const children = mapping[nodeId]?.children;
    if (Array.isArray(children)) {
      for (const childId of children) {
        visit(childId);
      }
    }
  };

  for (const r of roots) visit(r);
  // Cover any orphan/cyclic nodes not reachable from roots.
  for (const k of keys) visit(k);
  return ordered;
}

function extractChatgptText(msg: ChatGPTMessage): string {
  const content = msg.content;
  if (!content || typeof content !== "object") return "";
  if (Array.isArray(content.parts)) {
    const parts: string[] = [];
    for (const part of content.parts) {
      if (typeof part === "string") {
        if (part.length > 0) parts.push(part);
      } else if (part && typeof part === "object" && typeof part.text === "string" && part.text.length > 0) {
        parts.push(part.text);
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  if (typeof content.text === "string" && content.text.length > 0) {
    return content.text;
  }
  return "";
}

export function parseChatgptExport(conversations: ChatGPTConversation[], absPath?: string): {
  items: MemoryItem[];
  locations: Map<string, ItemLocation>;
  refs: Map<string, ChatGPTEntryRef>;
} {
  const items: MemoryItem[] = [];
  const locations = new Map<string, ItemLocation>();
  const refs = new Map<string, ChatGPTEntryRef>();

  for (let convIdx = 0; convIdx < conversations.length; convIdx++) {
    const conv = conversations[convIdx];
    if (!conv || typeof conv !== "object" || !conv.mapping || typeof conv.mapping !== "object") continue;

    const convId =
      (typeof conv.id === "string" && conv.id.length > 0 && conv.id) ||
      (typeof conv.conversation_id === "string" && conv.conversation_id.length > 0 && conv.conversation_id) ||
      String(convIdx);
    const title = typeof conv.title === "string" && conv.title.trim().length > 0 ? conv.title.trim() : "Untitled conversation";
    const url = `https://chatgpt.com/c/${convId}`;

    let msgIdx = 0;
    for (const nodeId of walkMapping(conv.mapping)) {
      const node = conv.mapping[nodeId];
      const msg = node?.message;
      if (!msg || typeof msg !== "object") continue;
      if (msg.author?.role === "system") continue;

      const text = extractChatgptText(msg);
      if (text.trim().length === 0) continue;

      const id = `chatgpt:${convId}:${msgIdx}`;
      msgIdx++;

      const item: MemoryItem = { id, source: "history", text };
      const location: ItemLocation = {
        provider: "chatgpt",
        conversationTitle: title,
        url,
        ...(absPath ? { path: absPath } : {}),
      };
      items.push(item);
      locations.set(id, location);
      refs.set(id, { item, convIdx, nodeId, location });
    }
  }

  return { items, locations, refs };
}

export function locateChatgptItem(itemId: string, conversationTitle = "", path?: string): ItemLocation | null {
  const m = /^chatgpt:([^:]+):(\d+)$/.exec(itemId);
  if (!m) return null;
  const convId = m[1];
  return {
    provider: "chatgpt",
    conversationTitle,
    url: `https://chatgpt.com/c/${convId}`,
    ...(path ? { path } : {}),
  };
}

export async function chatgptSource(filePath: string): Promise<ImportedMemorySource> {
  const absPath = resolve(filePath);
  const sealedPath = sealedJsonPath(absPath);
  const raw = await readFile(absPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid ChatGPT export at ${absPath}: expected a JSON array`);
  }
  const data = structuredClone(parsed) as ChatGPTConversation[];
  const { items, refs } = parseChatgptExport(data, absPath);

  return {
    id: `chatgpt:${basename(absPath)}`,
    provider: "chatgpt",
    sourcePath: absPath,
    sealedPath,
    async list(): Promise<MemoryItem[]> {
      return items.map((it) => ({ ...it }));
    },
    async rewrite(itemId: string, text: string): Promise<void> {
      const ref = refs.get(itemId);
      if (!ref) throw new Error(`unknown memory item ${itemId}`);
      ref.item.text = text;
      const msg = data[ref.convIdx]?.mapping?.[ref.nodeId]?.message;
      if (msg && msg.content && typeof msg.content === "object") {
        if (Array.isArray(msg.content.parts)) {
          let replaced = false;
          msg.content.parts = msg.content.parts.flatMap<string | Record<string, unknown>>((part) => {
            const isTextPart =
              typeof part === "string" || (part !== null && typeof part === "object" && typeof part.text === "string");
            if (isTextPart) {
              if (!replaced) {
                replaced = true;
                return [text];
              }
              return [];
            }
            return [part];
          });
          if (!replaced) msg.content.parts.push(text);
        }
        if (typeof msg.content.text === "string") {
          msg.content.text = Array.isArray(msg.content.parts) ? "" : text;
        }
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
