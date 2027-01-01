// CHILD-HARNESS-PARALLEL-BATCH — unit tests. Expected values are independent literals (rule 11), not product constants.
import { fleetBatchEnvelopeLines } from './fleet-batch-cli-summary.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simWorldScenarios as waitLineScenes } from '../ux-sim/sim-world/fleet/batch-slot-wait-line.js';
import { simWorldScenarios as claimScenes } from '../ux-sim/sim-world/fleet/fleet-batch-cell-claim-dedupe.js';
import { simWorldScenarios as remoteScenes } from '../ux-sim/sim-world/fleet/child-harness-batch-remote-spawn.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { join } from 'node:path';
import { readCapsulePhaseTimings } from './child-harness-graph.js';
import { host, POLICY } from './fixtures/fleet-batch-policy.js';
import { accountGateSlots, batchBrainPayer, hotFileLanes, loadFleetBatchPolicy, placeBatch, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';

// 출처: #42726 fixture capsule — 1 GiB peak RSS × 60 min = exactly 1 GB·h (sample numbers, not policy)
const ONE_GB_HOUR = { rss_mb: 1024, minutes: 60 };

test('hot-file lanes: goals sharing a file (also transitively) are one serial lane', () => {
  const lanes = hotFileLanes([
    { goal: 'a', files: ['src/x.ts'] },
    { goal: 'b', files: ['src/y.ts'] },
    { goal: 'c', files: ['src/x.ts', 'src/z.ts'] },
    { goal: 'd' },
    { goal: 'e', files: ['src/z.ts'] },
  ]);
  expect(lanes).toEqual([
    { lane: 'hot:src/x.ts', serial: true, goals: ['g1', 'g3', 'g5'], sharedFiles: ['src/x.ts', 'src/z.ts'] },
    { lane: 'lane:g2', serial: false, goals: ['g2'], sharedFiles: [] },
    { lane: 'lane:g4', serial: false, goals: ['g4'], sharedFiles: [] },
  ]);
});

test('HQ host: placed on the census host with the most idle workers · refused when the census names none · local elsewhere', () => {
  const hq = host(32, { hostname: 'hq-box.tail.ts.net' });
  expect(placeBatch({ host: hq, hqHost: 'hq-box', hqIdentity: 'hq', byHost: { 'hq-box': { idle: 9, working: 0 }, 'side-a': { idle: 1, working: 3 }, 'side-b': { idle: 2, working: 0 } }, policy: POLICY }))
    .toEqual({ mode: 'placed', host: 'side-b', reason: 'hq-box is the HQ host — placed on side-b (census idle 2 · working 0)' });
  expect(placeBatch({ host: hq, hqHost: 'hq-box', hqIdentity: 'hq', byHost: {}, policy: POLICY }))
    .toEqual({ mode: 'refused', reason: 'hq-box is the HQ host — heavy child harnesses do not run here and the worker census names no other host' });
  expect(placeBatch({ host: host(16), hqHost: 'hq-box', hqIdentity: 'other', byHost: {}, policy: POLICY })).toEqual({ mode: 'local', host: 'laptop' });
  expect(placeBatch({ host: hq, hqHost: 'hq-box', hqIdentity: 'hq', byHost: {}, policy: { ...POLICY, refuseLocalOnHq: false } })).toEqual({ mode: 'local', host: 'hq-box' });
});

/** A fake fleet: each spawn becomes a capsule that ends after `ticks` collects; `fail` goals end not-ok; `throws` goals throw on spawn. */
function fakeFleet(opts: { fail?: string[]; throws?: string[]; refuse?: string[]; leave?: string[]; ticks?: number } = {}) {
  const live = new Map<string, { goal: string; left: number; stopped: boolean }>();
  const worktrees = new Set<string>();
  const order: string[] = [];
  let n = 0; let running = 0; let peak = 0;
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) {
      if (opts.throws?.includes(req.goal!)) throw new Error('fork failed');
      if (opts.refuse?.includes(req.goal!)) return { ok: false, refused: 'child-harness spawn: no repo', selection: null };
      const id = `capsule:${++n}`;
      live.set(id, { goal: req.goal!, left: opts.ticks ?? 2, stopped: false });
      worktrees.add(id); order.push(req.goal!); running += 1; peak = Math.max(peak, running);
      return { ok: true, workerId: id, driver: 'child-harness', selection: null };
    },
    async collect(id) {
      const c = live.get(id)!;
      if (!c.stopped && --c.left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: null, cleanup: null };
      running -= 1;
      const leave = opts.leave?.includes(c.goal);
      if (!leave) worktrees.delete(id);
      const ok = !c.stopped && !opts.fail?.includes(c.goal);
      return { workerId: id, state: ok ? 'done' : 'failed', final: true, result: { ok, summary: ok ? `did ${c.goal}` : `exit 137 · ${c.goal} killed` }, tail: null,
        cleanup: { salvaged: [], removed: leave ? [] : [id], left: leave ? [{ path: `/wt/${id}`, reason: 'worktree remove failed: busy' }] : [] },
        measurement: { driver: 'child-harness', ...ONE_GB_HOUR, source: 'fake rss' } };
    },
    async stop(id) { live.get(id)!.stopped = true; return { ok: true, detail: 'stopped' }; },
  };
  return { fleet, worktrees, order, peak: () => peak };
}

