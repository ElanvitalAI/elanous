// One way to keep a small JSON file: written beside it and moved into its place, readable for the owner only. The browser of the desktop keeps its state with it too.
import { randomUUID } from 'node:crypto';
import { closeSync, fchmodSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function readBrowserJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

interface BrowserJsonWriteOptions {
  readonly directoryMode?: number;
  readonly indent?: number;
  readonly trailingNewline?: boolean;
}

/** Atomically replace state. Each caller handles persistence errors according to its own contract. */
export function writeBrowserJson(path: string, value: unknown, options: BrowserJsonWriteOptions = {}): void {
  mkdirSync(dirname(path), { recursive: true, mode: options.directoryMode });
  const json = JSON.stringify(value, null, options.indent);
  const content = options.trailingNewline === false ? json : `${json}\n`;
  const temp = `${path}.${randomUUID()}.tmp`;
  // Exclusive creation ensures cleanup only touches a file owned by this write.
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, content);
    } catch (error) {
      try { closeSync(fd); } catch { /* Preserve the write error. */ }
      throw error;
    }
    closeSync(fd);
    renameSync(temp, path);
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch { /* Preserve the original persistence error. */ }
    throw error;
  }
}
