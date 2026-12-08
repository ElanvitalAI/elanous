import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGateFailure } from './si-pipeline-node-kinds.js';

test.each(['rework', 'regate'] as const)('terminal %s gate failure records an autopsy and keeps the original exit', async (source) => {
  const root = await mkdtemp(join(tmpdir(), 'si-gate-autopsy-'));
  try {
    const result = await runGateFailure(root, source, 'Tests failed');
    expect(result).toEqual({
      failures: source === 'rework' ? 2 : 1,
      stage: 'gate-failed',
      detail: 'Tests failed',
      status: 'done',
      path: source === 'rework'
        ? ['implement', 'gate', 'decide-recovery', 'rework', 'implement', 'gate', 'decide-recovery', 'rework', 'gate-stop', 'autopsy', 'verify', 'decide-recovery', 'gate-failed']
        : ['implement', 'gate', 'main-sync', 'regate', 'gate-stop', 'autopsy', 'verify', 'decide-recovery', 'gate-failed'],
      verified: true,
      choices: source === 'rework' ? ['rework', 'rework', 'abort'] : ['abort'],
      handoff: undefined,
      classification: { route: 're-author', kind: 'unconverged', action: 'rework' },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
