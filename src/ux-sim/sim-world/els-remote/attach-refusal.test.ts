import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ELS remote SSH refusal and disconnect scenarios have registered green kernel receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-els-remote-'));
  try {
    const result = await runSimWorlds({ worldId: 'els-remote', seed: 33, engine: 'legacy', only: null,
      stateRoot: root, runId: 'ssh-refusal', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['SSH-HOST-KEY-MISMATCH', 'pass'], ['SSH-UNREGISTERED', 'pass'], ['SSH-DISCONNECT', 'pass'],
      ['REMOTE-NEW-CLOSE', 'pass'], ['REMOTE-ATTACH-REFUSAL', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2, 3, 4, 5]) {
  test(`ELS-REMOTE-TAB-1: two loopback instances new/attach/close, seed ${seed}, both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-world-els-remote-loop-'));
    try {
      const result = await runSimWorlds({ worldId: 'els-remote', seed, engine: 'both', only: null,
        stateRoot: root, runId: `loop-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      const loop = result.scenarios.filter(row => row.scenario.startsWith('REMOTE-'));
      expect(loop.map(row => `${row.scenario}/${row.engine}/${row.verdict}`).sort()).toEqual([
        'REMOTE-ATTACH-REFUSAL/graph/pass', 'REMOTE-ATTACH-REFUSAL/legacy/pass',
        'REMOTE-NEW-CLOSE/graph/pass', 'REMOTE-NEW-CLOSE/legacy/pass']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
}
