// FAILURE-INBOX-ONE-CELL-PER-CAUSE: a body captain's instance refs (batch:… · worker:…) fold to one cause row; other refs keep their identity.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, instanceRefKind, recordFailure } from './index.js';

test('three batches losing a capsule are one cause row with count 3 · another line or a host stays apart', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-cell-per-cause-'));
  try {
    const lost = (batch: string, at: number) => recordFailure('Body capsule: lost', { kind: 'loop', ref: `batch:${batch}`, by: 'RUN-DOCTOR', evidence: batch }, root, at);
    const a = lost('fc-202612071455-6244', 1), b = lost('fc-202612071455-4248', 2), c = lost('fc-202612080005-2348', 3);
    expect(new Set([a, b, c]).size).toBe(1);
    expect(failures(root).find(r => r.id === a)).toMatchObject({ count: 3, line: 'Body capsule: lost', evidence: 'fc-202612080005-2348' });
    const tab = (w: string, at: number) => recordFailure('Body hand-tab: failed', { kind: 'loop', ref: `worker:${w}`, by: 'RUN-DOCTOR' }, root, at);
    const t1 = tab('worker-p83085123', 4), t2 = tab('worker-p9ad48b35', 5);
    expect(t1).toBe(t2);
    expect(t1).not.toBe(a);                                   // a different cause line is its own row
    const refused = recordFailure('Body capsule: refused', { kind: 'loop', ref: 'batch:fc-x', by: 'RUN-DOCTOR' }, root, 6);
    expect(refused).not.toBe(a);
    const h1 = recordFailure('Host transport failure', { kind: 'host', ref: 'host-a' }, root, 7);
    const h2 = recordFailure('Host transport failure', { kind: 'host', ref: 'host-b' }, root, 8);
    expect(h1).not.toBe(h2);                                  // hosts keep their own identity
    expect(failures(root).filter(r => r.line.startsWith('Body '))).toHaveLength(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('different failure text never folds into one row, even from the same kind of ref', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-cell-per-cause-text-'));
  try {
    const a = recordFailure('Body capsule: lost', { kind: 'loop', ref: 'batch:fc-1', by: 'RUN-DOCTOR' }, root, 1);
    const b = recordFailure('Body capsule: lost after OOM kill', { kind: 'loop', ref: 'batch:fc-2', by: 'RUN-DOCTOR' }, root, 2);
    const c = recordFailure('Body capsule: lost', { kind: 'host', ref: 'batch:fc-3', by: 'RUN-DOCTOR' }, root, 3);
    expect(new Set([a, b, c]).size).toBe(3);                // another line or another kind is another cause
    expect(failures(root).map(r => r.count)).toEqual([1, 1, 1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only batch:<id> and worker:<id> fold', () => {
  expect(instanceRefKind('batch:fc-1')).toBe('batch:*');
  expect(instanceRefKind('worker:worker-p1')).toBe('worker:*');
  for (const ref of ['host-a', '#123', 'flow-council', 'batch:', 'cell:X', '']) expect(instanceRefKind(ref)).toBeNull();
});
