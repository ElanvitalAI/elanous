import { setDefaultTimeout, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { buildUserConfig } from '../user-config.js';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { scheduleTriage, trackTablePrompt, triageIssues, runStewardStage, runStewardStageCommand, runStewardNodeCommand, writeScheduleCheckMarker, type TriageIssue, type TriageDecision } from './triage.js';
import { markStageStart, readFailureStreak, writeFailureStreak } from './failure-streak.js';
import { CardStore } from '../task-cards/card-store.js';
import { triageInputHash, triageWithinBudget } from './triage-budget.js';
import { readLaunchLedger } from './launch.js';
import { debug } from '../debug/log.js';
import { LogStore } from '../mss/logging/log-store.js';
import { setInProcessOutbound } from '../domains/outbound-alert.js';
import { DEFAULT_KIND_ROLES, isTradingKind } from '../domains/telegram-kind-route.js';
import { emitSignal as emitLoopHeartbeat } from '../kit/heartbeat/index.js';
import { launcherEvidence } from '../loops/checker.js';

// #25512: live launch resolves the registered HQ OP view from the real HOME; tests run from an isolated view instead.
const testLaunchSeat = (): string => tmpdir();

// Real Bun subprocesses can exceed Bun's 5 s test default under gate-pod load.
setDefaultTimeout(60_000);

const issues: TriageIssue[] = [
  { identifier: 'ELA-1', ref: 'one', title: '기반 구축', body: '' },
  { identifier: 'ELA-2', ref: 'two', title: '유료 판매 시점', body: '' },
];

async function waitForFile(path: string, child: { exitCode: number | null }): Promise<void> {
  while (!existsSync(path)) {
    if (child.exitCode !== null) throw new Error(`child exited before writing ${path}`);
    await Bun.sleep(5);
  }
}

test('steward config parses alert threshold and ignores invalid thresholds', () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-alert-config-'));
  const path = join(root, 'config.json');
  try {
    writeFileSync(path, JSON.stringify({ loops: { steward: { alertAfterFailures: 5 } } }));
    expect(buildUserConfig(path).loops?.steward?.alertAfterFailures).toBe(5);
    for (const invalid of [0, -1, 1.5, '4']) {
      writeFileSync(path, JSON.stringify({ loops: { steward: { alertAfterFailures: invalid } } }));
      expect(buildUserConfig(path).loops?.steward?.alertAfterFailures).toBeUndefined();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sync owns a 15-minute registry check; shadow observes, live wakes owners, never bypasses launch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-schedule-watch-'));
  const at = new Date('2026-10-04T12:00:00Z');
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  let reads = 0;
  let current = at;
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key', now: () => current,
    scheduleInventory: () => { reads++; return [{ id: 'late-graph', owner: 'TC', enabled: true, registered: true,
      lastRunAt: '2026-10-04T11:00:00Z', expectEveryMinutes: 15 }]; } };
  try {
    await runStewardStage('sync', { ...deps, launchSettings: { mode: 'off' } });
    expect(reads).toBe(0);
    await runStewardStage('sync', { ...deps, launchSettings: { mode: 'shadow' } });
    expect(reads).toBe(1);
    expect(existsSync(join(root, 'seat-requests', 'requests.jsonl'))).toBe(false);
    current = new Date('2026-10-04T12:14:59Z');
    await runStewardStage('sync', { ...deps, launchSettings: { mode: 'live' } });
    expect(reads).toBe(1);
    current = new Date('2026-10-04T12:15:00Z');
    await runStewardStage('sync', { ...deps, launchSettings: { mode: 'live' } });
    expect(reads).toBe(2);
    expect(JSON.parse(readFileSync(join(root, 'seat-requests', 'requests.jsonl'), 'utf8').trim())).toMatchObject({ seat: 'TC', source: 'loop-checker' });
    current = new Date('2026-10-04T12:45:00Z');
    await runStewardStage('sync', { ...deps, launchSettings: { mode: 'live' } });
    const notices = readFileSync(join(root, 'seat-requests', 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(notices.map(row => row.seat)).toEqual(['TC', 'OP']);
    expect(notices[1]!.key).toBe(`${notices[0]!.key}:op`);
    expect(existsSync(join(root, 'steward', 'launches.json'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a broken schedule check is observed and never stops the Linear sync', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-schedule-broken-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  try {
    mkdirSync(join(root, 'steward'), { recursive: true });
    writeFileSync(join(root, 'steward', 'schedule-check.json'), '{not json');
    await runStewardStage('sync', { root, fetch: fetchFn, getSecret: async () => 'key', now: () => new Date('2026-10-04T12:00:00Z'),
      launchSettings: { mode: 'live' }, scheduleInventory: () => { throw new Error('inventory exploded'); } });
    expect(existsSync(join(root, 'steward', 'issues.json'))).toBe(true);
    writeFileSync(join(root, 'steward', 'schedule-check.json'), JSON.stringify({ at: '2026-10-04T11:00:00Z' }));
    rmSync(join(root, 'steward', 'issues.json'));
    await runStewardStage('sync', { root, fetch: fetchFn, getSecret: async () => 'key', now: () => new Date('2026-10-04T12:00:00Z'),
      launchSettings: { mode: 'live' }, scheduleInventory: () => { throw new Error('inventory exploded'); } });
    expect(existsSync(join(root, 'steward', 'issues.json'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sync recovers a corrupt schedule-check marker, reruns the check, and leaves no tmp files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-marker-recover-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  let reads = 0;
  const reasons: string[] = [];
  const unregister = debug.registerSink({ name: 'steward-marker-recovered', emit: record => {
    if (record.category === 'steward.schedule-check' && record.event === 'marker-recovered') reasons.push(String((record.data as { reason: string }).reason));
  } });
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key', now: () => new Date('2026-10-04T12:00:00Z'),
    launchSettings: { mode: 'shadow' as const }, scheduleInventory: () => { reads++; return []; } };
  try {
    mkdirSync(join(root, 'steward'), { recursive: true });
    writeFileSync(join(root, 'steward', 'schedule-check.json'), '{not json');
    await runStewardStage('sync', deps);
    expect(reads).toBe(1);
    expect(reasons.length).toBe(1);
    expect(reasons[0]).toBeTruthy();
    expect(JSON.parse(readFileSync(join(root, 'steward', 'schedule-check.json'), 'utf8'))).toEqual({ at: '2026-10-04T12:00:00.000Z' });
    await runStewardStage('sync', deps);
    expect(reads).toBe(1);
    expect(readdirSync(join(root, 'steward')).filter(name => name.includes('.tmp'))).toEqual([]);
    writeFileSync(join(root, 'steward', 'schedule-check.json'), 'null');
    await runStewardStage('sync', deps);
    expect(reads).toBe(2);
    expect(reasons).toHaveLength(2);
    expect(reasons[1]).toBe('invalid-marker-shape');
    expect(JSON.parse(readFileSync(join(root, 'steward', 'schedule-check.json'), 'utf8'))).toEqual({ at: '2026-10-04T12:00:00.000Z' });
  } finally { unregister(); rmSync(root, { recursive: true, force: true }); }
});

test('failed schedule marker write preserves the previous marker and removes partial tmp', () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-marker-write-fail-'));
  const marker = join(root, 'schedule-check.json');
  const before = JSON.stringify({ at: '2026-10-04T11:00:00.000Z' });
  try {
    writeFileSync(marker, before);
    expect(() => writeScheduleCheckMarker(marker, new Date('2026-10-04T12:00:00Z'), (tmp, data) => {
      writeFileSync(tmp, data.slice(0, 4));
      throw new Error('injected write failure');
    })).toThrow('injected write failure');
    expect(readFileSync(marker, 'utf8')).toBe(before);
    expect(readdirSync(root)).toEqual(['schedule-check.json']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a non-ENOENT schedule-check marker read error is rethrown and observed without stopping the Linear sync', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-marker-eisdir-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  let reads = 0;
  const failures: string[] = [];
  const unregister = debug.registerSink({ name: 'steward-marker-read-failure', emit: record => {
    if (record.category === 'steward.schedule-check' && record.event === 'failed') failures.push(String((record.data as { reason: string }).reason));
  } });
  try {
    mkdirSync(join(root, 'steward', 'schedule-check.json'), { recursive: true });
    await runStewardStage('sync', { root, fetch: fetchFn, getSecret: async () => 'key', now: () => new Date('2026-10-04T12:00:00Z'),
      launchSettings: { mode: 'shadow' }, scheduleInventory: () => { reads++; return []; } });
    expect(reads).toBe(0);
    expect(failures.length).toBe(1);
    expect(failures[0]).toContain('EISDIR');
    expect(existsSync(join(root, 'steward', 'issues.json'))).toBe(true);
  } finally { unregister(); rmSync(root, { recursive: true, force: true }); }
});

test('live sync extends a fresh healthy launcher lease, shadow does not mutate it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-lease-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  const now = new Date('2026-10-04T12:00:00Z');
  const entry = { id: 'active', owner: 'TC', enabled: true, registered: true, lastRunAt: '2026-10-04T11:59:00Z', expectEveryMinutes: 15 };
  try {
    emitLoopHeartbeat(root, 'active', 'healthy', new Date('2026-10-04T11:50:00Z'), '2026-10-04T11:55:00Z');
    const deps = { root, fetch: fetchFn, getSecret: async () => 'key', now: () => now,
      scheduleInventory: () => launcherEvidence([entry], root) };
    await runStewardStage('sync', { ...deps, launchSettings: { mode: 'shadow' } });
    expect(launcherEvidence([entry], root)[0]?.endsAt).toBe('2026-10-04T11:55:00Z');
    emitLoopHeartbeat(root, 'active', 'healthy', new Date('2026-10-04T12:14:00Z'), '2026-10-04T11:55:00Z');
    await runStewardStage('sync', { ...deps, now: () => new Date('2026-10-04T12:15:00Z'), launchSettings: { mode: 'live' } });
    expect(launcherEvidence([entry], root)[0]?.endsAt).toBe('2026-10-04T12:30:00.000Z');
    expect(existsSync(join(root, 'seat-requests', 'requests.jsonl'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live sync routes expired degraded or stale launchers to their owner instead of extending their lease', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-stale-lease-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  const now = new Date('2026-10-04T12:00:00Z');
  const entry = { id: 'stale-launcher', owner: 'MK', enabled: true, registered: true,
    lastRunAt: '2026-10-04T11:59:00Z', expectEveryMinutes: 15 };
  try {
    emitLoopHeartbeat(root, entry.id, 'degraded', new Date('2026-10-04T11:50:00Z'), '2026-10-04T11:55:00Z');
    await runStewardStage('sync', { root, fetch: fetchFn, getSecret: async () => 'key', now: () => now,
      launchSettings: { mode: 'live' }, scheduleInventory: () => launcherEvidence([entry], root) });
    expect(launcherEvidence([entry], root)[0]?.endsAt).toBe('2026-10-04T11:55:00Z');
    const requests = readFileSync(join(root, 'seat-requests', 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(requests.map(row => [row.seat, row.key])).toEqual([
      ['MK', 'loopcheck:stale-launcher:2026-10-04:degraded'],
      ['MK', 'loopcheck:stale-launcher:2026-10-04:end-expired'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live sync detects managed never-fired schedule after two missed fires', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-never-fired-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  try {
    await runStewardStage('sync', { root, fetch: fetchFn, getSecret: async () => 'key',
      launchSettings: { mode: 'live' }, now: () => new Date('2026-10-04T12:00:00Z'),
      scheduleInventory: () => [], daemonSchedules: () => [{ id: 'never-fired', enabled: 1,
        cron: '*/15 * * * *', run_via: 'trigger', last_seen: '2026-10-04T11:00:00Z', last_run: null,
      } as import('../domains/schedule-registry.js').ScheduleRow] });
    expect(JSON.parse(readFileSync(join(root, 'seat-requests', 'requests.jsonl'), 'utf8').trim()))
      .toMatchObject({ seat: 'OP', key: 'loopcheck:never-fired:2026-10-04:late' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sync also checks enabled daemon schedule inventory without launching or changing Linear rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-daemon-watch-'));
  const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
  try {
    await runStewardStage('sync', { root, fetch: fetchFn, getSecret: async () => 'key',
      launchSettings: { mode: 'live' }, now: () => new Date('2026-10-04T12:00:00Z'),
      scheduleInventory: () => [], daemonSchedules: () => [{ id: 'daemon-job', enabled: 1, cron: '*/15 * * * *',
        run_via: 'trigger', last_run: '2026-10-04T11:00:00Z' } as import('../domains/schedule-registry.js').ScheduleRow],
      spawnLaunch: () => { throw new Error('watch cannot launch'); } });
    expect(JSON.parse(readFileSync(join(root, 'seat-requests', 'requests.jsonl'), 'utf8').trim())).toMatchObject({ seat: 'OP', source: 'loop-checker' });
    expect(readFileSync(join(root, 'steward', 'issues.json'), 'utf8')).toBe('[]');
    expect(existsSync(join(root, 'steward', 'launches.json'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('off mode skips the stage command before locking or creating state; shadow cannot spawn even with legacy live launch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-mode-'));
  try {
    expect(await runStewardStageCommand('sync', { root, launchSettings: { mode: 'off' }, runStage: () => { throw new Error('off ran'); } })).toBe(0);
    expect(existsSync(join(root, 'steward'))).toBe(false);
    const dir = join(root, 'steward');
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    await runStewardStage('schedule', { root, getSecret: async () => 'key', launchSettings: { mode: 'shadow', launch: 'live' },
      launchCommand: () => { throw new Error('shadow ran command'); }, launchSeat: testLaunchSeat, spawnLaunch: () => { throw new Error('shadow spawned'); } });
    expect(readLaunchLedger(root).launches['ELA-1']?.status).toBe('shadow');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one loop.steward decision per graph tick for launch, skip, report and failure without debug.enabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-tick-decision-'));
  const dir = join(root, 'steward');
  const context = join(root, 'context.json');
  const previous = process.env.ELANOUS_GRAPH_CONTEXT;
  const records: Array<{ verdict: string; reason: string; goalId?: string }> = [];
  const unregister = debug.registerSink({ name: 'steward-tick-decisions', emit: record => {
    if (record.category === 'loop.steward' && record.event === 'decision') {
      const { verdict, reason, goalId } = record.data as typeof records[number];
      records.push({ verdict, reason, ...(goalId ? { goalId } : {}) });
    }
  } });
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
    throw new Error('unexpected Linear query');
  }) as typeof fetch;
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key', launchSettings: { mode: 'live' as const },
    launchCommand: () => ({ exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }),
    launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
    launchSeat: testLaunchSeat, spawnLaunch: () => ({ pid: 99999999 }), sendDigest: async () => {}, now: () => new Date('2026-10-04T00:00:00Z') };
  try {
    expect(debug.enabled).toBe(false);
    mkdirSync(dir);
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'tick-launch' }));
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    await runStewardStage('schedule', deps);
    await runStewardStage('report', deps);
    expect(records).toEqual([{ verdict: 'launched', reason: 'harness run spawned', goalId: 'linear:ELA-1' }]);
    expect(existsSync(join(dir, 'decision-logged-tick-launch.json'))).toBe(true);
    await runStewardStage('report', deps);
    expect(records).toHaveLength(1);

    records.length = 0;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'tick-digest' }));
    writeFileSync(join(dir, 'observe.json'), JSON.stringify({ issues: {} }));
    await runStewardStage('report', deps);
    expect(records).toEqual([{ verdict: 'reported', reason: 'daily digest sent' }]);
    await runStewardStage('report', deps);
    expect(records).toHaveLength(1);

    records.length = 0;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'tick-report' }));
    await runStewardStage('report', deps);
    expect(records).toEqual([{ verdict: 'skipped', reason: 'no new outcome or digest' }]);

    records.length = 0;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'tick-skip' }));
    writeFileSync(join(dir, 'streak.json'), JSON.stringify({ ...readFailureStreak(root),
      open: { stage: 'triage', startedAt: new Date().toISOString(), pid: process.pid, runId: 'another-run' } }));
    expect(await runStewardStageCommand('sync', { root, runStage: async () => { throw new Error('overlap ran'); } })).toBe(0);
    for (const stage of ['triage', 'schedule', 'report'] as const) expect(await runStewardStageCommand(stage, { root, runStage: async () => { throw new Error('skipped stage ran'); } })).toBe(0);
    expect(records).toEqual([{ verdict: 'skipped', reason: `overlapping triage (pid ${process.pid})` }]);

    records.length = 0;
    rmSync(join(dir, 'skipped-tick-skip.json'), { force: true });
    writeFailureStreak(root, { consecutive: 0, lastStage: 'sync', lastReason: '', lastAt: '' });
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'tick-failure' }));
    expect(await runStewardStageCommand('sync', { root, runStage: async () => { throw new Error('stage failure'); } })).toBe(1);
    expect(records).toEqual([{ verdict: 'failed', reason: 'sync: stage failure' }]);
  } finally {
    unregister();
    if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed launch is recorded once with its goal and cause at the report boundary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-failed-launch-decision-'));
  const dir = join(root, 'steward');
  const context = join(root, 'context.json');
  const previous = process.env.ELANOUS_GRAPH_CONTEXT;
  const rows: Array<{ verdict: string; reason: string; goalId?: string }> = [];
  const unregister = debug.registerSink({ name: 'failed-launch-decision', emit: record => {
    if (record.category === 'loop.steward' && record.event === 'decision') {
      const { verdict, reason, goalId } = record.data as typeof rows[number];
      rows.push({ verdict, reason, ...(goalId ? { goalId } : {}) });
    }
  } });
  try {
    mkdirSync(dir);
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'failed-spawn' }));
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
      throw new Error('unexpected Linear query');
    }) as typeof fetch;
    const deps = { root, fetch: fetchFn, getSecret: async () => 'key', launchSettings: { mode: 'live' as const },
      launchCommand: () => ({ exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }),
      launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
      launchSeat: testLaunchSeat, spawnLaunch: () => { throw new Error('spawn unavailable'); }, sendDigest: async () => {},
      now: () => new Date('2026-10-04T00:00:00Z') };
    await runStewardStage('schedule', deps);
    expect(readLaunchLedger(root).launches['ELA-1']).toMatchObject({ status: 'failed', reason: 'Error: spawn unavailable' });
    await runStewardStage('report', deps);
    expect(rows).toEqual([{ verdict: 'failed', reason: 'Error: spawn unavailable', goalId: 'linear:ELA-1' }]);
  } finally {
    unregister();
    if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a later failed launch wins over an earlier success and report retries keep one failed decision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-mixed-launch-decision-'));
  const dir = join(root, 'steward');
  const context = join(root, 'context.json');
  const previous = process.env.ELANOUS_GRAPH_CONTEXT;
  const rows: Array<{ verdict: string; reason: string; goalId?: string }> = [];
  const unregister = debug.registerSink({ name: 'mixed-launch-decision', emit: record => {
    if (record.category === 'loop.steward' && record.event === 'decision') {
      const { verdict, reason, goalId } = record.data as typeof rows[number];
      rows.push({ verdict, reason, ...(goalId ? { goalId } : {}) });
    }
  } });
  try {
    mkdirSync(dir);
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'mixed-spawns' }));
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(issues));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify(issues.map((issue, index) => ({ issue: issue.identifier, rung: 4, dependsOn: [], priority: index, why: 'build' }))));
    const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
      throw new Error('unexpected Linear query');
    }) as typeof fetch;
    let launches = 0;
    const deps = { root, fetch: fetchFn, getSecret: async () => 'key', launchSettings: { mode: 'live' as const, maxParallel: 2 },
      launchCommand: () => ({ exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }),
      launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
      launchSeat: testLaunchSeat, spawnLaunch: () => { if (++launches === 2) throw new Error('second spawn unavailable'); return { pid: 99999999 }; },
      sendDigest: async () => {}, now: () => new Date('2026-10-04T00:00:00Z') };
    await runStewardStage('schedule', deps);
    expect(launches).toBe(2);
    expect(readLaunchLedger(root).launches['ELA-1']?.status).toBe('launched');
    expect(readLaunchLedger(root).launches['ELA-2']).toMatchObject({ status: 'failed', reason: 'Error: second spawn unavailable' });
    await runStewardStage('report', deps);
    await runStewardStage('report', deps);
    expect(rows).toEqual([{ verdict: 'failed', reason: 'Error: second spawn unavailable', goalId: 'linear:ELA-2' }]);
    expect(existsSync(join(dir, 'decision-logged-mixed-spawns.json'))).toBe(true);
  } finally {
    unregister();
    if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed report supersedes a pending launch without emitting a second decision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-report-failure-'));
  const dir = join(root, 'steward');
  const context = join(root, 'context.json');
  const previous = process.env.ELANOUS_GRAPH_CONTEXT;
  const rows: Array<{ verdict: string; reason: string }> = [];
  const unregister = debug.registerSink({ name: 'failed-report-decision', emit: record => {
    if (record.category === 'loop.steward' && record.event === 'decision') {
      const { verdict, reason } = record.data as typeof rows[number];
      rows.push({ verdict, reason });
    }
  } });
  try {
    mkdirSync(dir);
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'report-failure' }));
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    const deps = { root, getSecret: async () => 'key', launchSettings: { mode: 'live' as const },
      launchCommand: () => ({ exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }),
      launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
      launchSeat: testLaunchSeat, spawnLaunch: () => ({ pid: 99999999 }) };
    await runStewardStage('schedule', deps);
    expect(existsSync(join(dir, 'decision-report-failure.json'))).toBe(true);
    expect(await runStewardStageCommand('report', { ...deps, runStage: async () => { throw new Error('report unavailable'); } })).toBe(1);
    expect(rows).toEqual([{ verdict: 'failed', reason: 'report: report unavailable' }]);
    expect(existsSync(join(dir, 'decision-report-failure.json'))).toBe(false);
  } finally {
    unregister();
    if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('report retry failure replaces the successful decision in logs.db for the same run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-retry-decision-'));
  const context = join(root, 'context.json');
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  const store = new LogStore(join(root, 'logs.db'));
  const unregister = debug.registerSink({ name: 'steward-retry-store', emit: rec => {
    if (rec.category === 'loop.steward' && rec.event === 'decision') store.insertBatch([{ rec, surface: 'steward' }]);
  } });
  try {
    mkdirSync(join(root, 'steward'));
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'retry-report' }));
    writeFileSync(join(root, 'steward', 'issues.json'), '[]');
    writeFileSync(join(root, 'steward', 'schedule.json'), '[]');
    const deps = { root, getSecret: async () => 'key', launchSettings: { mode: 'live' as const },
      sendDigest: async () => {}, now: () => new Date('2026-10-04T00:00:00Z') };
    await runStewardStage('report', deps);
    const decisions = () => store.query({ exactCategories: ['loop.steward'], events: ['decision'] });
    expect(decisions()).toHaveLength(1);
    expect(JSON.parse(decisions()[0]!.data!)).toMatchObject({ verdict: 'reported', reason: 'daily digest sent', runId: 'retry-report' });
    expect(await runStewardStageCommand('report', { ...deps, runStage: async () => { throw new Error('retry unavailable'); } })).toBe(1);
    expect(decisions()).toHaveLength(1);
    expect(JSON.parse(decisions()[0]!.data!)).toMatchObject({ verdict: 'failed', reason: 'report: retry unavailable', runId: 'retry-report' });
    expect(await runStewardStageCommand('report', { ...deps, runStage: async () => { throw new Error('retry unavailable'); } })).toBe(1);
    expect(decisions()).toHaveLength(1);
    expect(await runStewardStageCommand('report', { ...deps, runStage: async () => { throw new Error('later failure'); } })).toBe(1);
    expect(decisions()).toHaveLength(1);
    expect(JSON.parse(decisions()[0]!.data!)).toMatchObject({ verdict: 'failed', reason: 'report: later failure', runId: 'retry-report' });
    // A later successful rerun of the same run must leave the final verdict, not the earlier failure.
    expect(await runStewardStageCommand('report', deps)).toBe(0);
    expect(decisions()).toHaveLength(1);
    expect(JSON.parse(decisions()[0]!.data!)).toMatchObject({ verdict: 'skipped', reason: 'no new outcome or digest', runId: 'retry-report' });
  } finally {
    unregister(); store.close();
    if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy live launch override still runs the stage and launches only after its gates pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-legacy-live-'));
  const dir = join(root, 'steward');
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    let gateCalls = 0;
    let spawnCalls = 0;
    await runStewardStage('schedule', { root, getSecret: async () => 'key', launchSettings: { launch: 'live' },
      launchCommand: () => ({ exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }),
      launchGate: (_goalId, budget) => { gateCalls++; return { action: 'proceed', sameGoalActiveRuns: [], budget, reason: 'no confirmed duplicate' }; },
      launchSeat: testLaunchSeat, spawnLaunch: () => { spawnCalls++; return { pid: 99999999 }; },
    });
    expect([gateCalls, spawnCalls, readLaunchLedger(root).launches['ELA-1']?.status]).toEqual([1, 1, 'launched']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('legacy launch off skips stages without recording plans or HITL, while explicit shadow keeps both', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-legacy-off-'));
  const dir = join(root, 'steward');
  try {
    expect(await runStewardStageCommand('sync', { root, launchSettings: { launch: 'off' }, runStage: () => { throw new Error('legacy off ran'); } })).toBe(0);
    expect(existsSync(dir)).toBe(false);
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0], issues[1]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([
      { issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'build' },
      { issue: 'ELA-2', rung: 'hitl', hitlReason: 'money', dependsOn: [], priority: 2, why: 'approve' },
    ]));
    const deps = { root, getSecret: async () => 'key', launchCommand: () => { throw new Error('legacy off ran command'); },
      launchSeat: testLaunchSeat, spawnLaunch: () => { throw new Error('legacy off spawned'); } };
    await runStewardStage('schedule', { ...deps, launchSettings: { launch: 'off' } });
    expect(existsSync(join(dir, 'schedule.json'))).toBe(false);
    expect(existsSync(join(dir, 'launches.json'))).toBe(false);
    await runStewardStage('schedule', { ...deps, launchSettings: { launch: 'off', mode: 'shadow' } });
    expect(existsSync(join(dir, 'schedule.json'))).toBe(true);
    expect(readLaunchLedger(root).launches['ELA-1']?.status).toBe('shadow');
    expect(readLaunchLedger(root).hitl['ELA-2']).toMatchObject({ raised: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('command records failure and failed alert delivery preserves stage exit code', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-alert-command-'));
  const now = () => new Date('2026-10-01T00:00:00.000Z');
  const alerts: string[] = [];
  try {
    for (let n = 1; n <= 4; n++) {
      const code = await runStewardStageCommand('triage', { root, now, runStage: async () => { throw new Error('stage failed'); },
        deliverAlert: async (text, kind) => { expect(kind).toBe('alert'); alerts.push(text); if (n === 3) throw new Error('delivery failed'); return true; } });
      expect(code).toBe(1);
      expect(readFailureStreak(root).consecutive).toBe(n);
    }
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toContain('연속 실패 3회');
    expect(alerts[1]).toContain('연속 실패 4회');
    expect(readFailureStreak(root).alertedAt).toBe(now().toISOString());
    expect(await runStewardStageCommand('sync', { root, now, runStage: async () => {}, deliverAlert: () => { throw new Error('unexpected alert'); } })).toBe(0);
    expect(readFailureStreak(root).alertedAt).toBeUndefined();
    for (let n = 0; n < 3; n++) await runStewardStageCommand('triage', { root, now, runStage: async () => { throw new Error('again'); }, deliverAlert: text => { alerts.push(text); return true; } });
    expect(alerts).toHaveLength(3);
    expect(await runStewardStageCommand('triage', { root, now, runStage: async () => { throw undefined; }, deliverAlert: () => { throw new Error('unexpected alert'); } })).toBe(1);
    expect(readFailureStreak(root).consecutive).toBe(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('overlapping commands for the same root do not mistake a live stage for a timeout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-overlap-'));
  let releaseFirst!: () => void;
  let firstEntered!: () => void;
  const entered = new Promise<void>(resolve => { firstEntered = resolve; });
  const held = new Promise<void>(resolve => { releaseFirst = resolve; });
  const alerts: string[] = [];
  let secondRan = false;
  try {
    for (let n = 0; n < 2; n++) {
      expect(await runStewardStageCommand('sync', { root, runStage: async () => { throw new Error('earlier failure'); }, deliverAlert: text => { alerts.push(text); return true; } })).toBe(1);
    }
    const first = runStewardStageCommand('triage', { root, runStage: async () => { firstEntered(); await held; throw new Error('first failed'); }, deliverAlert: text => { alerts.push(text); return true; } });
    await entered;
    const second = runStewardStageCommand('sync', { root, runStage: async () => { secondRan = true; throw new Error('second failed'); }, deliverAlert: text => { alerts.push(text); return true; } });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(secondRan).toBe(false);
    expect(readFailureStreak(root).consecutive).toBe(2);
    expect(alerts).toHaveLength(0);
    releaseFirst();
    expect(await first).toBe(1);
    expect(await second).toBe(0);
    expect(readFailureStreak(root)).toMatchObject({ consecutive: 3, lastStage: 'triage', lastReason: 'first failed' });
    expect(readFailureStreak(root).open).toBeUndefined();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('연속 실패 3회');
    expect(secondRan).toBe(false);
  } finally { releaseFirst(); rmSync(root, { recursive: true, force: true }); }
});

test('command runners work without loading the optional liaison module', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-lazy-liaison-'));
  const script = join(root, 'probe.ts');
  const source = new URL('../', import.meta.url).pathname;
  const isolated = join(root, 'src');
  mkdirSync(join(isolated, 'steward'), { recursive: true });
  mkdirSync(join(isolated, 'kit', 'liaison'), { recursive: true });
  for (const name of readdirSync(source)) {
    if (name !== 'steward' && name !== 'kit') symlinkSync(join(source, name), join(isolated, name));
  }
  for (const name of readdirSync(join(source, 'steward'))) {
    if (name !== 'triage.ts') symlinkSync(join(source, 'steward', name), join(isolated, 'steward', name));
  }
  for (const name of readdirSync(join(source, 'kit'))) {
    if (name !== 'liaison') symlinkSync(join(source, 'kit', name), join(isolated, 'kit', name));
  }
  cpSync(join(source, 'steward', 'triage.ts'), join(isolated, 'steward', 'triage.ts'));
  writeFileSync(join(isolated, 'kit', 'liaison', 'index.ts'), "throw new Error('liaison must stay unloaded');\nexport const loadLiaisonMap = () => null;\n");
  const triageUrl = new URL(`file://${join(isolated, 'steward', 'triage.ts')}`).href;
  writeFileSync(script, `import { writeFileSync } from 'node:fs';
const { runStewardStageCommand } = await import(${JSON.stringify(triageUrl)});
const root = process.argv[2];
for (let i = 0; i < 2; i++) {
  const code = await runStewardStageCommand('sync', { root, runStage: async () => {
    writeFileSync(root + '/ran-' + i, 'yes');
  } });
  if (code !== 0) throw new Error('command failed: ' + code);
}
`);
  const child = Bun.spawn(['bun', script, root], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_LLM_MODEL: 'openrouter/test' } });
  try {
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(readFileSync(join(root, 'ran-0'), 'utf8')).toBe('yes');
    expect(readFileSync(join(root, 'ran-1'), 'utf8')).toBe('yes');
  } finally { child.kill(); await child.exited; rmSync(root, { recursive: true, force: true }); }
});

test('two processes racing into sync acquire one atomic owner; loser cannot overwrite snapshot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-sync-race-'));
  const script = join(root, 'race.ts');
  const url = new URL('./triage.ts', import.meta.url).href;
  const dir = join(root, 'steward');
  mkdirSync(dir);
  writeFileSync(join(dir, 'issues.json'), 'original');
  writeFileSync(script, `import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2]!;
writeFileSync(join(root, 'ready-' + process.pid), 'yes');
const { runStewardStageCommand } = await import(${JSON.stringify(url)});
while (!existsSync(join(root, 'go'))) await Bun.sleep(5);
const code = await runStewardStageCommand('sync', { root, runStage: async () => {
  writeFileSync(join(root, 'entered-' + process.pid), 'yes');
  await Bun.sleep(300);
  writeFileSync(join(root, 'steward', 'issues.json'), String(process.pid));
} });
process.exit(code);
`);
  const children = Array.from({ length: 2 }, () => Bun.spawn(['bun', script, root], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_LLM_MODEL: 'openrouter/test' } }));
  try {
    await Promise.all(children.map(child => waitForFile(join(root, `ready-${child.pid}`), child)));
    writeFileSync(join(root, 'go'), 'start');
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, stderr: await new Response(child.stderr).text() })));
    expect(results).toEqual([{ code: 0, stderr: '' }, { code: 0, stderr: '' }]);
    const owners = children.filter(child => existsSync(join(root, `entered-${child.pid}`)));
    expect(owners).toHaveLength(1);
    expect(readFileSync(join(dir, 'issues.json'), 'utf8')).toBe(String(owners[0]!.pid));
  } finally {
    for (const child of children) { child.kill(); await child.exited; }
    rmSync(root, { recursive: true, force: true });
  }
});

