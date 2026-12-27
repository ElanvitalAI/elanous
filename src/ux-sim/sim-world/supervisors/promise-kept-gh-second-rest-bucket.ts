// PROMISE-KEPT-GH-SECOND-REST-BUCKET — gh-governor keeps both REST buckets separate, holds second-bucket reads at 500, and attributes every refused ledger row
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cooldownPath,
  ghGovernorPolicyPath,
  GOVERNOR_EXIT,
  ledgerPath,
  ledgerWho,
  parseGhGovernorPolicy,
  type GovernorDeps,
} from '../../../kit/gh-governor/index.js';
import { currentRateWindow, liveRateLimitFetch, rateGate, readRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import type { SimWorldScenario } from '../types.js';

const SECOND = /\/issues\/\d+(\/comments|\/events)?$|\/pulls\/\d+\/(files|commits|reviews|comments)|\/(check-runs|status|statuses)|\/git\/ref|\/branches\/|\/actions\/runs|\/new-second-route$|^user$/;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-GH-SECOND-REST-BUCKET',
    title: 'gh-governor keeps both REST buckets separate, holds second-bucket reads at 500, and attributes every refused ledger row',
    async run(ctx) {
      const beforeReal = process.env.ELN_GH_REAL;
      try {
        const root = join(ctx.universeRoot, 'governor');
        const bin = join(ctx.universeRoot, 'gh');
        const left = join(ctx.universeRoot, 'left.json');
        const log = join(ctx.universeRoot, 'asked.log');
        mkdirSync(ctx.universeRoot, { recursive: true });

        let now = Date.parse('2026-12-22T10:57:00Z');
        const resetB = now / 1000 + 600;
        const resetA = resetB + 7;
        const set = (a: number, b: number, g = 4500, ra = resetA, rb = resetB): void =>
          writeFileSync(left, JSON.stringify({ a, b, g, resetA: ra, resetB: rb }));

        writeFileSync(bin, `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const s = JSON.parse(readFileSync(${JSON.stringify(left)}, 'utf8'));
const args = process.argv.slice(2).filter(a => a !== '-i' && a !== '--paginate');
const cmd = args[0];
const ep = args.find(a => a.startsWith('repos/') || a === 'rate_limit' || a === 'user') || args[1] || '';
appendFileSync(${JSON.stringify(log)}, (cmd === 'api' ? ep : args.join(' ')) + '\\n');
if (ep === 'rate_limit') {
  const b = (remaining, reset) => ({ limit: 5000, remaining, reset });
  console.log(JSON.stringify({ resources: { core: b(s.a, s.resetA), graphql: b(s.g, s.resetA) } }));
  process.exit(0);
}
if (cmd !== 'api') {
  if (s.g > 0) { s.g--; writeFileSync(${JSON.stringify(left)}, JSON.stringify(s)); console.log('{}'); process.exit(0); }
  console.error('GraphQL: API rate limit already exceeded for user ID 19355785.');
  process.exit(1);
}
const k = ${SECOND}.test(ep.split('?')[0]) ? 'b' : 'a';
const ok = s[k] > 0;
if (process.argv.includes('-i')) {
  console.log('HTTP/2.0 ' + (ok ? '200 OK' : '403 Forbidden') + '\\r\\nX-Ratelimit-Limit: 5000\\r\\nX-Ratelimit-Remaining: ' + s[k] + '\\r\\nX-Ratelimit-Reset: ' + (k === 'b' ? s.resetB : s.resetA) + '\\r\\n');
}
if (ok) { s[k]--; writeFileSync(${JSON.stringify(left)}, JSON.stringify(s)); console.log('{}'); process.exit(0); }
console.error('gh: API rate limit exceeded for user ID 19355785. If you reach out to GitHub Support for help, please include the request ID X (HTTP 403)');
process.exit(1);
`);
        chmodSync(bin, 0o755);
        process.env.ELN_GH_REAL = bin;

        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
        const rw = policy.rateWindow!;
        const refresh = (): void => { currentRateWindow(root, now, rw, liveRateLimitFetch, true); };
        const deps: GovernorDeps = {
          stateRoot: root,
          seat: 'OP',
          now: () => now,
          policy,
          rateWindow: () => readRateWindowFile(root),
          refreshRateWindow: refresh,
        };

        const call = async (...args: string[]) => {
          let out = '';
          let err = '';
          const status = await runGhDoor(args, {
            governor: deps,
            cwd: ctx.universeRoot,
            env: { ...process.env, PATH: ctx.universeRoot, ELN_GH_REAL: bin },
            local: null,
            policy: null,
            io: { stdoutIsTTY: false, out: b => { out += b.toString(); }, err: b => { err += b.toString(); } },
          });
          ctx.recorder.event('gh-door', { args, status, err: err.trim() });
          return { status, out, err };
        };

        // 1. Second bucket at 0/5000 while first bucket has 1349 and GraphQL has 4500:
        //    holds only second-bucket calls until resetB, with no global 2/4/8-min cooldown.
        set(1349, 0, 4500);
        const firstHit = await call('api', 'repos/o/r/issues/50888/comments?per_page=100');
        assert.equal(firstHit.status, 1, 'initial 0/5000 hit is learned from GitHub');
        assert.equal(existsSync(cooldownPath(root)), false, '0/5000 on second bucket must not trigger global 2/4/8m cooldown');
        assert.deepEqual(readRateWindowFile(root)?.core2, { limit: 5000, remaining: 0, reset: resetB });

        // Verify rateGate and ledgerWho omit rt/b, and early return prevents observeGhCall from writing a row.
        const heldGate = rateGate(readRateWindowFile(root), 'rest', false, now, rw, 'pulls/:n/files');
        assert.equal(heldGate.hold, true, 'rateGate holds exhausted second-bucket route');
        assert.equal('rt' in heldGate || 'b' in heldGate, false, 'rateGate refusal carries neither rt nor b');
        const whoRow = ledgerWho(deps) as Record<string, unknown>;
        assert.equal('rt' in whoRow || 'b' in whoRow, false, 'ledgerWho supplies neither rt nor b');

        const sha = 'a'.repeat(40);
        const logLinesBefore = readFileSync(log, 'utf8').trim().split('\n').length;
        const ledgerBefore = readFileSync(ledgerPath(root, now), 'utf8').trim().split('\n').length;
        const firstHeld = await call('api', '--paginate', 'repos/o/r/pulls/50888/files');
        assert.equal(firstHeld.status, GOVERNOR_EXIT, 'second-bucket call --paginate repos/o/r/pulls/50888/files is held');
        assert.match(firstHeld.err, /comments · files · checks/);
        const logLinesAfter = readFileSync(log, 'utf8').trim().split('\n').length;
        const ledgerAfter = readFileSync(ledgerPath(root, now), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { rt?: string; b?: string; o: string });
        assert.equal(logLinesAfter, logLinesBefore, 'early return skips gh exec and observeGhCall');
        assert.equal(ledgerAfter.length, ledgerBefore + 1, 'checkGhLimits writes exactly one refusal row without observeGhCall');
        assert.deepEqual({ rt: ledgerAfter.at(-1)?.rt, b: ledgerAfter.at(-1)?.b, o: ledgerAfter.at(-1)?.o }, { rt: 'pulls/:n/files', b: 'core2', o: 'cooldown' }, 'early-return refusal row carries rt and b=core2 without observeGhCall');

        for (const ep of [
          ['repos/o/r/pulls/50888/commits'],
          [`repos/o/r/commits/${sha}/check-runs`],
          ['repos/o/r/git/ref/heads/main'],
        ]) {
          const r = await call('api', ...ep);
          assert.equal(r.status, GOVERNOR_EXIT, `second-bucket call ${ep.join(' ')} is held`);
          assert.match(r.err, /comments · files · checks/);
        }

        // First-bucket REST (including contents/...) and GraphQL continue running.
        assert.equal((await call('api', 'repos/o/r/pulls/50888')).status, 0, 'first-bucket PR read keeps running');
        assert.equal((await call('api', 'repos/o/r/contents/README.md')).status, 0, 'contents route spends core and keeps running when core2 is 0');
        assert.equal((await call('api', `repos/o/r/compare/${sha}...${'b'.repeat(40)}`)).status, 0, 'first-bucket compare keeps running');
        assert.equal((await call('pr', 'view', '50888')).status, 0, 'GraphQL keeps running');

        // Exhausted second bucket stays blocked until its reset and resumes at that reset.
        now = resetB * 1000 - 1000;
        assert.equal((await call('api', 'repos/o/r/issues/50888/comments')).status, GOVERNOR_EXIT, 'second bucket stays blocked 1s before reset');
        now = resetB * 1000;
        set(4500, 4500, 4500, resetA + 3600, resetB + 3600);
        assert.equal((await call('api', 'repos/o/r/issues/50888/comments')).status, 0, 'second bucket resumes at its reset');

        // 2. Second-bucket reads stop at 500 remaining while writes remain available.
        now = resetB * 1000 + 1000;
        set(4500, 500, 4500, resetA + 3600, resetB + 3600);
        refresh();
        const floorRead = await call('api', 'repos/o/r/issues/50888/comments');
        assert.equal(floorRead.status, GOVERNOR_EXIT, 'second-bucket read stops at 500 remaining');
        assert.match(floorRead.err, /500\/5000 ≤ read floor 500/);
        const floorWrite = await call('api', '-X', 'POST', 'repos/o/r/issues/50888/comments', '-f', 'body=ok');
        assert.equal(floorWrite.status, 0, 'second-bucket write remains available at 500');

        // 3. Exhausting first bucket (core = 0) holds only core calls (including contents); second bucket and GraphQL keep running.
        now += 60_000;
        set(0, 4000, 4500, resetA + 3600, resetB + 3600);
        refresh();
        assert.equal((await call('api', 'repos/o/r/pulls/50888')).status, GOVERNOR_EXIT, 'first bucket at 0 holds core calls');
        assert.equal((await call('api', 'repos/o/r/contents/README.md')).status, GOVERNOR_EXIT, 'first bucket at 0 holds contents route');
        assert.equal((await call('api', 'repos/o/r/issues/50888/comments')).status, 0, 'second bucket keeps running when core is 0');
        assert.equal((await call('pr', 'view', '50888')).status, 0, 'GraphQL keeps running when core is 0');

        // 4. Unlisted second-bucket route learned from refusal is also held and attributed.
        now += 60_000;
        set(4500, 0, 4500, resetA + 3600, resetB + 3600);
        refresh();
        assert.equal((await call('api', 'repos/o/r/new-second-route')).status, 1, 'unlisted second route learns 0/5000');
        assert.equal((await call('api', 'repos/o/r/new-second-route')).status, GOVERNOR_EXIT, 'learned second route is held locally');

        // 5. Every locally refused REST call writes a ledger row with normalized rt and b: 'core2' for second-bucket calls.
        const rows = readFileSync(ledgerPath(root, now), 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line) as { k: string; rt?: string; b?: string; o: string });

        const refusedRest = rows.filter(r => r.k === 'rest' && (r.o === 'cooldown' || r.o === 'budget'));
        assert.equal(refusedRest.length, 9, 'all 9 locally refused REST calls were recorded');
        assert.equal(refusedRest.every(r => typeof r.rt === 'string' && r.rt.length > 0), true, 'every locally refused REST row carries rt');

        assert.equal(rows.some(r => r.rt === 'pulls/:n/files' && r.b === 'core2' && r.o === 'cooldown'), true, 'pulls/:n/files refusal carries rt and b=core2');
        assert.equal(rows.some(r => r.rt === 'pulls/:n/commits' && r.b === 'core2' && r.o === 'cooldown'), true, 'pulls/:n/commits refusal carries rt and b=core2');
        assert.equal(rows.some(r => r.rt === 'commits/:sha/check-runs' && r.b === 'core2' && r.o === 'cooldown'), true, 'check-runs refusal carries rt and b=core2');
        assert.equal(rows.some(r => r.rt === 'git/ref/heads/main' && r.b === 'core2' && r.o === 'cooldown'), true, 'git/ref refusal carries rt and b=core2');
        assert.equal(rows.some(r => r.rt === 'issues/:n/comments' && r.b === 'core2' && r.o === 'budget'), true, '500-floor refusal carries rt and b=core2');
        assert.equal(rows.some(r => r.rt === 'pulls/:n' && r.b === undefined && r.o === 'cooldown'), true, 'first-bucket refusal carries rt without b=core2');
        assert.equal(rows.some(r => r.rt === 'contents/README.md' && r.b === undefined && r.o === 'cooldown'), true, 'contents refusal carries rt without b=core2');
        assert.equal(rows.some(r => r.rt === 'new-second-route' && r.b === 'core2' && r.o === 'cooldown'), true, 'learned second-bucket refusal carries rt and b=core2');

        return { ok: true };
      } catch (error) {
        return { ok: false, reason: 'promise-kept-gh-second-rest-bucket', diff: String(error).replaceAll('\n', ' ') };
      } finally {
        if (beforeReal === undefined) delete process.env.ELN_GH_REAL;
        else process.env.ELN_GH_REAL = beforeReal;
      }
    },
  },
];
