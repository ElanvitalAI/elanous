// LAND-REPAIR-43058-2 — Governed PR queries use cache and account for each caller.
import { GithubGovernor } from '../../../github/gh-governor.js';
import { GovernedPrBatcher } from '../../../github/remote-call.js';
import { createFakeGh } from '../../fake-gh.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOVERNED-PR-REMOTE-CALL',
    title: 'Governed PR queries use cache and account for each caller',
    async run(ctx) {
      const gh = createFakeGh({
        repository: 'acme/widget',
        prs: [
          { number: 7, title: 'seven', branch: 'feat-a', createdAt: '2026-12-01', updatedAt: '2026-12-01' },
          { number: 9, title: 'nine', branch: 'feat-b', createdAt: '2026-12-01', updatedAt: '2026-12-01' },
        ],
      });
      let clock = 1000;
      const telemetry: Array<Record<string, unknown>> = [];
      const batcher = new GovernedPrBatcher(
        async (_target, numbers) => {
          const pulls = JSON.parse(gh.api(['api', '/repos/acme/widget/pulls?state=open'])) as Array<{ number: number; title: string }>;
          return Object.fromEntries(pulls.filter((pr) => numbers.includes(pr.number)).map((pr) => [pr.number, { title: pr.title }]));
        },
        {
          now: () => clock,
          ttlMs: 100,
          route: 'governed-pr-batch',
          emit: (_cat, _ev, data) => telemetry.push(data),
          status: ({ failed }) => (failed ? 500 : 200),
        },
      );

      const target = 'github.com/acme/widget';
      const scope = { host: 'github.com', auth: 'acct-primary' };
      const [seven, sevenShared, nine] = await Promise.all([
        batcher.readPr({ caller: 'steward', target, quotaScope: scope, number: 7, fields: ['title', 'number'] }),
        batcher.readPr({ caller: 'judge', target, quotaScope: scope, number: 7, fields: ['number', 'title'] }),
        batcher.readPr({ caller: 'land', target, quotaScope: scope, number: 9, fields: ['title', 'number'] }),
      ]);
      const cachedNine = await batcher.readPr({ caller: 'judge', target, quotaScope: scope, number: 9, fields: ['title', 'number'] });

      const callCount = () => gh.calls.length;
      if (
        JSON.stringify([seven, sevenShared, nine, cachedNine])
          !== '[{"title":"seven"},{"title":"seven"},{"title":"nine"},{"title":"nine"}]'
        || callCount() !== 1
      ) {
        return { ok: false, diff: `unexpected batch/cache result: calls=${callCount()}`, reason: 'batch-or-cache-mismatch' };
      }

      clock = 1100;
      const expiredSeven = await batcher.readPr({ caller: 'steward', target, quotaScope: scope, number: 7, fields: ['title', 'number'] });
      if (JSON.stringify(expiredSeven) !== '{"title":"seven"}' || callCount() !== 2) {
        return { ok: false, diff: `expected TTL refresh after 100ms: calls=${callCount()}`, reason: 'ttl-refresh-failed' };
      }

      const usage = batcher.usageByCaller();
      const expectedUsage = {
        judge: { caller: 'judge', executed: 0, batched: 0, cacheHit: 1, shared: 1, total: 2 },
        land: { caller: 'land', executed: 0, batched: 1, cacheHit: 0, shared: 0, total: 1 },
        steward: { caller: 'steward', executed: 2, batched: 0, cacheHit: 0, shared: 0, total: 2 },
      };
      if (JSON.stringify(usage) !== JSON.stringify(expectedUsage)) {
        return { ok: false, diff: `unexpected caller usage: ${JSON.stringify(usage)}`, reason: 'caller-accounting-mismatch' };
      }
      if (telemetry.length !== 2 || telemetry.some((row) => row.ok !== true || row.status !== 200)) {
        return { ok: false, diff: `unexpected telemetry: ${JSON.stringify(telemetry)}`, reason: 'telemetry-mismatch' };
      }

      // Also verify GithubGovernor delegates PR batching + caller accounting cleanly with mutation invalidation.
      const governor = new GithubGovernor({
        read: async () => null,
        readPrs: async (_t, numbers) => {
          const pulls = JSON.parse(gh.api(['api', '/repos/acme/widget/pulls?state=open'])) as Array<{ number: number; title: string }>;
          return Object.fromEntries(pulls.filter((pr) => numbers.includes(pr.number)).map((pr) => [pr.number, { title: pr.title }]));
        },
        mutate: async () => gh.api(['pr', 'edit', '7', '--title', 'seven-updated']),
      });
      await Promise.all([
        governor.readPr({ caller: 'steward', target, number: 7, fields: ['title'] }),
        governor.readPr({ caller: 'land', target, number: 9, fields: ['title'] }),
      ]);
      await governor.mutate({ caller: 'writer', target, key: 'pr/7', kind: 'graphql' });
      const updatedSeven = await governor.readPr({ caller: 'judge', target, number: 7, fields: ['title'] });
      if (JSON.stringify(updatedSeven) !== '{"title":"seven-updated"}' || callCount() !== 5) {
        return { ok: false, diff: `unexpected governor invalidation result: ${JSON.stringify(updatedSeven)}`, reason: 'governor-invalidation-failed' };
      }

      ctx.recorder.event('github.remote-call.governed-batch', {
        batchCalls: gh.calls.length,
        usage,
        governorUsage: governor.usageByCaller(),
      });
      return { ok: true };
    },
  },
];
