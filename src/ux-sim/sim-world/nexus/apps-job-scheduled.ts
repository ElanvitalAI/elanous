// APPS-JOB-SCHEDULED — A scheduled job is a kind of app that runs by itself and shows its last run.
import { createRequire } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAppJobScheduler } from '../../../app-run/schedule.js';
import { DEFAULT_APP_RUN_POLICY } from '../../../app-run/policy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { parseAppManifest } from '../../../nexus/apps/app-contract.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const BOOKING_APP_YAML = `apiVersion: elanous.app/v0
slug: booking
title: Booking Reminder
version: v1
frontend:
  kind: static-export
  out: out
tables:
  ticks:
    columns:
      id: { type: text }
roles:
  owner: { via: nexus-session }
rpc:
  recordTick:
    sql: INSERT INTO ticks (id) VALUES ('tick')
    allow: [owner]
  listTicks:
    sql: SELECT id FROM ticks
    allow: [owner]
actions:
  sendReminder:
    builtin: summarize
    input: { text: text }
    output: { text: text }
    uses: [cred:openai.api_key]
jobs:
  - name: morning-reminder
    every: 1m
    run: sendReminder
  - name: db-heartbeat
    every: 1m
    run: recordTick
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPS-JOB-SCHEDULED',
    title: 'A scheduled job is a kind of app that runs by itself and shows its last run',
    async run(ctx) {
      const root = join(ctx.universeRoot, `apps-job-${ctx.seed}-${crypto.randomUUID()}`);
      const appsDir = join(root, 'apps');
      const bookingDir = join(appsDir, 'booking');
      mkdirSync(join(bookingDir, 'out'), { recursive: true });
      writeFileSync(join(bookingDir, 'app.yaml'), BOOKING_APP_YAML);
      writeFileSync(join(bookingDir, 'out', 'index.html'), '<html>Booking</html>');

      const globals = globalThis as Record<string, unknown>;
      const oldWindow = globals.window;
      const oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
      let tree: { toJSON(): unknown; root: { findAllByType(type: string): any[] }; unmount(): void } | undefined;
      let lifecycle: ReturnType<typeof createAppLifecycleStore> | undefined;
      let mounted: ReturnType<typeof loadNexusAppHost> | undefined;
      let scheduler: ReturnType<typeof createAppJobScheduler> | undefined;

      try {
        // 1. Contract validation: shell command and sub-minute production period are rejected.
        const shellRejected = parseAppManifest(BOOKING_APP_YAML.replace('run: sendReminder', 'run: "sh -c echo"'), [], { allowTestPeriods: true });
        if (shellRejected.ok || !shellRejected.errors.some(e => e.path === '/jobs/0/run')) {
          return simWorldFailure('Expected shell command in job.run to be rejected', JSON.stringify(shellRejected));
        }
        const tooFrequent = parseAppManifest(BOOKING_APP_YAML);
        if (tooFrequent.ok || !tooFrequent.errors.some(e => e.path === '/jobs/0/every')) {
          return simWorldFailure('Expected 1m period to be rejected without allowTestPeriods', JSON.stringify(tooFrequent));
        }
        const valid = parseAppManifest(BOOKING_APP_YAML, [], { allowTestPeriods: true });
        if (!valid.ok) {
          return simWorldFailure('Expected valid manifest with test period to parse', JSON.stringify(valid.errors));
        }

        // 2. Real host, lifecycle ledger, and scheduler in ctx.universeRoot.
        mounted = loadNexusAppHost(appsDir, undefined, {
          dir: join(root, 'auth'),
          databaseDirectory: join(root, 'db'),
          key: crypto.randomUUID() + crypto.randomUUID(),
          allowTestPeriods: true,
        });
        if (mounted.issues.length > 0) {
          return simWorldFailure('Expected appHost to mount booking app cleanly', JSON.stringify(mounted.issues));
        }
        lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
        lifecycle.appendEvent(createAppLifecycleEvent({
          appId: 'booking',
          action: 'created',
          actor: 'user',
          environment: 'live',
        }, { id: () => 'ev-create', now: () => new Date('2026-01-01T00:00:00.000Z') }));

        let clockMs = Date.parse('2026-01-01T09:00:00.000Z');
        let reminderCalls = 0;
        let failNextReminder = false;
        let removedJob = false;
        let holdReminderPromise: Promise<void> | undefined;

        const openScheduler = () => createAppJobScheduler({
          databasePath: join(root, 'schedules.sqlite'),
          host: {
            slugs: mounted!.appHost.slugs,
            getManifest: slug => {
              const manifest = mounted!.appHost.getManifest(slug);
              return manifest && removedJob ? { ...manifest, jobs: manifest.jobs?.filter(job => job.name !== 'morning-reminder') } : manifest;
            },
            runRpc: (...args) => mounted!.appHost.runRpc!(...args),
            isArchived: slug => mounted!.appHost.isArchived?.(slug) ?? false,
          },
          lifecycleSnapshot: slug => lifecycle!.snapshot(slug),
          policy: { ...DEFAULT_APP_RUN_POLICY, jobs: { ...DEFAULT_APP_RUN_POLICY.jobs, tickIntervalMs: 10 } },
          now: () => new Date(clockMs),
          runAction: async ({ actionName }) => {
            if (actionName !== 'sendReminder') throw new Error(`unexpected action ${actionName}`);
            reminderCalls++;
            if (holdReminderPromise) {
              const gate = holdReminderPromise;
              holdReminderPromise = undefined;
              await gate;
            }
            if (failNextReminder) {
              failNextReminder = false;
              throw new Error('provider timed out');
            }
            return { text: 'ok' };
          },
        });

        scheduler = openScheduler();
        scheduler.syncAll();

        // Open and close the actual app-detail page before the automatic run.
        globals.IS_REACT_ACT_ENVIRONMENT = true;
        globals.window = { location: { search: '?id=booking' } };
        const { createElement } = requirePwa('react');
        const { create, act } = requirePwa('react-test-renderer');
        const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
        const { default: Page } = await import('../../../../apps/pwa/src/app/apps/app/page.js');
        const apiOpts = {
          metaApi: { bearerToken: 'test-owner', noAuth: false },
          appHost: mounted.appHost,
          appLifecycleSnapshot: (slug: string) => lifecycle!.snapshot(slug) ?? null,
          appLifecycleSnapshots: () => lifecycle!.snapshots(),
          appVersionStore: () => ({ list: () => [], close: () => {} }) as any,
          appJobScheduler: scheduler,
          appCatalogRoot: root,
        };
        const devProxyRef = createDevProxyRuntimeRef();
        const fetchJson = async (path: string, init?: RequestInit) => {
          const response = await routeRequest(new Request(`http://nexus.invalid${path}`, {
            ...init,
            headers: { ...(init?.headers ?? {}), authorization: 'Bearer test-owner' },
          }), apiOpts as never, {} as never, null, devProxyRef);
          if (!response || !response.ok) throw new Error(`Route failed ${path}: ${response?.status ?? 'none'}`);
          return response.json();
        };
        const renderPage = () => createElement(
          DaemonContext.Provider,
          { value: { client: { fetchJson }, status: 'connected' } as any },
          createElement(Page),
        );
        await act(async () => { tree = create(renderPage()); });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        if (!tree!.root.findAllByType('button').some((button: any) => button.children.join('') === 'Scheduled Jobs')) {
          return simWorldFailure('C1 expected the app page to open before it is closed', JSON.stringify(tree!.toJSON()));
        }
        await act(async () => { tree!.unmount(); });
        tree = undefined;

        // No app page is open: the production scheduler's start() owns the timer.
        scheduler.start();
        await new Promise(resolve => setTimeout(resolve, 40));
        if (tree || Number(reminderCalls) !== 0) {
          return simWorldFailure('C1 expected no open page or run before 09:01', JSON.stringify({ pageOpen: !!tree, reminderCalls }));
        }
        clockMs += 60_000;
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && scheduler.listJobs('booking').some(job => job.lastStatus !== 'ok')) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        scheduler.stop();
        const automaticRows = scheduler.listJobs('booking');
        if (tree || Number(reminderCalls) !== 1 || automaticRows.length !== 2 || automaticRows.some(job => job.lastStatus !== 'ok' || job.lastRunAt !== '2026-01-01T09:01:00.000Z')) {
          return simWorldFailure('C1 expected both jobs to run automatically at 09:01 with no open page', JSON.stringify({ pageOpen: !!tree, reminderCalls, automaticRows }));
        }

        // U1 + C1: Move clock 3 minutes; 2nd run fails, 3rd run succeeds.
        const ticksAfter1 = mounted.appHost.runRpc!('booking', 'listTicks', {}, 'owner');
        if (ticksAfter1.length !== 1) {
          return simWorldFailure('C1 expected RPC job to write inside app database', JSON.stringify(ticksAfter1));
        }

        failNextReminder = true;
        clockMs += 60_000; // Minute 2 (2nd run fails)
        const t2 = await scheduler.tick();
        if (t2.started !== 2 || Number(reminderCalls) !== 2) {
          return simWorldFailure('U1 expected minute 2 tick to attempt both jobs', JSON.stringify({ t2, reminderCalls }));
        }
        const afterFail = scheduler.listJobs('booking').find(j => j.name === 'morning-reminder');
        if (!afterFail || afterFail.lastStatus !== 'error' || afterFail.lastError !== 'provider timed out' || afterFail.nextRunAt !== '2026-01-01T09:03:00.000Z') {
          return simWorldFailure('C2 expected failed job to record error and schedule 09:03', JSON.stringify(afterFail));
        }

        // Reopen the page after the scheduled runs to inspect persisted results.
        await act(async () => { tree = create(renderPage()); });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        const jobsTabBtn = tree!.root.findAllByType('button').find((b: any) => b.children.join('') === 'Scheduled Jobs');
        if (!jobsTabBtn) return simWorldFailure(`C1 expected Scheduled Jobs tab button: ${JSON.stringify(tree!.toJSON()).slice(0, 250)}`, JSON.stringify(tree!.toJSON()));
        await act(async () => { jobsTabBtn.props.onClick(); });
        const jobsDeadline = Date.now() + 2000;
        let errorScreen = '';
        while (Date.now() < jobsDeadline) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
          errorScreen = JSON.stringify(tree!.toJSON());
          if (errorScreen.includes('morning-reminder') || errorScreen.includes('Could not load') || errorScreen.includes('불러오지')) break;
        }
        const showsNext = errorScreen.includes('Next run') || errorScreen.includes('다음 실행');
        if (!errorScreen.includes('morning-reminder') || !showsNext || !errorScreen.includes('provider timed out')) {
          return simWorldFailure('C1/C2 expected Scheduled Jobs tab to show job, next run, and error line', errorScreen);
        }
        const reminderRow = tree!.root.findAllByType('li').find((row: any) => row.props['data-job'] === 'morning-reminder');
        const displayedTimes = reminderRow?.findAllByType('time').map((node: any) => ({ dateTime: node.props.dateTime, text: node.children.join('') }));
        if (JSON.stringify(displayedTimes) !== JSON.stringify([{ dateTime: '2026-01-01T09:03:00.000Z', text: '2026-01-01T09:03:00.000Z' }, { dateTime: '2026-01-01T09:02:00.000Z', text: '2026-01-01T09:02:00.000Z' }])) {
          return simWorldFailure('C1 expected the displayed next time 09:03 and last result time 09:02', JSON.stringify(displayedTimes));
        }
        ctx.recorder.event('check', { id: 'C1' });

        // Click "Run once" on morning-reminder.
        const runOnceButtons = tree!.root.findAllByType('button').filter((b: any) => b.children.join('') === 'Run once');
        if (runOnceButtons.length < 2) return simWorldFailure('C2 expected Run once buttons', `count=${runOnceButtons.length}`);
        await act(async () => { runOnceButtons[1].props.onClick(); });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
        const afterRunOnceScreen = JSON.stringify(tree!.toJSON());
        if (!afterRunOnceScreen.includes('Succeeded') || Number(reminderCalls) !== 3) {
          return simWorldFailure('C2 expected Run once to execute job once and show Succeeded', JSON.stringify({ reminderCalls, afterRunOnceScreen }));
        }

        // Minute 3: scheduled run still executes after earlier failure.
        clockMs += 60_000;
        const t3 = await scheduler.tick();
        if (t3.started !== 2 || Number(reminderCalls) !== 4) {
          return simWorldFailure('C2 expected scheduled run at minute 3 after earlier failure', JSON.stringify({ t3, reminderCalls }));
        }
        ctx.recorder.event('check', { id: 'C2-U1' });

        // E1: A job still running at its next time is not started twice.
        let released = false;
        let releaseHold: (() => void) | undefined;
        holdReminderPromise = new Promise<void>(resolve => {
          releaseHold = () => {
            released = true;
            resolve();
          };
        });
        const inFlightRun = scheduler.runOnce('booking', 'morning-reminder');
        await new Promise(resolve => setTimeout(resolve, 10));
        const peer = openScheduler();
        const peerRun = await peer.runOnce('booking', 'morning-reminder');
        peer.close();
        if (peerRun.started || peerRun.reason !== 'already-running' || Number(reminderCalls) !== 5) {
          releaseHold?.();
          await inFlightRun;
          return simWorldFailure('E1 expected a second scheduler to refuse the running job', JSON.stringify({ peerRun, reminderCalls }));
        }
        clockMs += 60_000;
        const overlapTick = await scheduler.tick();
        if (overlapTick.skippedRunning < 1 || Number(reminderCalls) !== 5) {
          releaseHold?.();
          await inFlightRun;
          return simWorldFailure('E1 expected running job not to be started twice', JSON.stringify({ overlapTick, reminderCalls }));
        }
        releaseHold?.();
        await inFlightRun;
        if (!released) return simWorldFailure('E1 expected in-flight run to complete', 'not released');
        ctx.recorder.event('check', { id: 'E1' });

        // Persistence + missed run + stopped/archived never run.
        scheduler.close();
        scheduler = openScheduler();
        clockMs += 5 * 60_000;
        const startupTick = await scheduler.tick({ startup: true });
        const lateRow = scheduler.listJobs('booking').find(j => j.name === 'morning-reminder');
        if (startupTick.started !== 2 || !lateRow?.lastLateRun) {
          return simWorldFailure('Expected missed run after restart to run once and mark late', JSON.stringify({ startupTick, lateRow }));
        }

        lifecycle.appendEvent(createAppLifecycleEvent({
          appId: 'booking',
          action: 'paused',
          actor: 'user',
          environment: 'live',
        }, { id: () => 'ev-pause', now: () => new Date(clockMs) }));
        const callsBeforePause = reminderCalls;
        clockMs += 60_000;
        const pausedTick = await scheduler.tick();
        if (pausedTick.started !== 0 || pausedTick.skippedStopped !== 2 || Number(reminderCalls) !== callsBeforePause) {
          return simWorldFailure('Expected stopped/paused app jobs never to run', JSON.stringify({ pausedTick, reminderCalls, callsBeforePause }));
        }

        removedJob = true;
        const remaining = scheduler.listJobs('booking');
        if (remaining.length !== 1 || remaining[0]?.name !== 'db-heartbeat') {
          return simWorldFailure('Expected removed job to disappear from its app schedule', JSON.stringify(remaining));
        }

        scheduler.close();
        const unreadResponse = await routeRequest(new Request('http://nexus.invalid/v1/my-apps/booking/jobs', {
          headers: { authorization: 'Bearer test-owner' },
        }), apiOpts as never, {} as never, null, devProxyRef);
        const unreadBody = await unreadResponse?.json();
        if (unreadResponse?.status !== 503 || unreadBody?.error !== 'jobs-unavailable') {
          return simWorldFailure('Expected unreadable job ledger to return 503 jobs-unavailable', JSON.stringify({ status: unreadResponse?.status, body: unreadBody }));
        }
        return { ok: true };
      } catch (error) {
        const msg = error instanceof Error ? error.stack ?? error.message : String(error);
        return simWorldFailure(`unhandled error: ${msg}`, msg);
      } finally {
        try { tree?.unmount(); } catch { /* ignore */ }
        globals.window = oldWindow;
        globals.IS_REACT_ACT_ENVIRONMENT = oldAct;
        scheduler?.close();
        lifecycle?.close();
        mounted?.appHost.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
