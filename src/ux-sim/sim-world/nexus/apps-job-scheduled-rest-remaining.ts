import { strictEqual } from 'node:assert';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { appSecretId } from '../../../nexus/config/secrets/app-secret-ledger.js';
import { setAppSecretValue } from '../../../nexus/config/secrets/file-backend.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { runNexus } from '../../../nexus/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'APPS-JOB-SCHEDULED-REST-REMAINING';

async function waitFor(check: () => Promise<string | null>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'never ran';
  while (Date.now() < deadline) {
    const reason = await check();
    if (reason === null) return;
    lastReason = reason;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error(`timed out waiting for scheduled job: ${lastReason}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Declared app jobs run on schedule through Nexus startup, persist runs, retry after failure, and run once on demand',
    async run(ctx) {
      const root = realpathSync(join(ctx.universeRoot));
      const stateDir = join(root, `state-s${ctx.seed}`);
      const slug = `scheduled-demo-${ctx.seed}`;
      const appDir = join(stateDir, 'nexus', 'apps', slug);
      const token = `sim-nexus-token-${ctx.seed}`;
      mkdirSync(join(appDir, 'out'), { recursive: true });
      writeFileSync(join(stateDir, 'acp-token'), `${token}\n`);
      writeFileSync(join(appDir, 'out', 'index.html'), '<!doctype html><html><body>ok</body></html>\n');
      writeFileSync(join(appDir, 'app.yaml'), [
        'apiVersion: elanous.app/v0',
        `slug: ${slug}`,
        'title: Scheduled Demo',
        'frontend:',
        '  kind: static-export',
        '  out: out',
        'tables:',
        '  runs:',
        '    columns:',
        '      id: { type: integer, primary: true }',
        '      note: { type: text }',
        'roles:',
        '  owner: { via: nexus-session }',
        'rpc:',
        '  record_tick:',
        '    allow: [owner]',
        '    params:',
        '      note: { type: text }',
        '    sql: "INSERT INTO runs (note) VALUES (:note) RETURNING id, note"',
        '  list_runs:',
        '    allow: [owner]',
        '    sql: "SELECT id, note FROM runs ORDER BY id"',
        'actions:',
        '  digest:',
        '    builtin: summarize',
        '    input: { text: text }',
        '    output: { text: text }',
        '    uses: [cred:openai.api_key]',
        'jobs:',
        '  tick_db:',
        '    title: Minute DB tick',
        '    schedule: "* * * * *"',
        '    timezone: UTC',
        '    rpc: record_tick',
        '    params:',
        '      note: cron-tick',
        '  daily_digest:',
        '    title: Digest job',
        '    schedule: "*/5 * * * *"',
        '    timezone: UTC',
        '    action: digest',
        '    input:',
        '      text: hello',
        '',
      ].join('\n'));

      let fakeNow = new Date('2026-12-30T10:00:00.000Z');
      let digestCalls = 0;
      let nexus: Awaited<ReturnType<typeof runNexus>> | undefined;
      try {
        setElanousConfigDir(stateDir);
        setTestStateRoot(stateDir);
        await setAppSecretValue(appSecretId(slug, 'OPENAI_API_KEY'), 'sim-openai-key');
        nexus = await runNexus({
          detachForTesting: true,
          skipHttpServer: false,
          skipRuntimeApi: false,
          skipSupervisor: true,
          mcpEnabled: false,
          skipEnvMigration: true,
          skipRestoreFromPending: true,
          registerDaemonTab: false,
          registerSettingsTab: false,
          skipPushcutChannel: true,
          skipPwaChannel: true,
          skipTelegramChannel: true,
          skipDiscordChannel: true,
          skipTerminalChannel: true,
          skipIntentPrediction: true,
          cleanGhostTailscaleServeFn: async () => {},
          toolCwd: stateDir,
          httpStartPort: 52000 + Math.floor(Math.random() * 1000),
          appActionDepsForTesting: {
            summarize: async ({ text }) => {
              digestCalls += 1;
              if (digestCalls === 1) throw new Error('provider timeout\nstack line 2');
              return `summary: ${text}`;
            },
          },
          appScheduledJobsForTesting: {
            now: () => fakeNow,
            pollIntervalMs: 40,
          },
        });
        if (!nexus?.httpServer) throw new Error('Nexus HTTP server did not start');
        const baseUrl = nexus.httpServer.url;
        const headers = { authorization: `Bearer ${token}` };

        // C1: jobs run automatically at 10:00 without UI open, persist to app DB, and show nextRunAt + lastRun.
        await waitFor(async () => {
          const res = await fetch(`${baseUrl}/v1/my-apps/hosted:${slug}/jobs`, { headers });
          const text = await res.text();
          if (res.status !== 200) return `status=${res.status} body=${text}`;
          const body = JSON.parse(text) as { jobs: Array<{ id: string; nextRunAt: string | null; lastRun: { status: string; resultSummary?: string; errorLine?: string; trigger: string } | null }> };
          const tick = body.jobs.find(j => j.id === 'tick_db');
          const digest = body.jobs.find(j => j.id === 'daily_digest');
          if (tick?.lastRun?.status === 'succeeded' && digest?.lastRun?.status === 'failed') return null;
          return `jobs=${JSON.stringify(body.jobs)}`;
        });

        const initialRes = await fetch(`${baseUrl}/v1/my-apps/hosted:${slug}/jobs`, { headers });
        strictEqual(initialRes.status, 200, 'initial jobs status');
        const initialBody = await initialRes.json() as { jobs: Array<{ id: string; nextRunAt: string | null; lastRun: { status: string; resultSummary?: string; errorLine?: string; trigger: string } | null }> };
        const tick0 = initialBody.jobs.find(j => j.id === 'tick_db');
        const digest0 = initialBody.jobs.find(j => j.id === 'daily_digest');
        strictEqual(tick0?.nextRunAt, '2026-12-30T10:01:00.000Z', 'tick_db nextRunAt');
        strictEqual(tick0?.lastRun?.status, 'succeeded', 'tick_db initial status');
        strictEqual(tick0?.lastRun?.resultSummary, 'rows=1', 'tick_db initial resultSummary');
        strictEqual(tick0?.lastRun?.trigger, 'scheduled', 'tick_db initial trigger');
        strictEqual(digest0?.nextRunAt, '2026-12-30T10:05:00.000Z', 'daily_digest nextRunAt');
        strictEqual(digest0?.lastRun?.status, 'failed', 'daily_digest initial status');
        strictEqual(digest0?.lastRun?.errorLine, 'provider-failed', 'daily_digest errorLine');
        ctx.recorder.event('c1.initial', { tickStatus: tick0?.lastRun?.status, digestStatus: digest0?.lastRun?.status });

        // E1: same minute slot does not re-run.
        fakeNow = new Date('2026-12-30T10:00:30.000Z');
        await new Promise(resolve => setTimeout(resolve, 100));
        strictEqual(digestCalls, 1, 'digestCalls after same-minute poll');

        // C2: failed job runs again at its next scheduled time (10:05:00Z).
        fakeNow = new Date('2026-12-30T10:05:00.000Z');
        if (!nexus.appScheduledJobs) throw new Error('scheduled jobs not wired');
        await nexus.appScheduledJobs.tick();
        await waitFor(async () => {
          const res = await fetch(`${baseUrl}/v1/my-apps/hosted:${slug}/jobs`, { headers });
          const text = await res.text();
          if (res.status !== 200) return `status=${res.status} body=${text}`;
          const body = JSON.parse(text) as { jobs: Array<{ id: string; lastRun: { status: string; resultSummary?: string } | null }> };
          return body.jobs.find(j => j.id === 'daily_digest')?.lastRun?.status === 'succeeded'
            ? null
            : `jobs=${JSON.stringify(body.jobs)}`;
        });
        const retryRes = await fetch(`${baseUrl}/v1/my-apps/hosted:${slug}/jobs`, { headers });
        const retryBody = await retryRes.json() as { jobs: Array<{ id: string; lastRun: { status: string; resultSummary?: string } | null }> };
        strictEqual(retryBody.jobs.find(j => j.id === 'daily_digest')?.lastRun?.resultSummary, 'summary: hello', 'daily_digest retry resultSummary');
        ctx.recorder.event('c2.retry', { digestCalls });

        // C2: «Run once» / «지금 한 번 실행» triggers exactly one immediate run.
        const runOnceRes = await fetch(`${baseUrl}/v1/my-apps/hosted:${slug}/jobs/tick_db/run`, { method: 'POST', headers });
        strictEqual(runOnceRes.status, 200, 'runOnce status');
        const runOnceBody = await runOnceRes.json() as { run: { status: string; trigger: string; resultSummary?: string } };
        strictEqual(runOnceBody.run.status, 'succeeded', 'runOnce run status');
        strictEqual(runOnceBody.run.trigger, 'manual', 'runOnce trigger');
        strictEqual(runOnceBody.run.resultSummary, 'rows=1', 'runOnce resultSummary');
        ctx.recorder.event('c2.runOnce', { trigger: runOnceBody.run.trigger });

        const jobsAfterRelease = nexus.appScheduledJobs;
        if (!jobsAfterRelease) throw new Error('scheduled jobs not wired');
        await nexus.release();
        nexus = undefined;
        strictEqual(jobsAfterRelease.list(slug)?.find(job => job.id === 'tick_db')?.lastRun, null, 'release closes app database');
        await jobsAfterRelease.tick();
        strictEqual(jobsAfterRelease.list(slug)?.find(job => job.id === 'tick_db')?.lastRun, null, 'stopped runner does not reopen database');

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error), 'scheduled-jobs-failed');
      } finally {
        await nexus?.release();
        resetElanousConfigDir();
        setTestStateRoot(null);
        rmSync(stateDir, { recursive: true, force: true });
      }
    },
  },
];
