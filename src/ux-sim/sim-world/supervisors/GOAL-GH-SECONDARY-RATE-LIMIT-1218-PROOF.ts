import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeCooldown, ghGovernorPolicyPath, governGhRun, parseGhGovernorPolicy, readLedgerWindow, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { readAuthorSource } from '../../../kit/review-mix/author.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF',
  title: 'GraphQL-only refusals leave REST reviews running; explicit secondary limits pause both',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'gh-'));
      const log = join(root, 'calls');
      writeFileSync(join(root, 'gh'), `#!/bin/sh
echo "$ELN_GH_DOOR $*" >> "$CALL_LOG"
case "$*" in
  "pr view 47799") echo "GraphQL: API rate limit already exceeded for user ID 19355785." >&2; exit 1 ;;
  "pr view 47798") echo "You have exceeded a secondary rate limit." >&2; exit 1 ;;
esac
`, { mode: 0o755 });
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const start = Date.parse('2026-12-18T00:04:00Z');
      let now = start;
      const bucket = { limit: 5000, remaining: 4000, reset: start / 1000 + 1800 };
      writeRateWindowFile(root, { at: start, core: bucket, graphql: bucket });
      const governor = (seat: string): GovernorDeps => ({
        stateRoot: root, seat, now: () => now, policy,
        rateWindow: () => readRateWindowFile(root),
        refreshRateWindow: () => writeRateWindowFile(root, { at: now, core: bucket, graphql: { ...bucket, remaining: 3824 } }),
      });
      const call = async (seat: string, ...args: string[]) => {
        let out = '', err = '';
        const status = await runGhDoor(args, {
          governor: governor(seat), cwd: root, env: { NODE_ENV: 'test', PATH: root, CALL_LOG: log },
          local: { openPrs: () => [] },
          io: { stdoutIsTTY: false, out: b => { out += b; }, err: b => { err += b; } },
        });
        ctx.recorder.event('gh', { seat, args, status, out, err });
        if (status === 75) assert.match(err, /GitHub cooldown/);
        if (args.join(' ') === 'pr view 47799' && status === 1) {
          assert.match(err, /GraphQL: API rate limit already exceeded for user ID 19355785\./);
        }
        if (args.join(' ') === 'pr view 47798' && status === 1) {
          assert.match(err, /You have exceeded a secondary rate limit\./);
        }
        return { status, out };
      };

      // Main's rule: positive GraphQL quota does not prove that the REST door was refused.
      assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
      assert.equal(readRateWindowFile(root)?.graphql?.remaining, 3824);
      assert.notEqual(activeCooldown(governor('worker'), 'graphql'), null, '47799 refusal with 3824 GraphQL calls remaining must start a GraphQL cooldown');
      assert.equal(activeCooldown(governor('worker')), null);
      assert.equal((await call('HQ', 'pr', 'list')).status, 75);
      const restCalls: string[] = [];
      const review = readAuthorSource(7, args => {
        const result = governGhRun(governor('review'), args, () => {
          restCalls.push(args[1]!);
          return { status: 0, stderr: Buffer.alloc(0), stdout: Buffer.from(args[1]!.includes('/commits')
            ? JSON.stringify([{ commit: { message: 'change' } }])
            : JSON.stringify({ title: 't', body: '', head: { ref: 'OP/x', sha: 'a'.repeat(40) } })) };
        });
        return { ok: result.status === 0, stdout: result.stdout, held: result.refused === 'cooldown', words: result.stderr.toString() };
      });
      assert.equal(review?.branch, 'OP/x');
      assert.equal(restCalls.length, 2);
      assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 0);
      assert.deepEqual(await call('HQ', 'prs', '-R', 'o/r'), { status: 0, out: '[]\n' });
      now = start + 15_001;
      assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
      assert.equal(activeCooldown(governor('worker'), 'graphql')?.durationSec, 30);
      assert.equal((await call('watcher', 'api', 'repos/o/r/issues/7')).status, 0);

      // Explicit secondary evidence widens the hold across seats and both kinds, until its expiry.
      now += 30_001;
      assert.equal((await call('worker', 'pr', 'view', '47798')).status, 1);
      assert.equal(activeCooldown(governor('worker'))?.until, now + 120_000);
      assert.equal((await call('HQ', 'pr', 'list')).status, 75);
      assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 75);
      assert.deepEqual(await call('HQ', 'prs', '-R', 'o/r'), { status: 0, out: '[]\n' });
      now += 119_999;
      assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 75);
      now += 1;
      assert.equal((await call('HQ', 'pr', 'view', '47427')).status, 0);
      assert.equal(readFileSync(log, 'utf8'), '1 pr view 47799\n1 api repos/o/r\n1 pr view 47799\n1 api repos/o/r/issues/7\n1 pr view 47798\n1 pr view 47427\n');
      assert.deepEqual(readLedgerWindow(root, start, now + 1).map(r => r.o),
        ['rate-limited', 'cooldown', 'ok', 'ok', 'ok', 'cache', 'rate-limited', 'ok', 'rate-limited', 'cooldown', 'cooldown', 'cache', 'cooldown', 'ok']);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '), 'GitHub door incident replay');
    }
  },
}];
