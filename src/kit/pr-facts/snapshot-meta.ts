/** Preserve the shared open-PR inventory before a landing removes it from the snapshot. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import { fileDeskStore } from '../gate-desk/index.js';
import { deskRoot } from '../gate-desk/paths.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { writeTickRecord } from '../tick-clock/progress.js';
import { readMetaPr, writeMetaPr } from './meta-batch.js';
import { SHA40 } from '../smart-merge/delta.js';

export function preserveSnapshotMeta(stateRoot: string, rows: readonly OpenPrRecord[]): void {
  const valid = rows.filter(p => Number.isSafeInteger(p.number) && p.number > 0 && SHA40.test(p.headRefOid) &&
    typeof p.title === 'string' && typeof p.body === 'string' && typeof p.headRefName === 'string' &&
    Array.isArray(p.labels) && p.labels.every(l => typeof l.name === 'string') && Array.isArray(p.files) &&
    p.files.every(f => typeof f.path === 'string' && !!f.path) &&
    (p.changedFiles === undefined || p.changedFiles === p.files.length));
  if (!valid.length) return;
  const dir = butlerHome(stateRoot), file = join(dir, 'pr-meta.json');
  const changedFor = () => {
    const updates: Array<[number, ReturnType<typeof readMetaPr>]> = [];
    for (const p of valid) {
      const old = readMetaPr(file, p.number);
      // The open list is older than the read of the landed PR. An open PR's text is still taken at every pass.
      if (old?.state === 'MERGED') continue;
      const row = { ...(old?.head === p.headRefOid ? old : {}), head: p.headRefOid, files: p.files.map(f => f.path),
        title: p.title!, body: p.body!, headRef: p.headRefName!, labels: p.labels!.map(l => l.name),
        ...(p.baseRefName ? { baseRef: p.baseRefName } : {}), snapshot: true as const };
      if (JSON.stringify(row) !== JSON.stringify(old)) updates.push([p.number, row]);
    }
    return updates;
  };
  // Every reader of the open list comes here, and only a copy is kept. Each one waited for the lock, and on 12-24 11:13 the landing train stood 20 s
  // for it twice in one read of five PRs. With nothing new there is no lock; with a busy lock the next reader brings the same rows.
  if (!changedFor().length) return;
  fileDeskStore(deskRoot(stateRoot)).withLock('sign-cache', () => {
    const updates = changedFor();
    if (updates.length) {
      mkdirSync(dir, { recursive: true });
      for (const [pr, row] of updates) if (row) writeMetaPr(file, pr, row);
    }
  }, 40);   // not-policy: about 0.2 s; the next reader brings the same rows
}
