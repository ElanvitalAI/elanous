import { expect, test } from 'bun:test';
import { expectations, replayStageKnob } from './stage-knob-effect-by-throughput.js';
for (const scene of ['inflow', 'room', 'outside', 'idle'] as const)
  test(`STAGE-KNOB-EFFECT-BY-THROUGHPUT ${scene}`, () => expect<unknown>(replayStageKnob(scene)).toEqual(expectations[scene]));

import { stageVerification } from '../../../kit/stage-slots/verify-demand.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
test('one missing PR ref excludes only that unit from the verification batch', () => {
  const now = Date.parse('2026-12-22T00:00:00Z'), at = new Date(now).toISOString(), head = 'a'.repeat(40);
  const jobs: Job[] = [1, 2].map(pr => ({ schema: 1, key: String(pr), kind: 'pregate-light', by: 'sim', status: 'queued',
    attempt: 1, params: { pr: String(pr), head }, submittedAt: at, queuedAt: at, updatedAt: at }));
  const verify = stageVerification(() => ({ jobs, heads: new Map([[1, null], [2, head]]), train: [],
    kinds: loadJobKinds(), held: () => null, hosts: [] }), now);
  expect(verify('test', 6, null, 2)?.demand).toBe(1);
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { liveStageWork, liveStageSlotsPolicy, stageSignalsPath } from '../../../kit/stage-slots/live.js';
test('stage readers count completed units and current work; absent and future samples do not prove idle', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-readers-'));
  try {
    const policy = liveStageSlotsPolicy(), now = Date.parse('2026-12-22T00:10:00Z'), since = now - 60_000;
    const at = new Date(now).toISOString();
    expect(liveStageWork(root, now, policy)('fleet-impl', since)).toBeNull();
    expect(liveStageWork(root, now, policy)('test', since)).toBeNull();
    const file = stageSignalsPath(root); mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
    writeFileSync(file, ['author', 'impl', 'review', 'release'].flatMap(stage => [
      { stage, at, done: 2, inflight: 3 }, { stage, at: new Date(now + 1).toISOString(), done: 99, inflight: 99 },
    ]).map(r => JSON.stringify(r)).join('\n'));
    for (const stage of ['author', 'impl', 'review', 'release'] as const)
      expect(liveStageWork(root, now, policy)(stage, since)).toEqual({ finished: 2, running: 3 });
    const store = liveDeskStore(root);
    for (const kind of ['pregate-light', 'land-run', 'judge-evidence', 'cheap-check']) {
      const base: Job = { schema: 1, key: kind, kind, by: 'sim', status: 'running', host: 'sim-host', attempt: 1,
        params: {}, submittedAt: at, queuedAt: at, updatedAt: at };
      store.write(base); store.write({ ...base, key: kind + '-done', status: 'done', endedAt: at });
    }
    for (const stage of ['test', 'land', 'judge', 'cheap-check', 'gate'] as const)
      expect(liveStageWork(root, now, policy)(stage, since)).toEqual({ finished: 1, running: 1 });
    const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {
      done: { at, state: 'harvested', goals: ['one'], finishedAt: at, outcomes: [{ goal: 'one', class: 'pr' }] },
      future: { at: new Date(now + 1).toISOString(), state: 'placed', goals: ['future'] },
    } }));
    expect(liveStageWork(root, now, policy)('fleet-impl', since)).toEqual({ finished: 1, running: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { nodeWrite, loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
test('author publishes running work before completion and clears it after the turn settles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'author-throughput-'));
  try {
    const now = new Date('2026-12-22T00:00:00Z'), signals: Record<string, unknown>[] = [];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { unit: { id: 'unit', version: 'fixture', kind: 'implement',
      world: 'supervisors', priority: 'P0', title: 'fixture', done: 'fixture', route: 'goal', why: 'fixture', status: 'routed',
      attempts: 0, at: now.toISOString(), triedHosts: [] } }, batches: {}, pregates: {} }));
    let finish!: (text: string) => void;
    const turn = new Promise<string>(resolve => { finish = resolve; });
    const result = nodeWrite({ dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports: {
      brain: () => turn, authorSignal: (row: Record<string, unknown>) => { signals.push(row); return true; },
    } as unknown as ConductorPorts });
    expect(signals[0]).toMatchObject({ done: 0, inflight: 1 });
    finish('Complete the fixture.'); await result;
    expect(signals.at(-1)).toMatchObject({ done: 1, inflight: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
