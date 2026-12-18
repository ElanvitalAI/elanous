import { describe, expect, test } from 'bun:test';
import { CliStartError, createFleetPool, loadFleetPoolPolicy, placeTask, type PoolEnvelope, type PoolEvent } from './fleet-pool.js';
import { env, host } from './fleet-pool-fixtures.js';

const policy = loadFleetPoolPolicy();
const none = new Map();
const account = () => ({ concurrency: 16, factor: 1 }); // 출처: R-TST36 — graphs/policies/fleet-pool/accounts.yaml — Claude fixture

describe('checkpoint retry host backoff', () => {
  test('a lost sole host waits one tick before retrying from its checkpoint', async () => {
    let now = 0;
    const runs: { env: PoolEnvelope; ctx: import('./fleet-pool.js').AttemptContext; resolve: (r: import('./fleet-pool.js').TaskResult) => void }[] = [];
    const { createFleetPool, BodyLostError } = await import('./fleet-pool.js');
    let rejectFirst!: (error: Error) => void;
    const pool = createFleetPool({ captain: 's', policy, deliver: () => {}, ports: {
      bodies: () => [host('a', 'in-process', 9000)], account: () => ({ concurrency: null, factor: 1 }), now: () => now,
      store: (key) => key,
      run: (e, _b, ctx) => new Promise((resolve, reject) => { runs.push({ env: e, ctx, resolve }); if (runs.length === 1) rejectFirst = reject; }),
    } });
    pool.launch(env({ payer: null }));
    runs[0]!.ctx.checkpoint('boundary', { value: 1 });
    rejectFirst(new BodyLostError('a'));
    await Promise.resolve();
    expect(runs).toHaveLength(1);
    expect(pool.snapshot().queued).toBe(1);
    now = policy.tickS * 1000 - 1;
    pool.tick();
    expect(runs).toHaveLength(1);
    now++;
    pool.tick();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.env.resume).toEqual({ step: 'boundary', index: 1, ref: 't1/checkpoint/1' });
    runs[1]!.resolve({ ok: true, output: 'done' });
    await Promise.resolve();
  });
});

describe('lease fencing before scheduler tick', () => {
  test('expired heartbeat, checkpoint and result cannot revive or finish an attempt', async () => {
    for (const event of ['heartbeat', 'checkpoint', 'result'] as const) {
      let now = 0;
      const pending: { ctx: import('./fleet-pool.js').AttemptContext; resolve: (r: import('./fleet-pool.js').TaskResult) => void }[] = [];
      const stored = new Map<string, string>();
      const notes: import('./fleet-pool.js').PoolNotification[] = [];
      const { createFleetPool } = await import('./fleet-pool.js');
      const pool = createFleetPool({ captain: 's', policy, ports: {
        bodies: () => [host('a', 'in-process', 9000), host('b', 'in-process', 8000)],
        account: () => ({ concurrency: null, factor: 1 }), now: () => now,
        store: (k, v) => { stored.set(k, v); return k; },
        run: (_e, _b, ctx) => new Promise((resolve) => pending.push({ ctx, resolve })),
      }, deliver: (n) => notes.push(n) });
      pool.launch(env({ payer: null }));
      const old = pending[0]!;
      old.ctx.checkpoint('safe', { value: 1 });
      now = (policy.leaseTtlS + 1) * 1000;
      if (event === 'heartbeat') old.ctx.heartbeat();
      if (event === 'checkpoint') old.ctx.checkpoint('stale', { value: 2 });
      if (event === 'result') { old.resolve({ ok: true, output: 'stale' }); await Promise.resolve(); }
      expect(pool.snapshot().reclaimed).toBe(1);
      expect(pending).toHaveLength(2);
      expect(stored.has('t1/checkpoint/2')).toBe(false);
      expect(notes).toHaveLength(0);
      pending[1]!.resolve({ ok: true, output: 'fresh' });
      await Promise.resolve();
      expect(notes).toHaveLength(1);
      expect(notes[0]!.summary).toBe('fresh');
    }
  });
});