test('two processes starting together after a stale lock serialize without counting a live stage as killed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-stale-race-'));
  const script = join(root, 'probe.ts');
  const triageUrl = new URL('./triage.ts', import.meta.url).href;
  const streakUrl = new URL('./failure-streak.ts', import.meta.url).href;
  try {
    mkdirSync(join(root, 'steward', 'stage.lock'), { recursive: true });
    writeFileSync(join(root, 'steward', 'stage.lock', 'pid'), '99999999');
    writeFileSync(script, `import { readFailureStreak } from ${JSON.stringify(streakUrl)};
import { existsSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2]!;
writeFileSync(join(root, 'ready-' + process.pid), 'yes');
const { runStewardStageCommand } = await import(${JSON.stringify(triageUrl)});
while (!existsSync(join(root, 'go'))) await Bun.sleep(5);
const code = await runStewardStageCommand('triage', { root, runStage: async () => {
  const running = join(root, 'running');
  mkdirSync(running);
  try {
    await Bun.sleep(150);
    if (readFailureStreak(root).consecutive !== 0) throw new Error('live stage counted as killed');
  } finally { rmdirSync(running); }
}, deliverAlert: () => { throw new Error('unexpected alert'); } });
process.exit(code);
`);
    const children = Array.from({ length: 2 }, () => Bun.spawn(['bun', script, root], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_LLM_MODEL: 'openrouter/test' } }));
    await Promise.all(children.map(child => waitForFile(join(root, `ready-${child.pid}`), child)));
    writeFileSync(join(root, 'go'), 'start');
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, stderr: await new Response(child.stderr).text() })));
    expect(results).toEqual([{ code: 0, stderr: '' }, { code: 0, stderr: '' }]);
    expect(readFailureStreak(root).consecutive).toBe(0);
    expect(readFailureStreak(root).open).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a killed command releases the OS lock and leaves its open stage to count once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-kill-lock-'));
  const script = join(root, 'hold.ts');
  const triageUrl = new URL('./triage.ts', import.meta.url).href;
  writeFileSync(script, `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2]!;
writeFileSync(join(root, 'ready-' + process.pid), 'yes');
const { runStewardStageCommand } = await import(${JSON.stringify(triageUrl)});
await runStewardStageCommand('triage', { root, runStage: async () => {
  writeFileSync(join(process.argv[2], 'entered'), 'yes');
  await new Promise(() => {});
} });
`);
  const child = Bun.spawn(['bun', script, root], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_LLM_MODEL: 'openrouter/test' } });
  try {
    await waitForFile(join(root, `ready-${child.pid}`), child);
    await waitForFile(join(root, 'entered'), child);
    child.kill();
    await child.exited;
    const result = await Promise.race([
      runStewardStageCommand('sync', { root, runStage: async () => { throw new Error('again'); } }),
      Bun.sleep(3000).then(() => 'timeout' as const),
    ]);
    expect(result).toBe(1);
    expect(readFailureStreak(root)).toMatchObject({ consecutive: 2, lastStage: 'sync' });
    expect(readFailureStreak(root).open).toBeUndefined();
  } finally { child.kill(); await child.exited; rmSync(root, { recursive: true, force: true }); }
});

