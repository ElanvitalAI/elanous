import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// A hand reports its cumulative count on subsequent queries. A retry or a
// late request must never double-count a fallback. Keep host moves separate.
const directory = (root: string) => join(root, 'hq-binding', 'hand-reads');
export function reportHandReads(root: string, seat: string, host: string, count: number) {
  const dir = directory(root);
  const path = join(dir, seat + '@' + host + '.json');
  try {
    try {
      if (JSON.parse(readFileSync(path, 'utf8')).sshFallbacks >= count) return;
    } catch { mkdirSync(dir, { recursive: true }); }
    const tmp = path + '.' + process.pid;
    writeFileSync(tmp, JSON.stringify({ seat, host, sshFallbacks: count, at: new Date().toISOString() }));
    renameSync(tmp, path);
  } catch { /* telemetry cannot fail a query */ }
}

export function handReadFacts(root: string): string[] {
  const dir = directory(root);
  try {
    return readdirSync(dir).filter(name => name.endsWith('.json')).sort().map(name => {
      const row = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      return `HQ reads ${row.seat}@${row.host} sshFallbacks=${row.sshFallbacks} as of ${row.at}`;
    });
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : ['HQ read counts unavailable']; }
}
