// Recorded 12-18 answers, exercised through the proxy door and an executable fake gh.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { activeCooldown, ghGovernorPolicyPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { writeRateWindowFile, readRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-LIMIT-BACKS-OFF-BY-KIND', title: 'Recorded GitHub refusals through the door',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'gh-kind-'));
      const log = join(root, 'calls');
      writeFileSync(join(root, 'gh'), `#!/bin/sh
echo "$*" >> "$CALL_LOG"
case "$*" in
  'pr view 1') echo 'GraphQL: API rate limit already exceeded for user ID 19355785.' >&2; exit 1 ;;
  'pr view 2') echo 'You have exceeded a secondary rate limit.' >&2; exit 1 ;;
  'pr view 3') echo 'HTTP 429' >&2; exit 1 ;;
esac
echo '{"ok":true}'
`, { mode: 0o755 });
      const start = Date.parse('2026-12-18T00:04:00Z');
      let now = start;
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const bucket = { limit: 5000, remaining: 3824, reset: start / 1000 + 1800 };
      writeRateWindowFile(root, { at: start, core: bucket, graphql: bucket });
      const deps = (seat: string): GovernorDeps => ({ stateRoot: root, seat, now: () => now, policy,
        rateWindow: () => readRateWindowFile(root), refreshRateWindow: () => writeRateWindowFile(root, { at: now, core: bucket, graphql: bucket }) });
      const call = async (seat: string, ...args: string[]) => {
        let out = '', err = '';
        const status = await runGhDoor(args, { governor: deps(seat), cwd: root,
          env: { NODE_ENV: 'test', PATH: root, CALL_LOG: log, ELN_GH_FRESH: '1' },
          local: { openPrs: () => [] }, io: { stdoutIsTTY: false, out: b => { out += b; }, err: b => { err += b; } } });
        ctx.recorder.event('call', { seat, args, status, out, err });
        return { status, out, err };
      };
      assert.equal((await call('first', 'pr', 'view', '1')).status, 1);
      // Separate OS processes use the same state root and real door. Each runs three seats.
      const door = resolve(import.meta.dir, '../../../kit/gh-proxy/door.ts');
      const governor = resolve(import.meta.dir, '../../../kit/gh-governor/index.ts');
      const rate = resolve(import.meta.dir, '../../../kit/gh-governor/rate-window.ts');
      const script = `import {runGhDoor} from ${JSON.stringify(door)}; import {parseGhGovernorPolicy,ghGovernorPolicyPath} from ${JSON.stringify(governor)}; import {readRateWindowFile} from ${JSON.stringify(rate)}; import {readFileSync} from 'node:fs';
const root=process.env.ROOT, now=Number(process.env.NOW), policy=parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(),'utf8'));
for(let i=0;i<3;i++){let err='',out=''; const status=await runGhDoor(['pr','view','1'],{governor:{stateRoot:root,seat:'seat-'+process.pid+'-'+i,now:()=>now,policy,rateWindow:()=>readRateWindowFile(root)},cwd:root,env:{NODE_ENV:'test',PATH:root,CALL_LOG:root+'/calls',ELN_GH_FRESH:'1'},local:{openPrs:()=>[]},io:{stdoutIsTTY:false,out:b=>out+=b,err:b=>err+=b}}); console.log(JSON.stringify({status,out,err}));}`;
      for (let n = 0; n < 3; n++) {
        const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, ROOT: root, NOW: String(now) }, encoding: 'utf8' });
        assert.equal(child.status, 0, child.stderr);
        const rows = child.stdout.trim().split('\n').map(line => JSON.parse(line) as { status: number; out: string; err: string });
        assert.equal(rows.length, 3);
        for (const row of rows) { assert.equal(row.status, 75); assert.match(row.err, /cooldown until .*alternatives:/); assert.equal(row.out, ''); }
      }
      assert.equal((await call('rest', 'api', 'repos/o/r')).status, 0);
      assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['pr view 1', 'api repos/o/r']);
      // Secondary and 429 each close both roads, and reopen at the recorded end.
      for (const pr of ['2', '3']) {
        now += 200_000;
        assert.equal((await call('first', 'pr', 'view', pr)).status, 1);
        for (const args of [['pr', 'view', '99'], ['api', 'repos/o/r']] as const) {
          const held = await call('other', ...args);
          assert.equal(held.status, 75); assert.match(held.err, /cooldown until .*alternatives:/);
        }
        now = activeCooldown(deps('other'))!.until;
        assert.equal((await call('after', 'api', 'repos/o/r')).status, 0);
      }
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