test('command accounts for killed stage at next start even if next stage succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-killed-command-'));
  const alerts: string[] = [];
  try {
    for (let n = 0; n < 2; n++) await runStewardStageCommand('triage', { root, runStage: async () => { throw new Error('failure'); }, deliverAlert: text => { alerts.push(text); return true; } });
    markStageStart(root, 'triage', new Date('2026-10-01T00:00:00Z'));
    mkdirSync(join(root, 'steward', 'stage.lock'));
    writeFileSync(join(root, 'steward', 'stage.lock', 'pid'), '99999999');
    expect(await runStewardStageCommand('sync', { root, runStage: async () => {}, deliverAlert: text => { alerts.push(text); throw new Error('delivery failed'); } })).toBe(0);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('마지막 triage · killed or timed out: triage');
    expect(readFailureStreak(root).consecutive).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('steward config parses team, shadow mode and role caps', () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-config-'));
  const path = join(root, 'config.json');
  try {
    writeFileSync(path, JSON.stringify({ loops: { steward: { linearTeam: 'ELA', mode: 'shadow', budget: 3, roles: { builder: { maxConcurrent: 2 } } } } }));
    expect(buildUserConfig(path).loops?.steward).toEqual({ linearTeam: 'ELA', mode: 'shadow', budget: 3, roles: { builder: { maxConcurrent: 2 } } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('steward launch config preserves legacy live without mode, while missing mode and launch default to shadow', () => {
  const dir = mkdtempSync(join(tmpdir(), 'steward-launch-config-'));
  const path = join(dir, 'config.json');
  try {
    writeFileSync(path, JSON.stringify({ loops: { steward: { launch: 'live', maxParallel: 5, podPool: 'team@host:4' } } }));
    expect(buildUserConfig(path).loops?.steward).toMatchObject({ mode: 'live', launch: 'live', maxParallel: 5, podPool: 'team@host:4' });
    writeFileSync(path, JSON.stringify({ loops: { steward: {} } }));
    expect(buildUserConfig(path).loops?.steward?.mode).toBe('shadow');
    writeFileSync(path, JSON.stringify({ loops: { steward: { launch: 'off', maxParallel: -1, podPool: '' } } }));
    const off = buildUserConfig(path).loops?.steward;
    expect(off).toMatchObject({ mode: 'off', launch: 'off' });
    writeFileSync(path, JSON.stringify({ loops: { steward: { mode: 'shadow', launch: 'off' } } }));
    expect(buildUserConfig(path).loops?.steward).toMatchObject({ mode: 'shadow', launch: 'off' });
    // Invalid overrides stay absent; launch.ts applies maxParallel 3 · pool-msb1@msb1:8.
    expect(off?.maxParallel).toBeUndefined();
    expect(off?.podPool).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('LLM decisions emit route/escalate and mandatory HITL for paid sale', async () => {
  const events: unknown[] = [];
  const result = await triageIssues(issues, async issue => ({ rung: 4, dependsOn: issue.ref === 'two' ? ['ELA-1'] : [], priority: 2, why: 'needs work' }), event => { events.push(event); return true; });
  expect(result.map(d => d.rung)).toEqual([4, 'hitl']);
  expect(result[1]?.hitlReason).toBe('money');
  expect(events.map((e: any) => [e.kind, e.refs.issue])).toEqual([['ROUTE', 'ELA-1'], ['ESCALATE', 'ELA-2']]);
});

test('triage and schedule emit one structured decision per fresh judgment and scheduled row without changing results', async () => {
  const recorded: Array<{ category: string; event: string; data: unknown }> = [];
  const off = debug.registerSink({ name: 'steward-decision-test', emit: record => {
    if (record.event === 'decision' && record.category.startsWith('steward.')) {
      const { kind, target, wouldAct } = record.data as { kind: string; target: string; wouldAct: boolean };
      recorded.push({ category: record.category, event: record.event, data: { kind, target, wouldAct } });
    }
  } });
  const root = mkdtempSync(join(tmpdir(), 'steward-observation-'));
  try {
    const judged = await triageIssues(issues, async () => ({ rung: 4, dependsOn: [], priority: 2, why: 'work' }), () => true);
    expect(recorded.filter(row => row.category === 'steward.triage').map(row => row.data)).toEqual([
      { kind: '4', target: 'ELA-1', wouldAct: false },
      { kind: 'hitl', target: 'ELA-2', wouldAct: false },
    ]);
    mkdirSync(join(root, 'steward'));
    writeFileSync(join(root, 'steward', 'triage.json'), JSON.stringify(judged));
    await runStewardStage('schedule', { root, getSecret: async () => 'key', launchSettings: { mode: 'shadow' } });
    const scheduled = JSON.parse(readFileSync(join(root, 'steward', 'schedule.json'), 'utf8'));
    expect(scheduled).toEqual(scheduleTriage(judged));
    expect(recorded.filter(row => row.category === 'steward.schedule').map(row => row.data)).toEqual(
      scheduled.map((row: { disposition: string; issue: string }) => ({ kind: row.disposition, target: row.issue, wouldAct: false })));
  } finally { off(); rmSync(root, { recursive: true, force: true }); }
});

test('failed standalone sink registration still runs triage and schedule with unchanged decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-sink-registration-failure-'));
  const dir = join(root, 'steward');
  const judged: string[] = [];
  const decisions: string[] = [];
  const deps = { root, getSecret: async () => 'key', launchSettings: { mode: 'shadow' as const },
    judge: async (issue: TriageIssue) => { judged.push(issue.identifier); return { rung: 4, dependsOn: [], priority: 2, why: 'work' }; },
    decide: (event: { kind: string }) => { decisions.push(event.kind); return true; } };
  let attempts = 0;
  const failedRegistration = async () => { attempts++; throw new Error('sink unavailable'); };
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(issues));
    expect(await runStewardNodeCommand('triage', deps, failedRegistration)).toBe(0);
    expect(judged).toEqual(['ELA-1', 'ELA-2']);
    expect(decisions).toEqual(['ROUTE', 'ESCALATE']);
    const rows = JSON.parse(readFileSync(join(dir, 'triage.json'), 'utf8')) as TriageDecision[];
    expect(rows.map(row => row.rung)).toEqual([4, 'hitl']);
    expect(await runStewardNodeCommand('schedule', deps, failedRegistration)).toBe(0);
    expect(attempts).toBe(2);
    expect(JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8'))).toEqual(scheduleTriage(rows));
    expect(readFailureStreak(root).consecutive).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed decision observation does not change triage or scheduling', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-observation-failure-'));
  const log = debug.log;
  const events: string[] = [];
  try {
    debug.log = (category, event, data, opts) => {
      if ((category === 'steward.triage' || category === 'steward.schedule') && event === 'decision') throw new Error('log sink unavailable');
      return log.call(debug, category, event, data, opts);
    };
    const judged = await triageIssues(issues, async () => ({ rung: 4, dependsOn: [], priority: 2, why: 'work' }), event => { events.push(event.kind); return true; });
    expect(judged.map(row => row.rung)).toEqual([4, 'hitl']);
    expect(events).toEqual(['ROUTE', 'ESCALATE']);
    mkdirSync(join(root, 'steward'));
    writeFileSync(join(root, 'steward', 'triage.json'), JSON.stringify(judged));
    await runStewardStage('schedule', { root, getSecret: async () => 'key', launchSettings: { mode: 'shadow' } });
    expect(JSON.parse(readFileSync(join(root, 'steward', 'schedule.json'), 'utf8'))).toEqual(scheduleTriage(judged));
  } finally { debug.log = log; rmSync(root, { recursive: true, force: true }); }
});

test('dependencies precede dependents, caps and budget wait, unsafe decisions never auto-approve', () => {
  const decisions: TriageDecision[] = [
    { issue: 'ELA-2', rung: 4, dependsOn: ['ELA-1'], priority: 1, why: 'downstream', role: 'builder', cost: 1 },
    { issue: 'ELA-1', rung: 4, dependsOn: [], priority: 2, why: 'upstream', role: 'builder', cost: 1 },
    { issue: 'ELA-3', rung: 'hitl', hitlReason: 'public', dependsOn: [], priority: 0, why: 'publish' },
  ];
  expect(scheduleTriage(decisions, { budget: 1, roles: { builder: { maxConcurrent: 1 } } }).map(d => [d.issue, d.disposition]))
    .toEqual([['ELA-3', 'hitl'], ['ELA-1', 'now'], ['ELA-2', 'wait']]);
  expect(scheduleTriage(decisions, { budget: 10 }).find(row => row.issue === 'ELA-2')?.disposition).toBe('wait');
  expect(scheduleTriage(decisions, { budget: 10 }, {}, new Set(['ELA-1'])).find(row => row.issue === 'ELA-2')?.disposition).toBe('now');
});

test('LLM HITL reason cannot be downgraded to an executable rung', async () => {
  const [decision] = await triageIssues([{ identifier: 'ELA-9', ref: 'id-9', title: 'Review contract', body: '' }],
    async () => ({ rung: 2, dependsOn: [], priority: 1, why: 'requires human decision', hitlReason: 'money' }), () => true);
  expect(decision?.rung).toBe('hitl');
  expect(scheduleTriage([decision!])[0]?.disposition).toBe('hitl');
});

test('money, public, security and irreversible cases cannot be auto-approved', async () => {
  for (const [title, reason] of [
    ['유료 판매 시점', 'money'], ['저장소 공개 전환', 'public'],
    ['키 교체', 'security'], ['영구 삭제', 'irreversible'],
    ['돈이 걸린 결정', 'money'], ['보안 승인', 'security'], ['비가역 조치', 'irreversible'],
  ] as const) {
    const [decision] = await triageIssues([{ identifier: 'ELA-5', ref: 'id-5', title, body: '' }],
      async () => ({ rung: 1, dependsOn: [], priority: 1, why: 'agent requested execution' }), () => true);
    expect(decision?.hitlReason).toBe(reason);
    expect(scheduleTriage([decision!])[0]?.disposition).toBe('hitl');
  }
});

test('deadline-carried routing is HITL in the following schedule, never current executable routing', async () => {
  const prior = { issue: issues[0]!.identifier, rung: 4 as const, dependsOn: [], priority: 1, why: 'old route',
    inputHash: triageInputHash(issues[0]!, issues.slice(0, 1)) };
  const changed = [{ ...issues[0]!, body: 'changed' }];
  const { decisions } = await triageWithinBudget({ issues: changed, previous: [prior], deadlineMs: 0,
    judge: async () => { throw new Error('must not start'); } });
  const persisted = JSON.parse(JSON.stringify(decisions)) as TriageDecision[];
  expect(persisted[0]?.rung).toBe(4);
  expect(persisted[0]?.deferred).toBe(true);
  expect(scheduleTriage(persisted)[0]?.disposition).toBe('hitl');
  expect(scheduleTriage([{ ...prior, deferred: undefined }])[0]?.disposition).toBe('now');
});

test('triageIssues emits ESCALATE for newly deferred HITL but not for carried routing', async () => {
  const originalNow = Date.now;
  let ticks = 0;
  const events: Array<{ kind: string; what: string }> = [];
  const prior = { issue: issues[0]!.identifier, rung: 4 as const, dependsOn: [], priority: 1, why: 'old route',
    inputHash: triageInputHash(issues[0]!, issues) };
  try {
    Date.now = () => ticks++ === 0 ? 0 : 240_000;
    const decisions = await triageIssues([{ ...issues[0]!, body: 'changed' }, issues[1]!],
      async () => { throw new Error('must not start'); }, event => { events.push(event); return true; }, undefined, [prior]);
    expect(decisions.map(row => row.deferred)).toEqual([true, true]);
    expect(events.map(event => [event.kind, event.what])).toEqual([['ESCALATE', 'ELA-2']]);
  } finally { Date.now = originalNow; }
});

test('schedule stage blocks stale routing persisted by a deadline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-deferred-schedule-'));
  try {
    const dir = join(root, 'steward');
    mkdirSync(dir);
    const prior = { issue: issues[0]!.identifier, rung: 4 as const, dependsOn: [], priority: 1, why: 'old route',
      inputHash: triageInputHash(issues[0]!, issues.slice(0, 1)) };
    const { decisions } = await triageWithinBudget({ issues: [{ ...issues[0]!, body: 'changed' }], previous: [prior], deadlineMs: 0,
      judge: async () => { throw new Error('must not start'); } });
    writeFileSync(join(dir, 'triage.json'), JSON.stringify(decisions));
    await runStewardStage('schedule', { root, getSecret: async () => 'key' });
    const rows = JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8')) as Array<{ issue: string; disposition: string }>;
    expect(rows).toEqual([{ ...decisions[0], disposition: 'hitl' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a cyclic dependency never schedules either issue now', () => {
  const rows = scheduleTriage([
    { issue: 'ELA-1', rung: 4, dependsOn: ['ELA-2'], priority: 1, why: 'one' },
    { issue: 'ELA-2', rung: 4, dependsOn: ['ELA-1'], priority: 2, why: 'two' },
  ]);
  expect(rows.map(row => row.disposition)).toEqual(['wait', 'wait']);
});

test('22 sample summaries flow through fake LLM triage; unknown hand distribution stays unmeasured', async () => {
  const lines = readFileSync('docs/goal-context/steward-directives-2026-09-28.md', 'utf8').split('\n');
  const summaries = lines.filter(line => /^\| (?:[1-9]|1[0-9]|2[0-2]) \|/.test(line)).map((line, index) => ({
    identifier: `ELA-${index + 1}`, ref: String(index + 1), title: line.split('|')[2]!.trim(), body: '',
  }));
  const decisions = await triageIssues(summaries, async () => ({ rung: 4, dependsOn: [], priority: 2, why: 'fake judgment' }), () => true);
  const scheduled = scheduleTriage(decisions);
  expect(scheduled).toHaveLength(22);
  expect(scheduled.filter(row => row.disposition === 'hitl').map(row => row.issue)).toEqual(['ELA-20', 'ELA-4', 'ELA-6']);
  expect(scheduled.every(row => row.rung !== 'hitl' || row.disposition === 'hitl')).toBe(true);
  for (const [index, issue] of summaries.entries()) {
    const row = scheduled.find(item => item.issue === issue.identifier)!;
    const fields = lines.filter(line => /^\| (?:[1-9]|1[0-9]|2[0-2]) \|/.test(line))[index]!.split('|');
    expect(fields[2]?.trim()).toBe(issue.title);
    expect(fields[4]?.trim()).toBe('미확인');
    expect(fields[5]?.trim()).toBe('판정 불가');
    if (row.rung === 'hitl') expect(row.disposition).toBe('hitl');
  }
});

test('22 sample directives through fake Linear and observe report create 22 cards with both sections', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-sample-cards-'));
  const lines = readFileSync('docs/goal-context/steward-directives-2026-09-28.md', 'utf8').split('\n');
  const summaries = lines.filter(line => /^\| (?:[1-9]|1[0-9]|2[0-2]) \|/.test(line)).map((line, index) => ({
    identifier: `ELA-${index + 1}`, ref: `fake-${index + 1}`, title: line.split('|')[2]!.trim(), body: '',
  }));
  const calls: string[] = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    calls.push(query);
    if (query.includes('issues(')) return Response.json({ data: { issues: {
      nodes: summaries.map(item => ({ id: item.ref, identifier: item.identifier, title: item.title, description: item.body, url: '', priority: 2, updatedAt: '2026-09-28T00:00:00Z', state: { type: 'started' } })),
      pageInfo: { hasNextPage: false, endCursor: null },
    } } });
    if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
    throw new Error(`unexpected Linear query: ${query}`);
  }) as typeof fetch;
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key', judge: async () => ({ rung: 4, dependsOn: [], priority: 2, why: 'fake judgment' }),
    decide: () => true, sendDigest: async () => {}, now: () => new Date('2026-09-28T00:00:00Z') };
  try {
    for (const stage of ['sync', 'triage', 'schedule', 'report'] as const) await runStewardStage(stage, deps);
    const store = new CardStore(root);
    try {
      const cards = store.listCards();
      expect(cards).toHaveLength(22);
      expect(cards.every(card => card.sections.some(section => section.key.startsWith('intake:')) && card.sections.some(section => section.key.startsWith('triage:')))).toBe(true);
      expect(cards.filter(card => card.sections.some(section => section.key.startsWith('launch:')))).toHaveLength(3);
      expect(cards.filter(card => card.sections.some(section => section.key.startsWith('hitl:')))).toHaveLength(3);
      expect(cards.filter(card => card.sections.some(section => section.key.startsWith('triage:') && JSON.parse(section.content).disposition === 'hitl'))).toHaveLength(3);
    } finally { store.close(); }
    expect(calls.filter(query => query.includes('commentCreate('))).toHaveLength(22);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('schedule → report: live pod runs yield one landing digest with source, title and PR, without repeating', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-landing-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const runId = 'run-12345678-1234-1234-1234-123456789abc';
  const messages: string[] = [];
  const calls: string[][] = [];
  const one = [{ ...issues[0]!, title: 'Landing request', body: 'Implement it\n출처: pwa' }];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
    throw new Error(`unexpected query: ${query}`);
  }) as typeof fetch;
  const deps = { root, getSecret: async () => 'key', fetch: fetchFn, launchSettings: { mode: 'live' as const },
    launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
    launchSeat: testLaunchSeat, spawnLaunch: (args: string[], log: string) => { calls.push(args); writeFileSync(log, `starting ${runId}`); return { pid: 99999999 }; },
    launchCommand: (args: string[]) => args.includes('budget') ? { exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }
      : { exitCode: 0, stdout: [{ event: 'pr-opened', data: { number: 77 } }, { event: 'merged', data: { number: 77, merged: true } }, { event: 'run-status', data: { runStatus: 'completed' } }].map(event => JSON.stringify(event)).join('\n') },
    sendDigest: async (text: string) => { messages.push(text); } };
  try {
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(one));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: one[0]!.identifier, rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    await runStewardStage('schedule', deps);
    expect(calls).toHaveLength(1);
    expect(readLaunchLedger(root).launches['ELA-1']?.runId).toBe(runId);
    await runStewardStage('report', deps);
    await runStewardStage('report', deps);
    expect(messages.filter(text => text.includes('PR 77'))).toEqual(['pwa · Landing request · PR 77 · merged']);
    const store = new CardStore(root);
    try {
      const card = store.listCards()[0]!;
      expect(card.sections.map(section => section.key.split(':')[0])).toEqual(['launch', 'intake', 'triage', 'outcome']);
    } finally { store.close(); }
    expect(readLaunchLedger(root).launches['ELA-1']?.reported).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('report waits for a completed run with an open PR, then sends its merge once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-delayed-merge-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const messages: string[] = [];
  const events: Array<{ event: string; data: { number?: number; runStatus?: string; merged?: boolean } }> = [
    { event: 'pr-opened', data: { number: 91 } },
    { event: 'run-status', data: { runStatus: 'completed' } },
  ];
  const one = { ...issues[0]!, title: 'Delayed landing', body: '출처: telegram' };
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
    throw new Error(`unexpected query: ${query}`);
  }) as typeof fetch;
  const deps = { root, getSecret: async () => 'key', fetch: fetchFn, launchSettings: { mode: 'live' as const },
    launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
    launchCommand: () => ({ exitCode: 0, stdout: events.map(event => JSON.stringify(event)).join('\n') }),
    sendDigest: async (text: string) => { messages.push(text); } };
  try {
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([one]));
    writeFileSync(join(dir, 'schedule.json'), JSON.stringify([{ issue: one.identifier, rung: 4, dependsOn: [], priority: 1, why: 'build', disposition: 'now' }]));
    writeFileSync(join(dir, 'launches.json'), JSON.stringify({ launches: { [one.identifier]: {
      issue: one.identifier, title: one.title, source: 'telegram', command: 'say', status: 'launched', runId: 'run-12345678-1234-1234-1234-123456789abc',
    } }, hitl: {} }));
    await runStewardStage('report', deps);
    await runStewardStage('report', deps);
    expect(messages.filter(text => text.includes('PR 91'))).toEqual([]);
    expect(readLaunchLedger(root).launches[one.identifier]).toMatchObject({ status: 'running', awaitingMerge: true });
    expect(readLaunchLedger(root).launches[one.identifier]?.reported).not.toBe(true);
    events.push({ event: 'merged', data: { number: 91, merged: true } });
    await runStewardStage('report', deps);
    await runStewardStage('report', deps);
    expect(messages.filter(text => text.includes('PR 91'))).toEqual(['telegram · Delayed landing · PR 91 · merged']);
    expect(readLaunchLedger(root).launches[one.identifier]).toMatchObject({ status: 'merged', reported: true });
    const store = new CardStore(root);
    try {
      expect(store.listCards()[0]!.sections.filter(section => section.key.startsWith('outcome:'))).toHaveLength(1);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('landing still reaches its card and requester after the issue leaves the current snapshot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-absent-landing-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const runId = 'run-12345678-1234-1234-1234-123456789abc';
  const messages: string[] = [];
  let spawned = 0;
  const one = { ...issues[0]!, title: 'Departed request', body: 'Build it\n출처: tui' };
  const deps = { root, getSecret: async () => 'key', launchSettings: { mode: 'live' as const },
    launchGate: () => ({ action: 'proceed' as const, sameGoalActiveRuns: [], budget: { action: 'proceed' as const, reasons: [] }, reason: 'no confirmed duplicate' }),
    launchSeat: testLaunchSeat, spawnLaunch: (_args: string[], log: string) => { spawned++; writeFileSync(log, `started ${runId}`); return { pid: 99999999 }; },
    launchCommand: (args: string[]) => args.includes('budget') ? { exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }
      : { exitCode: 0, stdout: '{"event":"merged","data":{"number":88,"merged":true}}' },
    sendDigest: async (text: string) => { messages.push(text); } };
  try {
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([one]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: one.identifier, rung: 4, dependsOn: [], priority: 1, why: 'build' }]));
    await runStewardStage('schedule', deps);
    expect(spawned).toBe(1);
    writeFileSync(join(dir, 'issues.json'), '[]');
    await runStewardStage('report', deps);
    await runStewardStage('report', deps);
    expect(messages.filter(text => text.includes('PR 88'))).toEqual(['tui · Departed request · PR 88 · merged']);
    const store = new CardStore(root);
    try {
      const card = store.listCards().find(item => item.goalId === 'linear:ELA-1')!;
      expect(card.sections.map(section => section.key.split(':')[0])).toEqual(['launch', 'outcome']);
    } finally { store.close(); }
    expect(readLaunchLedger(root).launches['ELA-1']?.reported).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a live prior run skips sync and all later stages without overwriting snapshots; dead pid resumes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-overlap-graph-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const context = join(root, 'context.json');
  const previousContext = process.env.ELANOUS_GRAPH_CONTEXT;
  const requests: string[] = [];
  const snapshot = join(dir, 'issues.json');
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push(String(init?.body));
    return Response.json({ data: { issues: { nodes: [{ id: 'fresh', identifier: 'ELA-10', title: 'Fresh', description: '', url: '', priority: 2, updatedAt: '2026-09-28T00:00:00Z', state: { type: 'started' } }], pageInfo: { hasNextPage: false, endCursor: null } } } });
  }) as typeof fetch;
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key' };
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'current' }));
    writeFileSync(snapshot, 'previous snapshot');
    writeFailureStreak(root, { consecutive: 0, lastStage: 'triage', lastReason: '', lastAt: '' });
    writeFileSync(join(dir, 'streak.json'), JSON.stringify({ ...readFailureStreak(root),
      open: { stage: 'triage', startedAt: new Date().toISOString(), pid: process.pid, runId: 'prior' } }));
    expect(await runStewardStageCommand('sync', { root, fetch: fetchFn, getSecret: async () => { throw new Error('skip must not request secret'); } })).toBe(0);
    expect(readFileSync(snapshot, 'utf8')).toBe('previous snapshot');
    expect(readFailureStreak(root).open?.stage).toBe('triage');
    for (const stage of ['triage', 'schedule', 'report'] as const) expect(await runStewardStageCommand(stage, deps)).toBe(0);
    expect(requests).toHaveLength(0);
    expect(readFileSync(snapshot, 'utf8')).toBe('previous snapshot');
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'next' }));
    writeFailureStreak(root, { consecutive: 0, lastStage: 'sync', lastReason: '', lastAt: '' });
    writeFileSync(join(dir, 'streak.json'), JSON.stringify({ ...readFailureStreak(root),
      open: { stage: 'triage', startedAt: new Date().toISOString(), pid: 99999999, runId: 'prior' } }));
    expect(await runStewardStageCommand('sync', deps)).toBe(0);
    expect(requests).toHaveLength(1);
    expect(readFileSync(snapshot, 'utf8')).toContain('ELA-10');
  } finally {
    if (previousContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previousContext;
    rmSync(root, { recursive: true, force: true });
  }
});

