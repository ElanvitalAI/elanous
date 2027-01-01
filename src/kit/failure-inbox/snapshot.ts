import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';
import type { Failure } from './index.js';

// One initial parse; under the writer lock, consume only revisions appended since it.
export function inboxSnapshot(root: string) {
  const file = join(root, 'failure-inbox.jsonl'), rows = new Map<string, Failure>();
  let offset = 0, ino = 0;
  const refresh = () => {
    if (!existsSync(file)) return;
    const fd = openSync(file, 'r');
    try {
      const { size, ino: now } = fstatSync(fd);
      // Another writer put a trimmed file in place (working-file.ts). It has the newest row of every case: read it from its start.
      if (now !== ino) { ino = now; offset = 0; }
      if (size < offset) throw Error('Failure inbox was truncated during sweep');
      const buf = Buffer.alloc(size - offset);
      readSync(fd, buf, 0, buf.length, offset);
      const end = buf.lastIndexOf(10);
      if (end < 0) return;
      for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
        if (line) { const row: Failure = JSON.parse(line); rows.set(row.id, row); }
      }
      offset += end + 1;
    } finally { closeSync(fd); }
  };
  const edit = <T>(fn: (rows: Failure[], save: (row: Failure) => void) => T): T => {
    mkdirSync(root, { recursive: true });
    const release = acquireLockSync(file + '.lock', { breakDeadHolder: true });
    try {
      refresh();
      return fn([...rows.values()], row => {
        appendFileSync(file, JSON.stringify(row) + '\n');
        // Refresh on the next access, including our own revision exactly once.
      });
    } finally { release(); }
  };
  edit(() => {});
  return { rows, edit, refresh };
}
