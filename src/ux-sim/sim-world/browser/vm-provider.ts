// PTY-BROWSER-TIERS-1: VM browser provider is declared for isolated-screen work.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildBrowserDrivers, parseBrowserWorkerPolicy, routeBrowserTask, createBrowserLedger } from '../../../nexus/worker-registry/browser-providers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VM-PROVIDER',
  title: 'VM browser provider is declared for isolated-screen work',
  async run(ctx) {
    const policy = parseBrowserWorkerPolicy();
    const vm = policy.providers.vm;
    const drivers = buildBrowserDrivers(policy, { env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv });
    const root = mkdtempSync(join(ctx.universeRoot, 'vm-provider-'));
    try {
      const ledger = createBrowserLedger(root);
      const unconfigured = await routeBrowserTask({
        policy,
        drivers,
        ledger,
        runId: 'vm-unconfigured',
        now: () => new Date('2026-12-08T09:00:00Z'),
        requested: 'vm',
        friction: [],
      });
      const readyRoute = await routeBrowserTask({
        policy,
        drivers: {
          ...drivers,
          vm: {
            provider: 'vm',
            isolation: 'remote',
            probe: async () => ({ ok: true }),
            visit: async (req) => ({
              url: req.url,
              title: 'VM page',
              text: 'isolated screen output',
              screenshotPath: null,
              session: { provider: 'vm', isolation: 'remote', profile: null, ownership: 'agent', foreignTabs: 0 },
            }),
          },
        },
        ledger,
        runId: 'vm-ready',
        now: () => new Date('2026-12-08T09:01:00Z'),
        requested: 'vm',
        friction: [],
      });
      const checks = [
        { reason: 'tiers policy missing tier 4 vm', got: policy.tiers?.[4], want: 'vm' },
        { reason: 'vm provider missing isolated-screen capability', got: vm?.capabilities?.includes('isolated-screen'), want: true },
        { reason: 'vm provider must be buildable without cloud overflow', got: typeof drivers.vm?.probe, want: 'function' },
        { reason: 'unconfigured vm route did not fail closed with requested-unavailable', got: unconfigured.kind === 'card' ? unconfigured.card.reason : unconfigured.kind, want: 'requested-unavailable' },
        { reason: 'ready vm provider did not route without overflow', got: readyRoute, want: { kind: 'run', candidates: ['vm'], overflow: null } },
      ];
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