const run = (goals: RunFleetBatchInput['goals'], f: ReturnType<typeof fakeFleet>, over: Partial<RunFleetBatchInput> = {}) =>
  runFleetBatch({ goals, kind: 'child-harness', fleet: f.fleet, host: host(16), policy: POLICY, sleep: async () => {}, ...over });

test('batch receipts name a pinned starting commit', async () => {
  const sha = 'a'.repeat(40);
  const r = await run([{ goal: 'a', base: sha }], fakeFleet());
  expect(r.envelopes[0]).toMatchObject({ startCommit: sha });
});

test('spawn keeps PR passport with normalized target and isolation metadata', async () => {
  const requests: Array<Parameters<RunFleetBatchInput['fleet']['spawn']>[0]> = [];
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(request) {
      requests.push(request);
      return { ok: true, workerId: 'capsule:passport', driver: 'child-harness', selection: null };
    },
    async collect(workerId) {
      return { workerId, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [], left: [] } };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  await runFleetBatch({
    goals: [{ id: 'repair', goal: 'repair the PR', pr: 59646, isolationTags: ['repair'] }],
    kind: 'child-harness', fleet, host: host(16), policy: POLICY, sleep: async () => {},
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ target: 'child-harness', goal: 'repair the PR', params: {
    prPassport: expect.anything(), repairPr: 59646, goalId: 'repair', isolationTags: ['repair'],
  } });
});

test('three capsules record measured cost and report cleanup leak red', async () => {
  const f = fakeFleet({ leave: ['b'] });
  const r = await run([{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }], f);
  expect(r.summary).toContain('GB·h/PR');
  expect(r.summary).toContain('idle RSS');
  expect(r.summary).toContain('worktrees left 1');
  expect(r.summary).toContain('RED');
  expect(r.summary).toContain('GB·h/PR unmeasured');
  expect(r.envelopes.map((e) => e.measurement)).toEqual(Array(3).fill({ driver: 'child-harness', ...ONE_GB_HOUR, source: 'fake rss' }));
  const clean = await run([{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }], fakeFleet());
  expect(clean.summary).toContain('worktrees left 0');
  expect(clean.summary).not.toContain('RED');
});

test('a killed child and a thrown spawn do not stop the others · every capsule is cleaned', async () => {
  const f = fakeFleet({ fail: ['b'], throws: ['c'], refuse: ['e'] });
  const r = await run([{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }, { goal: 'd' }, { goal: 'e' }], f);
  expect(r.envelopes.map((e) => [e.id, e.state, e.summary])).toEqual([
    ['g1', 'done', 'did a'], ['g2', 'failed', 'exit 137 · b killed'], ['g3', 'refused', 'spawn threw: fork failed'], ['g4', 'done', 'did d'],
    ['g5', 'refused', 'child-harness spawn: no repo'],
  ]);
  expect(f.worktrees.size).toBe(0);
  expect(r.worktreesLeft).toBe(0);
  expect(r.maxConcurrent).toBeLessThanOrEqual(3);
});