test('without graph context, skipped sync prevents every following stage and a dead pid resumes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-overlap-no-graph-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const previousContext = process.env.ELANOUS_GRAPH_CONTEXT;
  const snapshot = join(dir, 'issues.json');
  const child = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore' });
  const requests: string[] = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push(String(init?.body));
    return Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
  }) as typeof fetch;
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key' };
  try {
    delete process.env.ELANOUS_GRAPH_CONTEXT;
    writeFileSync(snapshot, 'unchanged');
    writeFileSync(join(dir, 'triage.json'), 'unchanged');
    writeFileSync(join(dir, 'schedule.json'), 'unchanged');
    writeFileSync(join(dir, 'streak.json'), JSON.stringify({ ...readFailureStreak(root),
      open: { stage: 'report', startedAt: new Date().toISOString(), pid: child.pid } }));
    expect(await runStewardStageCommand('sync', deps)).toBe(0);
    for (const stage of ['triage', 'schedule', 'report'] as const) expect(await runStewardStageCommand(stage, deps)).toBe(0);
    expect(requests).toHaveLength(0);
    for (const file of ['issues.json', 'triage.json', 'schedule.json']) expect(readFileSync(join(dir, file), 'utf8')).toBe('unchanged');
    expect(readFailureStreak(root).open?.stage).toBe('report');
    expect(existsSync(join(dir, 'skipped-no-context.json'))).toBe(true);
    child.kill();
    await child.exited;
    expect(await runStewardStageCommand('sync', deps)).toBe(0);
    expect(requests).toHaveLength(1);
    expect(existsSync(join(dir, 'skipped-no-context.json'))).toBe(false);
    expect(readFileSync(snapshot, 'utf8')).toBe('[]');
  } finally {
    child.kill(); await child.exited;
    if (previousContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previousContext;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a same-run overlap skips only the losing sync — the run\'s own later stages still run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-same-run-overlap-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const context = join(root, 'context.json');
  const previousContext = process.env.ELANOUS_GRAPH_CONTEXT;
  const child = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore' });
  let ran = false;
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = context;
    writeFileSync(context, JSON.stringify({ graphId: 'steward', runId: 'same' }));
    writeFileSync(join(dir, 'issues.json'), 'unchanged');
    writeFileSync(join(dir, 'streak.json'), JSON.stringify({ ...readFailureStreak(root),
      open: { stage: 'triage', startedAt: new Date().toISOString(), pid: child.pid, runId: 'same' } }));
    let syncRan = false;
    expect(await runStewardStageCommand('sync', { root, runStage: async () => { syncRan = true; } })).toBe(0);
    expect(syncRan).toBe(false);
    expect(readFileSync(join(dir, 'issues.json'), 'utf8')).toBe('unchanged');
    // No shared skip marker from a same-run loser, so the winner's triage is not skipped (review must-fix).
    expect(existsSync(join(dir, 'skipped-same.json'))).toBe(false);
    expect(await runStewardStageCommand('triage', { root, runStage: async () => { ran = true; } })).toBe(0);
    expect(ran).toBe(true);
  } finally {
    child.kill(); await child.exited;
    if (previousContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
    else process.env.ELANOUS_GRAPH_CONTEXT = previousContext;
    rmSync(root, { recursive: true, force: true });
  }
});

