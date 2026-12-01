/**
 * SCHEDULER-CRON-PORT-ALL — per-bundle E4 simulation + synthetic event verification across all 4 sources:
 *   Bundle 1: `schedule-job` (`schedules.db` rows — crontab & legacy workflow-runtime `run_via='trigger'`)
 *   Bundle 2: `crontab-line` (raw crontab lines outside `schedules.db`, preserving D20/D21 wallclock classes)
 *   Bundle 3: `loop-cron`    (legacy `graphs/*.yaml` direct `loop.trigger.cron` + `# elanous-loop=<id>` bypass lock)
 *   Bundle 4: `session-cron` (`TaskStore` scheduled tasks + in-session `createLoopScheduler` `/loop` crons)
 *
 * Uses real SQLite (`schedules.db`, `graph-trigger-registry.db`, `TaskStore`), real policy SSOT
 * (`graphs/policies/cron-port.yaml`), real `parseGraphTemplateYaml`/`readTriggerDecl`/`registerTrigger`/
 * `promoteTrigger`/`tickTriggers`/`rollbackTrigger`, and synthetic time + event/fact triggers.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { registerScheduledToxTasks, scheduledRunViaById } from '../domains/schedule-migrate.js';
import { TaskStore } from '../task-orchestrator/store.js';
import { createTask, type Task } from '../task-orchestrator/types.js';
import {
  cronPortReceiptsPath,
  inventoryCronSources,
  loadCronPortPolicy,
  parseCronPortPolicy,
  portCronEntries,
  rollbackCronPort,
  type CronPortReceipt,
  type SessionCronEntry,
} from './cron-port.js';
import { createLoopScheduler } from './loop-scheduler.js';
import { setLoopEnabled } from './registry.js';
import type { ConditionProbes } from './trigger-conditions.js';
import type { Facts } from './trigger-facts.js';
import { listTriggers, openTriggerRegistry, tickTriggers, type TriggerTickDeps } from './trigger-registry.js';

const REPO_ROOT = join(import.meta.dir, '..', '..');

let workDir: string;
let rootDir: string;
let stateDir: string;
let seatDir: string;
let scheduleDb: Database;
let triggerDb: Database;
let taskStore: TaskStore;
let clock: Date;
let customFacts: Facts;

function seedScheduleRow(
  db: Database,
  row: {
    id: string;
    name: string;
    cron: string;
    command: string;
    run_via?: string;
    enabled?: number;
    raw?: string;
  },
): void {
  const raw = row.raw ?? `${row.cron} ${row.command}`;
  db.run(
    `INSERT INTO schedule_registry (id, name, source, cron, command, category, enabled, managed_by, raw, run_via)
     VALUES (?, ?, 'crontab', ?, ?, 'monitor', ?, 'elanous', ?, ?)`,
    [row.id, row.name, row.cron, row.command, row.enabled ?? 1, raw, row.run_via ?? 'crontab'],
  );
}

function seedScheduledTask(store: TaskStore, id: string, title: string, scheduleText: string, schedulerJobId?: string): Task {
  const now = clock.getTime();
  const task = createTask(
    {
      title,
      description: `[session-cron] ${title}`,
      goalSlug: 'cron-port-sim',
      status: 'scheduled',
      surface: { kind: 'terminal-pane', spec: { command: `echo ${title}`, visibility: 'llm-only' } },
      scheduleText,
      ...(schedulerJobId ? { schedulerJobId } : {}),
    },
    { id, now },
  );
  store.saveTask(task);
  return task;
}

function emitSyntheticEvent(targetGraphId: string, extra: Record<string, unknown> = {}): void {
  const path = join(stateDir, 'loops', 'cron-port-events.jsonl');
  mkdirSync(join(stateDir, 'loops'), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ at: clock.toISOString(), target: targetGraphId, ready: true, ...extra })}\n`, 'utf8');
}

function makeProbes(): ConditionProbes {
  return {
    now: () => clock,
    watch: async () => null,
    mtimeMs: () => null,
    readJson: () => undefined,
    readLines: (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean) : []),
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
    facts: () => customFacts,
  };
}

function makeTickDeps(firedIds: string[]): TriggerTickDeps {
  return {
    now: () => clock,
    vars: { seatState: seatDir, stateRoot: stateDir },
    probes: makeProbes(),
    postCard: async () => 'card-sim-1',
    scheduleAction: async () => {},
    runGraph: async (decl, input, runId) => {
      firedIds.push(`${decl.graphId}:${input.window}`);
      const goalPath = decl.goal.path.replace('{stateRoot}', stateDir).replace('{seatState}', seatDir);
      mkdirSync(join(stateDir, 'loops', 'cron-port'), { recursive: true });
      appendFileSync(goalPath, `${JSON.stringify({ at: clock.toISOString(), graphId: decl.graphId, runId })}\n`, 'utf8');
      return { status: 'done', runId };
    },
  };
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'cron-port-sim-'));
  rootDir = join(workDir, 'repo');
  stateDir = join(workDir, 'state');
  seatDir = join(workDir, 'seat-state');
  mkdirSync(join(rootDir, 'graphs', 'policies'), { recursive: true });
  mkdirSync(join(rootDir, 'graphs', 'triggers'), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(seatDir, { recursive: true });
  writeFileSync(
    join(rootDir, 'graphs', 'policies', 'cron-port.yaml'),
    readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'cron-port.yaml'), 'utf8'),
    'utf8',
  );
  writeFileSync(
    join(rootDir, 'graphs', 'policies', 'trigger-registry.yaml'),
    readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'trigger-registry.yaml'), 'utf8'),
    'utf8',
  );
  scheduleDb = openSchedulesDb(join(stateDir, 'schedules.db'));
  triggerDb = openTriggerRegistry(stateDir);
  taskStore = new TaskStore({ path: join(stateDir, 'tasks.db') });
  clock = new Date('2026-12-01T09:05:00.000Z');
  customFacts = {};
});

afterEach(() => {
  try { scheduleDb.close(); } catch { /* ignore */ }
  try { triggerDb.close(); } catch { /* ignore */ }
  try { taskStore.close(); } catch { /* ignore */ }
  rmSync(workDir, { recursive: true, force: true });
});

