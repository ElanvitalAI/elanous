// SCHED-RC-RED-REPAIR — synthetic test-universe E4 verification:
//   Injects 3 failing schedules (rc≠0: repo-audit-weekly rc=1, red-sweep-diff rc=2, open-pr-files-cache rc=2)
//   and 2 same-minute collisions (Monday 09:00 trio: doc-map-report, repo-audit-weekly, retro-cycle at `0 9 * * 1`).
//   Verifies: repaired/chained/raised-hand = 3, staggered = 2 (09:00 / 09:10 / 09:20),
//   remaining active rc≠0 = 0, remaining same-minute collisions = 0, idempotent re-run, and dry-run safety.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSchedulesDb, listSchedules, type ScheduleRow } from './schedule-registry.js';
import {
  countSameMinuteCollisions,
  findFailingSchedules,
  findSameMinuteCollisions,
  loadScheduleRepairPolicy,
  nextFreeStaggerCron,
  parseScheduleRepairPolicy,
  planScheduleRepair,
  repairSchedules,
  scheduleRepairPolicyPath,
  type ScheduleEscalation,
} from './schedule-repair.js';
import { main as redSweepDiffMain } from '../../scripts/red-sweep-diff.js';
import { parseRepoRootArg } from '../../scripts/repo-audit-weekly.js';

const dirs: string[] = [];
const prevStateDir = process.env.ELANOUS_STATE_DIR;

