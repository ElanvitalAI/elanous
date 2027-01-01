import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { shardPolicy } from '../../../kit/judge-queue/shards.js';
import { loadSelfAuthority } from '../../../kit/elan-organ/self-breach-act.js';
import { simWorldScenarios, world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';

test('the live decision pass scales, fences and recovers', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'decision-shards-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

test('invalid shard policy cannot disable fencing or fan out without a guard', () => {
  expect(shardPolicy({ k_max: Infinity, cells_per_shard: 0, lease_minutes: -1 })).toEqual({ kMax: 1, perShard: 1, ttlMin: 1 });
});

test('overlapping ticks charge both same-millisecond signs against the next hourly cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shard-cap-'));
  try {
    const w = world(root, 3, 0);
    const rows = [...w.cells.values()];
    const ceiling = loadSelfAuthority('tc', 'judge-sign')!.guards!.ceiling;
    const prior = Array<number>(ceiling - 2).fill(Date.parse('2026-12-20T11:59:00Z'));
    w.memory.writeState({ ...w.memory.readState(), signTimes: prior });
    await Promise.all(rows.slice(0, 2).map(row => w.tick({}, [row])));
    expect(w.writes).toHaveLength(2);
    const saved = w.memory.readState();
    const times = Object.values(saved.signed).map(Date.parse);
    expect(times[0]).toBe(times[1]);
    const next = await w.tick({}, [rows[2]!]);
    expect(next.signed).toEqual([]);
    expect(saved.signTimes).toEqual([...prior, ...times]);
    expect(w.writes).toHaveLength(2);
    expect(w.memory.cases().some(c => c.kind === 'sign-deferred' && c.subject === rows[2]!.id)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a revert between the first sign checkpoint and tick completion retains the full decision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shard-revert-'));
  try {
    const w = world(root, 2, 0);
    const rows = [...w.cells.values()];
    const first = rows[0]!;
    const { promise: saved, resolve: notify } = Promise.withResolvers<ReturnType<typeof w.memory.readState>>();
    const { promise: pause, resolve: resume } = Promise.withResolvers<void>();
    let calls = 0;
    const signing = w.tick({
      memory: { ...w.memory, writeState(state) {
        w.memory.writeState(state);
        if (state.signed[first.id]) notify(w.memory.readState());
      } },
      judgeCriterion: async input => { if (++calls === 2) await pause; return w.judge(input); },
    });
    const checkpoint = await saved;
    const reverted = { ...first, updatedBy: 'SIM' };
    w.cells.set(first.id, reverted);
    await w.tick({}, [reverted]);
    const decision = w.memory.readState();
    resume();
    await signing;
    const final = w.memory.readState();
    const id = first.id;
    expect(checkpoint.signedFp?.[id]).toBe('#43000@000000000000 43000-000000000000-sim focused 1/0');
    expect(decision.reversed[id]).toBeTruthy();
    for (const state of [decision, final]) {
      expect(state.signed[id]).toBe(checkpoint.signed[id]);
      expect(state.signedFp?.[id]).toBe(checkpoint.signedFp?.[id]);
      expect(state.reversed[id]).toBe(decision.reversed[id]);
      expect(state.vetoFp?.[id]).toBe('undo:["#43000@000000000000 43000-000000000000-sim focused 1/0",""]');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