test('five dependency states are fetched in exactly one Linear request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-batch-deps-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const calls: Array<{ query: string; variables: { ids: string[] } }> = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { query: string; variables: { ids: string[] } };
    calls.push(request);
    return Response.json({ data: { issues: { nodes: request.variables.ids.map((identifier, index) => ({ identifier, state: { type: index < 4 ? 'completed' : 'started' } })), pageInfo: { hasNextPage: false, endCursor: null } } } });
  }) as typeof fetch;
  try {
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([{ issue: 'ELA-0', rung: 4, dependsOn: Array.from({ length: 5 }, (_, n) => `ELA-${n + 1}`), priority: 1, why: 'depends' }]));
    await runStewardStage('schedule', { root, fetch: fetchFn, getSecret: async () => 'key' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.variables.ids).toHaveLength(5);
    expect(JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8'))[0].disposition).toBe('wait');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('more than 250 dependencies are fetched in bounded Linear batches with paginated results', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-large-deps-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const dependencies = Array.from({ length: 502 }, (_, n) => `ELA-${n + 1}`);
  const calls: Array<{ ids: string[]; after: string | null }> = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { variables: { ids: string[]; after: string | null } };
    const { ids, after } = request.variables;
    calls.push({ ids, after });
    const start = after === null ? 0 : Number(after);
    const end = Math.min(start + 125, ids.length);
    return Response.json({ data: { issues: { nodes: ids.slice(start, end).map(identifier => ({ identifier, state: { type: 'completed' } })),
      pageInfo: { hasNextPage: end < ids.length, endCursor: end < ids.length ? String(end) : null } } } });
  }) as typeof fetch;
  try {
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([
      { issue: 'ELA-0', rung: 4, dependsOn: dependencies, priority: 1, why: 'depends' },
    ]));
    await runStewardStage('schedule', { root, fetch: fetchFn, getSecret: async () => 'key' });
    expect(calls.map(call => [call.ids.length, call.after])).toEqual([[250, null], [250, '125'], [250, null], [250, '125'], [2, null]]);
    expect(JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8'))[0].disposition).toBe('now');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('schedule stage checks completed Linear dependencies read-only before releasing a dependent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-dependency-'));
  const calls: string[] = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    calls.push(query);
    if (query.includes('filter:{id:{in:')) return Response.json({ data: { issues: { nodes: [{ identifier: 'ELA-2', state: { type: 'completed' } }], pageInfo: { hasNextPage: false, endCursor: null } } } });
    if (query.includes('issues(')) return Response.json({ data: { issues: { nodes: issues.map(i => ({ id: i.ref, identifier: i.identifier, title: i.title, description: i.body, url: '', priority: 2, updatedAt: '2026-09-28T00:00:00Z', state: { type: 'started' } })), pageInfo: { hasNextPage: false, endCursor: null } } } });
    throw new Error('unexpected mutation');
  }) as typeof fetch;
  const deps = { root, fetch: fetchFn, getSecret: async () => 'key', judge: async (issue: TriageIssue) => ({ rung: 4, dependsOn: issue.identifier === 'ELA-1' ? ['ELA-2'] : [], priority: 2, why: 'depends' }), decide: () => true };
  try {
    for (const stage of ['sync', 'triage', 'schedule'] as const) await runStewardStage(stage, deps);
    const rows = JSON.parse(readFileSync(join(root, 'steward', 'schedule.json'), 'utf8')) as Array<{ issue: string; disposition: string }>;
    expect(rows.find(row => row.issue === 'ELA-1')?.disposition).toBe('now');
    expect(calls.filter(query => query.includes('filter:{id:{in:'))).toHaveLength(1);
    // Linear IssueFilter has no `identifier` field — that query was HTTP 400 in production (10-02).
    expect(calls.some(query => query.includes('identifier:{in:'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('steward report sends its daily digest through the operational kind, never the trading digest kind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-ops-digest-'));
  const dir = join(root, 'steward');
  const sent: Array<{ text: string; kind: string }> = [];
  const previous = process.env.SEND_VIA_ELANOUS;
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), '[]');
    writeFileSync(join(dir, 'schedule.json'), '[]');
    process.env.SEND_VIA_ELANOUS = '1';
    setInProcessOutbound(async (text, kind) => { sent.push({ text, kind }); return true; });
    await runStewardStage('report', { root, getSecret: async () => 'key', now: () => new Date('2026-10-04T00:00:00Z') });
    expect(sent).toEqual([{ text: '스튜어드 2026-10-04: ', kind: 'ops-report' }]);
    const kinds = sent.map(message => message.kind);
    expect(DEFAULT_KIND_ROLES[kinds[0]!]).toBe('system');
    expect(isTradingKind(kinds[0])).toBe(false);
    expect(isTradingKind('digest')).toBe(true);
  } finally {
    setInProcessOutbound(null);
    if (previous === undefined) delete process.env.SEND_VIA_ELANOUS;
    else process.env.SEND_VIA_ELANOUS = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('card write failure warns and does not block observe report, comments or digest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-card-failure-'));
  const warnings: string[] = [];
  const calls: string[] = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    calls.push(query);
    if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
    throw new Error('unexpected request');
  }) as typeof fetch;
  const digests: string[] = [];
  try {
    const dir = join(root, 'steward');
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(issues));
    writeFileSync(join(dir, 'schedule.json'), JSON.stringify(scheduleTriage([{ issue: 'ELA-1', rung: 4, dependsOn: [], priority: 1, why: 'needs work' }])));
    await runStewardStage('report', { root, fetch: fetchFn, getSecret: async () => 'key',
      cardStore: { createCard: () => { throw new Error('disk unavailable'); }, appendSection: () => { throw new Error('unexpected'); }, close: () => {} },
      warn: message => warnings.push(message), sendDigest: async text => { digests.push(text); }, now: () => new Date('2026-09-28T00:00:00Z') });
    expect(warnings).toEqual(['steward report: card write failed: disk unavailable']);
    expect(calls.filter(query => query.includes('commentCreate('))).toHaveLength(1);
    expect(digests).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('observe stages only fetch, judge, schedule and comment; no task spawn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-test-'));
  const calls: string[] = [];
  const fetchFn = async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    calls.push(query);
    if (query.includes('issues(')) return Response.json({ data: { issues: { nodes: issues.map(i => ({ id: i.ref, identifier: i.identifier, title: i.title, description: i.body, url: '', priority: 2, updatedAt: '2026-09-28T00:00:00Z', state: { type: 'started' } })), pageInfo: { hasNextPage: false, endCursor: null } } } });
    if (query.includes('commentCreate(')) return Response.json({ data: { commentCreate: { success: true } } });
    throw new Error('unexpected mutation');
  };
  const digest: string[] = [];
  const deps = { root, fetch: fetchFn as typeof fetch, getSecret: async () => 'private-token',
    judge: async () => ({ rung: 4, dependsOn: [], priority: 2, why: 'investigate' }),
    decide: () => true, sendDigest: async (text: string) => { digest.push(text); }, now: () => new Date('2026-09-28T00:00:00Z') };
  try {
    for (const stage of ['sync', 'triage', 'schedule', 'report', 'report'] as const) await runStewardStage(stage, deps);
    expect(calls.filter(q => q.includes('commentCreate('))).toHaveLength(2);
    expect(digest).toHaveLength(1);
    const store = new CardStore(root);
    try {
      const cards = store.listCards();
      expect(cards).toHaveLength(2);
      expect(cards.every(card => card.sections.length >= 2 && card.sections.every(section => section.owner === 'steward'))).toBe(true);
    } finally { store.close(); }
    expect(calls.every(q => q.includes('issues(') || q.includes('commentCreate('))).toBe(true);
    expect(readFileSync(join(root, 'steward', 'schedule.json'), 'utf8')).not.toContain('private-token');
    for (const file of ['issues.json', 'triage.json', 'schedule.json', 'observe.json']) {
      expect(readFileSync(join(root, 'steward', file), 'utf8')).not.toContain('private-token');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a HITL judgment without one of the four named reasons stays HITL as other instead of failing the stage', async () => {
  const quiet = [{ identifier: 'ELA-12', ref: 'twelve', title: '문서 방향 결정', body: '' }];
  const result = await triageIssues(quiet, async () => ({ rung: 'hitl', dependsOn: [], priority: 1, why: '방향을 사람이 정해야 한다', hitlReason: null }), () => true);
  expect(result).toHaveLength(1);
  expect(result[0]?.rung).toBe('hitl');
  expect(result[0]?.hitlReason).toBe('other');
});