test('a cleanup that leaves a worktree is counted and named', async () => {
  const f = fakeFleet({ leave: ['a'] });
  const r = await run([{ goal: 'a' }, { goal: 'b' }], f);
  expect(r.worktreesLeft).toBe(1);
  expect(r.envelopes[0]!.left).toEqual(['/wt/capsule:1 (worktree remove failed: busy)']);
  expect(r.summary).toContain('worktrees left 1');
});

test('timeout: a capsule past goal_timeout_min is stopped and reported, the batch goes on', async () => {
  const f = fakeFleet({ ticks: 1000 });
  let t = 0;
  const r = await run([{ goal: 'slow' }], f, { now: () => (t += 60_000), policy: { ...POLICY, goalTimeoutMin: 3 } });
  expect(r.envelopes[0]).toMatchObject({ state: 'timeout', summary: 'over 3 min · exit 137 · slow killed' });
  expect(f.worktrees.size).toBe(0);
});

test('an install that takes over half the phase cut stops through the batch entrypoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-phase-cut-'));
  try {
    const dir = join(root, 'graph-runs', 'si-pipeline');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'si-run-goal.json'), JSON.stringify({
      status: 'running', startedAt: '2026-12-12T00:01:00Z',
      nodes: [{ nodeId: 'gate', executed: true, startedAt: '2026-12-12T00:01:00Z', endedAt: '2026-12-12T00:02:00Z' }],
      currentNode: { nodeId: 'install', startedAt: '2026-12-12T00:02:00Z' },
    }));
    const f = fakeFleet({ ticks: 1000 }); // 출처: keep the fake child running until the batch calls stop.
    const started = Date.parse('2026-12-12T00:00:00Z');
    let now = started;
    const result = await run([{ goal: 'slow implementation' }], f, {
      policy: loadFleetBatchPolicy(),
      fleet: {
        ...f.fleet,
        async collect(id) {
          const state = await f.fleet.collect(id);
          return { ...state, phaseTimings: readCapsulePhaseTimings(root, 'si-pipeline', 'run-goal', started, now) };
        },
      },
      now: () => now,
      sleep: async () => { now += 60_000; }, // 출처: the simulated batch advances one minute per poll.
    });
    expect(result.envelopes[0]).toMatchObject({
      state: 'timeout',
      summary: 'wallclock-cap: cut install: 46 of 48 minutes dominates the 90-minute timeout · exit 137 · slow implementation killed',
    });
    expect(f.worktrees.size).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stop signal: running capsules are stopped and cleaned · goals not yet started never spawn', async () => {
  const f = fakeFleet({ ticks: 5 });
  const ac = new AbortController();
  let calls = 0;
  const r = await run([{ goal: 'a', files: ['x'] }, { goal: 'b', files: ['x'] }], f, { signal: ac.signal, sleep: async () => { if (++calls === 1) ac.abort(); } });
  expect(r.envelopes.map((e) => e.state)).toEqual(['stopped', 'stopped']);
  expect(r.envelopes[1]!.summary).toBe('batch stopped before this goal started');
  expect(f.order).toEqual(['a']);
  expect(f.worktrees.size).toBe(0);
});

test('HQ host: nothing spawns · every envelope says placed or refused', async () => {
  const f = fakeFleet();
  const hq = host(32, { hostname: 'hq-box' });
  const placed = await run([{ goal: 'a' }], f, { host: hq, hqHost: 'hq-box', hqIdentity: 'hq', byHost: { 'side-a': { idle: 1, working: 0 } } });
  expect(placed.envelopes.map((e) => e.state)).toEqual(['placed']);
  expect(placed.summary).toContain('placed:side-a');
  const refused = await run([{ goal: 'a' }], f, { host: hq, hqHost: 'hq-box' });
  expect(refused.envelopes.map((e) => e.state)).toEqual(['refused']);
  expect(f.order).toEqual([]);
});

