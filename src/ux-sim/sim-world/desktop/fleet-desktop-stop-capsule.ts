// FLEET-DESKTOP-STOP-CAPSULE — Desktop Fleet screen stops a capsule via the official door and refreshes the row
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { holdWorkersInProcess } from '../../../worker/stall-door.js';
import { stopDesktopCapsule } from '../../../../apps/pwa/src/lib/desktop-capsule-stop.js';
import { clickCapsuleStop } from '../../../../apps/pwa/src/test-devices/capsule-stop-click.js';
import { stopLedgerPath } from '../../../agent/stop-request.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { act, create } = requirePwa('react-test-renderer');
const daemonProviderModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
const fleetUtilityModule = '../../../../apps/pwa/src/components/utilities/FleetUtility.tsx';
const { DaemonContext } = await import(daemonProviderModule);
const { FleetUtility } = await import(fleetUtilityModule);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-DESKTOP-STOP-CAPSULE',
    title: 'Desktop Fleet screen stops a capsule via the official door and refreshes the row',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'FLEET-DESKTOP-STOP-CAPSULE');
      const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
      store.upsertHost({ name: 'fixture-host', heartbeatTtlMs: 30000 });
      store.heartbeatHost('fixture-host');
      store.registerWorker({
        id: 'fixture-capsule',
        kind: 'inline-agent',
        owner: 'fixture-session',
        host: 'fixture-host',
        capabilities: { fleet: { driver: 'subagent' } },
      });
      store.setActualState('fixture-capsule', 'working');
      store.registerWorker({
        id: 'finished-capsule',
        kind: 'inline-agent',
        owner: 'fixture-session',
        host: 'fixture-host',
        capabilities: { fleet: { driver: 'subagent' } },
      });
      store.setActualState('finished-capsule', 'done');

      const signals: string[] = [];
      const held = holdWorkersInProcess({
        owns: key => key === 'fixture-capsule' || key === 'finished-capsule',
        stop: key => {
          signals.push(key);
          store.setActualState(key, 'failed');
          return true;
        },
      }, store);

      const previous = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      setElanousConfigDir(root);

      const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

      try {
        const proxy = createDevProxyRuntimeRef();
        const requests: Array<{ path: string; method: string; status: number; body: string | null }> = [];
        let pendingView: Promise<unknown> | undefined;
        let pendingStop: Promise<unknown> | undefined;
        const makeClient = (token: string, noAuth = false) => ({
          fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
            const run = (async () => {
              const headers = new Headers(init?.headers);
              headers.set('authorization', `Bearer ${token}`);
              const options = {
                metaApi: { bearerToken: 'fixture-owner-token', noAuth },
                workerRegistrySnapshot: () => store.snapshot(),
              } as NexusHttpServerOpts;
              const response = await routeRequest(
                new Request(`http://nexus.sim${path}`, { ...init, headers }),
                options,
                {} as never,
                null,
                proxy,
              );
              assert.ok(response);
              requests.push({ path, method: init?.method ?? 'GET', status: response.status, body: typeof init?.body === 'string' ? init.body : null });
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              return response.json() as Promise<T>;
            })();
            if (path === '/v1/fleet/view') pendingView = run;
            if (path === '/v1/desktop/capsules/stop') pendingStop = run;
            return run;
          },
        });

        const ownerClient = makeClient('fixture-owner-token');

        // C1: Desktop Fleet screen renders capsule row, sends exactly one stop request, and refreshes the row.
        let tree: { root: any; unmount: () => Promise<void> } | undefined;
        await act(async () => {
          tree = create(
            createElement(
              DaemonContext.Provider,
              {
                value: {
                  config: { baseUrl: 'http://nexus.sim', token: 'fixture-owner-token', provider: '' },
                  setConfig: () => {},
                  client: ownerClient,
                  sessionId: 'fixture-session',
                  setSessionId: () => {},
                },
              },
              createElement(FleetUtility, null),
            ),
          );
        });
        await act(async () => {
          await pendingView;
        });
        try {
          assert.equal(tree!.root.findAllByProps({ 'data-fleet-capsule': 'fixture-capsule' }).length, 1);
          const stopButton = tree!.root.findAllByType('button').find((b: any) => b.children.join('') === 'Stop');
          assert.ok(stopButton, 'FleetView row should render a Stop button');
          const firstView = pendingView;
          await act(async () => {
            stopButton.props.onClick();
            stopButton.props.onClick();
            await pendingStop;
          });
          if (pendingView && pendingView !== firstView) {
            await act(async () => {
              await pendingView;
            });
          }
          assert.deepEqual(signals, ['fixture-capsule']);
          assert.equal(store.getWorker('fixture-capsule')?.actualState, 'failed');
          const stopCalls = requests.filter(r => r.path === '/v1/desktop/capsules/stop');
          assert.equal(stopCalls.length, 1);
          assert.equal(stopCalls[0]!.status, 200);
          // U1: the synthetic click uses the shipped desktop stop endpoint, not a shadow stop.
          const actualStop = { method: stopCalls[0]!.method, body: stopCalls[0]!.body };
          const expectedStop = { method: 'POST', body: JSON.stringify({ id: 'fixture-capsule' }) };
          assert.deepEqual(actualStop, expectedStop, `Synthetic stop used the wrong real entry: expected ${JSON.stringify(expectedStop)}, observed ${JSON.stringify(actualStop)}`);
          const viewCalls = requests.filter(r => r.path === '/v1/fleet/view');
          assert.equal(viewCalls.length, 2);
          assert.equal(tree!.root.findAllByProps({ 'data-fleet-capsule': 'fixture-capsule' }).length, 0);
          assert.deepEqual(tree!.root.findByProps({ 'data-fleet-empty': '' }).children, ['No live capsules']);
          const stoppedRows = tree!.root.findAllByProps({ 'data-fleet-stopped': 'fixture-capsule' });
          assert.equal(stoppedRows.length, 1, `Stopped row missing for fixture-capsule: expected 1, observed ${stoppedRows.length}`);
          const stoppedText = stoppedRows[0].findAllByType('td').map((cell: any) => cell.children.join(''));
          assert.deepEqual(stoppedText, ['fixture-capsule', 'Stopped'], `Stopped row has wrong values: expected fixture-capsule,Stopped; observed ${stoppedText.join(',')}`);
        } finally {
          const mounted = tree;
          if (mounted) await act(async () => mounted.unmount());
        }

        // E1: Stop on a finished capsule is a no-op (no stop signal, stays done).
        assert.deepEqual(await clickCapsuleStop(ownerClient, 'finished-capsule'), {
          text: 'Finished',
          rowUpdated: false,
        });
        assert.deepEqual(signals, ['fixture-capsule']);
        assert.equal(store.getWorker('finished-capsule')?.actualState, 'done');

        // E2: Non-owner credentials (foreign token and noAuth read) are refused without stopping.
        store.setActualState('fixture-capsule', 'working');
        const foreignClient = makeClient('fixture-foreign-token', false);
        const noAuthClient = makeClient('fixture-foreign-token', true);
        await assert.rejects(() => stopDesktopCapsule(foreignClient, 'fixture-capsule'), /HTTP 401/);
        await assert.rejects(() => stopDesktopCapsule(noAuthClient, 'fixture-capsule'), /HTTP 403/);
        assert.deepEqual(signals, ['fixture-capsule']);
        assert.equal(store.getWorker('fixture-capsule')?.actualState, 'working');

        const rows = readFileSync(stopLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(rows.length, 2);
        assert.equal(rows[0].who, 'desktop:bearer-match', `Synthetic stop missed the real desktop stop door: expected desktop:bearer-match, observed ${String(rows[0].who)}`);
        assert.deepEqual(rows.map(r => ({ target: r.target, stopped: r.stopped, alreadyEnded: r.alreadyEnded })), [
          { target: 'worker:fixture-capsule', stopped: true, alreadyEnded: false },
          { target: 'worker:finished-capsule', stopped: false, alreadyEnded: true },
        ]);

        ctx.recorder.event('desktop.fleet.stop', {
          stopCalls: 1,
          refreshed: true,
          finishedNoOp: true,
          nonOwnerRefused: true,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 2 });
        return { ok: true };
      } finally {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
        held.release();
        store.close();
        if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
      }
    },
  },
];
