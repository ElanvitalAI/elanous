import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cooldownPath, governGhRun, ghGovernorPolicyPath, ledgerPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-SECONDARY-RATE-LIMIT-1218',
  title: 'GraphQL limit with remaining quota triggers shared cooldown',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'governor');
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      let now = Date.parse('2026-12-18T00:04:00Z');
      const start = now;
      const window = { at: now, core: { limit: 5000, remaining: 4000, reset: now / 1000 + 1800 }, graphql: { limit: 5000, remaining: 3824, reset: now / 1000 + 1800 } };
      writeRateWindowFile(root, window);
      let refreshed = 0, calls = 0;
      const deps = (seat: string): GovernorDeps => ({ stateRoot: root, seat, now: () => now, policy,
        rateWindow: () => readRateWindowFile(root), refreshRateWindow: () => { refreshed++; writeRateWindowFile(root, window); } });
      const limit = () => { calls++; return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('GraphQL: API rate limit already exceeded for user ID 19355785.') }; };
      assert.equal(governGhRun(deps('worker'), ['pr', 'view', '47799'], limit).status, 1);
      assert.equal(refreshed, 1);
      assert.equal(JSON.parse(readFileSync(cooldownPath(root), 'utf8')).until, start + 120000);
      assert.equal(readRateWindowFile(root)?.graphql?.remaining, 3824);
      assert.equal(governGhRun(deps('HQ'), ['pr', 'view', '47427'], limit).refused, 'cooldown');
      assert.equal(governGhRun(deps('watcher'), ['api', 'repos/o/r'], limit).refused, 'cooldown');
      assert.equal(calls, 1);
      now += 121000;
      assert.equal(governGhRun(deps('HQ'), ['pr', 'view', '47427'], () => { calls++; return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; }).status, 0);
      assert.equal(calls, 2);
      assert.deepEqual(readFileSync(ledgerPath(root, start), 'utf8').trim().split('\n').map(row => JSON.parse(row).o), ['rate-limited', 'cooldown', 'cooldown', 'ok']);
      ctx.recorder.event('incident-replayed', { calls, refreshed, remaining: 3824 });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'incident replay', diff: String(error).replaceAll('\n', ' ') }; }
  },
}];
