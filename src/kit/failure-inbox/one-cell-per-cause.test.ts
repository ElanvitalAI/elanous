// FAILURE-INBOX-ONE-CELL-PER-CAUSE: a body captain's instance refs (batch:… · worker:…) fold to one cause row; other refs keep their identity.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { failures, foldSameCause, instanceRefKind, recordFailure } from './index.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';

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

test('a second stalled hand-tab is the same cause row, and a split pair folds into the older repair', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-cell-stalled-hand-'));
  try {
    const line = 'Body hand-tab: stalled';
    const first = recordFailure(line, { kind: 'loop', ref: 'worker:worker-pa', by: 'RUN-DOCTOR' }, root, 1_000);
    const again = recordFailure(line, { kind: 'loop', ref: 'worker:worker-p742d5823', by: 'RUN-DOCTOR' }, root, 2_000);
    expect(again).toBe(first);
    expect(failures(root).find(r => r.id === first)).toMatchObject({ count: 2, line, ref: 'worker:worker-pa' });

    // Rows written before the fold (one cell per worker) still collapse to the older open repair.
    const older = '22CC323212F810CEADF1-1334';
    const later = '742D5823A31ACE9C8437-1403';
    const row = (id: string, ref: string, at: number, goalId: string) =>
      JSON.stringify({ id, kind: 'loop', ref, by: 'RUN-DOCTOR', line, evidence: ref, count: 1, submitted: at, status: 'routed', goalId });
    writeFileSync(join(root, 'failure-inbox.jsonl'), [
      row(older, 'worker:worker-p22cc', 1_000, 'FU-RECOVERY-' + older),
      row(later, 'worker:worker-p742d5823', 2_000, 'FU-RECOVERY-' + later),
      '',
    ].join('\n'));
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const goal = (id: string) => ({
      id: 'FU-RECOVERY-' + id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0',
      title: 'RECOVERY loop failure', done: 'repair the stalled hand-tab',
      route: 'goal', why: 'failure-inbox ' + id, status: 'verified',
      at: '2026-12-22T01:00:00.000Z', attempts: 0, triedHosts: [],
    });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: { ['FU-RECOVERY-' + older]: goal(older), ['FU-RECOVERY-' + later]: goal(later) },
      batches: {}, pregates: {},
    }));
    // 7f8bd68947: foldSameCause returns FoldReport ({ folded, refused, left }) instead of string[].
    expect(foldSameCause(root, 3_000, 8)).toEqual({ folded: [later], refused: 0, left: 0 });
    const rows = failures(root);
    expect(rows.find(r => r.id === older)!.closed).toBeUndefined();
    expect(rows.find(r => r.id === later)).toMatchObject({ proof: 'merged-into ' + older, closed: 3_000 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
