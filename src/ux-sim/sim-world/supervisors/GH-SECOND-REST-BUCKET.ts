// GH-SECOND-REST-BUCKET (12-22 19:50 KST): GitHub's second hourly REST counter ran out while `rate_limit` showed 1349 left; the door
// called it a burst and stopped every caller for 2, 4, 8 minutes. The real door runs here over a fake `gh` that keeps two counters.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cooldownPath, governGhRun, ghGovernorPolicyPath, ledgerPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { currentRateWindow, liveRateLimitFetch, readRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import type { SimWorldScenario } from '../types.js';

/** 12-22 facts: which counter each route spent (X-RateLimit-Reset of one real call each). */
const SECOND = /\/issues\/\d+(\/comments|\/events)?$|\/pulls\/\d+\/(files|commits|reviews|comments)|\/(check-runs|status|statuses)|\/contents\/|\/git\/ref|\/branches\/|\/actions\/runs|\/new-second-route$|^user$/;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-SECOND-REST-BUCKET',
  title: 'The second REST counter at zero holds only its own calls, and the other calls keep going',
  async run(ctx) {
    const before = process.env.ELN_GH_REAL;
    try {
      const root = join(ctx.universeRoot, 'governor'); const bin = join(ctx.universeRoot, 'gh'); const left = join(ctx.universeRoot, 'left.json'); const log = join(ctx.universeRoot, 'asked.log');
      mkdirSync(ctx.universeRoot, { recursive: true });
      let now = Date.parse('2026-12-22T10:57:00Z'); const resetB = now / 1000 + 600; const resetA = resetB + 7;
      const set = (a: number, b: number): void => writeFileSync(left, JSON.stringify({ a, b, resetA, resetB }));
      writeFileSync(bin, `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const s = JSON.parse(readFileSync(${JSON.stringify(left)}, 'utf8')); const args = process.argv.slice(2).filter(a => a !== '-i'); const ep = args[1];
require('node:fs').appendFileSync(${JSON.stringify(log)}, ep + '\\n');
if (ep === 'user' && s.mute) process.exit(1);
if (ep === 'rate_limit') { const b = (remaining, reset) => ({ limit: 5000, remaining, reset }); console.log(JSON.stringify({ resources: { core: b(s.a, s.resetA), graphql: b(4500, s.resetA) } })); process.exit(0); }
const k = ${SECOND}.test(ep.split('?')[0]) ? 'b' : 'a'; const ok = s[k] > 0;
if (process.argv.includes('-i')) console.log('HTTP/2.0 ' + (ok ? '200 OK' : '403 Forbidden') + '\\r\\nX-Ratelimit-Limit: 5000\\r\\nX-Ratelimit-Remaining: ' + s[k] + '\\r\\nX-Ratelimit-Reset: ' + (k === 'b' ? s.resetB : s.resetA) + '\\r\\n');
if (ok) { s[k]--; writeFileSync(${JSON.stringify(left)}, JSON.stringify(s)); console.log('{}'); process.exit(0); }
console.error('gh: API rate limit exceeded for user ID 19355785. If you reach out to GitHub Support for help, please include the request ID X (HTTP 403)'); process.exit(1);
`);
      chmodSync(bin, 0o755); process.env.ELN_GH_REAL = bin;
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')); const rw = policy.rateWindow!;
      const refresh = (): void => { currentRateWindow(root, now, rw, liveRateLimitFetch, true); };
      const deps: GovernorDeps = { stateRoot: root, seat: 'OP', now: () => now, policy, rateWindow: () => readRateWindowFile(root), refreshRateWindow: refresh };
      let spawned = 0;
      const gh = (...args: string[]) => governGhRun(deps, args, () => { spawned++; const r = spawnSync(bin, args); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; });
      const C = 'repos/o/r/issues/50888/comments?per_page=100';

      set(1349, 0);
      assert.equal(gh('api', C).status, 1, 'the first call learns it from GitHub');
      assert.equal(existsSync(cooldownPath(root)), false, 'no stop for every caller');
      assert.deepEqual(readRateWindowFile(root)?.core2, { limit: 5000, remaining: 0, reset: resetB }, 'the true reset, not a guess');
      const held = gh('api', '--paginate', 'repos/{owner}/{repo}/pulls/50888/files');
      assert.equal(held.refused, 'cooldown', 'the same counter holds'); assert.match(held.stderr.toString(), /comments · files · checks/);
      const heldRow = JSON.parse(readFileSync(ledgerPath(root, now), 'utf8').trim().split('\n').at(-1)!) as { rt?: string; b?: string; o?: string };
      assert.deepEqual({ rt: heldRow.rt, b: heldRow.b, o: heldRow.o }, { rt: 'pulls/:n/files', b: 'core2', o: 'cooldown' }, 'preflight hold ledger: expected normalized route and core2');
      assert.equal(gh('api', 'repos/o/r/pulls/50888').status, 0, 'a PR read goes on');
      assert.equal(gh('api', `repos/o/r/compare/${'a'.repeat(40)}...${'b'.repeat(40)}`).status, 0, 'a compare goes on');
      assert.equal(gh('pr', 'view', '50888').refused, undefined, 'GraphQL goes on');
      assert.equal(spawned, 4, 'the held call never reached GitHub');

      now = resetB * 1000 + 1000;
      writeFileSync(left, JSON.stringify({ a: 5000, b: 400, resetA: resetA + 3600, resetB: resetB + 3600 })); refresh();
      assert.equal(gh('api', C).refused, 'budget', 'reads stop at the floor');
      assert.equal(gh('api', '-X', 'POST', 'repos/o/r/issues/50888/comments', '-f', 'body=x').status, 0, 'a write keeps the reserve');

      // A route the policy does not list, refused by the second counter: learned, held until the reset, and named in the ledger.
      now += 60_000; writeFileSync(left, JSON.stringify({ a: 5000, b: 0, resetA: resetA + 3600, resetB: resetB + 3600 }));
      assert.equal(gh('api', 'repos/o/r/new-second-route').status, 1);
      assert.equal(existsSync(cooldownPath(root)), false, 'an unlisted route stops nobody else');
      const seen = spawned; assert.equal(gh('api', 'repos/o/r/new-second-route').refused, 'cooldown', 'and is not asked again'); assert.equal(spawned, seen);

      // Refusals in a row ask the second counter once per refresh_sec; a refresh already running is not doubled.
      now += 60_000; const probes = (): number => readFileSync(log, 'utf8').split('\n').filter(l => l === 'user').length; const asked = probes();
      for (let i = 0; i < 5; i++) refresh();
      assert.equal(probes() - asked, 1, 'one paid probe in one refresh window');
      // Two callers read the same old window; the second gets the lock after the first one wrote. Real processes, one paid probe.
      now += 60_000; const asked2 = probes(); const go = join(ctx.universeRoot, 'go');
      const one = `import { currentRateWindow, liveRateLimitFetch } from ${JSON.stringify(fileURLToPath(new URL('../../../kit/gh-governor/rate-window.ts', import.meta.url)))};
const { existsSync } = require('node:fs'); while (!existsSync(${JSON.stringify(go)})) Bun.sleepSync(1);
for (let i = 0; i < 20; i++) { currentRateWindow(${JSON.stringify(root)}, ${now}, { ...${JSON.stringify({ ...rw, secondRestRoutes: undefined })}, secondRestRoutes: [/./] }, liveRateLimitFetch, true); Bun.sleepSync(3); }`;
      const both = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, '-e', one], { env: { ...process.env, ELN_GH_REAL: bin }, stdout: 'ignore', stderr: 'pipe' }));
      writeFileSync(go, ''); for (const b of both) assert.equal(await b.exited, 0, await new Response(b.stderr).text());
      assert.equal(probes() - asked2, 1, 'callers at the same moment share one paid probe');
      now += 60_000; const asked3 = probes(); writeFileSync(join(root, 'gh-governor', 'rate-window.json.lock'), ''); refresh(); assert.equal(probes() - asked3, 0, 'another refresher holds the lock');
      rmSync(join(root, 'gh-governor', 'rate-window.json.lock'));

      // The second counter could never be read: a refusal holds that counter alone, never the door.
      rmSync(join(root, 'gh-governor', 'rate-window.json')); writeFileSync(left, JSON.stringify({ a: 5000, b: 0, resetA: resetA + 3600, resetB: resetB + 3600, mute: 1 }));
      assert.equal(gh('api', C).status, 1); assert.equal(existsSync(cooldownPath(root)), false, 'an unread counter is not proof of a burst');
      assert.equal(gh('api', C).refused, 'cooldown'); assert.equal(gh('api', 'repos/o/r/pulls/50888').status, 0);
      writeFileSync(left, JSON.stringify({ a: 5000, b: 4000, resetA: resetA + 3600, resetB: resetB + 3600 })); now += 60_000; refresh();
      assert.equal(gh('api', C).status, 0, 'the next good read opens it');

      // Both counters full and still refused: this route alone rests (GH-REST-REFUSAL-KEEPS-OTHER-ROUTES).
      governGhRun(deps, ['api', C], () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('gh: API rate limit exceeded for user ID 1') }));
      assert.equal(existsSync(cooldownPath(root)), false, 'one refused route is no stop for every caller');

      const rows = readFileSync(ledgerPath(root, now), 'utf8').trim().split('\n').map(r => JSON.parse(r) as { rt?: string; b?: string; o: string });
      assert.deepEqual(rows[0], { ...rows[0], rt: 'issues/:n/comments', b: 'core2', o: 'rate-limited' }, 'the ledger names the route and the counter');
      assert.deepEqual(rows.find(x => x.rt === 'new-second-route'), { ...rows.find(x => x.rt === 'new-second-route'), b: 'core2', o: 'rate-limited' }, 'the unlisted route too');
      assert.equal(rows.some(x => x.rt === 'pulls/:n/files' && x.b === 'core2' && x.o === 'cooldown'), true, 'locally held second-bucket call names route and core2');
      assert.equal(rows.some(x => x.rt === 'issues/:n/comments' && x.b === 'core2' && x.o === 'budget'), true, 'floor-held second-bucket read names route and core2');
      assert.equal(rows.some(x => x.rt === 'new-second-route' && x.b === 'core2' && x.o === 'cooldown'), true, 'locally held unlisted second-bucket call names route and core2');
      ctx.recorder.event('second-counter', { spawned, rows: rows.length });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'second REST counter', diff: String(error).replaceAll('\n', ' ') }; }
    finally { if (before === undefined) delete process.env.ELN_GH_REAL; else process.env.ELN_GH_REAL = before; }
  },
}];
