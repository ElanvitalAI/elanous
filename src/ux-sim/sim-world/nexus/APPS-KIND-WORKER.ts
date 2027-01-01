import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { AppCard } from '../../../app-card/card.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { openAppWorkList } from '../../../app-run/work-list.js';
import { startAppWorker, type AppWorkerBinding } from '../../../app-run/worker.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { reopenSealedAppSource, sealAppSource } from '../../../nexus/apps/app-source-seal.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(25);
  }
  throw new Error(`Expected ${label} within ${timeoutMs}ms; observed timeout`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-KIND-WORKER',
  title: 'A background worker completes service work after the response and across restarts',
  async run(ctx) {
    let worker: AppWorkerBinding | undefined;
    const root = realpathSync(mkdirSync(join(ctx.universeRoot, `worker-app-${ctx.seed}`), { recursive: true })
      ? join(ctx.universeRoot, `worker-app-${ctx.seed}`)
      : join(ctx.universeRoot, `worker-app-${ctx.seed}`));
    const sourceRoot = join(root, 'source');
    const sealRoot = join(root, 'seals');
    const runtimeRoot = join(root, 'runtime');
    const stateRoot = join(root, 'state');
    const appsDir = join(root, 'apps');
    const appDir = join(appsDir, 'mailer');
    for (const dir of [sourceRoot, sealRoot, runtimeRoot, stateRoot, join(sourceRoot, 'backend'), join(appDir, 'out')]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const workDbPath = join(stateRoot, 'work-list.db');
    const sentLogPath = join(runtimeRoot, 'sent-bookings.log');
    const startedFlagPath = join(runtimeRoot, 'mid-row-started.flag');
    const crashOnceFlagPath = join(runtimeRoot, 'crash-once.flag');

    const workerSource = [
      `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';`,
      `const sentLog = ${JSON.stringify(sentLogPath)};`,
      `const startedFlag = ${JSON.stringify(startedFlagPath)};`,
      `const crashOnceFlag = ${JSON.stringify(crashOnceFlagPath)};`,
      `function readSent(): string[] { return existsSync(sentLog) ? readFileSync(sentLog, 'utf8').trim().split('\\n').filter(Boolean) : []; }`,
      `export default {`,
      `  alreadyDone(item: { idempotencyKey: string | null }) {`,
      `    return !!item.idempotencyKey && readSent().includes(item.idempotencyKey);`,
      `  },`,
      `  async work(item: { task: string; payload: { bookingId?: number; shouldFail?: boolean; crashMidRow?: boolean }; idempotencyKey: string | null }) {`,
      `    if (item.payload?.shouldFail) throw new Error('smtp permanently unavailable');`,
      `    if (item.payload?.crashMidRow && !existsSync(crashOnceFlag)) {`,
      `      writeFileSync(crashOnceFlag, '1');`,
      `      writeFileSync(startedFlag, String(process.pid));`,
      `      await Bun.sleep(10_000);`,
      `    }`,
      `    appendFileSync(sentLog, (item.idempotencyKey ?? item.task) + '\\n');`,
      `  },`,
      `};`,
      '',
    ].join('\n');

    writeFileSync(join(sourceRoot, 'backend/worker.ts'), workerSource, { mode: 0o600 });
    writeFileSync(join(sourceRoot, 'ARCHITECTURE.md'), '# mailer worker\n', { mode: 0o600 });

    const invalidWorkerArtifact = {
      schemaVersion: 'source-artifact@1',
      root: sourceRoot,
      files: { 'backend/worker.ts': sha(workerSource), 'ARCHITECTURE.md': sha('# mailer worker\n') },
      metadata: { runtime: { kind: 'worker', startCommand: ['bun', 'backend/worker.ts'], port: 31555 }, apiPrefix: '/api' },
      executed: false,
      published: false,
    };
    writeFileSync(join(sourceRoot, 'source-artifact.json'), JSON.stringify(invalidWorkerArtifact), { mode: 0o600 });

    let badSealed = false;
    try {
      await sealAppSource({ sourceRoot, sealRoot, ownerId: 'owner-a', runId: `run-${ctx.seed}`, stillAuthorized: () => true });
    } catch {
      badSealed = true;
    }
    if (!badSealed) {
      return { ok: false, diff: 'Expected sealAppSource to refuse kind: worker with a port; observed seal accepted' };
    }

    const validWorkerArtifact = {
      schemaVersion: 'source-artifact@1',
      root: sourceRoot,
      files: { 'backend/worker.ts': sha(workerSource), 'ARCHITECTURE.md': sha('# mailer worker\n') },
      metadata: { runtime: { kind: 'worker', startCommand: ['bun', 'backend/worker.ts'] }, apiPrefix: '/api' },
      executed: false,
      published: false,
    };
    writeFileSync(join(sourceRoot, 'source-artifact.json'), JSON.stringify(validWorkerArtifact), { mode: 0o600 });
    const sealed = await sealAppSource({ sourceRoot, sealRoot, ownerId: 'owner-a', runId: `run-${ctx.seed}`, stillAuthorized: () => true });
    const reopened = reopenSealedAppSource({ sourceRoot, sealRoot, sealPath: sealed.sealPath, ownerId: 'owner-a', runId: `run-${ctx.seed}`, artifactDigest: sealed.artifactDigest });
    deepStrictEqual(reopened.runtime, sealed.runtime);

    const serviceList = openAppWorkList({
      dbPath: workDbPath,
      ownerId: 'owner-a',
      appSlug: 'mailer',
      defaultLeaseMs: 120,
      defaultMaxAttempts: 2,
    });

    try {
      // Service adds a row for booking 12 after returning its response, plus a duplicate idempotencyKey
      const booking12 = serviceList.enqueue('send-mail', { bookingId: 12 }, { idempotencyKey: 'booking:12' });
      const duplicate12 = serviceList.enqueue('send-mail', { bookingId: 12 }, { idempotencyKey: 'booking:12' });
      strictEqual(duplicate12.id, booking12.id, 'Expected duplicate idempotencyKey to return existing row');

      // Also enqueue a row that will be interrupted mid-flight by killing the worker
      const booking13 = serviceList.enqueue('send-mail', { bookingId: 13, crashMidRow: true }, { idempotencyKey: 'booking:13', maxAttempts: 3 });

      worker = await startAppWorker({
        sealed,
        ownerId: 'owner-a',
        runId: `run-${ctx.seed}`,
        appSlug: 'mailer',
        runtimeRoot,
        stateRoot,
        workDbPath,
        leaseMs: 120,
        pollIntervalMs: 20,
        restartDelayMs: 20,
        maxRestarts: 5,
        stillAuthorized: () => true,
        allowUnsandboxedInTest: process.platform !== 'darwin',
      });

      // Wait for booking 12 to complete and booking 13 to start mid-row
      await waitFor(() => existsSync(startedFlagPath) && serviceList.isDone('booking:12'), 5_000, 'booking:12 done and booking:13 started');

      // Kill the worker mid-row
      const crashedPid = Number(readFileSync(startedFlagPath, 'utf8').trim());
      process.kill(crashedPid, 'SIGKILL');

      // Keeper restarts the worker; expired claim for booking:13 is reclaimed and completed
      await waitFor(() => worker!.restarts >= 1 && serviceList.isDone('booking:13'), 5_000, 'restarted worker to complete booking:13');

      // Enqueue a repeatedly failing row and wait for it to be set aside
      const badRow = serviceList.enqueue('send-mail', { bookingId: 99, shouldFail: true }, { idempotencyKey: 'booking:99', maxAttempts: 2 });
      await waitFor(() => serviceList.get(badRow.id)?.status === 'failed', 5_000, 'repeatedly failing row to be set aside');

      // Duplicate enqueue after completion must not re-run handler
      serviceList.enqueue('send-mail', { bookingId: 12 }, { idempotencyKey: 'booking:12' });
      const sentLines = readFileSync(sentLogPath, 'utf8').trim().split('\n').filter(Boolean);
      deepStrictEqual(sentLines, ['booking:12', 'booking:13'], `Expected each completed booking sent once; observed ${JSON.stringify(sentLines)}`);

      // Card lists remaining and failed counts and renders them
      writeFileSync(join(appDir, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: mailer\ntitle: Mailer\nkind: worker\nfrontend: { kind: static-export, out: out }\n');
      writeFileSync(join(appDir, 'out', 'index.html'), '<html><body>Mailer</body></html>');
      const { appHost } = loadNexusAppHost(appsDir);
      try {
        const source = {
          root: stateRoot,
          host: appHost,
          lifecycles: () => [],
          versions: () => ({ list: () => [], close: () => {} }),
          workCounts: (slug: string) => slug === 'mailer' ? worker!.counts() : undefined,
        } as unknown as AppCardSources;
        const response = await handleMyApps(new Request('http://localhost/v1/my-apps'), source);
        strictEqual(response.status, 200);
        const { apps } = await response.json() as { apps: AppCard[] };
        const card = apps.find(item => item.id === 'hosted:mailer');
        if (!card || card.kind !== 'worker') {
          return { ok: false, diff: `Expected worker card for hosted:mailer; observed ${JSON.stringify(card)}` };
        }
        deepStrictEqual(card.workCounts, { remaining: 0, failed: 1, pending: 0, claimed: 0, done: 2 });
        const React = requirePwa('react');
        const { renderToStaticMarkup } = requirePwa('react-dom/server');
        const { MyAppCard } = await import('../../../../apps/pwa/src/components/my-apps/MyAppCard.js');
        const html: string = renderToStaticMarkup(React.createElement(MyAppCard, { app: card, act: async () => {} }));
        match(html, /Remaining 0 · Failed 1/);
      } finally {
        appHost.close();
      }

      ctx.recorder.event('worker-completed-after-restart', { restarts: worker.restarts, counts: worker.counts() });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        diff: `Expected worker to complete service rows across restart, deduplicate, set aside failures, and render card counts; observed ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      await worker?.stop();
      serviceList.close();
    }
  },
}];
