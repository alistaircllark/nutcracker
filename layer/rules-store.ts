// rules@3: the file behind the learned-rules store. Two processes (the :8787 API and the MCP server) share one JSON
// file, so every write is read-modify-write under a lock file (O_EXCL create, short retry, stale-lock timeout) and
// lands with an atomic tmp + rename; a reader never sees half a file. Readers compare a stat stamp (inode, size,
// mtime) per call and re-read only when it changed. A missing or corrupt file reads as "no learned rules".
// This module only moves bytes: layer/rules.ts validates every row it loads, because the file is outside the
// vetting path.
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type StoreData = {
  version: 1;
  nextId: number; // the next rule number; never rewound by reset, so an old id never names a new rule
  rules: unknown[]; // rows, validated by the caller on load
};

export type FileStore = ReturnType<typeof createFileStore>;

const RETRY_MS = 10;

/** A synchronous sleep: the critical section is a few small file ops, so blocking briefly is fine. */
function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function createFileStore(path: string, opts: { staleMs?: number; waitMs?: number } = {}) {
  const lockPath = `${path}.lock`;
  const staleMs = opts.staleMs ?? 2_000; // a lock older than this was left by a crashed writer
  const waitMs = opts.waitMs ?? 5_000;

  /** Changes whenever the file is replaced or rewritten. Stat before read: a write in between only costs a re-read. */
  function stamp(): string {
    try {
      const s = statSync(path);
      return `${s.ino}:${s.size}:${s.mtimeMs}`;
    } catch {
      return "missing";
    }
  }

  function read(): StoreData {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<StoreData> | null;
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.rules)) return { version: 1, nextId: 1, rules: [] };
      const nextId = Number.isInteger(raw.nextId) && raw.nextId! > 0 ? raw.nextId! : 1;
      return { version: 1, nextId, rules: raw.rules };
    } catch {
      return { version: 1, nextId: 1, rules: [] }; // missing or corrupt: no learned rules, never a crash
    }
  }

  function lock() {
    mkdirSync(dirname(path), { recursive: true });
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        const fd = openSync(lockPath, "wx", 0o600);
        writeSync(fd, String(process.pid));
        closeSync(fd);
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue; // the holder just released it
      }
      if (Date.now() > deadline) throw new Error("the rules store is locked by another process");
      sleepSync(RETRY_MS);
    }
  }

  function unlock() {
    try {
      unlinkSync(lockPath);
    } catch { /* already gone (stolen as stale) */ }
  }

  function write(data: StoreData) {
    const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  }

  /** Read-modify-write under the lock. `fn` edits the fresh data in place; if it throws, nothing is written. */
  function mutate<T>(fn: (data: StoreData) => T): T {
    lock();
    try {
      const data = read();
      const out = fn(data);
      write(data);
      return out;
    } finally {
      unlock();
    }
  }

  return { path, stamp, read, mutate };
}
