import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy, readLedgerWindow, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF',
  title: 'A GraphQL burst limit pauses remote GitHub calls across seats while local reads continue',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'gh-'));
      const log = join(root, 'calls');
      writeFileSync(join(root, 'gh'), `#!/bin/sh
echo "$ELN_GH_DOOR $*" >> "$CALL_LOG"
if [ "$*" = "pr view 47799" ]; then
  echo "GraphQL: API rate limit already exceeded for user ID 19355785." >&2
  exit 1
fi
`, { mode: 0o755 });

      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const start = Date.parse('2026-12-18T00:04:00Z');
      let now = start;
      const bucket = { limit: 5000, remaining: 4000, reset: start / 1000 + 1800 };
      writeRateWindowFile(root, { at: start, core: bucket, graphql: bucket });
      const call = async (seat: string, ...args: string[]) => {
        const governor: GovernorDeps = {
          stateRoot: root, seat, now: () => now, policy,
          rateWindow: () => readRateWindowFile(root),
          refreshRateWindow: () => writeRateWindowFile(root, {
            at: now, core: bucket, graphql: { ...bucket, remaining: 3824 },
          }),
        };
        let out = '', err = '';
        const status = await runGhDoor(args, {
          governor, cwd: root, env: { NODE_ENV: 'test', PATH: root, CALL_LOG: log },
          local: { openPrs: () => [] },
          io: { stdoutIsTTY: false, out: b => { out += b; }, err: b => { err += b; } },
        });
        ctx.recorder.event('gh', { seat, args, status, out, err });
        if (status === 75) assert.match(err, /GitHub cooldown/);
        return { status, out };
      };

      assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
      assert.equal(readRateWindowFile(root)?.graphql?.remaining, 3824);
      assert.equal((await call('worker', 'pr', 'view', '47799')).status, 75);
      assert.equal((await call('HQ', 'pr', 'list')).status, 75);
      assert.deepEqual(await call('HQ', 'prs', '-R', 'o/r'), { status: 0, out: '[]\n' });
      now = start + 119_999;
      assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 75);
      assert.equal(readFileSync(log, 'utf8'), '1 pr view 47799\n');
      now = start + 120_000;
      assert.equal((await call('HQ', 'pr', 'view', '47427')).status, 0);
      assert.equal(readFileSync(log, 'utf8'), '1 pr view 47799\n1 pr view 47427\n');
      assert.deepEqual(readLedgerWindow(root, start, now + 1).map(r => r.o),
        ['rate-limited', 'cooldown', 'cooldown', 'cache', 'cooldown', 'ok']);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '), 'GitHub door incident replay');
    }
  },
}];