test('one malformed judgment goes to a human and the other issues are still triaged', async () => {
  const both: TriageIssue[] = [
    { identifier: 'ELA-20', ref: 'a', title: '기반 정리', body: '' },
    { identifier: 'ELA-21', ref: 'b', title: '셸 한 줄', body: '' },
  ];
  const result = await triageIssues(both, async (issue) => issue.identifier === 'ELA-20'
    ? 'not json'
    : { rung: 1, dependsOn: [], priority: 2, why: 'shell' }, () => true);
  expect(result.map((d) => [d.issue, d.rung, d.hitlReason ?? null])).toEqual([['ELA-20', 'hitl', 'other'], ['ELA-21', 1, null]]);
});

test('a malformed judgment is retried by the triage stage after recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-triage-retry-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
  let calls = 0;
  let fail = true;
  try {
    const deps = { root, getSecret: async () => 'key', judge: async () => {
      calls++;
      return fail ? 'not json' : { rung: 4, dependsOn: [], priority: 2, why: 'recovered' };
    }, decide: () => true };
    await runStewardStage('triage', deps);
    const path = join(dir, 'triage.json');
    const failed = JSON.parse(readFileSync(path, 'utf8')) as TriageDecision[];
    expect(failed[0]?.why).toBe('triage judgment unavailable — human review');
    fail = false;
    await runStewardStage('triage', deps);
    expect(calls).toBe(2);
    const recovered = JSON.parse(readFileSync(path, 'utf8')) as TriageDecision[];
    expect(recovered[0]?.rung).toBe(4);
    await runStewardStage('triage', deps);
    expect(calls).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('triage stage rejudges ELA-0 when its injected judge reads a changed ELA-1 body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-triage-context-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const path = join(dir, 'issues.json');
  const pair: TriageIssue[] = [
    { identifier: 'ELA-0', ref: 'zero', title: 'Route', body: 'unchanged' },
    { identifier: 'ELA-1', ref: 'one', title: 'Context', body: 'tech' },
  ];
  const judged: string[] = [];
  const deps = { root, getSecret: async () => 'key', decide: () => true,
    judge: async (issue: TriageIssue, all: TriageIssue[]) => {
      judged.push(issue.identifier);
      return { rung: 4, dependsOn: [], priority: 2,
        why: issue.identifier === 'ELA-0' ? `routed by ${all[1]!.body}` : 'independent' };
    } };
  try {
    writeFileSync(path, JSON.stringify(pair));
    await runStewardStage('triage', deps);
    const first = JSON.parse(readFileSync(join(dir, 'triage.json'), 'utf8')) as Array<TriageDecision & { contextInputs?: string[] }>;
    expect(first[0]?.contextInputs).toEqual(['ELA-1']);
    expect(first[1]?.contextInputs).toBeUndefined();
    judged.length = 0;
    writeFileSync(path, JSON.stringify([pair[0], { ...pair[1]!, body: 'content' }]));
    await runStewardStage('triage', deps);
    const second = JSON.parse(readFileSync(join(dir, 'triage.json'), 'utf8')) as TriageDecision[];
    expect(judged).toEqual(['ELA-0', 'ELA-1']);
    expect(second[0]?.why).toBe('routed by content');
    judged.length = 0;
    await runStewardStage('triage', deps);
    expect(judged).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('triage stage treats corrupt previous JSON as empty and only emits newly judged decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-triage-cache-'));
  const dir = join(root, 'steward');
  mkdirSync(dir);
  const path = join(dir, 'triage.json');
  const judged: string[] = [];
  const events: unknown[] = [];
  const deps = { root, getSecret: async () => 'key', judge: async (issue: TriageIssue) => {
    judged.push(issue.identifier);
    return { rung: 4, dependsOn: [], priority: 2, why: 'new judgment' };
  }, decide: (event: any) => { events.push(event); return true; } };
  try {
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(issues));
    writeFileSync(path, '{broken');
    await runStewardStage('triage', deps);
    expect(judged).toEqual(['ELA-1', 'ELA-2']);
    expect(events).toHaveLength(2);
    const first = JSON.parse(readFileSync(path, 'utf8')) as Array<TriageDecision & { inputHash: string }>;
    judged.length = 0;
    events.length = 0;
    await runStewardStage('triage', deps);
    expect(judged).toEqual([]);
    expect(events).toHaveLength(0);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(first);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0], { ...issues[1]!, body: 'changed' }]));
    await runStewardStage('triage', deps);
    expect(judged).toEqual(['ELA-2']);
    expect(events).toHaveLength(1);
    judged.length = 0;
    events.length = 0;
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0], { ...issues[1]!, title: 'renamed', body: 'changed' }]));
    await runStewardStage('triage', deps);
    expect(judged).toEqual(['ELA-1', 'ELA-2']);
    expect(events).toHaveLength(2);
    const legacy = first.map(({ inputHash: _hash, ...row }) => row);
    writeFileSync(path, JSON.stringify(legacy));
    judged.length = 0;
    events.length = 0;
    await runStewardStage('triage', deps);
    expect(judged).toEqual(['ELA-1', 'ELA-2']);
    expect(events).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const TRACKS = {
  S: 'COO — release ladder, integration, decisions, handoffs',
  T: 'CMO — content, website, blog, ads, teaser',
  O: 'CTO — tech, harness back half, PRs, review, observability, release loop, intake',
  F: 'front features and channels — PWA, Android, iOS, desktop, messengers, UX',
};

