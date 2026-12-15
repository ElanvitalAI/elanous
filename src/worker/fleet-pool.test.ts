// UNIFIED-FLEET-POOL — pure pieces: the policy file · body room from RAM/CPU · placement by shape · universe · going away · the
// account gate. Literal expectations (규칙 11) — no count anywhere but the host's own facts.
import { describe, expect, test } from 'bun:test';
import { CliStartError, bodyRoom, createFleetPool, loadFleetPoolPolicy, parseFleetPoolPolicy, placeTask, shapeOf, type BodyFact, type PoolEnvelope, type PoolEvent } from './fleet-pool.js';

const policy = loadFleetPoolPolicy();
const env = (extra: Partial<PoolEnvelope> = {}): PoolEnvelope => ({ taskId: 't1', description: 'd', prompt: 'p', payer: 'claude', universe: 'prod', ...extra });
const host = (id: string, kind: BodyFact['kind'], free: number, extra: Partial<BodyFact> = {}): BodyFact =>
  ({ id: `${id}/${kind}`, kind, host: id, universe: 'prod', online: true, ramTotalMb: 64000, ramFreeMb: free, ...extra });
const none = new Map();

describe('fleet-pool policy', () => {
  test('the file has no count cap — only per-kind RAM/CPU, shapes, account concurrency, context, leases', () => {
    expect(policy.bodies).toEqual({ gate: { rssMb: 5888, cpu: 2 }, 'hetero-cli': { rssMb: 900, cpu: 1 }, 'in-process': { rssMb: 160, cpu: 0.25 }, 'child-harness': { rssMb: 900, cpu: 1 }, pod: { rssMb: 2048, cpu: 1 }, 'hand-tab': { rssMb: 350, cpu: 0.5 } });
    expect(policy.shapes).toEqual({ light: ['in-process', 'hetero-cli', 'child-harness', 'pod'], artifact: ['child-harness', 'hetero-cli', 'pod', 'in-process'], heavy: ['pod', 'child-harness', 'in-process'], stateful: ['hand-tab', 'pod'], interactive: ['hand-tab'] });
    expect([policy.parentBudgetTokens, policy.leaseTtlS, policy.preemptGraceS, policy.maxRedispatch, policy.goingAwayDir]).toEqual([24000, 90, 30, 6, 'RES/graph-state/going-away']);
    expect(policy.accountConcurrency['openai-codex']).toBe(24);
  });

  test('a bad file names every bad key', () => {
    expect(() => parseFleetPoolPolicy({ bodies: {}, shapes: { light: ['tank'] } })).toThrow(/bodies\.in-process: a mapping is required.*shapes\.light: a list of in-process \| child-harness \| pod \| hand-tab \| gate \| hetero-cli is required/);
  });
});

