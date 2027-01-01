import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoveryProof } from './GOAL-FU-RECOVERY-67CD20316B0A2508C7EA-12-PROOF.js';
import { runSimWorlds } from '../kernel.js';

test('replaces a recovery unit after its first capsule fails and harvests it with its PR open', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    const open = await recoveryProof(root, 'OPEN');
    const closed = await recoveryProof(root, 'CLOSED');
    expect(open).toMatchObject({ first: 1, second: 2, status: 'done', pr: 50101 });
    expect(open.batches[0]).not.toBe(open.batches[1]);
    expect(open.paths[0]).toEqual(['read', 'route', 'harvest', 'pr-book', 'autopsy', 'execution', 'place', 'cards', 'pregate', 'pass', 'report']);
    expect(open.trace.filter(row => row.startsWith('sim-host:FU-RECOVERY-67CD20316B0A2508C7EA-12:'))).toHaveLength(2);
    expect(open.views).toContain(50101);
    expect(closed.views).toContain(50101);
    expect(closed.status).toBe('carded');
    expect(closed.pr).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('registered proof passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-kernel-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-FU-RECOVERY-67CD20316B0A2508C7EA-12-PROOF', stateRoot, runId: 'recovery-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120000);
