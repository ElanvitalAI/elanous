// GH-REST-REFUSAL-KEEPS-OTHER-ROUTES (12-23 16:02 KST): GitHub refused one `pulls/:n/files` with 4983 and 4997 calls left on its two hourly
// counters; the door stopped every GitHub call of the headquarters for 8 minutes (2 and 4 before that). The real door runs over a fake answer.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cooldownPath, governGhRun, ghGovernorPolicyPath, parseGhGovernorPolicy, routeCooldownPath, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import type { SimWorldScenario } from '../types.js';

const REFUSED = 'gh: API rate limit exceeded for user ID 1. If you reach out to GitHub Support for help, please include the request ID C015 (HTTP 403)';
const BURST = 'gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-REST-REFUSAL-KEEPS-OTHER-ROUTES',
  title: 'GitHub refuses one REST route with calls left: that route rests, and every other call goes on',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'governor');
      let now = Date.parse('2026-12-23T07:02:03Z'); let limit = ''; let left = 4983; let second = 4997; let readAgo = 0;
      const reset = now / 1000 + 3575; const b = (remaining: number) => ({ limit: 5000, remaining, reset });
      const deps: GovernorDeps = { stateRoot: root, seat: 'OP', now: () => now, policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')),
        rateWindow: () => ({ at: now - readAgo, core: b(left), graphql: b(4722), core2: b(second), core2At: now - readAgo }), refreshRateWindow: () => {} };
      const gh = (...args: string[]) => governGhRun(deps, args, () => ({ status: limit ? 1 : 0, stdout: Buffer.from(limit ? '' : '[]'), stderr: Buffer.from(limit) }));
      const files = ['api', 'repos/o/r/pulls/50888/files'], view = ['api', 'repos/o/r/pulls/50888'], comments = ['api', 'repos/o/r/issues/50888/comments'];

      limit = REFUSED; assert.equal(gh(...files).status, 1); limit = '';
      assert.equal(existsSync(cooldownPath(root)), false, 'no stop for every caller');
      assert.equal(gh('api', 'repos/o/r/pulls/7/files').refused, 'cooldown', 'the refused route rests');
      for (const go of [view, comments, ['pr', 'view', '50888'], ['api', '-X', 'PUT', 'repos/o/r/pulls/50888/merge']]) assert.equal(gh(...go).refused, undefined, `${go.join(' ')} goes on`);
      now += deps.policy.cooldown.routeFirstSec * 1000 + 1;
      assert.equal(gh(...files).refused, undefined, 'and is asked again after the short rest');

      // Refused again soon after: only this route rests longer.
      limit = REFUSED; gh(...files); limit = '';
      now += deps.policy.cooldown.routeFirstSec * 1000 + 1;
      assert.equal(gh(...files).refused, 'cooldown', 'the second rest is longer'); assert.equal(gh(...view).refused, undefined);

      const stop = cooldownPath(root), fresh = (): void => { now += 3 * 3600_000; rmSync(join(root, 'gh-governor'), { recursive: true, force: true }); };
      // Every call still rests when: GitHub names a burst · its words cannot be read as an hourly limit · the counters were not just read ·
      // fewer than 500 calls are left · three routes are refused within two minutes.
      fresh(); limit = BURST; gh(...view); limit = '';
      assert.equal(existsSync(stop), true); assert.equal(gh(...comments).refused, 'cooldown', 'a secondary limit holds all');
      fresh(); for (const words of ['gh: HTTP 429: too many requests', 'gh: rate limit exceeded']) { fresh(); limit = words; gh(...view); limit = ''; assert.equal(existsSync(stop), true, `${words} holds all`); }
      fresh(); readAgo = 20_000; limit = REFUSED; gh(...files); limit = ''; assert.equal(existsSync(stop), false, 'read 20 s ago counts');
      fresh(); readAgo = 10 * 60_000; limit = REFUSED; gh(...view); limit = ''; readAgo = 0; assert.equal(existsSync(routeCooldownPath(root, 'pulls/:n')), false, 'old counters are no proof');
      fresh(); left = 499; limit = REFUSED; gh(...files); limit = ''; left = 4983; assert.equal(existsSync(stop), true, 'under 500 left holds all');
      fresh(); second = 499; limit = REFUSED; gh(...view); limit = ''; second = 4997; assert.equal(existsSync(routeCooldownPath(root, 'pulls/:n')), false, 'and on the second counter');
      fresh(); limit = REFUSED; gh(...files); now += 50_000; gh(...comments); assert.equal(existsSync(stop), false, 'two routes'); now += 50_000; gh(...view); limit = '';
      assert.equal(existsSync(stop), true, 'three routes in two minutes are a burst');
      fresh(); limit = REFUSED; gh(...files); now += 70_000; gh(...comments); now += 70_000; gh(...view); limit = ''; assert.equal(existsSync(stop), false, 'three routes over a longer time are not');
      ctx.recorder.event('route-rest', { route: 'pulls/:n/files' });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'one refused route stopped other calls', diff: String(error).replaceAll('\n', ' ') }; }
  },
}];