test('no RAM slot: refused with the limiting reason, nothing spawned', async () => {
  const f = fakeFleet();
  const r = await run([{ goal: 'a' }], f, { host: host(4) });
  expect(r.envelopes[0]).toMatchObject({ state: 'refused', summary: 'no slot on laptop: limited by ram (ram 0 · cpu 16 · llm —)' });
  expect(f.order).toEqual([]);
});

test('a placed child-harness batch uses the selected host for spawn, completion and stop', async () => {
  const local = fakeFleet();
  const remote = fakeFleet({ ticks: 5 });
  const abort = new AbortController();
  const selected: string[] = [];
  const result = await run([{ goal: 'remote goal' }], local, {
    host: host(32, { hostname: 'hq-box' }), hqHost: 'hq-box', hqIdentity: 'hq',
    byHost: { 'side-a': { idle: 1, working: 0 }, 'side-b': { idle: 2, working: 0 } },
    remoteFleet: (name) => { selected.push(name); return remote.fleet; },
    signal: abort.signal, sleep: async () => { abort.abort(); },
  });
  expect(selected).toEqual(['side-b']);
  expect(local.order).toEqual([]);
  expect(remote.order).toEqual(['remote goal']);
  expect(result.envelopes[0]?.state).toBe('stopped');
  expect(remote.worktrees.size).toBe(0);
});

