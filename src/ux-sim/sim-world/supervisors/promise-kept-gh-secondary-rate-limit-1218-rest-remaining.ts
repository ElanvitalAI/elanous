// PROMISE-KEPT-GH-SECONDARY-RATE-LIMIT-1218-REST-REMAINING — the governed door keeps REST alive on a GraphQL-only refusal.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeCooldown, ghGovernorPolicyPath, governGhRun, parseGhGovernorPolicy, readLedgerWindow, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { readAuthorSource } from '../../../kit/review-mix/author.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPHQL_PRIMARY_LEFT = 3824;
const GRAPHQL_ERROR = 'GraphQL: API rate limit already exceeded for user ID 19355785.';
const SECONDARY_ERROR = 'You have exceeded a secondary rate limit.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GH-SECONDARY-RATE-LIMIT-1218-REST-REMAINING',
  title: 'Governor prefers the local PR ledger, keeps REST open after GraphQL refusal, and globally holds an explicit secondary limit',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'gh-'));
      const log = join(root, 'calls');
      writeFileSync(log, '');
      writeFileSync(join(root, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  "pr view 47799") echo "${GRAPHQL_ERROR}" >&2; exit 1 ;;
  "pr view 47798") echo "${SECONDARY_ERROR}" >&2; exit 1 ;;
  "api repos/o/r") echo '{"ok":true}'; exit 0 ;;
esac
echo '[]'
`, { mode: 0o755 });

      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const start = Date.parse('2026-12-18T00:04:00Z');
      let now = start;
      const bucket = { limit: 5000, remaining: 4000, reset: start / 1000 + 1800 };
      writeRateWindowFile(root, { at: start, core: bucket, graphql: bucket });
      const governor = (seat: string): GovernorDeps => ({
        stateRoot: root,
        seat,
        now: () => now,
        policy,
        rateWindow: () => readRateWindowFile(root),
        refreshRateWindow: () => writeRateWindowFile(root, {
          at: now,
          core: bucket,
          graphql: { ...bucket, remaining: GRAPHQL_PRIMARY_LEFT },
        }),
      });
      const call = async (seat: string, ...args: string[]) => {
        let out = '';
        let err = '';
        const status = await runGhDoor(args, {
          governor: governor(seat),
          cwd: root,
          env: { NODE_ENV: 'test', PATH: root, CALL_LOG: log },
          local: { openPrs: () => [{ number: 47799, baseRefName: 'main' }] },
          io: { stdoutIsTTY: false, out: b => { out += b; }, err: b => { err += b; } },
        });
        ctx.recorder.event('gh', { seat, args, status, out, err });
        if (status === 75) assert.match(err, /GitHub cooldown/);
        return { status, out, err };
      };

      // Local ledger answers the polling-shaped command without touching the fake GitHub executable.
      const local = await call('worker', 'prs');
      assert.equal(local.status, 0, 'local PR ledger remains available');
      assert.equal(local.out, '[{"number":47799,"baseRefName":"main"}]\n', 'local ledger answer is not an invented zero');
      assert.equal(readFileSync(log, 'utf8'), '', 'local polling does not spawn gh');

      // A GraphQL-only refusal with primary capacity left must not create a REST/global hold.
      assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
      assert.equal(readRateWindowFile(root)?.graphql?.remaining, GRAPHQL_PRIMARY_LEFT);
      assert.equal(activeCooldown(governor('worker')), null, 'positive GraphQL capacity is not a global hold');
      const restCalls: string[] = [];
      const review = readAuthorSource(7, args => {
        const result = governGhRun(governor('review'), args, () => {
          restCalls.push(args[1]!);
          return {
            status: 0,
            stderr: Buffer.alloc(0),
            stdout: Buffer.from(args[1]!.includes('/commits')
              ? JSON.stringify([{ commit: { message: 'change' } }])
              : JSON.stringify({ title: 't', body: '', head: { ref: 'OP/x', sha: 'a'.repeat(40) } })),
          };
        });
        return { ok: result.status === 0, stdout: result.stdout, held: result.refused === 'cooldown', words: result.stderr.toString() };
      });
      assert.equal(review?.branch, 'OP/x', 'throttled PR metadata is not reported as zero reviews');
      assert.equal(restCalls.length, 2, 'REST review reads remain available');
      assert.deepEqual(await call('watcher', 'api', 'repos/o/r'), { status: 0, out: '{"ok":true}\n', err: '' });

      // The GraphQL burst cooldown is scoped to GraphQL and expires independently.
      now = start + 15_001;
      assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
      assert.equal(activeCooldown(governor('worker'), 'graphql')?.durationSec, 30);
      assert.equal((await call('watcher', 'api', 'repos/o/r/issues/7')).status, 0);

      // Explicit secondary evidence is the distinct case: all GitHub routes hold across seats until expiry.
      now += 30_001;
      assert.equal((await call('worker', 'pr', 'view', '47798')).status, 1);
      assert.equal(activeCooldown(governor('worker'))?.until, now + 120_000);
      assert.equal((await call('HQ', 'prs')).status, 0, 'local ledger still works during global cooldown');
      assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 75, 'REST is held only for explicit secondary evidence');
      now += 120_000;
      assert.equal((await call('HQ', 'pr', 'view', '47427')).status, 0, 'REST resumes after secondary cooldown');

      assert.equal(readFileSync(log, 'utf8'), 'pr view 47799\napi repos/o/r\npr view 47799\napi repos/o/r/issues/7\npr view 47798\npr view 47427\n');
      assert.deepEqual(readLedgerWindow(root, start, now + 1).map(r => r.o), [
        'cache', 'rate-limited', 'ok', 'ok', 'ok', 'rate-limited', 'ok', 'rate-limited', 'cache', 'cooldown', 'ok',
      ]);
      ctx.recorder.event('gh-secondary-rate-limit', { graphqlPrimaryRemaining: GRAPHQL_PRIMARY_LEFT, restReviewReads: restCalls.length, localLedger: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '), 'GitHub secondary limit with REST remaining');
    }
  },
}];
