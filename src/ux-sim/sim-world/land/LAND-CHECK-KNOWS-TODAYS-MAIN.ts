// LAND-CHECK-KNOWS-TODAYS-MAIN — a check of the landing train on a spot whose main is three hours old gives a result.
// Real: the bundle, the question to the server, the push, the two check scripts and five git repositories. Synthetic: the ssh hop, bun and the test run.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchRatchet, liveRemoteIo, loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { git } from '../fleet/repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'LAND-CHECK-KNOWS-TODAYS-MAIN', RATCHET = resolve(import.meta.dir, '../../../../seat-state/OP/tools/enqueue-ratchet-remote.sh');
const free = () => ({ status: 0, stdout: '134217728 134217728 0 0' });

function world(root: string) {
  const at = (d: string) => join(root, d), seed = at('seed'), bin = at('bin');
  for (const d of [seed, bin]) mkdirSync(d, { recursive: true });
  const shim = (file: string, body: string) => writeFileSync(file, `#!/bin/bash\n${body}`, { mode: 0o755 });
  const put = (file: string, text: string) => { mkdirSync(join(seed, file, '..'), { recursive: true }); writeFileSync(join(seed, file), text); };
  const commit = (text: string) => { put('part.txt', text); git(seed, ['add', '.']); git(seed, ['commit', '-qm', text]); return git(seed, ['rev-parse', 'HEAD']).trim(); };
  git(seed, ['init', '-q', '-b', 'main']); put('scripts/ratchets/always-ratchets.ts', ''); put('graphs/policies/always-ratchets.yaml', '');
  const old = commit('three hours ago');
  /** A server: its own copy of main, and the two checkouts that read it. */
  const server = (name: string, origin?: string) => {
    const home = at(name), copy = join(home, 'mirror.git'); mkdirSync(join(home, '.bun/bin'), { recursive: true });
    git(root, ['clone', '-q', '--bare', seed, copy]); mkdirSync(join(home, 'source')); git(root, ['clone', '-q', copy, join(home, 'source/elanous-agent')]);
    if (origin) git(join(home, 'source/elanous-agent'), ['remote', 'set-url', 'origin', origin]);
    symlinkSync('source/elanous-agent', join(home, 'fleet-repo'));
    shim(join(home, '.bun/bin/bun'), 'case "$2" in --list) echo sample.test.ts;; --per-test-timeout-ms) echo 1000;; esac\n');
    shim(join(home, '.bun/bin/timeout'), 'exit 0\n');
    return { copy, main: () => git(copy, ['rev-parse', 'main']).trim(), refs: () => git(copy, ['for-each-ref', '--format=%(refname)']).trim() };
  };
  const spot = server('spot'), own = server('own'), login = server('login', at('no-such-remote'));
  // One copy went its own way.
  git(seed, ['checkout', '-q', '-b', 'own']); const ownMain = commit('of its own'); git(seed, ['push', '-q', own.copy, 'HEAD:main']); git(seed, ['checkout', '-q', 'main']);
  commit('landed since'); const main = commit('landed now');
  git(seed, ['checkout', '-q', '-b', 'pr']); put('new.txt', 'pr'); git(seed, ['add', '.']); git(seed, ['commit', '-qm', 'pr']); const head = git(seed, ['rev-parse', 'HEAD']).trim();
  shim(join(bin, 'ssh'), `a=("$@"); exec env HOME="${root}/\${a[$#-2]}" bash -c "\${a[$#-1]}"\n`);
  shim(join(bin, 'scp'), 'a=("$@"); d=${a[$#-1]}; exec cp "${a[$#-2]}" "${d#*:}"\n');
  return { seed, bin, old, main, head, ownMain, spot, own, login };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A check of the landing train opens its bundle on a spot whose main is three hours old',
  async run(ctx) {
    const w = world(ctx.universeRoot), policy = loadLandChecksPolicy(), path = process.env.PATH;
    policy.slots = { ...policy.slots!, waitSec: 0 };
    const io = (space?: string): RemoteIo => ({ ...liveRemoteIo(policy, space), probe: free, knobs: () => undefined, hostKind: () => 'permanent' });
    const ratchet = (host: string) => dispatchRatchet({ pr: '7', head: w.head, main: w.main, repo: w.seed, worker: RATCHET, hosts: [host] }, io('op-ratchet-preflight'), policy);
    const gates = (host: string) => runRemoteCheck('tsc', { pr: '7', head: w.head, main: w.main, tree: w.seed, hosts: [host], fast: true, types: false }, io(), policy);
    process.env.PATH = `${w.bin}:${path}`;
    try {
      assert.equal(w.spot.main(), w.old);
      const refs = w.spot.refs();
      // C1 the ratchet check gives its result, and the server now has the main of the landing: that branch and nothing else.
      const first = ratchet('spot'); ctx.recorder.event('land.check-main', { first, moved: w.spot.main() === w.main });
      assert.deepEqual([first, w.spot.main(), w.spot.refs()], [0, w.main, refs]);
      // C2 the other checks: the script gets past main and stops at the packages that this world has not.
      git(w.spot.copy, ['update-ref', 'refs/heads/main', w.old]); git(join(ctx.universeRoot, 'spot/source/elanous-agent'), ['update-ref', '-d', 'refs/remotes/origin/main']);
      assert.match(gates('spot').line, /reason=typescript-missing/);
      // E1 a copy with a commit of its own is never written over: no result, as before.
      assert.deepEqual([ratchet('own'), w.own.main()], [2, w.ownMain]); assert.match(gates('own').line, /reason=main-missing/);
      // E2 a server that asks another remote than a folder of its own is left alone.
      ratchet('login'); assert.equal(w.login.main(), w.old);
    } finally { process.env.PATH = path; }
    // E3 the bundle does not open though main was sent (another check moved the copy in between): main and the bundle go once more, and only once.
    const again = (lacks: number) => {
      const seen = { main: 0, copy: 0, ssh: 0 };
      const fake = (kind: string): RemoteIo => ({ createBundle: () => 'b', removeLocal() {}, now: () => 0, probe: free, freshMain: () => { seen.main++; }, copy: () => { seen.copy++; return true; },
        ssh: () => ++seen.ssh <= lacks ? { status: 2, stdout: `${kind}_PREFLIGHT result=unmeasured reason=${kind === 'TSC' ? 'main-missing:0' : 'bundle-fetch-failed'}\n`, stderr: '' } : { status: 0, stdout: `${kind}_PREFLIGHT result=passed\n`, stderr: '' } });
      const r = dispatchRatchet({ pr: '7', head: w.head, main: w.main, repo: w.seed, worker: RATCHET, hosts: ['spot'] }, fake('RATCHET'), policy), one = { ...seen };
      Object.assign(seen, { main: 0, copy: 0, ssh: 0 });
      return [r, one, runRemoteCheck('tsc', { pr: '7', head: w.head, main: w.main, tree: w.seed, hosts: ['spot'] }, fake('TSC'), policy).rc, { ...seen }];
    };
    const once = { main: 1, copy: 1, ssh: 1 }, twice = { main: 2, copy: 2, ssh: 2 };
    assert.deepEqual([again(0), again(1), again(9)], [[0, once, 0, once], [0, twice, 0, twice], [2, twice, 2, twice]]);
    return { ok: true };
  },
}];
