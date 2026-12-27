import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, submitFailure, sweepFailures } from './index.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';

test('train waiting reports do not open repair goals but unknown, conflict and red do', async () => {
  const root = mkdtempSync(join(tmpdir(), 'waiting-intake-'));
  try {
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const lines = ['busy-files', 'held', 'waits-its-turn', 'cheap-check row for abcdef123456 is queued', 'merge-conflict', 'red', 'unfamiliar-reason'];
    const now = Date.parse('2026-12-25T00:00:00Z');
    for (const [i, line] of lines.entries()) await submitFailure(line, { kind: 'pr', ref: String(100 + i), by: 'TRAIN-MANAGER', evidence: 'train observation' }, root, now);
    const helpers = { brain: async () => 'P0 medium STRUCTURAL', register: () => {} };
    await sweepFailures(root, now + 1000, helpers);
    await sweepFailures(root, now + 2000, helpers);
    const rows = failures(root);
    const goals = Object.values(readLedger({ dir }).goals);
    expect(lines.map(line => goals.filter(g => g.why === 'failure-inbox ' + rows.find(r => r.line === line)?.id).length)).toEqual([0, 0, 0, 0, 1, 1, 1]);
    expect(rows.slice(0, 4).map(r => r.status)).toEqual(['closed', 'closed', 'closed', 'closed']);
    expect(promoteRepeatFailures(root, now + 3000, () => {})).toEqual([]);
    // Repeated waiting observations never absorb a real failure of the same head.
    const head = 'a'.repeat(40);
    const failed = await submitFailure('red', { kind: 'pr', ref: '300', head, by: 'TRAIN' }, root, now + 4000);
    const waiting = await submitFailure('held', { kind: 'pr', ref: '300', head, by: 'TRAIN' }, root, now + 5000);
    const again = await submitFailure('held', { kind: 'pr', ref: '300', head, by: 'TRAIN' }, root, now + 6000);
    expect(waiting.id).toBe(again.id);
    expect(failures(root).find(r => r.id === failed.id)?.status).toBe('new');
    expect(again.proof).toBe('Train waiting reason: held');
    const conflict = await submitFailure('held', { kind: 'pr', ref: '301', cls: 'conflict', by: 'TRAIN' }, root, now + 7000);
    expect(conflict.status).not.toBe('closed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
