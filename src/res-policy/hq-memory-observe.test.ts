import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildHqMemoryObservations, defaultPatrolRunDeps, patrolStatePath, runResPatrolWith, type PatrolRunDeps, type PressureReclaimRunSummary } from './patrol-run.js';
import { measureHqProcesses } from './patrol.js';
import { parseDarwinMemory, parseLinuxMemory } from './patrol-run.js';
import { readResourceLedger, recordResDecision, recordResourceObservations } from '../resource-ledger/resource-ledger.js';
import { validResourceObservationEvent, type HqMemoryObservation } from '../resource-ledger/resource-observation.js';
import type { ProcRow } from '../tui/restart-chain.js';

const now = new Date('2026-12-13T03:00:00Z');
const host = { host: 'mshq', at: now.toISOString(), swapUsedMb: 9400, swapTotalMb: 10000 };
const proc = (pid: number, rssKb = 1000): ProcRow => ({ pid, ppid: 1, pgid: pid, stat: 'S', tty: '?', rssKb, elapsedSec: 604800,
  command: `bun /opt/elanous/versions/0.4.8/node_modules/elanous/src/els/holder-main.ts --state-root /tmp/els-probe-${pid}` });
const pressure: PressureReclaimRunSummary = { triggeredBy: 'critical', orphanHoldersReclaimed: [{ pid: 101, stateRoot: '/tmp/els-probe-101', ok: true, detail: 'reclaimed' }], seatsMigrated: [], maxConcurrentHeavyTicks: 1, maxConcurrentGitOps: 2 };

