import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProof } from './GOAL-TRAIN-MANAGER-ACT-BODY-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const disabled of [false, true]) test(`TRAIN-MANAGER-ACT-BODY disabled=${disabled}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-act-'));
  try {
    const result = await runProof({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext, disabled);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: !disabled });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

// The external head source is synthetic; the request ledgers and mail store are real.
import { liveManagerDoors } from '../../../land-graph/train/manager-act.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runSimWorlds } from '../kernel.js';
test('production adapters write gate, review and recovery intake receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-doors-'));
  try {
    const now = new Date('2026-12-21T10:00:00Z');
    const doors = liveManagerDoors(root, now, async () => 'a'.repeat(40));
    const act = { act: 'repair' as const, code: 'no-receipt', category: 'receipt', to: 'GATE-DESK', step: 0,
      count: 1, prs: 1, prIds: [101], hosts: [], reason: 'synthetic refusal' };
    const task = { act, id: 'fixture-gate', door: 're-pregate', owner: 'GATE-DESK', reason: 'no-receipt', count: 1, deadline: now.toISOString() };
    const receipt = await doors.execute(task);
    expect(await doors.execute(task)).toBe(receipt);
    const desk = liveDeskStore(root);
    expect(desk.list()).toMatchObject([{ key: receipt, kind: 'pregate-light', status: 'queued', params: { pr: '101', head: 'a'.repeat(40) } }]);
    const job = desk.read(receipt)!;
    desk.write({ ...job, status: 'done', endedAt: now.toISOString(), result: { rc: 0 } });
    await expect(doors.execute(task)).rejects.toThrow('Pregate request not active: done');
    expect(desk.read(receipt)?.status).toBe('done');
    expect(await doors.execute({ ...task, id: 'next-prescription' })).toBe(receipt);
    expect(desk.read(receipt)).toMatchObject({ status: 'queued', params: { regate: 'next-prescription' } });
    const unreadable = liveManagerDoors(root, now, async () => null);
    await expect(unreadable.execute(task)).rejects.toThrow('Unmeasured PR heads: 101');
    expect(desk.list()).toHaveLength(1);
    expect(await doors.execute({ ...task, id: 'fixture-review', door: 'judge-request', owner: 'REVIEW-LOOP' })).toBeTruthy();
    expect(await doors.execute({ ...task, id: 'fixture-repair', door: 'fail-repair', owner: 'RUN-DOCTOR' })).toStartWith('fail:');
    expect(failures(root)).toMatchObject([{ kind: 'pr', ref: '101', by: 'TRAIN-MANAGER' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
test('registered SimKit scene runs on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-TRAIN-MANAGER-ACT-BODY-PROOF', engine: 'both',
      seed: 1, stateRoot: root, runId: 'train-act', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) expect(row, JSON.stringify(row)).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
