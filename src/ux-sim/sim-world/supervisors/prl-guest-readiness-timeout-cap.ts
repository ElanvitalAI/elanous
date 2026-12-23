// PRL-GUEST-READINESS-TIMEOUT-CAP — prlctl guest-script readiness probe caps at 30 s and reports ETIMEDOUT
import assert from 'node:assert/strict';
import { guest, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PRL-GUEST-READINESS-TIMEOUT-CAP',
    title: 'prlctl guest-script readiness probe caps at 30 s and reports ETIMEDOUT',
    async run(ctx) {
      const seenTimeouts: number[] = [];
      const hungRun: PrlRun = (args, timeoutMs) => {
        if (args[0] === 'exec' && args.at(-1) === 'exit 0') {
          seenTimeouts.push(timeoutMs);
          return { status: null, stdout: '', timedOut: true };
        }
        return { status: 0, stdout: '' };
      };

      let errNoRetry: (Error & { code?: string }) | undefined;
      try {
        await guest(hungRun, 'sim-vm', 90_000).ready(90_000, 1);
      } catch (e) {
        errNoRetry = e as Error & { code?: string };
      }
      assert.ok(errNoRetry instanceof Error, 'hung guest without retry must reject');
      assert.equal(errNoRetry.code, 'ETIMEDOUT');

      let errWithRetry: (Error & { code?: string }) | undefined;
      try {
        await guest(hungRun, 'sim-vm', 90_000, undefined, { retry: { tries: 2, baseMs: 1, maxMs: 5 }, sleep: () => {} }).ready(90_000, 1);
      } catch (e) {
        errWithRetry = e as Error & { code?: string };
      }
      assert.ok(errWithRetry instanceof Error, 'hung guest with retry must reject');
      assert.equal(errWithRetry.code, 'ETIMEDOUT');

      assert.ok(seenTimeouts.length >= 2, 'readiness probe must have been invoked');
      for (const ms of seenTimeouts) {
        assert.ok(ms > 0 && ms <= 30_000, `expected readiness probe timeout <= 30000 ms, got ${ms}`);
      }

      ctx.recorder.event('readiness-timeout-cap', {
        probes: seenTimeouts.length,
        maxSeenMs: Math.max(...seenTimeouts),
        capMs: 30_000,
        codeNoRetry: errNoRetry.code,
        codeWithRetry: errWithRetry.code,
      });

      return { ok: true };
    },
  },
];
