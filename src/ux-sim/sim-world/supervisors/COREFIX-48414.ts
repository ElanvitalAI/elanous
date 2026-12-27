import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { currentRateWindow, readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48414',
  title: 'A failed primary counter refresh holds only the affected bucket and rechecks it',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, name: string, actual: unknown, expected: unknown) => {
      if (actual !== expected) failures.push(`${part}: ${name}, expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const start = Date.parse('2026-12-18T00:04:00Z');
      const bucket = { limit: 5000, remaining: 4000, reset: start / 1000 + 1800 };
      for (const mode of ['failed', 'thrown', 'exhausted', 'positive'] as const) {
        const root = mkdtempSync(join(ctx.universeRoot, 'quota-'));
        const log = join(root, 'calls');
        writeFileSync(join(root, 'gh'), `#!/bin/sh\necho "$ELN_GH_DOOR $*" >> "$CALL_LOG"\nif [ "$*" = "pr view 47799" ]; then echo 'GraphQL: API rate limit already exceeded for user ID 19355785.' >&2; exit 1; fi\n`, { mode: 0o755 });
        writeRateWindowFile(root, { at: start - 1000, core: bucket, graphql: bucket });
        let now = start;
        let answer: string | null = mode === 'positive' ? JSON.stringify({ resources: { core: bucket, graphql: bucket } }) : null;
        const governor: GovernorDeps = { stateRoot: root, seat: 'worker', now: () => now, policy,
          rateWindow: () => readRateWindowFile(root),
          refreshRateWindow: () => {
            if (mode === 'thrown' && !answer) throw new Error('refresh failed');
            return currentRateWindow(root, now, policy.rateWindow!, () => answer, true);
          },
        };
        const call = async (...args: string[]) => {
          let err = '';
          const status = await runGhDoor(args, { governor, cwd: root, env: { NODE_ENV: 'test', PATH: root, CALL_LOG: log },
            local: { openPrs: () => [] }, io: { stdoutIsTTY: false, out: () => {}, err: b => { err += b; } } });
          return { status, err };
        };
        const first = await call('pr', 'view', '47799');
        const next = await call('pr', 'view', '47427');
        const rest = await call('api', 'repos/o/r');
        if (mode !== 'positive') {
          check('C1', 'failed refresh holds GraphQL without claiming exhausted quota', next.status, 75);
          check('C1', 'failed refresh preserves the observed counter', readRateWindowFile(root)?.graphql?.remaining, 4000);
          check('E1', 'unaffected REST remains available', rest.status, 0);
          now += 121_000;
          const still = await call('pr', 'view', '47428');
          check('C1', 'unknown primary bucket remains held after two minutes', still.status, 75);
          check('E1', 'failed recheck still holds GraphQL after two minutes', still.status, 75);
          answer = JSON.stringify({ resources: { core: bucket, graphql: mode === 'exhausted' ? { ...bucket, remaining: 0 } : bucket } });
          now += (policy.rateWindow!.refreshSec + 1) * 1000;
          check('E1', `${mode} successful recheck respects the actual GraphQL counter`, (await call('pr', 'view', '47429')).status, mode === 'exhausted' ? 75 : 0);
          check('U1', 'the failed request reached the shipped door', first.status, 1);
          check('U1', 'door child received the governor marker', readFileSync(log, 'utf8').split('\n')[0], '1 pr view 47799');
          check('U1', 'the held GraphQL request never reached gh', readFileSync(log, 'utf8').includes('1 pr view 47428'), false);
        } else {
          check('E1', 'fresh positive primary counter still causes burst hold', next.status, 75);
          check('E1', 'positive refresh leaves primary counter unchanged', readRateWindowFile(root)?.graphql?.remaining, 4000);
        }
      }
    } catch (e) { failures.push(`scene: expected execution without error, observed ${String(e).replaceAll('\n', ' ')}`); }
    return failures.length ? simWorldFailure(failures.join('\u2028'), 'primary refresh') : { ok: true };
  },
}];
