// GH-DOOR-ASKS-IF-CHANGED — the shared gh door in front of a gh that answers as GitHub does (headers, tags, 304). The issue of a pull request tells
// for nothing whether it changed; the kept answer is used only for what the issue vouches for, and everything else is read again.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { askerOf, sampledAsker, toldByIssue } from '../../../kit/gh-proxy/changed-only.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { ghProxyPolicyPath, parseGhProxyPolicy } from '../../../kit/gh-proxy/policy.js';
import type { SimWorldScenario } from '../types.js';

// The pull request answers $STATE/body and has no tag that helps; its issue has the tag of the tag file. `fail` = GitHub answers an error, `plain` = no headers at all.
const GH = `#!/bin/sh
echo "$*" >> "$STATE/calls"
case " $* " in *" -i "*) i=1;; *) i=;; esac
if [ -e "$STATE/fail" ]; then [ -n "$i" ] && printf 'HTTP/2.0 404 Not Found\\nX-A: b\\r\\n\\r\\n'; printf '{"message":"Not Found"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi
t=$(cat "$STATE/tag")
case "$*" in *pulls/*) cat "$STATE/body"; exit 0;; *"If-None-Match: $t"*) printf 'HTTP/2.0 304 Not Modified\\nEtag: %s\\r\\n\\r\\n' "$t"; echo 'unexpected end of JSON input' >&2; exit 1;; esac
[ -n "$i" ] && [ ! -e "$STATE/plain" ] && printf 'HTTP/2.0 200 OK\\nX-A: b\\r\\nEtag: %s\\r\\n\\r\\n' "$t"
echo '{"the":"issue"}'
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-DOOR-ASKS-IF-CHANGED',
  title: 'A repeated read of one pull request asks GitHub only whether it changed, and the ledger names the program that asked',
  async run(ctx) {
    const root = ctx.universeRoot, state = join(root, 'github'), bin = join(root, 'bin'); for (const d of [state, bin]) mkdirSync(d, { recursive: true });
    writeFileSync(join(bin, 'gh'), GH); chmodSync(join(bin, 'gh'), 0o755);
    let now = Date.now();
    const policy = parseGhProxyPolicy(readFileSync(ghProxyPolicyPath(), 'utf8')), later = (policy.shim.readCacheSec + 1) * 1000;
    const governor: GovernorDeps = { stateRoot: root, now: () => now, policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')), seat: 'SIM' };
    const put = (body: string, tag: string) => { writeFileSync(join(state, 'body'), body); writeFileSync(join(state, 'tag'), tag); };
    const calls = () => { try { return readFileSync(join(state, 'calls'), 'utf8').trim().split('\n'); } catch { return []; } };
    const fresh: { ELN_GH_FRESH?: string } = {};
    const ask = async (...args: string[]) => { let out = '', err = ''; const rc = await runGhDoor(args, { env: { PATH: `${bin}:/usr/bin:/bin`, STATE: state, NODE_ENV: 'test', ...fresh }, cwd: root, governor, policy, local: null, asker: () => ({ by: 'land.sh', of: 5 }), sleep: async () => {},
      io: { stdoutIsTTY: false, out: b => { out += b.toString(); }, err: b => { err += b.toString(); } } }); return { rc, out, err }; };
    const rows = () => readdirSync(join(root, 'gh-governor', 'ledger')).flatMap(f => readFileSync(join(root, 'gh-governor', 'ledger', f), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { l: string; o: string; by?: string; of?: number }));
    const PR = ['api', 'repos/o/r/pulls/7', '--jq', '.head.sha'];
    // C1 the first answer is printed as gh prints it; later the issue says «unchanged» and the pull request itself is not asked: no request is counted
    const pulls = () => calls().filter(c => c.includes('/pulls/7')).length, counted = () => rows().filter(r => r.o === 'ok').length;
    put('aaa\n', '"t1"'); assert.deepEqual(await ask(...PR), { rc: 0, out: 'aaa\n', err: '' }); assert.equal(counted(), 2);
    now += later; assert.deepEqual(await ask(...PR), { rc: 0, out: 'aaa\n', err: '' });
    assert.deepEqual(calls(), ['api repos/o/r/issues/7 -i', PR.join(' '), 'api repos/o/r/issues/7 -i -H If-None-Match: "t1"']);
    assert.deepEqual([counted(), rows().at(-1)], [2, { ...rows().at(-1)!, l: 'api rest unchanged', o: 'cache', by: 'land.sh', of: 5 }]);
    // C2 a push: the issue has another tag, the next read has the new head, and the new tag is the one asked with after that
    put('bbb\n', '"t2"'); now += later; assert.equal((await ask(...PR)).out, 'bbb\n'); assert.equal(pulls(), 2);
    now += later; assert.equal((await ask(...PR)).out, 'bbb\n'); assert.ok(calls().at(-1)!.includes('If-None-Match: "t2"')); assert.equal(pulls(), 2);
    // C4 main moved and the pull request conflicts now, which its issue does not say: that is read again every time, and never from the copy
    const MERGES = ['api', 'repos/o/r/pulls/7', '--jq', '.mergeable']; put('true\n', '"t2"'); assert.equal((await ask(...MERGES)).out, 'true\n');
    put('false\n', '"t2"'); now += later; assert.equal((await ask(...MERGES)).out, 'false\n'); put('bbb\n', '"t2"');
    // C5 the check before a merge says «read it now»: gh itself answers, straight to the caller, not the copy of the last seconds and not the issue
    const kept = calls().length; fresh.ELN_GH_FRESH = '1';
    try { assert.equal((await ask(...PR)).rc, 0); assert.deepEqual(calls().slice(kept), [PR.join(' ')]); } finally { delete fresh.ELN_GH_FRESH; }
    // C3 half an hour later, after another answer had the old files deleted, the tag is still known; the plain answer of that age is gone
    const cache = join(root, 'gh-proxy', 'read-cache'), files = () => readdirSync(cache).filter(f => f.endsWith('.json'));
    const age = (min: number) => { now += min * 60_000; for (const f of files()) utimesSync(join(cache, f), new Date(now - min * 60_000), new Date(now - min * 60_000)); };
    const list = (n: number) => ask('api', `repos/o/r/pulls?page=${n}`);
    await list(1); const before = files(); assert.equal(before.length, 3);
    age(30); await list(2); assert.deepEqual(before.filter(f => files().includes(f)).map(f => f.startsWith('tagged-')), [true]);
    assert.equal((await ask(...PR)).out, 'bbb\n'); assert.ok(calls().at(-1)!.includes('If-None-Match: "t2"'));
    // and seven hours without a use end it
    age(7 * 60); await list(3); assert.deepEqual(files().filter(f => f.startsWith('tagged-')), []);
    // E1 another filter on the same pull request is another answer: it never gets the kept one
    put('title\n', '"t2"'); assert.equal((await ask('api', 'repos/o/r/pulls/7', '--jq', '.title')).out, 'title\n');
    // E2 an error reaches the caller as an error, and is not kept
    writeFileSync(join(state, 'fail'), ''); now += later; assert.deepEqual(await ask(...PR), { rc: 1, out: '{"message":"Not Found"}', err: 'gh: Not Found (HTTP 404)\n' });
    rmSync(join(state, 'fail'));
    // E3 no headers came: the whole answer is passed on and the next question is the plain one
    put('raw\n', '"t3"'); writeFileSync(join(state, 'plain'), ''); now += later; assert.equal((await ask(...PR)).out, 'raw\n');
    now += later; assert.equal((await ask(...PR)).out, 'raw\n'); assert.ok(!calls().at(-1)!.includes('If-None-Match')); rmSync(join(state, 'plain'));
    // E4 a write, a list, its own headers: asked as they are
    for (const args of [['api', '-X', 'PATCH', 'repos/o/r/pulls/7', '-f', 'state=closed'], ['api', 'repos/o/r/pulls?state=open'], ['api', 'repos/o/r/pulls/7', '-i'], ['api', 'repos/o/r/pulls/7/files']]) {
      await ask(...args); assert.equal(calls().at(-1), args.join(' ')); }
    // E5 what the issue vouches for, and what it does not: a merge check, the base, counts, whole objects, and any word this reader does not know
    const told = ['.head.sha', '.state+" "+(.merged|tostring)', '"\\(.number) \\(.title)"', '[.labels[].name]|join(",")', '.title|test("mergeable";"i")'];
    const not = ['.mergeable', '.mergeable_state', '.base.ref', '.base.sha', '.merge_commit_sha', '.changed_files', '"\\(.number) \\(.mergeable)"', '.', '.head', '{number,mergeable}', '.["mergeable"]', '$ENV.X', 'keys', ''];
    assert.deepEqual([...told, ...not].filter(toldByIssue), told);
    // U1 who asked, from a table of processes: the script above the door and the shim, a hand's typed command, and nothing when nobody is known
    const table = (cmd: string) => ` 10 1 ${cmd}\n 11 10 /bin/sh /hq/bin/gh-shim/gh api repos/o/r/pulls/7\n 12 11 /x/bun /x/bin/elanous.mjs gh api repos/o/r/pulls/7`;
    assert.deepEqual(['bash /w/slow-land.sh', '/usr/bin/python3 -I rowloop3.py 45', "/bin/zsh -c source /s/snap.sh && gh api x", '/sbin/launchd'].map(c => askerOf(12, table(c))), ['slow-land.sh', 'rowloop3.py', 'typed command', undefined]);
    // U2 one call in five looks: the others do not read the table at all, and a look that finds nobody is still counted
    let looks = 0; const look = () => { looks++; return 'land.sh'; };
    assert.deepEqual([0, 0.19, 0.2, 0.5, 0.99].map(d => sampledAsker(d, look)), [{ by: 'land.sh', of: 5 }, { by: 'land.sh', of: 5 }, undefined, undefined, undefined]); assert.equal(looks, 2);
    assert.deepEqual(sampledAsker(0, () => undefined), { of: 5 });
    ctx.recorder.event('asked', { calls: calls().length });
    return { ok: true };
  },
}];