test('a failed start waits for a fresh green probe, then benches repeated failures until cool-off', async () => {
  const events: PoolEvent[] = [];
  let clock = 0;
  let probedAt = clock;
  let starts = 0;
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
  const pool = createFleetPool({
    captain: 'supervision-test', deliver() {}, policy: { ...policy, cliStartFailures: 2 },
    ports: {
      now: () => clock,
      account,
      bodies: () => [host('wk-a', 'hetero-cli', 1800, { cli: 'claude', payer: 'claude', cliProbe: { at: probedAt } })],
      run: async () => {
        if (++starts <= 2) throw new CliStartError('not logged in');
        return { ok: true, output: 'done' };
      },
      store: (key) => key,
      event: (event) => { events.push(event); },
    },
  });
  pool.launch(env());
  await settle();
  pool.tick();
  expect(starts).toBe(1);
  expect(events.some((event) => event.kind === 'skip' && event.reason === 'awaiting a green probe: not logged in')).toBe(true);
  probedAt = ++clock;
  pool.tick();
  await settle();
  expect(starts).toBe(2);
  expect(events.some((event) => event.kind === 'benched')).toBe(true);
  probedAt = ++clock;
  pool.tick();
  expect(starts).toBe(2);
  clock += policy.cliCoolOffS * 1000;
  pool.tick();
  await settle();
  expect(starts).toBe(3);
  expect(pool.snapshot().delivered).toBe(1);
});

describe('newWorkHold host exclusion', () => {
  test('active newWorkHold prevents placement and records skip reason for both in-process and hetero-cli candidates', async () => {
    const events: PoolEvent[] = [];
    const inProc = host('wk-hold', 'in-process', 16000, { cpus: 4, newWorkHold: 'reserved (maintenance)' });
    const cli = host('wk-hold', 'hetero-cli', 16000, { cpus: 4, cli: 'claude', payer: 'claude', newWorkHold: 'reserved (maintenance)' });
    const skipped: string[] = [];
    expect(placeTask({
      env: env({ shape: 'light' }),
      bodies: [inProc, cli],
      loads: none,
      avoid: new Set(),
      payerLive: 0,
      gate: null,
      policy,
      skip: (body, reason) => skipped.push(`${body.kind}:${body.id}:${reason}`),
    })).toEqual({ kind: 'wait', reason: 'reserved (maintenance)' });
    expect(skipped).toEqual([
      'in-process:wk-hold/in-process:reserved (maintenance)',
      'hetero-cli:wk-hold/hetero-cli:reserved (maintenance)',
    ]);

    let held = true;
    const pool = createFleetPool({
      captain: 'new-work-hold-test',
      deliver() {},
      policy,
      ports: {
        now: () => 0,
        account,
        bodies: () => held
          ? [inProc, cli]
          : [
              host('wk-hold', 'in-process', 16000, { cpus: 4 }),
              host('wk-hold', 'hetero-cli', 16000, { cpus: 4, cli: 'claude', payer: 'claude' }),
            ],
        run: async () => ({ ok: true, output: 'done' }),
        store: (key) => key,
        event: (event) => { events.push(event); },
      },
    });
    const launched = pool.launch(env({ taskId: 't-held', shape: 'light' }));
    expect(launched).toEqual({ accepted: true, taskId: 't-held', placement: { kind: 'wait', reason: 'reserved (maintenance)' } });
    // Even with zero active attempts, the in-process liveness bypass must not run on a held host.
    expect(pool.snapshot().live).toBe(0);
    expect(pool.snapshot().queued).toBe(1);
    expect([...new Set(events.filter((e) => e.kind === 'skip').map((e) => `${e.bodyId}:${e.reason}`))]).toEqual([
      'wk-hold/in-process:reserved (maintenance)',
      'wk-hold/hetero-cli:reserved (maintenance)',
    ]);

    held = false;
    pool.tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(pool.snapshot().delivered).toBe(1);
  });

  test('active newWorkHold does not preempt an already-running attempt on tick', async () => {
    let holdActive = false;
    let finish!: (res: { ok: boolean; output: string }) => void;
    const events: PoolEvent[] = [];
    const pool = createFleetPool({
      captain: 'hold-no-preempt',
      deliver() {},
      policy,
      ports: {
        now: () => 0,
        account,
        bodies: () => [host('wk-a', 'in-process', 16000, { cpus: 4, ...(holdActive ? { newWorkHold: true } : {}) })],
        run: () => new Promise((resolve) => { finish = resolve; }),
        store: (key) => key,
        event: (event) => { events.push(event); },
      },
    });
    const first = pool.launch(env({ taskId: 't1', shape: 'light' }));
    expect(first.accepted && first.placement.kind).toBe('run');
    holdActive = true;
    pool.tick();
    expect(pool.snapshot().preempted).toBe(0);
    expect(pool.snapshot().live).toBe(1);

    const second = pool.launch(env({ taskId: 't2', shape: 'light' }));
    expect(second.accepted && second.placement.kind).toBe('wait');
    expect(events.some((e) => e.taskId === 't2' && e.kind === 'skip' && e.reason === 'host new-work hold')).toBe(true);
    finish({ ok: true, output: 'ok' });
    await Promise.resolve();
  });
});
