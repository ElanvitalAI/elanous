import { join } from 'node:path';
import { createServeElsWorkerReporter, loadElsWorkerLedgerPolicy } from '../../../els/worker-ledger-live.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-LS-HQ-CACHE-1',
    title: 'Live ELS skips offline host probes until TTL expiry',
    async run(ctx) {
      let elapsed = 0;
      const probes: string[] = [];
      const store = new WorkerRegistryStore(join(ctx.universeRoot, 'worker-registry.sqlite'));
      try {
        store.upsertHost({ name: 'hq', principal: 'sim' });
        const reporter = createServeElsWorkerReporter(store, {
          policy: { ...loadElsWorkerLedgerPolicy(), hostProbeTtlMs: 1000 },
          now: () => elapsed,
          journalPaneIds: () => new Set(['remote']),
          probeHost: async (host) => {
            probes.push(host);
            return { offline: elapsed === 0 };
          },
        });
        const pane = { paneId: 'remote', kind: 'pane-agent' as const, title: 'job', host: 'hq',
          owner: null, parentPane: null, paneState: 'working' };

        // The device recovers immediately. Only the cached answer can keep it offline at 999 ms.
        for (const [ms, calls, refused, state] of [
          [0, 'hq', 1, undefined],
          [999, 'hq', 1, undefined],
          [1000, 'hq,hq', 0, 'working'],
          [1001, 'hq,hq,hq', 0, 'working'],
        ] as const) {
          elapsed = ms;
          const result = await reporter.reconcile([pane]);
          const actual = store.getWorker('worker-remote')?.actualState;
          ctx.recorder.event('reconcile', { ms, probes: [...probes], ...result, state: actual });
          if (probes.join(',') !== calls || result.refused !== refused || actual !== state) {
            return simWorldFailure(`At ${ms} ms expected probes=${calls}, refused=${refused}, state=${state}. Got ${probes}, ${result.refused}, ${actual}.`);
          }
        }
        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