describe('SCHEDULER-CRON-PORT-ALL policy SSOT & 4-source inventory', () => {
  test('loads graphs/policies/cron-port.yaml and rejects malformed versions', () => {
    const policy = loadCronPortPolicy(rootDir);
    expect(policy.version).toBe(1);
    expect(policy.wallclockKeepClasses.map(c => c.id)).toEqual([
      'trigger-tick',
      'guardian-deadman',
      'hq-heartbeat',
      'release-window',
      'backup',
      'human-cadence',
      'market-hours',
    ]);
    expect(() => parseCronPortPolicy('version: 2')).toThrow('version must be 1');
  });

  test('inventories all 4 bundles together, protects wallclock keepers, and dry-run mutates nothing', async () => {
    seedScheduleRow(scheduleDb, {
      id: 'sched-poll-1',
      name: 'stale-pr-poll',
      cron: '*/15 * * * *',
      command: 'bun scripts/stale-pr-poll.ts',
      run_via: 'crontab',
    });
    seedScheduleRow(scheduleDb, {
      id: 'sched-deadman',
      name: 'guardian-deadman',
      cron: '*/5 * * * *',
      command: 'eln guardian deadman --tick',
      run_via: 'crontab',
    });
    const rawCrontab = [
      '# header comment',
      '*/2 * * * * eln loop trigger tick --json # elanous-loop=graph-trigger-tick',
      '*/10 * * * * eln hq heartbeat --json',
      '*/20 * * * * /usr/local/bin/custom-sync.sh --all',
    ].join('\n');
    writeFileSync(
      join(rootDir, 'graphs', 'legacy-sync.yaml'),
      [
        'graph_id: legacy-sync',
        'version: 1',
        'loop:',
        '  title: Legacy Sync Loop',
        '  owner: TC',
        '  trigger:',
        "    cron: '*/15 * * * *'",
        'entry_node: done',
        'terminal_nodes: [done, failed]',
        'nodes:',
        '  - { node_id: done, kind: gate, max_visits: 1 }',
        '  - { node_id: failed, kind: gate, max_visits: 1 }',
        'edges: []',
      ].join('\n'),
      'utf8',
    );
    seedScheduledTask(taskStore, 'task-sess-1', 'session-digest', '*/30 * * * *');
    const sessionCrons: SessionCronEntry[] = [
      { id: 'sc-loop-1', name: 'triage-watch', schedule: '*/5 * * * *', promptOrCommand: '/loop 5m check triage' },
    ];

    const inv = inventoryCronSources({
      root: rootDir,
      scheduleDb,
      triggerDb,
      crontabText: rawCrontab,
      taskStore,
      sessionCrons,
    });

    expect(inv.summary.byBundle).toEqual({
      'schedule-job': 2,
      'crontab-line': 3,
      'loop-cron': 1,
      'session-cron': 2,
    });
    expect(inv.summary.byAction['wallclock-keep']).toBe(3); // guardian-deadman + trigger-tick + hq-heartbeat
    expect(inv.summary.byAction['port-to-condition']).toBe(5);
    expect(inv.summary.remainingLegacyPaths).toBe(5);

    // Dry-run must produce plan receipts without touching files or DBs
    const dry = await portCronEntries({
      root: rootDir,
      stateRoot: stateDir,
      triggerDb,
      scheduleDb,
      taskStore,
      entries: inv.entries,
      dryRun: true,
      now: () => clock,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.ported).toHaveLength(5);
    expect(dry.skipped).toHaveLength(3);
    expect(listTriggers(triggerDb)).toHaveLength(0);
    expect(existsSync(cronPortReceiptsPath(stateDir))).toBe(false);
  });
});

describe('Bundle 1 (schedule-job) — E4 port + synthetic event + rollback', () => {
  test('ports crontab & workflow-runtime schedule rows to condition triggers, retires legacy paths, fires once on synthetic event, and rolls back cleanly', async () => {
    seedScheduleRow(scheduleDb, {
      id: 'job-cron-a',
      name: 'queue-watch',
      cron: '*/15 * * * *',
      command: 'bun scripts/queue-watch.ts',
      run_via: 'crontab',
    });
    seedScheduleRow(scheduleDb, {
      id: 'job-wf-b',
      name: 'digest-sync',
      cron: '0 * * * *',
      command: 'bun scripts/digest-sync.ts',
      run_via: 'trigger',
    });
    seedScheduledTask(taskStore, 'task-linked-b', 'digest-sync', '0 * * * *', 'job-wf-b');

    const removedLines: string[] = [];
    const inv = inventoryCronSources({ root: rootDir, scheduleDb, triggerDb, bundle: 'schedule-job' });
    expect(inv.entries.map(e => e.action)).toEqual(['port-to-condition', 'port-to-condition']);

    const res = await portCronEntries({
      root: rootDir,
      stateRoot: stateDir,
      triggerDb,
      scheduleDb,
      entries: inv.entries,
      dryRun: false,
      now: () => clock,
      vars: { seatState: seatDir, stateRoot: stateDir },
      removeCrontabLine: (raw) => { removedLines.push(raw); return 0; },
    });

    expect(res.ported).toHaveLength(2);
    expect(res.ported.every(r => r.stage === 'live' && r.legacyRemovalRc === 0)).toBe(true);
    expect(removedLines).toHaveLength(2);

    // Legacy schedule_registry rows are disabled & marked run_via='graph-trigger', so workflow-runtime skips them on boot
    const rowsAfter = scheduleDb.query(`SELECT id, enabled, run_via, disabled_reason FROM schedule_registry ORDER BY id`).all() as Array<{
      id: string; enabled: number; run_via: string; disabled_reason: string;
    }>;
    expect(rowsAfter).toEqual([
      { id: 'job-cron-a', enabled: 0, run_via: 'graph-trigger', disabled_reason: 'ported-to-graph-trigger' },
      { id: 'job-wf-b', enabled: 0, run_via: 'graph-trigger', disabled_reason: 'ported-to-graph-trigger' },
    ]);
    const runViaMap = scheduledRunViaById(
      scheduleDb.query(`SELECT * FROM schedule_registry`).all() as Parameters<typeof scheduledRunViaById>[0],
    );
    const bootSweep = registerScheduledToxTasks(taskStore, () => { throw new Error('must not register ported task'); }, (id) => runViaMap.get(id) ?? null);
    expect(bootSweep.registered).toBe(0);
    expect(bootSweep.skippedNotTrigger).toBe(1);

    // Synthetic event verification: no fire before event → fire ONCE after synthetic event → dedupe on repeat tick
    const targetA = res.ported.find(r => r.sourceId === 'job-cron-a')!.graphId;
    const fired: string[] = [];
    const deps = makeTickDeps(fired);
    await tickTriggers(triggerDb, deps);
    expect(fired).toEqual([]);

    emitSyntheticEvent(targetA);
    clock = new Date(clock.getTime() + 6 * 60_000);
    await tickTriggers(triggerDb, deps);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toContain(targetA);

    clock = new Date(clock.getTime() + 6 * 60_000);
    await tickTriggers(triggerDb, deps);
    expect(fired).toHaveLength(1); // edge-triggered dedupe: no second fire for same event

    // Rollback restores legacy schedule first and demotes trigger to shadow
    const rb = await rollbackCronPort({
      stateRoot: stateDir,
      triggerDb,
      scheduleDb,
      graphId: targetA,
      now: () => clock,
      vars: { seatState: seatDir, stateRoot: stateDir },
    });
    expect(rb.stage).toBe('shadow');
    const restored = scheduleDb.query(`SELECT enabled, run_via FROM schedule_registry WHERE id = ?`).get('job-cron-a') as { enabled: number; run_via: string };
    expect(restored).toEqual({ enabled: 1, run_via: 'crontab' });
  });
});

describe('Bundle 2 (crontab-line) — E4 port + compound time∧fact condition + wallclock preservation', () => {
  test('keeps D20/D21 wallclock lines, ports raw crontab line with time+fact condition, removes raw line, fires once on fact flip', async () => {
    const rawCrontab = [
      '*/2 * * * * eln loop trigger tick --json # elanous-loop=graph-trigger-tick',
      '0 3 * * * /usr/local/bin/backup-db.sh',
      '*/10 * * * * /usr/local/bin/sync-release-notes.sh',
    ].join('\n');

    const inv = inventoryCronSources({ root: rootDir, triggerDb, crontabText: rawCrontab, bundle: 'crontab-line' });
    expect(inv.entries).toHaveLength(3);
    expect(inv.entries.filter(e => e.action === 'wallclock-keep')).toHaveLength(2);
    const toPort = inv.entries.filter(e => e.action === 'port-to-condition');
    expect(toPort).toHaveLength(1);

    const removedRaw: string[] = [];
    const res = await portCronEntries({
      root: rootDir,
      stateRoot: stateDir,
      triggerDb,
      entries: inv.entries,
      dryRun: false,
      now: () => clock,
      vars: { seatState: seatDir, stateRoot: stateDir },
      conditionFor: () => ({
        when: {
          all: [
            { time: { after: 'release.cutAt - 1h' } },
            { fact: 'release.published', equals: true },
          ],
        },
        cooldownMin: 5,
        onMaxWait: 'card',
      }),
      removeCrontabLine: (line) => { removedRaw.push(line); return 0; },
    });

    expect(res.ported).toHaveLength(1);
    expect(res.skipped).toHaveLength(2);
    expect(res.ported[0]!.legacyRemovalRc).toBe(0);
    expect(removedRaw).toEqual(['*/10 * * * * /usr/local/bin/sync-release-notes.sh']);

    // Time reached but fact false → 0 fires; fact flips to true → 1 fire → repeat tick → still 1 fire
    const fired: string[] = [];
    const deps = makeTickDeps(fired);
    customFacts = {
      'release.version': '0.4.3',
      'release.cutAt': '2026-12-01T09:30:00.000Z',
      'release.published': false,
    };
    await tickTriggers(triggerDb, deps);
    expect(fired).toEqual([]);

    customFacts = { ...customFacts, 'release.published': true };
    clock = new Date(clock.getTime() + 6 * 60_000);
    await tickTriggers(triggerDb, deps);
    expect(fired).toHaveLength(1);

    clock = new Date(clock.getTime() + 6 * 60_000);
    await tickTriggers(triggerDb, deps);
    expect(fired).toHaveLength(1);
  });
});

describe('Bundle 3 (loop-cron) — E4 port + direct loop cron bypass refusal', () => {
  test('ports legacy loop.trigger.cron graph, removes # elanous-loop crontab, refuses setLoopEnabled(start), and fires on synthetic event', async () => {
    writeFileSync(
      join(rootDir, 'graphs', 'legacy-poll.yaml'),
      [
        'graph_id: legacy-poll',
        'version: 1',
        'loop:',
        '  title: Legacy Poll Loop',
        '  owner: TC',
        '  root: 조율자',
        '  trigger:',
        "    cron: '*/15 * * * *'",
        'entry_node: done',
        'terminal_nodes: [done, failed]',
        'nodes:',
        '  - { node_id: done, kind: gate, max_visits: 1 }',
        '  - { node_id: failed, kind: gate, max_visits: 1 }',
        'edges: []',
      ].join('\n'),
      'utf8',
    );
    const loopRaw = `*/15 * * * * cd ${rootDir} && bun bin/elanous.mjs loop cron legacy-poll --graph graphs/legacy-poll.yaml # elanous-loop=legacy-poll`;
    seedScheduleRow(scheduleDb, {
      id: 'loop-row-1',
      name: 'legacy-poll',
      cron: '*/15 * * * *',
      command: `cd ${rootDir} && bun bin/elanous.mjs loop cron legacy-poll --graph graphs/legacy-poll.yaml # elanous-loop=legacy-poll`,
      raw: loopRaw,
    });

    const inv = inventoryCronSources({ root: rootDir, scheduleDb, triggerDb, bundle: 'loop-cron' });
    expect(inv.entries).toHaveLength(1);
    expect(inv.entries[0]!.sourceId).toBe('legacy-poll');
    expect(inv.entries[0]!.action).toBe('port-to-condition');

    const removedLines: string[] = [];
    const res = await portCronEntries({
      root: rootDir,
      stateRoot: stateDir,
      triggerDb,
      scheduleDb,
      entries: inv.entries,
      dryRun: false,
      now: () => clock,
      vars: { seatState: seatDir, stateRoot: stateDir },
      removeCrontabLine: (line) => { removedLines.push(line); return 0; },
    });

    expect(res.ported).toHaveLength(1);
    expect(res.ported[0]!.graphId).toBe('legacy-poll');
    expect(res.ported[0]!.legacyRemovalRc).toBe(0);
    expect(removedLines).toEqual([loopRaw]);

    // Direct legacy loop start is now refused by registry guard
    await expect(
      setLoopEnabled('legacy-poll', true, false, { root: rootDir, stateRoot: stateDir, schedules: [] }),
    ).rejects.toThrow('managed by the graph trigger registry');

    // Synthetic event drives the ported graph via tickTriggers
    const fired: string[] = [];
    emitSyntheticEvent('legacy-poll');
    await tickTriggers(triggerDb, makeTickDeps(fired));
    expect(fired).toHaveLength(1);
    expect(fired[0]).toContain('legacy-poll');
  });
});

describe('Bundle 4 (session-cron) — E4 port + TaskStore & /loop scheduler retirement + D25 receipt', () => {
  test('ports TaskStore scheduled tasks and in-session LoopScheduler crons, retires both legacy runners to 0 fires, and records D25 receipts', async () => {
    seedScheduledTask(taskStore, 'task-sc-1', 'hourly-audit', '0 * * * *');

    let legacySchedulerFires = 0;
    const scheduler = createLoopScheduler({
      intervalMs: 60_000, // Source: test fixture — synthetic 1-minute tick interval for /loop scheduler test.
      isIdle: () => true,
      fire: () => { legacySchedulerFires++; },
      schedule: () => ({ unsubscribe: () => {} }),
    });
    scheduler.start();
    expect(scheduler.isRunning()).toBe(true);

    const sessionCrons: SessionCronEntry[] = [
      { id: 'sess-loop-1', name: 'inbox-nudge', schedule: '*/5 * * * *', promptOrCommand: '/loop 5m check inbox' },
    ];

    const inv = inventoryCronSources({
      root: rootDir,
      triggerDb,
      taskStore,
      sessionCrons,
      bundle: 'session-cron',
    });
    expect(inv.entries).toHaveLength(2);
    expect(inv.entries.every(e => e.action === 'port-to-condition')).toBe(true);

    const stoppedIds: string[] = [];
    const res = await portCronEntries({
      root: rootDir,
      stateRoot: stateDir,
      triggerDb,
      taskStore,
      entries: inv.entries,
      dryRun: false,
      now: () => clock,
      vars: { seatState: seatDir, stateRoot: stateDir },
      stopSessionCron: (id) => {
        stoppedIds.push(id);
        if (id === 'sess-loop-1') scheduler.stop();
        return 0;
      },
    });

    expect(res.ported).toHaveLength(2);
    expect(res.ported.every(r => r.stage === 'live' && r.legacyRemovalRc === 0)).toBe(true);
    expect(stoppedIds).toContain('sess-loop-1');

    // Legacy TaskStore task is superseded (boot sweep registers 0); legacy LoopScheduler is stopped (tick fires 0)
    const tasksAfter = taskStore.listTasks();
    expect(tasksAfter[0]!.status).toBe('superseded');
    expect(tasksAfter[0]!.scheduleText).toBeUndefined();
    expect(registerScheduledToxTasks(taskStore, () => { throw new Error('must not register superseded task'); }).registered).toBe(0);

    expect(scheduler.isRunning()).toBe(false);
    scheduler.tick();
    expect(legacySchedulerFires).toBe(0);

    // Synthetic events fire both ported triggers cleanly
    const fired: string[] = [];
    for (const r of res.ported) emitSyntheticEvent(r.graphId);
    await tickTriggers(triggerDb, makeTickDeps(fired));
    expect(fired).toHaveLength(2);

    // Durable D25 receipt ledger recorded both ports with legacyRemovalRc=0
    const receipts = readFileSync(cronPortReceiptsPath(stateDir), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as CronPortReceipt);
    expect(receipts).toHaveLength(2);
    expect(receipts.every(r => r.bundle === 'session-cron' && r.legacyRemovalRc === 0 && r.stage === 'live')).toBe(true);
  });
});
