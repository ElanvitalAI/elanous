// A-MERGE-BEFORE-THE-START-HAS-A-LIMIT (12-31): a repair's merge of its pull request with main ran 57 minutes on a Mac before any body had started, because git walked
// through its whole store, and no limit ended it. The real start script runs here with real git; a stand-in `git` in front lets the merge hang or fail.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-MERGE-BEFORE-THE-START-HAS-A-LIMIT',
  title: 'A merge that does not end is ended, tried once more, and then goes to another server',
  async run(ctx) {
    const root = ctx.universeRoot, real = Bun.which('git')!, count = join(root, 'merges'), bad = join(root, 'bad-merges'), how = join(root, 'how');
    const env = { ...process.env, HOME: join(root, 'home'), SSH_AUTH_SOCK: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'none') };
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync(real, args, { cwd, encoding: 'utf8', env });
      if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const remote = join(root, 'remote.git'), seed = join(root, 'seed'), bin = join(root, 'bin');
    for (const dir of [env.HOME, bin]) mkdirSync(dir, { recursive: true });
    git(root, 'init', '-q', '--bare', '-b', 'main', remote); git(root, 'clone', '-q', remote, seed);
    const commit = (file: string, text: string) => { writeFileSync(join(seed, file), text); git(seed, 'add', '-A'); git(seed, '-c', 'user.name=x', '-c', 'user.email=x@localhost', 'commit', '-qm', file); };
    git(seed, 'checkout', '-q', '-B', 'main'); commit('shared.txt', 'one\n');
    for (const [pr, file] of [[7, 'own.txt'], [8, 'shared.txt']] as const) {
      git(seed, 'checkout', '-q', '-B', `pr${pr}`, 'main'); commit(file, `from pull request ${pr}\n`); git(seed, 'push', '-q', 'origin', `HEAD:refs/pull/${pr}/head`);
    }
    git(seed, 'checkout', '-q', 'main'); commit('shared.txt', 'two\n'); git(seed, 'push', '-q', 'origin', 'main');
    // the first <bad> merges hang with a lock left behind, or fail without a conflict
    writeFileSync(join(bin, 'git'), `#!/bin/sh
case " $* " in *" merge -q "*)
  n=$(($(cat '${count}') + 1)); echo $n > '${count}'
  if [ $n -le "$(cat '${bad}')" ]; then
    if [ "$(cat '${how}')" = hang ]; then : > "$('${real}' rev-parse --git-path index.lock)"; exec sleep 30; fi
    echo 'fatal: remote error: upload-pack: not our ref' >&2; exit 128
  fi ;;
esac
exec '${real}' "$@"
`, { mode: 0o755 });
    const policy = loadFleetConductorPolicy(), p = { ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'fleet'), repoUrl: remote } };
    let n = 0;
    const start = (pr: number, kind: 'hang' | 'fail', badMerges: number) => {
      const w = join(root, `w${++n}`); mkdirSync(w);
      writeFileSync(count, '0'); writeFileSync(bad, String(badMerges)); writeFileSync(how, kind);
      const r = spawnSync('sh', ['-c', `w='${w}'\n${fleetMissionCheckoutScript(p, pr, join(root, 'no-hq'), undefined, undefined, 1_000)}`],
        { encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env.PATH}` }, timeout: 60_000 }); // not-policy: test bound
      const conflicts = join(w, 'conflicts.txt');
      return { status: r.status, merges: Number(readFileSync(count, 'utf8')), err: r.stderr, tree: join(w, 'tree'), conflicts: existsSync(conflicts) ? readFileSync(conflicts, 'utf8').trim() : '' };
    };
    const merged = (tree: string) => existsSync(join(tree, 'own.txt')) && readFileSync(join(tree, 'shared.txt'), 'utf8') === 'two\n';

    const plain = start(7, 'hang', 0);
    assert.deepEqual([plain.status, plain.merges, merged(plain.tree)], [0, 1, true], plain.err);
    for (const kind of ['hang', 'fail'] as const) {
      const second = start(7, kind, 1);
      assert.deepEqual([second.status, second.merges, merged(second.tree)], [0, 2, true], `${kind}: ${second.err}`);
    }
    // Twice without an end: named, and as a fault of the place (no try of the goal is counted for that).
    const never = start(7, 'hang', 9);
    assert.deepEqual([never.status, never.merges], [84, 2], never.err);
    assert.match(never.err, /mission workspace preparation failed: the merge of [0-9a-f]{40} did not end in time on this server: not measured/u);
    // A merge that fails twice keeps its own exit, and a real conflict still goes to the body at once.
    const fails = start(7, 'fail', 9);
    assert.deepEqual([fails.status, fails.merges, /not measured/u.test(fails.err)], [1, 2, false], fails.err);
    const conflict = start(8, 'hang', 0);
    assert.deepEqual([conflict.status, conflict.merges, conflict.conflicts], [0, 1, 'shared.txt'], conflict.err);
    ctx.recorder.event('starts', { never: never.status, fails: fails.status, conflict: conflict.conflicts });
    return { ok: true };
  },
}];