afterEach(() => {
  if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = prevStateDir;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function seedSyntheticUniverse() {
  const root = mkdtempSync(join(tmpdir(), 'sched-rc-red-repair-'));
  dirs.push(root);
  process.env.ELANOUS_STATE_DIR = root;
  const repoDir = join(root, 'repo-checkout');
  const logsDir = join(root, 'logs');
  const dbPath = join(root, 'schedules.db');
  const db = openSchedulesDb(dbPath);

  const rawLines = [
    {
      id: 'job-sweep',
      name: 'contract-red-sweep',
      cron: '30 1 * * *',
      command: 'cd /opt/pkg && bun scripts/cron-run.ts scripts/contract-red-sweep.ts src test >> /tmp/contract-red-sweep.log 2>&1',
      category: 'maintenance',
      last_status: 'ok',
      last_exit: 0,
      last_error: null,
    },
    {
      id: 'job-diff',
      name: 'red-sweep-diff',
      cron: '0 8 * * *',
      command: 'cd /opt/pkg && bun scripts/cron-run.ts scripts/red-sweep-diff.ts --notify >> /tmp/red-sweep-diff.log 2>&1',
      category: 'maintenance',
      last_status: 'error',
      last_exit: 2,
      last_error: 'exit 2',
    },
    {
      id: 'job-docmap',
      name: 'doc-map-report',
      cron: '0 9 * * 1',
      command: 'cd /opt/pkg && bun scripts/cron-run.ts scripts/doc-map-report.ts >> /tmp/doc-map-report.log 2>&1',
      category: 'report',
      last_status: 'ok',
      last_exit: 0,
      last_error: null,
    },
    {
      id: 'job-audit',
      name: 'repo-audit-weekly',
      cron: '0 9 * * 1',
      command: 'cd /opt/pkg && bun scripts/cron-run.ts scripts/repo-audit-weekly.ts >> /tmp/repo-audit-weekly.log 2>&1',
      category: 'maintenance',
      last_status: 'error',
      last_exit: 1,
      last_error: 'exit 1',
    },
    {
      id: 'job-retro',
      name: 'retro-cycle',
      cron: '0 9 * * 1',
      command: 'cd /opt/pkg && bun scripts/cron-run.ts scripts/retro-cycle.ts --collect-only >> /tmp/retro-cycle.log 2>&1',
      category: 'ingest',
      last_status: 'ok',
      last_exit: 0,
      last_error: null,
    },
    {
      id: 'job-prcache',
      name: 'open-pr-files-cache',
      cron: '*/15 * * * *',
      command: '/bin/sh /opt/tools/open-pr-files-cache.sh',
      category: 'monitor',
      last_status: 'error',
      last_exit: 2,
      last_error: 'GitHub GraphQL HTTP 502',
    },
  ];

  const insert = db.prepare(`INSERT INTO schedule_registry
    (id, name, source, cron, interval_ms, command, category, domain, enabled, disabled_reason, last_seen, last_run, note, managed_by, raw, run_via, last_status, last_exit, last_duration_ms, last_via, last_error)
    VALUES (?, ?, 'crontab', ?, NULL, ?, ?, NULL, 1, NULL, '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z', NULL, 'elanous', ?, 'crontab', ?, ?, 100, 'tick', ?)`);

  const crontabLines: string[] = ['# synthetic crontab'];
  for (const job of rawLines) {
    const raw = `${job.cron} ${job.command}`;
    crontabLines.push(raw);
    insert.run(job.id, job.name, job.cron, job.command, job.category, raw, job.last_status, job.last_exit, job.last_error);
  }
  db.close();

  return { root, repoDir, logsDir, dbPath, initialCrontab: `${crontabLines.join('\n')}\n` };
}

describe('SCHED-RC-RED-REPAIR — policy, collision stagger, and synthetic E4 repair universe', () => {
  test('loads stagger_step_min from graphs/policies/schedule-repair.yaml and rejects invalid policy YAML', () => {
    const policy = loadScheduleRepairPolicy();
    expect(policy.staggerStepMin).toBe(10);
    expect(readFileSync(scheduleRepairPolicyPath(), 'utf8')).toContain('stagger_step_min: 10');
    expect(() => parseScheduleRepairPolicy('version: 2\nstagger_step_min: 10\n')).toThrow();
    expect(() => parseScheduleRepairPolicy('version: 1\nstagger_step_min: 0\n')).toThrow();
    const occupied = new Set(['0 9 * * 1', '10 9 * * 1']);
    expect(nextFreeStaggerCron('0 9 * * 1', occupied, 10)).toBe('20 9 * * 1');
  });

  test('synthetic E4: 3 rc≠0 jobs + 2 same-minute collisions → repair/✋ 3 · stagger 2 · remaining rc≠0 0 · remaining collisions 0', async () => {
    const { root, repoDir, logsDir, dbPath, initialCrontab } = seedSyntheticUniverse();
    let crontab = initialCrontab;
    const backupPath = join(root, 'crontab.bak');
    const verifiedCommands: Array<{ name: string; command: string }> = [];
    const escalations: ScheduleEscalation[] = [];

    const readRows = (): ScheduleRow[] => {
      const db = openSchedulesDb(dbPath);
      try { return listSchedules(db); } finally { db.close(); }
    };

    // Baseline check before repair: 3 failing jobs, 2 same-minute collisions (Monday 09:00 trio).
    const beforeRows = readRows();
    expect(findFailingSchedules(beforeRows).map((r) => r.name)).toEqual([
      'open-pr-files-cache',
      'red-sweep-diff',
      'repo-audit-weekly',
    ]);
    expect(findSameMinuteCollisions(beforeRows)).toHaveLength(1);
    expect(countSameMinuteCollisions(beforeRows)).toBe(2);

    // Dry-run plans all 3 failing resolutions + 2 staggers without mutating crontab or DB.
    const dry = await repairSchedules(
      { yes: false, repoRoot: repoDir, durableLogDir: logsDir },
      { readRows },
    );
    expect(dry.dryRun).toBe(true);
    expect(dry.before).toEqual({ failingCount: 3, collisionCount: 2 });
    expect(dry.actions.repaired).toEqual(['repo-audit-weekly']);
    expect(dry.actions.chained).toEqual(['red-sweep-diff']);
    expect(dry.actions.raisedHand.map((e) => e.name)).toEqual(['open-pr-files-cache']);
    expect(dry.actions.staggered).toEqual([
      { id: 'job-audit', name: 'repo-audit-weekly', beforeCron: '0 9 * * 1', afterCron: '10 9 * * 1' },
      { id: 'job-retro', name: 'retro-cycle', beforeCron: '0 9 * * 1', afterCron: '20 9 * * 1' },
    ]);
    expect(crontab).toBe(initialCrontab);

    // Apply (--yes): repair repo-audit-weekly, chain red-sweep-diff after contract-red-sweep, raise ✋ on open-pr-files-cache, stagger Monday 09:00 trio.
    const applied = await repairSchedules(
      { yes: true, repoRoot: repoDir, durableLogDir: logsDir },
      {
        readRows,
        readCrontab: () => crontab,
        applyCrontab: (next) => {
          writeFileSync(backupPath, crontab);
          crontab = next;
          return backupPath;
        },
        inventory: () => {},
        verifyJob: async (row, command) => {
          verifiedCommands.push({ name: row.name, command });
          return { exitCode: 0 };
        },
        raiseHand: (esc) => { escalations.push(esc); },
      },
    );

    expect(applied.dryRun).toBe(false);
    expect(applied.before).toEqual({ failingCount: 3, collisionCount: 2 });
    expect(applied.actions.repaired).toEqual(['repo-audit-weekly']);
    expect(applied.actions.chained).toEqual(['red-sweep-diff']);
    expect(applied.actions.raisedHand).toHaveLength(1);
    expect(applied.actions.raisedHand[0]).toMatchObject({ name: 'open-pr-files-cache', lastExit: 2 });
    expect(applied.actions.repaired.length + applied.actions.chained.length + applied.actions.raisedHand.length).toBe(3);
    expect(applied.actions.staggered).toHaveLength(2);
    expect(applied.after).toEqual({ remainingFailing: 0, remainingCollisions: 0 });
    expect(escalations).toHaveLength(1);
    expect(verifiedCommands).toHaveLength(2);

    // Crontab checks: Monday trio staggered 09:00 / 09:10 / 09:20, red-sweep-diff chained right after contract-red-sweep, open-pr-files-cache quarantined.
    expect(crontab).toContain('0 9 * * 1 cd /opt/pkg && bun scripts/cron-run.ts scripts/doc-map-report.ts');
    expect(crontab).toContain(`10 9 * * 1 cd /opt/pkg && bun scripts/cron-run.ts scripts/repo-audit-weekly.ts --repo ${repoDir}`);
    expect(crontab).toContain('20 9 * * 1 cd /opt/pkg && bun scripts/cron-run.ts scripts/retro-cycle.ts --collect-only');
    expect(crontab).toContain(`30 1 * * * cd /opt/pkg && bun scripts/cron-run.ts scripts/contract-red-sweep.ts src test >> ${logsDir}/contract-red-sweep.log 2>&1 && bun scripts/red-sweep-diff.ts --log ${logsDir}/contract-red-sweep.log --notify --allow-baseline`);
    expect(crontab).toContain('# [schedule-repair: chained-after:contract-red-sweep] 0 8 * * *');
    expect(crontab).toContain('# [schedule-repair: quarantined-raise-hand] */15 * * * *');

    // Second run is a clean idempotent no-op: 0 failing, 0 collisions, 0 escalations.
    const second = await repairSchedules(
      { yes: true, repoRoot: repoDir, durableLogDir: logsDir },
      { readRows, readCrontab: () => crontab, applyCrontab: () => { throw new Error('must not rewrite crontab on clean state'); }, inventory: () => {} },
    );
    expect(second.before).toEqual({ failingCount: 0, collisionCount: 0 });
    expect(second.after).toEqual({ remainingFailing: 0, remainingCollisions: 0 });
    expect(second.actions).toEqual({ repaired: [], chained: [], raisedHand: [], staggered: [] });
  });

  test('a failing repair verification probe automatically downgrades to ✋ escalation so remaining rc≠0 stays 0', async () => {
    const { root, repoDir, logsDir, dbPath, initialCrontab } = seedSyntheticUniverse();
    let crontab = initialCrontab;
    const escalations: ScheduleEscalation[] = [];
    const readRows = (): ScheduleRow[] => {
      const db = openSchedulesDb(dbPath);
      try { return listSchedules(db); } finally { db.close(); }
    };

    const applied = await repairSchedules(
      { yes: true, repoRoot: repoDir, durableLogDir: logsDir },
      {
        readRows,
        readCrontab: () => crontab,
        applyCrontab: (next) => { crontab = next; return join(root, 'bak'); },
        inventory: () => {},
        verifyJob: async (row) => (row.name === 'repo-audit-weekly' ? { exitCode: 1, error: 'auditor still failed' } : { exitCode: 0 }),
        raiseHand: (esc) => { escalations.push(esc); },
      },
    );

    expect(applied.actions.repaired).toEqual([]);
    expect(applied.actions.chained).toEqual(['red-sweep-diff']);
    expect(applied.actions.raisedHand.map((e) => e.name).sort()).toEqual(['open-pr-files-cache', 'repo-audit-weekly']);
    expect(applied.after).toEqual({ remainingFailing: 0, remainingCollisions: 0 });
    expect(escalations).toHaveLength(2);
  });

  test('red-sweep-diff --allow-baseline exits 0 on a 1-report baseline while preserving rc=2 by default, and repo-audit-weekly parses --repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-sweep-baseline-'));
    dirs.push(dir);
    const log = join(dir, 'sweep.log');
    writeFileSync(
      log,
      `${JSON.stringify({ createdAt: '2026-11-30T01:30:00Z', scope: { axes: ['src'] }, files: [{ file: 'src/a.test.ts', status: 'green' }] })}\n`,
    );
    expect(await redSweepDiffMain(['--log', log])).toBe(2);
    expect(await redSweepDiffMain(['--log', log, '--allow-baseline'])).toBe(0);
    expect(parseRepoRootArg(['--repo', '/tmp/git-tree'], '/fallback')).toBe('/tmp/git-tree');
    expect(parseRepoRootArg([], '/fallback')).toBe('/fallback');
  });

  test('planScheduleRepair handles custom repair hooks cleanly', () => {
    const { dbPath } = seedSyntheticUniverse();
    const db = openSchedulesDb(dbPath);
    const rows = listSchedules(db);
    db.close();
    const plan = planScheduleRepair(rows, {
      customRepair: (row) => (row.name === 'open-pr-files-cache' ? { newCommand: '/opt/tools/open-pr-files-cache.sh --retry 2', reason: 'retry transient 502' } : null),
    });
    expect(plan.repairs.find((r) => r.row.name === 'open-pr-files-cache')?.kind).toBe('repair-command');
  });
});