test('owner track: the table reaches the judge, only its keys survive, schedule caps by owner', async () => {
  const fields: Array<[string, string]> = [['ELA-11', 'O'], ['ELA-12', 'T'], ['ELA-13', 'F'], ['ELA-14', 'S']];
  const four: TriageIssue[] = [
    { identifier: 'ELA-11', ref: 'a', title: 'Release gate flakes on shard 7', body: '' },
    { identifier: 'ELA-12', ref: 'b', title: 'Draft the 0.2.5 blog post', body: '' },
    { identifier: 'ELA-13', ref: 'c', title: 'Chat input collapses on a phone', body: '' },
    { identifier: 'ELA-14', ref: 'd', title: 'Cut 0.2.5 and post the checklist', body: '' },
  ];
  const seen: Array<Record<string, string> | undefined> = [];
  const expected = new Map(fields);
  const result = await triageIssues(four, async (issue, _all, tracks) => {
    seen.push(tracks);
    return { rung: 4, dependsOn: [], priority: 1, why: 'fits', owner: expected.get(issue.identifier) };
  }, () => true, TRACKS);
  expect(seen.every(t => t === TRACKS)).toBe(true);
  expect(result.map(d => [d.issue, d.owner])).toEqual(fields);
  const off = await triageIssues(four.slice(0, 1), async () => ({ rung: 4, dependsOn: [], priority: 1, why: 'x', owner: 'Z' }), () => true, TRACKS);
  expect(off[0]?.owner).toBeUndefined();
  const none = await triageIssues(four.slice(0, 1), async () => ({ rung: 4, dependsOn: [], priority: 1, why: 'x', owner: 'O' }), () => true);
  expect(none[0]?.owner).toBeUndefined();
  const scheduled = scheduleTriage([...result, { issue: 'ELA-15', rung: 4, dependsOn: [], priority: 2, why: 'more', owner: 'O' }], { roles: { O: { maxConcurrent: 1 } } });
  expect(scheduled.filter(d => d.owner === 'O').map(d => d.disposition)).toEqual(['now', 'wait']);
});

