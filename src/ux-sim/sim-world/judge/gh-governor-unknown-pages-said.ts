import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GOVERNOR_EXIT, cooldownPath, ghGovernorPolicyPath, governGhRun, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GH-GOVERNOR-UNKNOWN-PAGES-SAID',
    title: 'GitHub governor request-count guidance includes 모름 n건 for unknown-page calls',
    async run(ctx) {
      const now = Date.UTC(2026, 11, 23, 12, 0);
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));

      // C1 / E1: failed and limited paginated calls with unknown page counts report «모름 2건» without an exact gap.
      const unknownRoot = join(ctx.universeRoot, 'with-unknown');
      const unknownDeps = {
        stateRoot: unknownRoot,
        seat: 'HQ',
        now: () => now,
        policy,
        rateWindow: () => ({ at: now, core: { limit: 5000, remaining: 4850, reset: now / 1000 + 1800 }, graphql: null }),
      };
      const paginated = ['api', '--paginate', 'repos/o/r/pulls?state=open&per_page=100'];
      governGhRun(unknownDeps, paginated, () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('HTTP 502') }));
      governGhRun(unknownDeps, paginated, () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
      const unknownReason = JSON.parse(readFileSync(cooldownPath(unknownRoot), 'utf8')).reason as string;
      const skipped = governGhRun(unknownDeps, ['api', 'repos/o/r'], () => ({ status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }));
      const skippedText = skipped.stderr.toString('utf8');
      ctx.recorder.event('unknown-pages-guidance', { reason: unknownReason, skippedStatus: skipped.status });
      if (!unknownReason.includes('possible raw-gh bypass gap unavailable (모름 2건)')) {
        return simWorldFailure(unknownReason, 'expected cooldown reason to include 모름 2건');
      }
      if (skipped.status !== GOVERNOR_EXIT || !skippedText.includes('모름 2건')) {
        return simWorldFailure(skippedText, 'expected skipped guidance to include 모름 2건');
      }

      // Edge: when no calls have unknown page counts, the exact gap is shown and «모름» is omitted.
      const exactRoot = join(ctx.universeRoot, 'without-unknown');
      const exactDeps = {
        stateRoot: exactRoot,
        seat: 'HQ',
        now: () => now,
        policy,
        rateWindow: () => ({ at: now, core: { limit: 5000, remaining: 4900, reset: now / 1000 + 1800 }, graphql: null }),
      };
      governGhRun(exactDeps, ['api', 'repos/o/r/pulls?state=open&per_page=100'], () => ({ status: 0, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0) }));
      governGhRun(exactDeps, ['api', 'repos/o/r/pulls?state=open&per_page=100'], () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
      const exactReason = JSON.parse(readFileSync(cooldownPath(exactRoot), 'utf8')).reason as string;
      ctx.recorder.event('exact-pages-guidance', { reason: exactReason });
      if (!exactReason.includes('possible raw-gh bypass gap: 98 (ledger sum 2, remaining 4900/5000)') || exactReason.includes('모름')) {
        return simWorldFailure(exactReason, 'expected exact gap without 모름 when no calls have unknown page counts');
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 4 });
      return { ok: true };
    },
  },
];