test('an oversized process version cannot discard the host observation', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-version-limit-'));
  const ledger = join(root, 'resource-ledger/events.jsonl');
  try {
    const row = { ...proc(101), command: `bun /versions/${'1'.repeat(41)}.2.3/elanous` };
    const events = buildHqMemoryObservations([host], [row], 90, now, null, '0.4.28', 3600);
    recordResourceObservations(events, ledger);
    const seen = readResourceLedger(ledger).filter((event): event is HqMemoryObservation => event.event === 'hq-memory-observed');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.swapUsedPercent).toBe(94);
    expect(seen[0]?.topRss[0]?.version).toBe('unknown');
    expect(seen[0]?.staleProcesses).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The observation must describe an effect, not manufacture one merely because an old process exists.
test('HQ observation never invents a reroute when reclaim failed or execution was suppressed', () => {
  const failed = { ...pressure, orphanHoldersReclaimed: [{ ...pressure.orphanHoldersReclaimed[0]!, ok: false, detail: 'permission denied' }] };
  for (const outcome of [null, failed]) {
    const [row] = buildHqMemoryObservations([host], [proc(101)], 90, now, outcome, '0.4.28', 3600);
    expect(row?.action).toBe('not-taken');
    expect(row?.actionRef).toBeUndefined();
    expect(row?.staleProcesses.map(p => p.pid)).toEqual([101]);
  }
});

test('HQ observation keeps seven old processes independently of the top five RSS and preserves unknown age', () => {
  const rows = Array.from({ length: 7 }, (_, i) => proc(101 + i, 7000 - i * 1000));
  rows.push({ ...proc(999), elapsedSec: undefined, command: 'bun elanous' });
  const [row] = buildHqMemoryObservations([host], rows, 90, now, pressure, '0.4.28', 3600);
  expect(row?.topRss.map(p => p.pid)).toEqual([101, 102, 103, 104, 105]);
  expect(row?.staleProcesses.map(p => p.pid)).toEqual([101, 102, 103, 104, 105, 106, 107]);
  expect(measureHqProcesses([rows[7]!], '0.4.28', 3600)[0]).toMatchObject({ ageSec: null, version: 'unknown', stale: false });
});

test('HQ observation rejects absent, broken and non-finite measurements rather than reporting zero', () => {
  for (const value of [undefined, NaN, Infinity, -1, 10001]) {
    expect(buildHqMemoryObservations([{ ...host, swapUsedMb: value }], [proc(101)], 90, now, null)).toEqual([]);
  }
  const [row] = buildHqMemoryObservations([{ ...host, swapUsedMb: 0 }], [proc(101)], 90, now, null);
  expect(row?.swapUsedPercent).toBe(0);
  expect(row?.action).toBe('none');
  expect(validResourceObservationEvent({ ...row, swapUsedPercent: NaN })).toBe(false);
  expect(validResourceObservationEvent({ ...row, action: 'reclaim' })).toBe(false);
});

test('HQ observation keeps exact percentages at the policy boundary and accepts unknown process age', () => {
  const [at] = buildHqMemoryObservations([{ ...host, swapUsedMb: 9000 }], [proc(101)], 90, now, null);
  const [over] = buildHqMemoryObservations([{ ...host, swapUsedMb: 9001 }], [proc(101)], 90, now, pressure);
  expect(at?.action).toBe('none');
  expect(over?.swapUsedPercent).toBe(90.01);
  expect(over?.action).toBe('reclaim');
  const unknown = { ...proc(301), elapsedSec: undefined, command: 'bun elanous' };
  const [row] = buildHqMemoryObservations([{ ...host, swapUsedMb: 0 }], [unknown], 90, now, null);
  expect(row?.topRss[0]?.ageSec).toBeNull();
  expect(validResourceObservationEvent(row as unknown as Record<string, unknown>)).toBe(true);
  const many = Array.from({ length: 17 }, (_, i) => proc(400 + i));
  const [full] = buildHqMemoryObservations([host], many, 90, now, pressure);
  expect(full?.staleProcesses).toHaveLength(17);
  expect(validResourceObservationEvent(full as unknown as Record<string, unknown>)).toBe(true);
});

test('HQ observation uses real Darwin and Linux parsers; unreadable is not zero', () => {
  expect(parseDarwinMemory('System-wide memory free percentage: 87%', 'total = 10000M used = 9400M free = 600M', '1')).toMatchObject({ memoryAvailablePercent: 87, swapUsedMb: 9400, swapTotalMb: 10000 });
  expect(parseLinuxMemory('MemTotal: 10000 kB\nMemAvailable: 8700 kB\nSwapTotal: 10240000 kB\nSwapFree: 614400 kB\n', '')).toMatchObject({ memoryAvailablePercent: 87, swapUsedMb: 9400, swapTotalMb: 10000 });
  expect(parseDarwinMemory('timeout', 'unknown', '')).toEqual({});
  expect(parseLinuxMemory('', '')).toEqual({});
});

test('HQ memory parsers discard impossible measurements instead of signaling pressure', () => {
  expect(parseDarwinMemory('System-wide memory free percentage: 101%', 'total = 100M used = 120M free = -20M', '4')).toEqual({ memoryPressureLevel: 'critical' });
  expect(parseLinuxMemory('MemTotal: 10000 kB\nMemAvailable: 11000 kB\nSwapTotal: 10240000 kB\nSwapFree: 11264000 kB\n', '')).toEqual({});
});

test('Darwin zero-capacity swap preserves an explicit zero-usage signal without inventing capacity', () => {
  expect(parseDarwinMemory('', 'total = 0.00M  used = 0.00M  free = 0.00M', '4')).toEqual({ swapUsedMb: 0, memoryPressureLevel: 'critical' });
});

test('HQ live patrol appends only local facts, preserves failed action and isolated ledger writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-observe-'));
  const ledger = join(root, 'resource-ledger/events.jsonl');
  try {
    const deps: PatrolRunDeps = {
      ...defaultPatrolRunDeps(root), now: () => now, config: () => ({ mode: 'live' }),
      releaseSchedules: () => [],
      ledger: () => readResourceLedger(ledger), localHost: () => 'mshq', processTable: () => [proc(101)],
      localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 9400, swapTotalMb: 10000 }),
      inflightDir: () => join(root, 'inflight'), alive: () => false, cloud: async () => [], credentials: async () => [],
      statePath: () => patrolStatePath(root), applyReap: async () => ({ ok: true, detail: 'no chains' }),
      recordDecision: (row, at) => recordResDecision(row, at, ledger), postCard: () => {},
      longLivedSeats: () => [], killPid: () => ({ ok: false, detail: 'permission denied' }),
    };
    const result = await runResPatrolWith(deps);
    const seen = readResourceLedger(ledger).filter((row): row is HqMemoryObservation => row.event === 'hq-memory-observed');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ host: 'mshq', swapUsedPercent: 94, action: 'not-taken' });
    expect(result.outcome).toBe('partial');
    expect(result.unmeasured.join(' ')).toContain('hq-memory-action:mshq');
    expect(readResourceLedger(ledger).some(row => row.event === 'res-decision' && row.row.action === 'hq-memory-reroute')).toBe(false);
    await runResPatrolWith({ ...deps, localMemory: () => { throw new Error('read timeout'); } });
    expect(readResourceLedger(ledger).filter(row => row.event === 'hq-memory-observed')).toHaveLength(1);
    const quiet = await runResPatrolWith({ ...deps, localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 0, swapTotalMb: 10000 }) });
    expect(quiet.outcome).toBe('ok');
    const broken = await runResPatrolWith({ ...deps, recordObservations: () => { throw new Error('disk full'); } });
    expect(broken.outcome).toBe('partial');
    expect(broken.unmeasured.join(' ')).toContain('disk full');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('HQ observation records an independent swap read when the process table is empty', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-empty-process-table-'));
  const ledger = join(root, 'resource-ledger/events.jsonl');
  try {
    const result = await runResPatrolWith({
      ...defaultPatrolRunDeps(root), now: () => now, config: () => ({ mode: 'live' }), ledger: () => readResourceLedger(ledger),
      localHost: () => 'mshq', processTable: () => [], localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 9400, swapTotalMb: 10000 }),
      inflightDir: () => join(root, 'inflight'), alive: () => false, cloud: async () => [], credentials: async () => [],
      statePath: () => patrolStatePath(root), longLivedSeats: () => [], postCard: () => {},
    });
    const seen = readResourceLedger(ledger).filter((e): e is HqMemoryObservation => e.event === 'hq-memory-observed');
    expect(result.outcome).toBe('partial');
    expect(result.unmeasured).toContain('process-table');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ host: 'mshq', swapUsedPercent: 94, action: 'not-taken', topRss: [], staleProcesses: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HQ patrol in two OS processes records both observations but only one successful reclaim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-two-processes-'));
  try {
    const code = `
      import { openSync, closeSync } from 'node:fs';
      import { runResPatrolWith } from ${JSON.stringify(resolve(import.meta.dir, 'patrol-run.ts'))};
      import { readResourceLedger, recordResDecision, recordResourceObservations } from ${JSON.stringify(resolve(import.meta.dir, '../resource-ledger/resource-ledger.ts'))};
      const root = ${JSON.stringify(root)}, ledger = root + '/resource-ledger/events.jsonl';
      const result = await runResPatrolWith({
        now: () => new Date('2026-12-13T03:00:00Z'), config: () => ({ mode: 'live' }), ledger: () => readResourceLedger(ledger),
        localHost: () => 'mshq', processTable: () => [${JSON.stringify(proc(101))}],
        localMemory: () => ({ swapUsedMb: 9400, swapTotalMb: 10000, memoryAvailablePercent: 87 }),
        inflightDir: () => root + '/inflight', alive: () => false, cloud: async () => [], credentials: async () => [],
        statePath: () => root + '/loops/res-patrol/state.json', applyReap: async () => ({ ok: true, detail: 'none' }),
        runVmCommand: () => ({ status: 1, output: 'disabled' }), postCard: () => {}, longLivedSeats: () => [],
        killPid: () => { try { closeSync(openSync(root + '/pid-exited', 'wx')); return { ok: true, detail: 'exited' }; }
          catch { return { ok: false, detail: 'already exited' }; } },
        recordDecision: (row, at) => recordResDecision(row, at, ledger),
        recordObservations: events => recordResourceObservations(events, ledger), currentVersion: '0.4.28',
      });
      console.log(result.outcome);
    `;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', code], {
      env: { ...process.env, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root }, stdout: 'pipe', stderr: 'pipe',
    }));
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() })));
    expect(results.map(r => r.code)).toEqual([0, 0]);
    expect(results.map(r => r.out.trim()).sort()).toEqual(['ok', 'partial']);
    const seen = readResourceLedger(join(root, 'resource-ledger/events.jsonl')).filter((e): e is HqMemoryObservation => e.event === 'hq-memory-observed');
    expect(seen).toHaveLength(2);
    expect(seen.filter(e => e.action === 'reclaim').map(e => e.actionRef)).toEqual(['pid=101']);
    expect(seen.filter(e => e.action === 'not-taken')).toHaveLength(1);
    expect(readFileSync(join(root, 'loops/res-patrol/state.json'), 'utf8')).toContain('lastTick');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);


