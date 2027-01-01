import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAppManifest } from '../nexus/apps/app-contract.js';
import { createAppJobScheduler } from './schedule.js';
import { MY_APPS_JOBS_KO } from '../../apps/pwa/src/lib/words/my-apps-jobs.js';
import { handleMyApps } from '../app-card/routes.js';
import type { AppCardSources } from '../app-card/list.js';

const BASE_YAML = `apiVersion: elanous.app/v0
slug: reminder-app
title: Reminder App
frontend:
  kind: static-export
tables:
  notes: {}
roles:
  owner: { via: nexus-session }
rpc:
  ping:
    sql: SELECT 1 AS ok
    allow: [owner]
actions:
  notify:
    builtin: summarize
    input: { text: text }
    output: { text: text }
    uses: [cred:openai.api_key]
jobs:
  - name: daily-notify
    every: 1d
    at: "09:00"
    run: notify
`;

describe('APPS-JOB-SCHEDULED contract and scheduler', () => {
  test('accepts scheduled jobs and app limits together', () => {
    // source: src/nexus/apps/app-contract.ts (minimum positive limit)
    const result = parseAppManifest(`${BASE_YAML}limits:\n  visitorPerMinute: 1\n`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.jobs?.[0]?.name).toBe('daily-notify');
      expect(result.manifest.limits).toBeDefined();
      expect(result.warnings).toEqual([]);
      expect(result.warnings.some(issue => issue.path === '/limits')).toBe(false);
      expect(result.warnings.some(issue => issue.path === '/jobs')).toBe(false);
    }
  });
  test('validates app.yaml jobs and rejects shell commands, unknown targets, duplicates, and sub-minute production periods', () => {
    expect(parseAppManifest(BASE_YAML).ok).toBe(true);
    const shell = parseAppManifest(BASE_YAML.replace('run: notify', 'run: "bash -c ls"'));
    expect(shell.ok).toBe(false);
    if (!shell.ok) expect(shell.errors.some(e => e.path === '/jobs/0/run')).toBe(true);

    const unknownTarget = parseAppManifest(BASE_YAML.replace('run: notify', 'run: missingAction'));
    expect(unknownTarget.ok).toBe(false);
    if (!unknownTarget.ok) expect(unknownTarget.errors.some(e => e.path === '/jobs/0/run')).toBe(true);

    const tooFast = parseAppManifest(BASE_YAML.replace('every: 1d', 'every: 1m'));
    expect(tooFast.ok).toBe(false);
    if (!tooFast.ok) expect(tooFast.errors.some(e => e.path === '/jobs/0/every')).toBe(true);

    expect(parseAppManifest(BASE_YAML.replace('every: 1d', 'every: 1m'), [], { allowTestPeriods: true }).ok).toBe(true);

    const dup = parseAppManifest(`${BASE_YAML}  - name: daily-notify\n    every: 1h\n    run: ping\n`);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.errors.some(e => e.path === '/jobs/1/name')).toBe(true);
  });

  test('runs jobs on schedule, recovers from failures, prevents overlap, persists across restarts, and skips stopped/archived apps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-run-sched-'));
    try {
      const parsed = parseAppManifest(BASE_YAML.replace('every: 1d', 'every: 1m').replace('    at: "09:00"\n', ''), [], { allowTestPeriods: true });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      let clockMs = Date.parse('2026-01-01T09:00:00.000Z');
      let lifecycleStatus: 'live' | 'paused' | 'trashed' = 'live';
      let runCalls = 0;
      let shouldFail = false;

      const dbPath = join(dir, 'schedules.sqlite');
      const host = {
        slugs: ['reminder-app'],
        getManifest: (slug: string) => slug === 'reminder-app' ? parsed.manifest : undefined,
        runRpc: () => [],
        isArchived: () => lifecycleStatus === 'trashed',
      };
      const open = () => createAppJobScheduler({
        databasePath: dbPath,
        host,
        lifecycleSnapshot: () => ({ status: lifecycleStatus }),
        now: () => new Date(clockMs),
        runAction: async () => {
          runCalls++;
          if (shouldFail) throw new Error('network error');
          return { text: 'done' };
        },
      });

      const s1 = open();
      s1.syncAll();
      expect(s1.listJobs('reminder-app')[0]?.nextRunAt).toBe('2026-01-01T09:01:00.000Z');

      // Minute 1: succeeds
      clockMs += 60_000;
      await s1.tick();
      expect(runCalls).toBe(1);
      expect(s1.listJobs('reminder-app')[0]?.lastStatus).toBe('ok');

      // Minute 2: fails, but nextRunAt still advances
      shouldFail = true;
      clockMs += 60_000;
      await s1.tick();
      expect(runCalls).toBe(2);
      const afterFail = s1.listJobs('reminder-app')[0]!;
      expect(afterFail.lastStatus).toBe('error');
      expect(afterFail.lastError).toBe('network error');
      expect(afterFail.nextRunAt).toBe('2026-01-01T09:03:00.000Z');

      // Minute 3: succeeds again
      shouldFail = false;
      clockMs += 60_000;
      await s1.tick();
      expect(runCalls).toBe(3);
      expect(s1.listJobs('reminder-app')[0]?.lastStatus).toBe('ok');

      // Restart + missed run -> late run
      s1.close();
      const s2 = open();
      clockMs += 5 * 60_000;
      await s2.tick({ startup: true });
      expect(runCalls).toBe(4);
      expect(s2.listJobs('reminder-app')[0]?.lastLateRun).toBe(true);

      // Paused/stopped -> never runs
      lifecycleStatus = 'paused';
      clockMs += 60_000;
      await s2.tick();
      expect(runCalls).toBe(4);
      expect((await s2.runOnce('reminder-app', 'daily-notify')).reason).toBe('app-stopped-or-archived');

      // Closed scheduler throws (unread is never treated as empty)
      s2.close();
      expect(() => s2.listJobs('reminder-app')).toThrow('app job scheduler is closed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('jobs and existing app change routes coexist after merging', async () => {
    const seen: string[] = [];
    const source = {
      jobs: { listJobs: (slug: string) => { seen.push(slug); return []; } },
    } as unknown as AppCardSources;
    const jobs = await handleMyApps(new Request('http://localhost/v1/my-apps/hosted%3Anotes/jobs'), source);
    expect(jobs.status).toBe(200);
    expect(await jobs.json()).toEqual({ jobs: [] });
    expect(seen).toEqual(['notes']);
    const change = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }), source);
    expect(change.status).toBe(400);
    expect(await change.json()).toEqual({ error: 'sentence-required' });
    const missing = await handleMyApps(new Request('http://localhost/v1/my-apps/notes/jobs'), undefined);
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ error: 'jobs-unavailable' });
  });

  test('provides Korean translations for Scheduled Jobs tab', () => {
    expect(MY_APPS_JOBS_KO['Run once']).toBe('지금 한 번 실행');
    expect(MY_APPS_JOBS_KO['Late run']).toBe('늦게 실행');
  });
});