test('slot wait scene verifies stderr and preserved outcomes', async () => {
  const context = { recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
  expect(await waitLineScenes[0]!.run(context)).toEqual({ ok: true });
});

test('uncapped batch preserves the remote-spawn and cell-claim scenes', async () => {
  for (const scenario of [remoteScenes[0]!, claimScenes[0]!]) {
    const root = mkdtempSync(join(tmpdir(), 'fleet-batch-scene-'));
    try {
      const context = { universeRoot: root, recorder: { event: () => undefined, step: () => undefined } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('FLEET-BATCH-POOL-GATE: an agy:* batch runs at most concurrency × pace factor capsules · the rest are shown waiting', async () => {
  expect(batchBrainPayer('agy:gemini-3-pro')).toBe('agy');
  expect(batchBrainPayer('codex')).toBeNull();
  expect(accountGateSlots({ payer: 'agy', concurrency: 8, factor: 0.75 })).toBe(6);
  expect(accountGateSlots({ payer: 'agy', concurrency: null, factor: 1 })).toBe(Infinity);
  const goals = ['a', 'b', 'c', 'd', 'e'].map((g) => ({ goal: g }));
  const f = fakeFleet();
  const lines: string[] = [];
  const r = await run(goals, f, { host: host(128, { cpus: 32 }), accountGate: { payer: 'agy', concurrency: 2, factor: 1 }, onProgress: (l) => lines.push(l) });
  expect(f.peak()).toBe(2);
  expect(lines.filter((l) => l.startsWith('[waiting]'))).toEqual(['[waiting] g3 · account agy paced (2/2 live · factor 1)',
    '[waiting] g4 · account agy paced (2/2 live · factor 1)', '[waiting] g5 · account agy paced (2/2 live · factor 1)']);
  expect(r.envelopes.map((e) => e.state)).toEqual(['done', 'done', 'done', 'done', 'done']);
  const held = await run(goals, fakeFleet(), { accountGate: { payer: 'agy', concurrency: 2, factor: 0 } });
  expect(held.envelopes[0]).toMatchObject({ state: 'refused', summary: 'account agy paced (0/0 live · factor 0)' });
});

test('LAND-REPAIR-45093: a refused agy spawn frees the paced slot for queued goals', async () => {
  const goals = ['refused', 'second', 'third'].map((goal) => ({ goal, brain: 'agy:gemini-3-pro' }));
  const fleet = fakeFleet({ refuse: ['refused'] });
  const lines: string[] = [];
  const result = await run(goals, fleet, {
    host: host(128, { cpus: 32 }),
    accountGate: { payer: 'agy', concurrency: 2, factor: 0.5 },
    onProgress: (line) => lines.push(line),
  });

  expect(fleet.peak()).toBe(1);
  expect(lines.filter((line) => line.startsWith('[waiting]'))).toEqual([
    '[waiting] g2 · account agy paced (1/1 live · factor 0.5)',
    '[waiting] g3 · account agy paced (1/1 live · factor 0.5)',
  ]);
  expect(result.envelopes.map((envelope) => envelope.state)).toEqual(['refused', 'done', 'done']);
});

test('leased lanes respect remote room, LLM, paced account and smaller fallback capacity', async () => {
  const goals = ['a', 'b', 'c', 'd', 'e'].map(goal => ({ goal }));
  for (const [llmSlots, factor, fallback, expected] of [
    [null, 1, false, 4], [3, 1, false, 3], [3, 0.5, false, 2], [null, 1, true, 1], [0, 1, false, 0],
  ] as const) {
    let live = 0;
    let peak = 0;
    const f = fakeFleet();
    const result = await run(goals, f, {
      host: host(16, { cpus: 8, load1: 8 }), llmSlots, accountGate: { payer: 'test', concurrency: 4, factor },
      remoteRoom: { slots: { primary: 4, spare: 1 }, skipped: [] },
      remote: {
        leaseMs: POLICY.pollMs,
        async ready(target) { return !fallback || target === 'spare'; },
        async run(target, goal) {
          peak = Math.max(peak, ++live);
          await Promise.resolve();
          live -= 1;
          return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: goal.id!, workerId: target,
            state: 'done', summary: 'ok', left: [] } };
        },
      },
    });
    expect(f.order).toEqual([]);
    expect([peak, result.maxConcurrent]).toEqual([expected, expected]);
    expect(result.envelopes.map(e => e.workerId)).toEqual(goals.map(() => !expected ? null : fallback ? 'spare' : 'primary'));
  }
});

test('CPU load decays inside the wait window and both goals launch without refusals', async () => {
  const f = fakeFleet();
  let t = 0;
  const reads: number[] = [];
  const result = await run([{ goal: 'a' }, { goal: 'b' }], f, {
    host: host(16, { load1: 18 }), policy: { ...POLICY, slotWait: { maxMin: 3, remeasureSec: 60 } },
    now: () => t, sleep: async ms => { t += ms; },
    remeasureHost: () => { reads.push(t); return host(16, { load1: reads.length === 1 ? 16 : 14 }); },
  });
  expect(reads).toEqual([60_000, 120_000]);
  expect(f.order).toEqual(['a', 'b']);
  expect(result.envelopes.map(e => e.state)).toEqual(['done', 'done']);
});

test('one shared CPU timeout prints one refusal and one freshly measured next host', async () => {
  const f = fakeFleet();
  let t = 0;
  const sleeps: number[] = [];
  const busy = host(16, { load1: 18 });
  const result = await run([{ goal: 'a' }, { goal: 'b' }], f, {
    host: busy, policy: { ...POLICY, slotWait: { maxMin: 2, remeasureSec: 60 } },
    now: () => t, sleep: async ms => { sleeps.push(ms); t += ms; }, remeasureHost: () => busy,
  });
  expect(sleeps).toEqual([60_000, 60_000]);
  expect(f.order).toEqual([]);
  expect(result.envelopes.map(e => e.refusal)).toEqual(['slot-timeout', 'slot-timeout']);
  let refreshes = 0;
  const lines = fleetBatchEnvelopeLines(result.envelopes, () => {
    refreshes++;
    return { slots: { spare: 1, east: 3 }, skipped: [] };
  });
  expect(refreshes).toBe(1);
  expect(lines).toEqual([
    '  [refused] g1, g2 · slot-timeout: no slot on laptop within 2 min (re-measured every 60s): limited by cpu (ram 3 · cpu 0 · llm —)',
    '  Next host: east',
  ]);
});

test('BATCH-SLOT-WAIT-LINE logs each waiting remeasurement and stays silent on immediate allocation', async () => {
  const original = process.stderr.write;
  const output: string[] = [];
  process.stderr.write = ((chunk: string | Uint8Array) => { output.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    let t = 0;
    let reads = 0;
    const f = fakeFleet();
    const result = await run([{ goal: 'a' }], f, {
      host: host(16, { load1: 18 }), policy: { ...POLICY, slotWait: { maxMin: 3, remeasureSec: 60 } },
      now: () => t, sleep: async ms => { t += ms; },
      remeasureHost: () => host(16, { load1: ++reads === 1 ? 16 : 14 }),
    });
    expect(output).toEqual([
      'slot wait on laptop: limited by cpu (ram 3 · cpu 0 · llm —) · free RAM 16384 MB · load1 16 · 120s left\n',
      'slot wait on laptop: limited by cpu (ram 3 · cpu 2 · llm —) · free RAM 16384 MB · load1 14 · 60s left\n',
    ]);
    expect(result.envelopes.map(e => e.state)).toEqual(['done']);
    expect(f.order).toEqual(['a']);
    output.length = 0;
    const immediate = await run([{ goal: 'b' }], fakeFleet(), { policy: { ...POLICY, slotWait: { maxMin: 3, remeasureSec: 60 } } });
    expect(immediate.envelopes.map(e => e.state)).toEqual(['done']);
    expect(output).toEqual([]);
    t = 0;
    const timeout = await run([{ goal: 'c' }], fakeFleet(), {
      host: host(16, { load1: 18 }), policy: { ...POLICY, slotWait: { maxMin: 2, remeasureSec: 60 } },
      now: () => t, sleep: async ms => { t += ms; }, remeasureHost: () => host(16, { load1: 17 }),
    });
    expect(output).toEqual(['slot wait on laptop: limited by cpu (ram 3 · cpu 0 · llm —) · free RAM 16384 MB · load1 17 · 60s left\n']);
    expect(timeout.envelopes.map(e => e.refusal)).toEqual(['slot-timeout']);
    output.length = 0;
    t = 0;
    const llm = await run([{ goal: 'llm' }], fakeFleet(), {
      llmSlots: 0, policy: { ...POLICY, slotWait: { maxMin: 2, remeasureSec: 60 } },
      now: () => t, sleep: async ms => { t += ms; }, remeasureHost: () => host(16),
    });
    expect(output).toEqual(['slot wait on laptop: limited by llm (ram 3 · cpu 16 · llm 0) · free RAM 16384 MB · load1 0 · 60s left\n']);
    expect(llm.envelopes[0]?.refusal).toBe('slot-timeout');
    output.length = 0;
    t = 0;
    const account = await run([{ goal: 'account' }], fakeFleet(), {
      accountGate: { payer: 'agy', concurrency: 2, factor: 0 }, policy: { ...POLICY, slotWait: { maxMin: 2, remeasureSec: 60 } },
      now: () => t, sleep: async ms => { t += ms; }, remeasureHost: () => host(16),
    });
    expect(output).toEqual(['slot wait on laptop: account agy paced (0/0 live · factor 0) · limited by ram (ram 3 · cpu 16 · llm —) · free RAM 16384 MB · load1 0 · 60s left\n']);
    expect(account.envelopes[0]?.refusal).toBe('slot-timeout');
    output.length = 0;
    t = 0;
    await run([{ goal: 'ram' }], fakeFleet(), {
      host: host(16, { freeRamMb: 1000 }), policy: { ...POLICY, slotWait: { maxMin: 2, remeasureSec: 60 } },
      now: () => t, sleep: async ms => { t += ms; }, remeasureHost: () => host(16, { freeRamMb: 1000 }),
    });
    expect(output).toEqual(['slot wait on laptop: limited by ram (ram 0 · cpu 16 · llm —) · free RAM 1000 MB · load1 0 · 60s left\n']);
  } finally { process.stderr.write = original; }
});
