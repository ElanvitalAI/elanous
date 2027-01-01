// APPS-SLEEP-WAKE-REST-OPEN — Idle app sleeps with no process, card renders 자는 중, concurrent visits wake once via shipped Nexus HTTP entry
import { match, strictEqual } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import type { AppCard } from '../../../app-card/card.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import type { AppServiceBinding } from '../../../nexus/apps/app-service-runtime.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createObjectStore } from '../../../storage/object-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const IDLE_TIMEOUT_MS = 120; // source: src/ux-sim/sim-world/nexus/apps-sleep-wake-rest-open.ts

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs: number, message: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    // wait-reason: poll until idle timeout triggers sleep and child process exits
    await new Promise(resolve => setTimeout(resolve, 25)); // source: src/ux-sim/sim-world/nexus/apps-sleep-wake-rest-open.ts
  }
  strictEqual(predicate(), true, message);
}

const CHILD_SERVER_SCRIPT = `
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    return new Response('app-awake-pid-' + process.pid + ':' + path, { status: 200 });
  },
});
process.stdout.write('READY:' + server.port + ':' + process.pid + '\\n');
const shutdown = () => { server.stop(true); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPS-SLEEP-WAKE-REST-OPEN',
    title: 'Idle app sleeps with no process, card renders 자는 중, concurrent visits wake once and all succeed',
    async run(ctx) {
      const root = join(ctx.universeRoot, `sleep-wake-${ctx.seed}-${crypto.randomUUID()}`);
      const previousConfig = getElanousConfigDirOverride();
      setElanousConfigDir(join(root, 'config'));
      mkdirSync(join(root, 'hosted'), { recursive: true });
      mkdirSync(join(root, 'logs'), { recursive: true });
      const { appHost } = loadNexusAppHost(join(root, 'hosted'), undefined, {
        dir: join(root, 'auth'),
        databaseDirectory: join(root, 'db'),
        key: crypto.randomUUID() + crypto.randomUUID(),
      });
      const ledger = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
      const simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
      const thumbnails = createObjectStore({
        provider: 'local',
        localDir: join(root, 'objects'),
        bucket: '',
        publicBucket: '',
        prefix: '',
      });
      const openVersions = () => createAppVersionStore({
        databasePath: join(root, 'versions.sqlite'),
        lifecycle: ledger,
        simulations,
        thumbnails,
      });

      let starts = 0;
      let stops = 0;
      let answered = 0;
      const pids: number[] = [];
      const activeChildren = new Set<{ pid: number; kill: () => Promise<void> }>();

      const spawnRealAppService = async (): Promise<AppServiceBinding> => {
        const child = spawn(process.execPath, ['-e', CHILD_SERVER_SCRIPT], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const ready = await new Promise<{ port: number; pid: number }>((resolve, reject) => {
          let buf = '';
          const timer = setTimeout(() => reject(new Error('child app server did not become ready')), 5_000); // source: src/ux-sim/sim-world/nexus/apps-sleep-wake-rest-open.ts
          child.stdout?.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            const line = buf.split('\n').find(entry => entry.startsWith('READY:'));
            if (!line) return;
            clearTimeout(timer);
            const [, portStr, pidStr] = line.trim().split(':');
            resolve({ port: Number(portStr), pid: Number(pidStr) });
          });
          child.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`child app server exited early (${code})`));
          });
        });

        starts += 1;
        pids.push(ready.pid);
        let stopped = false;
        const stop = async (): Promise<void> => {
          if (stopped) return;
          stopped = true;
          stops += 1;
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            await Promise.race([
              new Promise<void>(resolve => child.once('close', () => resolve())),
              // wait-reason: bound wait for SIGTERM before SIGKILL fallback
              new Promise<void>(resolve => setTimeout(resolve, 1_000)), // source: src/ux-sim/sim-world/nexus/apps-sleep-wake-rest-open.ts
            ]);
            if (child.exitCode === null && child.signalCode === null) {
              child.kill('SIGKILL');
              await new Promise<void>(resolve => child.once('close', () => resolve()));
            }
          }
          activeChildren.delete(handle);
        };
        const handle = { pid: ready.pid, kill: stop };
        activeChildren.add(handle);

        return {
          ownerId: 'owner-1',
          runId: 'run-1',
          artifactDigest: 'a'.repeat(64),
          apiPrefix: '/api',
          port: ready.port,
          pid: ready.pid,
          logs: { directory: join(root, 'logs'), read: () => [] },
          async proxy(req: Request): Promise<Response> {
            const target = new URL(req.url);
            const upstream = await fetch(`http://127.0.0.1:${ready.port}${target.pathname}${target.search}`);
            const text = await upstream.text();
            answered += 1;
            return new Response(text, { status: upstream.status, headers: upstream.headers });
          },
          stop,
        };
      };

      const bearerToken = 'owner-sleep-wake-token';
      const eventBus = new NexusEventBus();
      const state = createNexusState({ nexusVersion: 'test', phase: 'sleep-wake' });
      state.bus = eventBus;
      const server = startNexusHttpServer({
        state,
        registry: new TabRegistry(state),
        eventBus,
        hostname: '127.0.0.1',
        startPort: 46_600 + Math.floor(ctx.random() * 500), // source: src/ux-sim/sim-world/nexus/apps-sleep-wake-rest-open.ts
        appHost,
        appCatalogRoot: root,
        appLifecycleSnapshots: () => ledger.snapshots(),
        appVersionStore: openVersions,
        metaApi: { bearerToken, noAuth: false },
      });

      const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      try {
        const event = (action: 'created' | 'promoted', id: string, extra: object = {}) =>
          createAppLifecycleEvent(
            { appId: 'notes', action, actor: 'user', environment: 'live', ...extra },
            { id: () => id, now: () => new Date(`2026-01-0${id === 'create' ? 1 : 2}T00:00:00.000Z`) },
          );
        const fingerprint = 'a'.repeat(64);
        ledger.appendEvent(event('created', 'create'));
        ledger.appendEvent(event('promoted', 'promote', {
          appVersion: 'v1',
          appFingerprint: fingerprint,
          receiptId: 'receipt-1',
          runId: 'run-1',
        }));
        simulations.record({
          runId: 'run-1',
          events: [{ kind: 'app.sim.step', appId: 'notes', runId: 'run-1', ts: 1, data: { step: 'preview', message: 'ok', receiptId: 'receipt-1' } }],
          receipts: [{ id: 'receipt-1', appId: 'notes', runId: 'run-1', appFingerprint: fingerprint, outcome: 'passed', summary: 'ok' }],
        });
        const key = `apps/notes/versions/v1/${fingerprint}/receipt-1.png`;
        thumbnails.put(key, Buffer.from('image'), { contentType: 'image/png' });
        const writer = openVersions();
        try { writer.checkpoint('notes', { eventId: 'promote', trigger: 'deploy', summary: 'Initial', thumbnailObjectKey: key }); } finally { writer.close(); }

        const initialService = await spawnRealAppService();
        const initialPid = pids[0]!;
        strictEqual(isPidAlive(initialPid), true, `expected initial app pid ${initialPid} to be alive`);
        appHost.registerDynamicService?.({
          appSlug: 'notes',
          userSlug: 'alice',
          ownerId: 'owner-1',
          runId: 'run-1',
          artifactDigest: 'a'.repeat(64),
          routeNonce: 'b'.repeat(48),
          manifest: { apiVersion: 'elanous.app/v0', slug: 'notes', title: 'Notes', version: 'v1', kind: 'service', frontend: { kind: 'static-export', out: 'out' } },
          service: initialService,
          wake: spawnRealAppService,
          idleTimeoutMs: IDLE_TIMEOUT_MS,
          stateRoot: root,
          stillAuthorized: () => true,
        });

        strictEqual(appHost.getManifest('notes')?.title, 'Notes');

        // C1: Idleness triggers sleep -> OS process exits (no process) -> /v1/my-apps card renders «자는 중» -> first visit wakes real app and is answered by it.
        await waitUntil(
          () => appHost.sleepState?.('notes')?.asleep === true && !isPidAlive(initialPid),
          3_000,
          'expected idle timeout to put app to sleep and terminate its OS process',
        );
        strictEqual(isPidAlive(initialPid), false, `expected no running process for idle app (pid ${initialPid})`);
        strictEqual(stops, 1, `expected 1 stop after idle sleep, observed ${stops}`);

        const asleepListRes = await fetch(`${server.url}/v1/my-apps`, {
          headers: { authorization: `Bearer ${bearerToken}` },
        });
        strictEqual(asleepListRes.status, 200, `expected my-apps 200, observed ${asleepListRes.status}`);
        const asleepBody = await asleepListRes.json() as { apps: AppCard[] };
        const asleepCard = asleepBody.apps.find(app => app.id === 'hosted:notes');
        strictEqual(asleepCard?.state, 'asleep', `expected asleep card state, observed ${asleepCard?.state}`);

        const React = requirePwa('react');
        const { act } = React;
        const { createRoot } = requirePwa('react-dom/client');
        const { MyAppCard } = await import('../../../../apps/pwa/src/components/my-apps/MyAppCard.js');
        const renderKoreanCard = async (card: AppCard): Promise<string> => {
          const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
          const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
          const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/', pretendToBeVisual: true });
          Object.defineProperty(dom.window.navigator, 'language', { value: 'ko-KR' });
          for (const key of keys) {
            if (key === 'IS_REACT_ACT_ENVIRONMENT') {
              Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: true });
            } else {
              Object.defineProperty(globalThis, key, {
                configurable: true,
                writable: true,
                value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key],
              });
            }
          }
          const reactRoot = createRoot(dom.window.document.getElementById('root')!);
          try {
            await act(async () => {
              reactRoot.render(React.createElement(MyAppCard, { app: card, act: async () => {} }));
            });
            return dom.window.document.getElementById('root')!.innerHTML;
          } finally {
            await act(async () => { reactRoot.unmount(); });
            dom.window.close();
            for (const key of keys) {
              const descriptor = saved[key];
              if (descriptor) Object.defineProperty(globalThis, key, descriptor);
              else delete (globalThis as Record<string, unknown>)[key];
            }
          }
        };
        const asleepHtml = await renderKoreanCard(asleepCard!);
        match(asleepHtml, /자는 중/, `expected rendered MyAppCard to display 자는 중, got: ${asleepHtml}`);

        const firstVisit = await fetch(`${server.url}/hello`, {
          headers: { host: 'notes.app.localhost' },
        });
        strictEqual(firstVisit.status, 200, `expected first visit 200 after wake, observed ${firstVisit.status}`);
        const wokenPid1 = pids[1]!;
        strictEqual(wokenPid1 !== initialPid, true, 'expected woken process to have a new PID');
        strictEqual(isPidAlive(wokenPid1), true, `expected woken process ${wokenPid1} to be alive`);
        strictEqual(await firstVisit.text(), `app-awake-pid-${wokenPid1}:/hello`, 'expected woken app process to answer first visit');
        strictEqual(starts, 2, `expected 2 total starts after first wake, observed ${starts}`);

        // C2: Wait for idleness again, then send 10 concurrent visits through shipped Nexus HTTP entry -> one start, all ten answered.
        await waitUntil(
          () => appHost.sleepState?.('notes')?.asleep === true && !isPidAlive(wokenPid1),
          3_000,
          'expected second idle timeout to put app to sleep and terminate its OS process',
        );
        strictEqual(isPidAlive(wokenPid1), false, `expected no running process before burst (pid ${wokenPid1})`);

        const burstResponses = await Promise.all(
          Array.from({ length: 10 }, (_, idx) =>
            fetch(`${server.url}/visit-${idx}`, {
              headers: { host: 'notes.app.localhost' },
            }),
          ),
        );
        const wokenPid2 = pids[2]!;
        strictEqual(starts, 3, `expected exactly one wake start for 10 concurrent visits (total 3), observed ${starts}`);
        strictEqual(isPidAlive(wokenPid2), true, `expected burst-woken process ${wokenPid2} to be alive`);
        for (let idx = 0; idx < 10; idx += 1) {
          const res = burstResponses[idx]!;
          strictEqual(res.status, 200, `expected burst visit ${idx} status 200, observed ${res.status}`);
          strictEqual(
            await res.text(),
            `app-awake-pid-${wokenPid2}:/visit-${idx}`,
            `expected burst visit ${idx} answered by single woken start`,
          );
        }
        strictEqual(answered, 11, `expected 11 total answered visits (1 + 10), observed ${answered}`);
        strictEqual(appHost.requestMetrics('notes')?.requests, 11);
        strictEqual(appHost.getManifest('notes')?.title, 'Notes');

        // U1: Verify shipped Nexus HTTP entry reflects awake state on /v1/my-apps and renders live Korean label (공개 중).
        const awakeListRes = await fetch(`${server.url}/v1/my-apps`, {
          headers: { authorization: `Bearer ${bearerToken}` },
        });
        strictEqual(awakeListRes.status, 200, `expected awake my-apps 200, observed ${awakeListRes.status}`);
        const awakeBody = await awakeListRes.json() as { apps: AppCard[] };
        const awakeCard = awakeBody.apps.find(app => app.id === 'hosted:notes');
        strictEqual(awakeCard?.state, 'live', `expected live card state after wake via shipped entry, observed ${awakeCard?.state}`);
        const awakeHtml = await renderKoreanCard(awakeCard!);
        match(awakeHtml, /공개 중/, `expected rendered awake MyAppCard to display 공개 중, got: ${awakeHtml}`);

        ctx.recorder.event('sleep-wake-verified', { starts, stops, pids, answered });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, message);
      } finally {
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else delete (globalThis as { navigator?: unknown }).navigator;
        await Promise.all([...activeChildren].map(child => child.kill().catch(() => {})));
        server.stop();
        appHost.close();
        ledger.close();
        simulations.close();
        if (previousConfig) setElanousConfigDir(previousConfig);
        else resetElanousConfigDir();
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
