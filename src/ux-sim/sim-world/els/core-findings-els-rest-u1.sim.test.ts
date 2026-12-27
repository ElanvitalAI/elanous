import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the merged socket storm has its own green expectation', () => {
  const baseline = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/els/core-findings-els-rest-u1.json'), 'utf8'));
  expect(baseline.schema).toBe(1);
  expect(baseline.entries['els/CORE-FINDINGS-ELS-REST-U1'].expect).toBe('green');
});

test('both merged socket storm scenarios pass through the registered pack', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'els-merged-storm-'));
  try {
    const result = await runSimWorlds({ worldId: 'els', only: 'CORE-FINDINGS-ELS-REST-U1', seed: 1,
      engine: 'both', stateRoot, runId: 'merged-storm', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
    for (const row of result.scenarios) {
      const walk = JSON.parse(readFileSync(join(row.dir, 'walk.json'), 'utf8')) as { steps: Array<{ node: string }> };
      expect(walk.steps.map(step => step.node)).toContain('socket-listing-under-writes');
      expect(walk.steps.map(step => step.node)).toContain('change-during-probe');
      expect(walk.steps.map(step => step.node)).toContain('real-worktree-writes-and-list');
      expect(walk.steps.findIndex(step => step.node === 'socket-listing-under-writes')).toBeLessThan(
        walk.steps.findIndex(step => step.node === 'real-worktree-writes-and-list'),
      );
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.some(event => event.kind === 'socket-storm' && event.data.busyReads === 2 && event.data.otherReads === 2)).toBe(true);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240000);
