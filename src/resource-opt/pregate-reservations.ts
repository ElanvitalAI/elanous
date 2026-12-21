import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ReservedHead { pr: number; head: string }

// Separate snapshots let a scheduled publication survive an empty steward pass.
// A publisher replaces pregate-scheduled.json with { dueAt: ISO, heads: [{pr, head}] }.
export function publishPregates(root: string, heads: ReservedHead[], due: Date, source: 'scheduled' | 'deferred') {
  const dir = join(root, 'spot-workers');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'pregate-' + source + '.json');
  const tmp = path + '.' + process.pid;
  writeFileSync(tmp, JSON.stringify({ dueAt: due.toISOString(), heads }));
  renameSync(tmp, path);
}

export function reservedPregates(root: string, now: Date, leadMin: number, graceMin: number, booked: ReadonlySet<string>) {
  const pending = new Set<string>();
  const unread: string[] = [];
  for (const name of ['pregate-deferred', 'pregate-scheduled']) {
    try {
      const row = JSON.parse(readFileSync(join(root, 'spot-workers', name + '.json'), 'utf8'));
      const delta = (Date.parse(row?.dueAt) - now.getTime()) / 60_000;
      if (typeof row?.dueAt !== 'string' || !Number.isFinite(delta) || !Array.isArray(row.heads)) throw Error('invalid snapshot');
      const active = delta <= leadMin && delta > -graceMin;
      for (const h of row.heads) {
        if (!Number.isSafeInteger(h?.pr) || h.pr <= 0 || typeof h.head !== 'string' || !/^[a-f0-9]{40}$/i.test(h.head)) {
          if (!unread.includes(name)) unread.push(name);
          continue;
        }
        if (!active) continue;
        const key = h.pr + '/' + h.head.toLowerCase();
        if (!booked.has(key)) pending.add(key);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unread.push(name);
    }
  }
  return { pending: pending.size, unread };
}