test('track table prompt lists every key and is empty without a table', () => {
  const text = trackTablePrompt(TRACKS);
  for (const k of Object.keys(TRACKS)) expect(text).toContain(`- ${k}: `);
  expect(text).toContain('"S"|"T"|"O"|"F"');
  expect(trackTablePrompt(undefined)).toBe('');
});

const draftScheduleIssues: TriageIssue[] = [
  { identifier: 'ELA-1', ref: 'wish', title: '새 기능 소원', body: '새 능력 초안' },
  { identifier: 'ELA-2', ref: 'existing', title: '기존 기능 실행', body: '설치된 기능으로 수행' },
];

test('a never-resolving wish draft is carried after its item deadline while an existing capability launches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-draft-timeout-'));
  const dir = join(root, 'steward');
  const carried: Array<{ issue: string; reason: string }> = [];
  const unregister = debug.registerSink({ name: 'steward-draft-timeout', emit: record => {
    if (record.category === 'steward.schedule' && record.event === 'draft-carried') {
      const { issue, reason } = record.data as { issue: string; reason: string };
      carried.push({ issue, reason });
    }
  } });
  const spawned: string[] = [];
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(draftScheduleIssues));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([
      { issue: 'ELA-1', rung: 4, dependsOn: [], priority: 0, why: 'wish', capability: 'new-capability' },
      { issue: 'ELA-2', rung: 4, dependsOn: [], priority: 1, why: 'existing', capability: 'existing-capability' },
    ]));
    await runStewardStage('schedule', { root, getSecret: async () => 'key', launchSettings: { mode: 'live' }, draftItemMs: 50,
      ask: async () => new Promise<never>(() => {}),
      launchCommand: () => ({ exitCode: 0, stdout: '{"outcome":"proceed","reasons":[]}' }),
      launchGate: () => ({ action: 'proceed', sameGoalActiveRuns: [], budget: { action: 'proceed', reasons: [] }, reason: 'no confirmed duplicate' }),
      launchSeat: testLaunchSeat, spawnLaunch: args => { spawned.push(args.at(-1)!); return { pid: 99999999 }; },
    });
    const rows = JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8')) as Array<{ issue: string; disposition: string; deferred?: true }>;
    expect(rows.find(row => row.issue === 'ELA-1')).toMatchObject({ deferred: true, disposition: 'wait' });
    expect(rows.find(row => row.issue === 'ELA-2')?.disposition).toBe('now');
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toContain('기존 기능 실행');
    expect(readLaunchLedger(root).launches['ELA-1']).toBeUndefined();
    expect(readLaunchLedger(root).launches['ELA-2']?.status).toBe('launched');
    expect(carried).toEqual([{ issue: 'ELA-1', reason: 'timeout' }]);
  } finally { unregister(); rmSync(root, { recursive: true, force: true }); }
});

test('a wish draft throwing an ordinary error is carried without rejecting the schedule or blocking an existing row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-draft-error-'));
  const dir = join(root, 'steward');
  const carried: Array<{ issue: string; reason: string }> = [];
  const unregister = debug.registerSink({ name: 'steward-draft-error', emit: record => {
    if (record.category === 'steward.schedule' && record.event === 'draft-carried') {
      const { issue, reason } = record.data as { issue: string; reason: string };
      carried.push({ issue, reason });
    }
  } });
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(draftScheduleIssues));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([
      { issue: 'ELA-1', rung: 4, dependsOn: [], priority: 0, why: 'wish', capability: 'new-capability' },
      { issue: 'ELA-2', rung: 4, dependsOn: [], priority: 1, why: 'existing', capability: 'existing-capability' },
    ]));
    await runStewardStage('schedule', { root, getSecret: async () => 'key', launchSettings: { mode: 'shadow' },
      ask: async () => { throw new Error('draft service failed'); },
      launchSeat: testLaunchSeat, spawnLaunch: () => { throw new Error('shadow spawned'); },
    });
    const rows = JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8')) as Array<{ issue: string; disposition: string; deferred?: true }>;
    expect(rows.find(row => row.issue === 'ELA-1')).toMatchObject({ deferred: true, disposition: 'wait' });
    expect(rows.find(row => row.issue === 'ELA-2')?.disposition).toBe('now');
    expect(readLaunchLedger(root).launches['ELA-1']).toBeUndefined();
    expect(readLaunchLedger(root).launches['ELA-2']?.status).toBe('shadow');
    expect(carried).toEqual([{ issue: 'ELA-1', reason: 'error' }]);
  } finally { unregister(); rmSync(root, { recursive: true, force: true }); }
});

test('invalid wish drafts still go to HITL and memoize the same text instead of being carried', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-draft-invalid-preserved-'));
  const dir = join(root, 'steward');
  let asks = 0;
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([issues[0]]));
    writeFileSync(join(dir, 'triage.json'), JSON.stringify([
      { issue: 'ELA-1', rung: 4, dependsOn: [], priority: 0, why: 'wish', capability: 'new-capability' },
    ]));
    const deps = { root, getSecret: async () => 'key', launchSettings: { mode: 'shadow' as const },
      ask: async () => { asks++; return 'not json'; } };
    await runStewardStage('schedule', deps);
    await runStewardStage('schedule', deps);
    expect(asks).toBe(1);
    const rows = JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8')) as Array<{ rung: string; disposition: string; why: string; deferred?: true }>;
    expect(rows[0]).toMatchObject({ rung: 'hitl', disposition: 'hitl', why: 'working-backwards draft invalid' });
    expect(rows[0]?.deferred).toBeUndefined();
    expect(readLaunchLedger(root).hitl['ELA-1']).toBeDefined();
    expect(readLaunchLedger(root).launches['ELA-1']).toBeUndefined();
    const store = new CardStore(root);
    try { expect(store.listCards()[0]?.sections.some(section => section.key.startsWith('hitl:draft-invalid-'))).toBe(true); }
    finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('schedule stage reproduced from a copied steward state names the first stack line', async () => {
  const prod = join(homedir(), '.elanous', 'steward');
  const root = mkdtempSync(join(tmpdir(), 'steward-schedule-repro-'));
  const dir = join(root, 'steward');
  mkdirSync(dir, { recursive: true });
  const linearCalls: string[] = [];
  const launches: string[] = [];
  const fetchFn = (async () => {
    linearCalls.push('linear');
    return Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
  }) as unknown as typeof fetch;
  const copied = existsSync(join(prod, 'triage.json'));
  try {
    if (copied) cpSync(prod, dir, { recursive: true });
    let cause = 'passed';
    let firstLine = '';
    try {
      await runStewardStage('schedule', {
        root,
        getSecret: async () => 'injected-linear-key',
        fetch: fetchFn,
        launchSettings: { mode: 'shadow' },
        launchCommand: () => { launches.push('command'); throw new Error('real launch'); },
        launchSeat: testLaunchSeat, spawnLaunch: () => { launches.push('spawn'); throw new Error('real spawn'); },
      });
    } catch (error) {
      firstLine = (error instanceof Error ? error.stack ?? error.message : String(error)).split('\n')[0] ?? '';
      cause = error instanceof Error ? error.message : String(error);
    }
    expect(launches).toEqual([]);
    if (!copied) {
      // 못 가름 — 이 시험 우주에 운영 steward 상태(~/.elanous/steward/triage.json)가 없어 최근 40회 실패를 재현할 입력이 없다.
      expect(cause).toMatch(/ENOENT|triage\.json/);
      expect(linearCalls).toEqual([]);
      expect(firstLine.length).toBeGreaterThan(0);
    } else {
      expect(cause).toBe('passed');
      expect(firstLine).toBe('');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config parses steward tracks and drops bad keys or empty descriptions', () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-tracks-'));
  const path = join(root, 'config.json');
  try {
    writeFileSync(path, JSON.stringify({ loops: { steward: { tracks: { ...TRACKS, '9x': 'bad key', E: '  ', G: 3 } } } }));
    expect(buildUserConfig(path).loops?.steward?.tracks).toEqual(TRACKS);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('triage stage supplies liaison owners to judgment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-liaison-'));
  try {
    mkdirSync(join(root, 'steward'));
    writeFileSync(join(root, 'steward', 'issues.json'), JSON.stringify([issues[0]]));
    let table: Record<string, string> | undefined;
    await runStewardStage('triage', {
      root,
      getSecret: async () => 'key',
      judge: async (_issue, _issues, tracks) => {
        table = tracks;
        return { rung: 1, dependsOn: [], priority: 1, why: 'owned', owner: 'UX' };
      },
    });
    expect(table?.UX).toStartWith('표면 계약');
    expect(table?.COS).toStartWith('OP 비서실장');
    expect(table?.['REVIEW-LOOP']).toStartWith('Security review and reviewer assignment');
    expect(JSON.parse(readFileSync(join(root, 'steward', 'triage.json'), 'utf8'))[0].owner).toBe('UX');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
