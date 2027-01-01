import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import { observeServeFence } from '../../ux-sim/sim-world/supervisors/train-serve-fence.js';
import { drillHostDownSince, probeDrillTermination, readTrainLease, trainDepartureLease } from './serve-fence.js';
import { serveQueue, type QueueLine } from './queue.js';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { readFileSync } from 'node:fs';

test('C1/E1/U1: the old HQ finishes its train and leaves the next car queued after handoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-serve-fence-'));
  try {
    const result = await observeServeFence(root);
    expect(result.started).toEqual([1]);
    expect(result.finished).toEqual([1]);
    expect(result.queue).toBe('2|waiting\n');
    expect(result.events).toContainEqual(expect.objectContaining({
      event: 'train.serve-fenced', holder: 'successor', reason: 'not-holder',
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisors shard discovers and runs the handoff scene on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-serve-fence-scene-'));
  const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'TRAIN-SERVE-FENCE-SUPERVISORS',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/train-serve-fence.json'),
      expectBaseFile: null,
      runDir: root,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000); // Source: #46032 repair, cold discovery and both engines took 16 seconds on the repair host.

test('two hosts start together and a restarted non-holder cannot consume the next car', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  let rows: QueueLine[] = [{ pr: 101, note: 'first' }];
  const starts: string[] = [];
  const events: Record<string, unknown>[] = [];
  const queue = {
    read: () => [...rows],
    take: (prs: readonly number[]) => { rows = rows.filter(row => !prs.includes(row.pr)); },
    requeue: (more: QueueLine[]) => { rows = [...more, ...rows]; },
  };
  const record = { holder: 'host-a', generation: 7, acquiredAt: 1, renewedAt: 1, ttlSeconds: 60 };
  const host = (name: string) => ({
    queue,
    departureLease: () => trainDepartureLease(() => ({ record, expired: false, ageSeconds: 0 }), () => name),
    async resolve(prs: readonly number[]) {
      return { cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: [`${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] };
    },
    async runTrain() { starts.push(name); return { ...emptyTrainResult(), status: 'done' as const }; },
    ledger: (event: Record<string, unknown>) => events.push({ ...event, host: name }),
    async wait() {},
    stop: () => true,
  });
  await Promise.all([serveQueue(host('host-a'), policy), serveQueue(host('host-b'), policy)]);
  expect(starts).toEqual(['host-a']);
  expect(rows).toEqual([]);
  expect(events).toContainEqual(expect.objectContaining({ host: 'host-b', event: 'train.serve-fenced', holder: 'host-a', reason: 'not-holder' }));
  rows = [{ pr: 102, note: 'after restart' }];
  await serveQueue(host('host-b'), policy);
  expect(starts).toEqual(['host-a']);
  expect(rows).toEqual([{ pr: 102, note: 'after restart' }]);
  expect(events.filter(e => e.host === 'host-b' && e.event === 'train.serve-fenced')).toHaveLength(2);
}, 30_000);

test('departure requires a reachable arbiter and a current, unreleased local lease', () => {
  const local = () => 'local';
  const record = { holder: local(), generation: 1, acquiredAt: 1, renewedAt: 1, ttlSeconds: 10 };
  expect(trainDepartureLease(() => ({ record, expired: false, ageSeconds: 0 }), local).run).toBe(true);
  expect(trainDepartureLease(() => ({ record, expired: true, ageSeconds: 11 }), local).run).toBe(false);
  expect(trainDepartureLease(() => ({ record: { ...record, renewedAt: 0 }, expired: false, ageSeconds: 1 }), local).run).toBe(false);
  expect(trainDepartureLease(() => ({ record: null, expired: null, ageSeconds: null }), local).run).toBe(false);
  expect(trainDepartureLease(() => { throw new Error('arbiter unavailable'); }, local).run).toBe(false);
});

test('assigned watchdog preserves both the queue and assignment on denial or a stalled child', () => {
  const result = Bun.spawnSync([
    'python3', new URL('../../../scripts/train/test_serve_watchdog.py', import.meta.url).pathname,
  ], { timeout: 50_000 }); // Includes a bounded startup window and a pause past designation expiry and takeover margin.
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}, 50_000);

test('DR designation allows only the designated train host until expiry or a generation change', () => {
  const now = Date.parse('2026-12-14T03:00:00Z');
  const row = { drill_run_id: 'drill-fixture', train_host: 'host-a', expires_at: '2026-12-14T03:30:00Z', generation: 13 };
  const decide = (host: string, generation = 13, at = now, designation: unknown = row) => trainDepartureLease(
    () => ({
      record: { holder: 'host-b', generation, acquiredAt: 1, renewedAt: 1, ttlSeconds: 10 },
      expired: false,
      ageSeconds: 0,
      drill: { row: designation, checkedAt: at },
    }),
    () => host,
  );
  expect(decide('host-a')).toMatchObject({ run: true, reason: 'dr-drill-designated', drill_run_id: row.drill_run_id });
  expect(decide('host-b')).toMatchObject({ run: false, reason: 'dr-drill-train-elsewhere', drill_run_id: row.drill_run_id });
  expect(decide('host-c')).toMatchObject({ run: false, reason: 'dr-drill-train-elsewhere' });
  for (const [generation, at, designation] of [
    [14, now, row],
    [13, now, null],
    [13, now, { ...row, expires_at: 'invalid' }],
  ] as const) {
    expect(decide('host-a', generation, at, designation)).toMatchObject({ run: false, reason: 'not-holder' });
    expect(decide('host-b', generation, at, designation)).toMatchObject({ run: true, reason: 'holder' });
  }
});

test('an empty designation read across a lease transfer cannot authorize the holder', () => {
  const checkedAt = Date.parse('2026-12-14T03:00:00Z');
  const designation = { drill_run_id: 'handoff', train_host: 'host-a', generation: 13, expires_at: '2026-12-14T03:30:00Z' };
  const lease = (holder: string, generation: number) => ({
    record: { holder, generation, acquiredAt: 1, renewedAt: 1, ttlSeconds: 60 },
    ageSeconds: 0,
    expired: false,
  });
  const before = lease('host-a', 12);
  const after = lease('host-b', 13);
  let installed = false;
  const read = () => readTrainLease(
    () => {
      const text = installed ? JSON.stringify(designation) : '';
      installed = true;
      return { ...after, text, checkedAt };
    },
    () => 'dr_drill: { designation_path: designation.json }',
    () => installed ? after : before,
  );
  expect(trainDepartureLease(read, () => 'host-b')).toMatchObject({ run: false, reason: 'dr-drill-train-elsewhere' });
  expect(trainDepartureLease(read, () => 'host-a')).toMatchObject({ run: true, reason: 'dr-drill-designated' });
  const observedGenerations: number[] = [];
  const unstable = () => readTrainLease(
    () => { observedGenerations.push(after.record.generation); return { ...after, text: '', checkedAt }; },
    () => 'dr_drill: { designation_path: designation.json, snapshot_attempts: 2 }',
    () => before,
  );
  expect(trainDepartureLease(unstable, () => 'host-b')).toEqual({ run: false, reason: 'lease-unavailable' });
  expect(observedGenerations).toEqual([13, 13]);
});

test('the holder cannot depart immediately when the designation expires', () => {
  const expires_at = '2026-12-14T03:30:00Z';
  const decision = trainDepartureLease(() => ({
    record: { holder: 'host-b', generation: 13, acquiredAt: 1, renewedAt: 1, ttlSeconds: 60 },
    expired: false,
    ageSeconds: 0,
    drill: {
      row: { drill_run_id: 'draining', train_host: 'host-a', generation: 13, expires_at },
      checkedAt: Date.parse(expires_at),
    },
  }), () => 'host-b');
  expect(decision).toMatchObject({ run: false, reason: 'dr-drill-draining' });
});

test('the holder needs termination evidence after the drain margin', () => {
  const expires_at = '2026-12-14T03:30:00Z';
  const decide = (checkedAt: string) => trainDepartureLease(() => ({
    record: { holder: 'host-b', generation: 13, acquiredAt: 1, renewedAt: 1, ttlSeconds: 60 },
    expired: false,
    ageSeconds: 0,
    drill: {
      row: { drill_run_id: 'missing-release', train_host: 'host-a', generation: 13, expires_at },
      checkedAt: Date.parse(checkedAt),
      graceMs: 1000,
      marginMs: 2000,
    },
  }), () => 'host-b');
  expect(decide('2026-12-14T03:30:02.999Z')).toMatchObject({ run: false, reason: 'dr-drill-drain-overdue' });
  expect(decide('2026-12-14T03:30:03Z')).toMatchObject({ run: false, reason: 'dr-drill-termination-pending' });
});

test('heartbeat age alone cannot establish termination', () => {
  const expires_at = '2026-12-14T03:30:00Z';
  const drill_run_id = 'live-child';
  const generation = 13;
  const checkedAt = Date.parse('2026-12-14T03:30:04Z');
  const decide = (at: number) => trainDepartureLease(() => ({
    record: { holder: 'host-b', generation, acquiredAt: 1, renewedAt: 1, ttlSeconds: 60 },
    expired: false,
    ageSeconds: 0,
    drill: {
      row: { drill_run_id, train_host: 'host-a', generation, expires_at },
      checkedAt,
      graceMs: 1000,
      marginMs: 2000,
      heartbeat: { drill_run_id, generation, pid: 123, at },
    },
  }), () => 'host-b');
  expect(decide(checkedAt - 1000)).toMatchObject({ run: false, reason: 'dr-drill-termination-pending' });
  expect(decide(checkedAt - 2001)).toMatchObject({ run: false, reason: 'dr-drill-termination-pending' });
});

test('an unreachable peer requires a continuous ledger outage covering the margin', () => {
  const expires_at = '2026-12-14T03:30:00Z';
  const checkedAt = Date.parse('2026-12-14T03:30:05Z');
  const generation = 13;
  const drill_run_id = 'unreachable-host';
  const train_host = 'host-a';
  const identity = { drill_run_id, train_host, generation, expires_at };
  const event = (at: string, registryHealth: string) => ({
    event: 'world-actor' as const, at, by: 'guardian',
    actor: { id: 'host:host-a', host: train_host, kind: 'host' as const, mode: 'owner' as const,
      registered: true, meta: { registryHealth } },
  });
  const down = event('2026-12-14T03:30:03Z', 'down');
  const decide = (events: ReturnType<typeof event>[]) => trainDepartureLease(() => ({
    record: { holder: 'host-b', generation, acquiredAt: 1, renewedAt: 1, ttlSeconds: 60 },
    expired: false,
    ageSeconds: 0,
    drill: {
      row: identity, checkedAt, graceMs: 1000, marginMs: 2000,
      confirmTermination: row => probeDrillTermination('designation.json', row,
        () => ({ status: 255, stderr: 'ssh: Connection timed out', stdout: '' })),
      downSince: host => drillHostDownSince(host, events),
    },
  }), () => 'host-b');
  expect(decide([])).toMatchObject({ run: false, reason: 'dr-drill-termination-pending' });
  expect(decide([down])).toMatchObject({ run: true, reason: 'dr-drill-takeover-unreachable-ledger-down' });
  expect(decide([down, event('2026-12-14T03:30:04Z', 'ready'),
    event('2026-12-14T03:30:04.500Z', 'quarantine')])).toMatchObject({
    run: false, reason: 'dr-drill-termination-pending',
  });
  expect(probeDrillTermination('designation.json', identity,
    () => ({ status: 255, stderr: 'Permission denied (publickey).', stdout: '' }))).toBe('pending');
});
