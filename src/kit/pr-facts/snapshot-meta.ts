/** Preserve the shared open-PR inventory before a landing removes it from the snapshot. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import { fileDeskStore } from '../gate-desk/index.js';
import { deskRoot } from '../gate-desk/paths.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { writeTickRecord } from '../tick-clock/progress.js';
import { readMeta } from './meta-batch.js';
import { SHA40 } from '../smart-merge/delta.js';

export function preserveSnapshotMeta(stateRoot: string, rows: readonly OpenPrRecord[]): void {
  const valid = rows.filter(p => Number.isSafeInteger(p.number) && p.number > 0 && SHA40.test(p.headRefOid) &&
    typeof p.title === 'string' && typeof p.body === 'string' && typeof p.headRefName === 'string' &&
    Array.isArray(p.labels) && p.labels.every(l => typeof l.name === 'string') && Array.isArray(p.files) &&
    p.files.every(f => typeof f.path === 'string' && !!f.path) &&
    (p.changedFiles === undefined || p.changedFiles === p.files.length));
  if (!valid.length) return;
  const dir = butlerHome(stateRoot), file = join(dir, 'pr-meta.json');
  fileDeskStore(deskRoot(stateRoot)).withLock('sign-cache', () => {
    const cache = readMeta(file); let dirty = false;
    const next = { ...cache };
    for (const p of valid) {
      const old = cache[String(p.number)];
      const row = { ...(old?.head === p.headRefOid ? old : {}), head: p.headRefOid, files: p.files.map(f => f.path),
        title: p.title!, body: p.body!, headRef: p.headRefName!, labels: p.labels!.map(l => l.name),
        ...(p.baseRefName ? { baseRef: p.baseRefName } : {}), snapshot: true as const };
      if (JSON.stringify(row) !== JSON.stringify(old)) { next[String(p.number)] = row; dirty = true; }
    }
    if (dirty) { mkdirSync(dir, { recursive: true }); writeTickRecord(file, next); }
  });
}
