import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAppManifest } from './app-contract.js';
import { createAppDatabase } from './app-db.js';
import { createAppScheduledJobs } from './app-scheduled-jobs.js';
import { handleMyApps } from '../../app-card/routes.js';
import { openAppVersionStore } from './app-versions.js';

describe('app-scheduled-jobs', () => {
  test('validates jobs declarations in app.yaml manifests', () => {
    const valid = parseAppManifest(`apiVersion: elanous.app/v0
slug: job-app
title: Job App
frontend: { kind: static-export }
roles:
  owner: { via: nexus-session }
tables:
  runs:
    columns:
      id: { type: integer, primary: true }
      note: { type: text }
rpc:
  tick:
    allow: [owner]
    sql: INSERT INTO runs (note) VALUES ('ok')
actions:
  summarizeNote:
    builtin: summarize
    input: { text: text }
    output: { text: text }
    uses: [cred:openai.api_key]
jobs:
  minute_tick:
    title: Minute tick
    schedule: "* * * * *"
    timezone: UTC
    rpc: tick
  digest:
    schedule: "0 9 * * *"
    action: summarizeNote
    input: { text: hi }
`);
    expect(valid.ok).toBe(true);

    const bad = parseAppManifest(`apiVersion: elanous.app/v0
slug: job-app-bad
title: Bad Job App
frontend: { kind: static-export }
roles:
  owner: { via: nexus-session }
rpc:
  tick:
    allow: [owner]
    sql: SELECT 1
jobs:
  broken:
    schedule: "not-a-cron"
    timezone: Invalid/Zone
    rpc: missing_rpc
`);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.some(e => e.path.endsWith('/schedule'))).toBe(true);
      expect(bad.errors.some(e => e.path.endsWith('/timezone'))).toBe(true);
      expect(bad.errors.some(e => e.path.endsWith('/rpc'))).toBe(true);
    }
  });

  test('runs once per slot, persists to app DB, retries failed jobs at next slot, and handles Run once + 409', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-sched-jobs-'));
    const yaml = `apiVersion: elanous.app/v0
slug: sched-unit
title: Sched Unit
frontend: { kind: static-export }
roles:
  owner: { via: nexus-session }
tables:
  runs:
    columns:
      id: { type: integer, primary: true }
      note: { type: text }
rpc:
  record:
    allow: [owner]
    params: { note: { type: text } }
    sql: INSERT INTO runs (note) VALUES (:note) RETURNING id, note
  count_runs:
    allow: [owner]
    sql: SELECT COUNT(*) AS total FROM runs
actions:
  digest:
    builtin: summarize
    input: { text: text }
    output: { text: text }
    uses: [cred:openai.api_key]
jobs:
  db_tick:
    title: DB Tick
    schedule: "* * * * *"
    timezone: UTC
    rpc: record
    params: { note: tick }
  digest_job:
    title: Digest
    schedule: "*/5 * * * *"
    timezone: UTC
    action: digest
    input: { text: body }
`;
    const parsed = parseAppManifest(yaml);
    if (!parsed.ok) throw new Error('expected valid manifest');
    const db = createAppDatabase([parsed.manifest], { directory: dir });
    try {
      let now = new Date('2026-12-30T10:00:00.000Z');
      let actionCalls = 0;
      let releaseSlowRun: (() => void) | undefined;
      const slowGate = new Promise<void>(resolve => { releaseSlowRun = resolve; });

      const service = createAppScheduledJobs({
        appHost: {
          slugs: ['sched-unit', 'archived-app'],
          getManifest: slug => (slug === 'sched-unit' || slug === 'archived-app' ? parsed.manifest : undefined),
          isArchived: slug => slug === 'archived-app',
          runAppRpc: (slug, name, params, role = 'owner') => db.rpc(slug, name, params, role),
          recordScheduledJobRun: (slug, run) => db.recordScheduledJobRun!(slug, run),
          listScheduledJobRuns: (slug, jobId, limit) => db.listScheduledJobRuns!(slug, jobId, limit),
          hasScheduledJobSlot: (slug, jobId, slot) => db.hasScheduledJobSlot!(slug, jobId, slot),
        },
        runAction: async ({ payload }) => {
          actionCalls += 1;
          if (actionCalls === 1) throw new Error('first failure\nsecond line');
          if (actionCalls === 2) await slowGate;
          return { text: `ok:${payload.text ?? ''}` };
        },
        now: () => now,
      });

      await service.tick();
      // Repeated tick in same minute must not re-run.
      now = new Date('2026-12-30T10:00:45.000Z');
      await service.tick();
      expect((db.rpc('sched-unit', 'count_runs', {}, 'owner') as Array<{ total: number }>)[0]?.total).toBe(1);
      expect(actionCalls).toBe(1);

      // Multi-process conflict on same scheduledSlot returns existing row without throwing.
      const dup = db.recordScheduledJobRun!('sched-unit', {
        jobId: 'db_tick', status: 'succeeded', trigger: 'scheduled',
        scheduledSlot: '2026-12-30T10:00', startedAt: now.toISOString(), finishedAt: now.toISOString(),
        resultSummary: 'duplicate',
      });
      expect(dup.resultSummary).toBe('rows=1');

      const list1 = service.list('sched-unit')!;
      expect(list1.find(j => j.id === 'db_tick')?.lastRun?.status).toBe('succeeded');
      expect(list1.find(j => j.id === 'digest_job')?.lastRun?.status).toBe('failed');
      expect(list1.find(j => j.id === 'digest_job')?.lastRun?.errorLine).toBe('first failure');

      // Next scheduled slot retries the failed job; concurrent runOnce returns 409 already-running.
      now = new Date('2026-12-30T10:05:00.000Z');
      const tickPromise = service.tick();
      await Promise.resolve();
      const conflictRes = await handleMyApps(
        new Request('http://nexus.invalid/v1/my-apps/hosted%3Asched-unit/jobs/digest_job/run', { method: 'POST' }),
        {
          root: dir,
          host: { slugs: ['sched-unit'], getManifest: () => parsed.manifest },
          lifecycles: () => [],
          versions: () => openAppVersionStore(join(dir, 'versions.sqlite')),
          scheduledJobs: service,
        },
      );
      expect(conflictRes.status).toBe(409);
      releaseSlowRun!();
      await tickPromise;

      const list2 = service.list('sched-unit')!;
      expect(list2.find(j => j.id === 'digest_job')?.lastRun?.status).toBe('succeeded');
      expect(list2.find(j => j.id === 'digest_job')?.lastRun?.resultSummary).toBe('ok:body');

      // Run once executes immediately and persists manual trigger.
      const runOnce = await service.runOnce('sched-unit', 'db_tick');
      expect(runOnce.ok).toBe(true);
      if (runOnce.ok) expect(runOnce.run.trigger).toBe('manual');
      expect((db.rpc('sched-unit', 'count_runs', {}, 'owner') as Array<{ total: number }>)[0]?.total).toBe(3);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('cron maps and period arrays remain distinct and the internal field cannot be supplied', () => {
  const base = `apiVersion: elanous.app/v0\nslug: coexist\ntitle: Coexist\nfrontend: { kind: static-export }\nroles:\n  owner: { via: nexus-session }\nrpc:\n  tick:\n    allow: [owner]\n    sql: SELECT 1\n`;
  const cron = parseAppManifest(`${base}jobs:\n  tick_job:\n    schedule: "* * * * *"\n    rpc: tick\n`);
  const period = parseAppManifest(`${base}jobs:\n  - name: tick-job\n    every: 1d\n    run: tick\n`);
  expect(cron.ok).toBe(true);
  expect(period.ok).toBe(true);
  if (cron.ok && period.ok) {
    expect(cron.manifest.scheduledJobs?.tick_job?.rpc).toBe('tick');
    expect(cron.manifest.jobs).toBeUndefined();
    expect(period.manifest.jobs?.[0]?.name).toBe('tick-job');
    expect(period.manifest.scheduledJobs).toBeUndefined();
  }
  const injected = parseAppManifest(`${base}scheduledJobs:\n  forged:\n    schedule: "* * * * *"\n    rpc: tick\n`);
  expect(injected.ok).toBe(false);
  if (!injected.ok) expect(injected.errors.some(error => error.path === '/scheduledJobs')).toBe(true);
});
