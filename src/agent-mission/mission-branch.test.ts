import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createForBranch } from './mission-out.js';
import { simWorldScenarios as repairProof } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62018-PROOF.js';
import { simWorldScenarios as branchScenes } from '../ux-sim/sim-world/supervisors/MISSION-START-SAME-BRANCH-REFUSED.js';
import type { SimWorldScenario } from '../ux-sim/sim-world/types.js';

test('branch claim sees the other state, skips damaged records, and releases finished or dead missions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mission-branch-'));
  try {
    const git = (...args: string[]) => { const p = spawnSync('git', ['-C', dir, ...args]); if (p.status) throw new Error(p.stderr.toString()); };
    git('init', '-q'); git('checkout', '-qb', 'branch-one');
    const root = join(dir, 'state');
    const other = join(dir, '.elanous-test', 'agent-missions');
    mkdirSync(other, { recursive: true });
    const id = '12345678-1234-1234-1234-123456789abc';
    const path = join(other, `${id}.json`);
    const record = { missionId: id, prompt: 'one', status: 'running', cwd: dir, branch: 'branch-one', workerPid: process.pid, createdAt: new Date().toISOString() };
    const start = () => createForBranch(root, dir, async () => ({ record: 'created' }));
    writeFileSync(path, JSON.stringify(record));
    expect(await start()).toMatchObject({ active: id, branchConflict: true });
    writeFileSync(path, JSON.stringify({ ...record, status: 'completed' }));
    expect(await start()).toEqual({ record: 'created' });
    writeFileSync(path, JSON.stringify({ ...record, workerPid: 2147483647 }));
    expect(await start()).toEqual({ record: 'created' });
    writeFileSync(path, '{');
    const messages: string[] = [];
    const log = console.error;
    console.error = (...args) => { messages.push(args.join(' ')); };
    try { expect(await start()).toEqual({ record: 'created' }); } finally { console.error = log; }
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(path);
    writeFileSync(path, JSON.stringify(record));
    git('checkout', '-qb', 'branch-two');
    expect(await start()).toEqual({ record: 'created' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('repair proof exercises mission commands across roots, unreadable records and concurrent starts', async () => {
  const result = await repairProof[0]!.run({ recorder: { event() {} } } as any);
  expect(result).toEqual({ ok: true });
});

test('repair proof reports a missing child scene with a required diff', async () => {
  const scenes = branchScenes as SimWorldScenario[];
  const index = scenes.findIndex(scene => scene.id === 'MISSION-START-SAME-BRANCH-OTHER-FOLDER');
  const [removed] = scenes.splice(index, 1);
  try {
    const result = await repairProof[0]!.run({ recorder: { event() {} } } as any);
    expect(result).toEqual({ ok: false, diff: 'Missing mission scenario: MISSION-START-SAME-BRANCH-OTHER-FOLDER' });
  } finally {
    scenes.splice(index, 0, removed!);
  }
});