describe('body room', () => {
  test('RAM: min(total − 4096, free) ÷ rss — 1760 MiB free → 11 in-process · 9000 → 10 child harnesses', () => {
    expect(bodyRoom({ ...host('local', 'in-process', 1760), ramTotalMb: 8000 }, { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(11);
    expect(bodyRoom(host('wk-a', 'child-harness', 9000), { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(10);
  });
  test('CPU binds when tighter: 4 cores · load 3 → 1 core ÷ 0.25 = 4 in-process', () => {
    expect(bodyRoom(host('m', 'in-process', 60000, { cpus: 4, load1: 3 }), { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(4);
  });
  test('what already runs on the host is subtracted — 64 GiB free, 900 MiB held → one fewer', () => {
    expect(bodyRoom(host('a', 'child-harness', 9000), { ramMb: 900, cpu: 1, byBody: {} }, policy)).toBe(9);
  });
  test('a ledger-counted body (Pod pool) answers its free count', () => {
    expect(bodyRoom({ id: 'pods/pod', kind: 'pod', host: 'pods', universe: 'prod', online: true, freeSlots: 3 }, { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(3);
  });
});

describe('placement', () => {
  test('shape from the envelope', () => {
    expect([shapeOf(env(), policy), shapeOf(env({ argv: ['x'] }), policy), shapeOf(env({ budgetMinutes: 30 }), policy), shapeOf(env({ interactive: true }), policy)]).toEqual(['light', 'artifact', 'heavy', 'interactive']);
  });
  test('most RAM room first among bodies of the first fitting kind', () => {
    const p = placeTask({ env: env({ artifact: true }), bodies: [host('a', 'child-harness', 4500), host('b', 'child-harness', 9000)], loads: none, avoid: new Set(), payerLive: 0, gate: null, policy });
    expect(p).toEqual({ kind: 'run', body: host('b', 'child-harness', 9000) });
  });
  test('artifact keeps pod ahead of in-process when no child harness or CLI body fits', () => {
    const p = placeTask({ env: env({ artifact: true }), bodies: [host('a', 'in-process', 60000), host('b', 'pod', 60000)], loads: none, avoid: new Set(), payerLive: 0, gate: null, policy });
    expect(p).toEqual({ kind: 'run', body: host('b', 'pod', 60000) });
  });
  test('a going-away body and a body of another universe get no work', () => {
    const p = placeTask({ env: env({ universe: 'test' }), bodies: [host('a', 'in-process', 9000, { goingAway: true, universe: 'test' }), host('b', 'in-process', 9000)], loads: none, avoid: new Set(), payerLive: 0, gate: null, policy });
    expect(p).toEqual({ kind: 'wait', reason: 'no in-process/hetero-cli/child-harness/pod body serves universe test' });
  });
  test('the account gate: concurrency × pace factor — 16 × 0.5 = 8 · factor 0 = none', () => {
    const b = [host('a', 'in-process', 60000)];
    expect(placeTask({ env: env(), bodies: b, loads: none, avoid: new Set(), payerLive: 8, gate: { concurrency: 16, factor: 0.5 }, policy })).toEqual({ kind: 'wait', reason: 'account claude paced (8/8 live · factor 0.5)' });
    expect(placeTask({ env: env(), bodies: b, loads: none, avoid: new Set(), payerLive: 7, gate: { concurrency: 16, factor: 0.5 }, policy }).kind).toBe('run');
    expect(placeTask({ env: env(), bodies: b, loads: none, avoid: new Set(), payerLive: 0, gate: { concurrency: null, factor: 0 }, policy })).toEqual({ kind: 'wait', reason: 'account claude paced (0/0 live · factor 0)' });
  });
});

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

describe('heterogeneous CLI placement', () => {
  const claude = host('wk-a', 'hetero-cli', 1800, { cli: 'claude', payer: 'claude' });
  const codex = host('wk-b', 'hetero-cli', 1800, { cli: 'codex', payer: 'openai-codex' });
  const agy = host('wk-c', 'hetero-cli', 1800, { cli: 'agy', payer: 'agy', cliProbe: { at: 0, reason: 'gatekeeper' } });
  const base = { env: env({ payer: null, workKind: 'doc' }), bodies: [claude, codex, agy], loads: none,
    avoid: new Set<string>(), payerLive: 0, gate: null, policy };

  test('work fit ranks ready CLIs, slower pace changes the choice, and probe holds name the reason', () => {
    const skipped: string[] = [];
    expect(placeTask({ ...base, skip: (body, reason) => skipped.push(`${body.cli}:${reason}`) })).toEqual({ kind: 'run', body: claude });
    expect(skipped).toEqual(['agy:gatekeeper']);
    expect(placeTask({ ...base, account: (payer) => ({ live: 0, gate: { concurrency: 16, factor: payer === 'claude' ? 0.5 : 1 } }) }))
      .toEqual({ kind: 'run', body: codex });
    expect(placeTask({ ...base, loads: new Map([[claude.host, { ramMb: 1800, cpu: 2, byBody: {} }]]) }))
      .toEqual({ kind: 'run', body: codex });
  });

  test('ranks each CLI candidate using its own payer pace before host room', () => {
    const slow = host('wk-slow', 'hetero-cli', 9000, { cli: 'claude', payer: 'fixture-slow' });
    const account = (payer: string) => ({ live: 0, gate: { concurrency: null, factor: payer === slow.payer ? 0.25 : 1 } });
    for (const bodies of [[claude, slow, codex], [slow, claude, codex]]) {
      expect(placeTask({ ...base, bodies, account })).toEqual({ kind: 'run', body: claude });
    }
  });

  test('the selected CLI payer waits when its account is at cap', () => {
    expect(placeTask({ ...base, env: env(), account: () => ({ live: 8, gate: { concurrency: 16, factor: 0.5 } }) }))
      .toEqual({ kind: 'wait', reason: 'account claude paced (8/8 live · factor 0.5)' });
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
      account: () => ({ concurrency: 16, factor: 1 }),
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
        account: () => ({ concurrency: 16, factor: 1 }),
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
        account: () => ({ concurrency: 16, factor: 1 }),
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

describe('enterprise server admission', () => {
  test('only an admin can admit a server, after sanitization and a real work pass', async () => {
    const { EnterprisePoolAdmission } = await import('./fleet-pool.js');
    const calls: string[] = [];
    const pool = new EnterprisePoolAdmission({
      sanitize: async (host: string) => { calls.push(`sanitize:${host}`); },
      probe: async (host: string) => { calls.push(`work:${host}`); return true; },
    });
    await expect(pool.register('employee', 'server')).rejects.toThrow();
    expect(calls).toEqual([]);
    await pool.register('admin', 'server');
    expect(calls).toEqual(['sanitize:server', 'work:server']);
    expect(pool.hosts()).toEqual(['server']);
  });
  test('a failed work pass never admits the server', async () => {
    const { EnterprisePoolAdmission } = await import('./fleet-pool.js');
    const pool = new EnterprisePoolAdmission({ sanitize: async () => {}, probe: async () => false });
    await expect(pool.register('admin', 'server')).rejects.toThrow();
    expect(pool.hosts()).toEqual([]);
  });
});