test('HQ patrol respects the warning threshold, custom policy and shadow without changing actuators', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-policy-'));
  const ledger = join(root, 'resource-ledger/events.jsonl');
  try {
    const killed: number[] = [];
    const deps: PatrolRunDeps = {
      ...defaultPatrolRunDeps(root), now: () => now, config: () => ({ mode: 'live' }),
      ledger: () => [], localHost: () => 'mshq', processTable: () => [proc(101)],
      localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 7900, swapTotalMb: 10000 }),
      inflightDir: () => join(root, 'inflight'), alive: () => false, cloud: async () => [], credentials: async () => [],
      statePath: () => patrolStatePath(root), applyReap: async () => ({ ok: true, detail: 'none' }),
      recordDecision: (row, at) => recordResDecision(row, at, ledger), postCard: () => {}, longLivedSeats: () => [],
      killPid: pid => { killed.push(pid); return { ok: true, detail: 'reclaimed' }; },
    };
    await runResPatrolWith(deps);
    await runResPatrolWith({ ...deps, config: () => ({ mode: 'live', policy: { load: { swapWarnUsedPercent: 95, swapCriticalUsedPercent: 98 } } }),
      localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 9400, swapTotalMb: 10000 }) });
    const shadow = await runResPatrolWith({ ...deps, localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 9400, swapTotalMb: 10000 }) }, { shadowCards: true });
    expect(killed).toEqual([]);
    expect(shadow.observeOnly).toBe(true);
    const seen = readResourceLedger(ledger).filter((e): e is HqMemoryObservation => e.event === 'hq-memory-observed');
    expect(seen.map(e => [e.swapUsedPercent, e.swapThresholdPercent, e.action])).toEqual([[79, 80, 'none'], [94, 95, 'none'], [94, 80, 'not-taken']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
