import { expect, test } from 'bun:test';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';

const fixture = (): RunFleetBatchInput => ({
  goals: [{ id: 'work', goal: 'Build it', cellId: 'CELL-1' }],
  kind: 'child-harness',
  host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 },
  hqHost: 'hq', hqIdentity: 'hq',
  byHost: {
    hq: { idle: 10, working: 0 },
    'worker-first': { idle: 4, working: 0 },
    'worker-next': { idle: 3, working: 0 },
    'worker-last': { idle: 2, working: 0 },
  },
  policy: loadFleetBatchPolicy(),
  fleet: {
    async spawn() { throw new Error('HQ must never spawn'); },
    async collect() { throw new Error('HQ must never collect'); },
    async stop() { throw new Error('HQ must never stop a local worker'); },
  },
});

test('placed execution claims and dispatches on the selected worker even with no HQ slots', async () => {
  const calls: string[] = [];
  const out = await runFleetBatch({
    ...fixture(),
    cellDoor: {
      claim({ cellId }) { calls.push(`claim:${cellId}`); return { ok: true }; },
      bind() {},
      release({ cellId }) { calls.push(`release:${cellId}`); },
    },
    remote: {
      leaseMs: 90,
      async ready(host) { calls.push(`probe:${host}`); return true; },
      async run(host, goal) {
        calls.push(`run:${host}:${goal.goal}`);
        return { state: 'finished', envelope: {
          id: 'work', goal: goal.goal, lane: 'lane:work', workerId: 'child-1', state: 'done', summary: 'completed', left: [],
        } };
      },
    },
  });
  expect(calls).toEqual(['claim:CELL-1', 'probe:worker-first', 'run:worker-first:Build it', 'release:CELL-1']);
  expect(out.envelopes[0]).toMatchObject({ state: 'done', workerId: 'child-1' });
});

test('unreachable hosts are skipped in registry-admitted census order without a lease wait', async () => {
  const calls: string[] = [];
  const input = fixture();
  const out = await runFleetBatch({
    ...input,
    goals: [{ goal: 'Build it' }],
    eligibleRemoteHosts: ['worker-first', 'worker-last'],
    sleep: async () => { throw new Error('preflight refusal holds no lease'); },
    remote: {
      leaseMs: 90,
      async ready(host) { calls.push(`probe:${host}`); return host === 'worker-last'; },
      async run(host, goal) {
        calls.push(`run:${host}`);
        return { state: 'finished', envelope: {
          id: 'remote', goal: goal.goal, lane: 'remote', workerId: 'child-2', state: 'done', summary: 'completed', left: [],
        } };
      },
    },
  });
  expect(calls).toEqual(['probe:worker-first', 'probe:worker-last', 'run:worker-last']);
  expect(out.envelopes[0]).toMatchObject({
    id: 'g1', lane: 'lane:g1', state: 'done', summary: 'worker-first unreachable or unavailable · worker-last: completed',
  });
});

test.each([false, true])('host loss waits for lease expiry and spends exactly one redispatch (second loss: %s)', async secondLoss => {
  const calls: string[] = [];
  let now = 0;
  const out = await runFleetBatch({
    ...fixture(),
    now: () => now,
    sleep: async ms => { now += ms; calls.push(`expired@${now}`); },
    cellDoor: {
      claim() { calls.push('claim'); return { ok: true }; },
      bind() {},
      release() { calls.push(`release@${now}`); },
    },
    remote: {
      leaseMs: 90,
      async ready() { return true; },
      async run(host, goal) {
        calls.push(`start:${host}@${now}`);
        if (host === 'worker-first' || secondLoss) return { state: 'lost', detail: 'link lost mid-run' };
        return { state: 'finished', envelope: {
          id: 'work', goal: goal.goal, lane: 'lane:work', workerId: 'child-2', state: 'done', summary: 'completed', left: [],
        } };
      },
    },
  });
  expect(calls).toEqual(['claim', 'start:worker-first@0', 'expired@90', 'start:worker-next@90',
    ...(secondLoss ? ['expired@180', 'release@180'] : ['release@90'])]);
  expect(out.envelopes[0]?.state).toBe(secondLoss ? 'failed' : 'done');
  expect(out.envelopes[0]?.summary).toContain('worker-first lease expired');
});

test('a goal does not start when the server is taken back while the goal is prepared', async () => {
  const started: string[] = [];
  let ready = false;
  const away = await runFleetBatch({ ...fixture(), goals: [{ id: 'work', goal: 'Build it' }], leaving: () => ready,
    remote: { leaseMs: 90, async ready() { ready = true; return true; }, async run(host) { started.push(host); return { state: 'lost', detail: 'x' }; } } });
  let asked = 0;
  const here = await runFleetBatch({ ...fixture(), goals: [{ id: 'work', goal: 'Build it' }], byHost: undefined, hqHost: undefined, hqIdentity: undefined,
    host: { hostname: 'worker-first', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, leaving: () => ++asked > 1,
    fleet: { ...fixture().fleet, async spawn() { started.push('here'); throw new Error('started'); } } });
  expect([started, ...[away, here].map(r => `${r.envelopes[0]!.state} ${r.envelopes[0]!.summary.includes('the goal did not start')}`)]).toEqual([[], 'stopped true', 'stopped true']);
});
