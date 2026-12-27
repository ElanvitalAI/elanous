import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { launchScript } from '../kit/gate-desk/detached.js';

test('PR 52499 scenes and land decisions run on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-52499-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-52499-PROOF', stateRoot: root, runId: 'repair-52499', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);

test('an already-expired launch leaves a durable tombstone and cannot replace it on retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'expired-arrival-'));
  try {
    const id = 'b'.repeat(32);
    const env = { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: join(root, 'runs') };
    const script = launchScript(id, 'touch "$HOME/started"', { keepDays: 1, deadlineMs: 0, box: null });
    const first = spawnSync('sh', ['-s'], { input: script, env });
    const second = spawnSync('sh', ['-s'], { input: script, env });
    expect(first.status).toBe(1);
    expect(second.status).toBe(1);
    expect(first.stdout.toString()).toBe('');
    expect(second.stdout.toString()).toBe('');
    expect(readFileSync(join(root, 'runs', id, 'lease'), 'utf8')).toBe('expired');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
