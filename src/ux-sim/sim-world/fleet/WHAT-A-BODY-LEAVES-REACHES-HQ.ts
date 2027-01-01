// WHAT-A-BODY-LEAVES-REACHES-HQ — no commit of a body dies with its server, and the last look at a server answers in time.
//
// S: HQ takes in the names under one prefix, and a server is asked for unsaved work before it is ended. C: on 12-29 five leaving servers held 414 commits that
// had no such name, and one could not be asked at all: 2,834 repositories of tests stood on its disk. A: the end of a body names what is left, HQ reads the
// server once more after its last batch, and the last look asks «did a test make this whole?» first. Real Git, the shipped check in bash.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkpointPass, emptyCheckpointState, liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { checkBeforeRetire, OTHER_WORK } from '../../../res-graphs/spot-retire-guard.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { LEFT, nameLeftWork } from '../../../worker/left-work.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { git, HOST, world } from '../ops/spot-retire-keeps-work.js';
import type { SimWorldScenario } from '../types.js';

const TESTS = 2_000, ANSWER_MS = 60_000; // not-policy: the crowd of 12-29 and the time the order gives one answer
const madeUp = (last: string) => `AKIA${'A'.repeat(15)}${last}`;

/** A body that gives up with a file in its folder, through the real driver: its supervisor commits that file while it hands the work over. */
async function endOfABody(repo: string, policy: SpotCheckpointPolicy): Promise<void> {
  const fleet = loadWorkerFleetPolicy().drivers['child-harness']!, ship = loadShipToHqPolicy(workerFleetPolicyPath());
  const driver = createChildHarnessFleetDriver({ rssBytes: () => null, prExists: () => false,
    git: (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    start: (_argv, cwd) => spawn(process.execPath, ['-e', "await Bun.write('half', 'not finished'); process.exit(1)"], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }) },
  { afterDone: null, rulesGatePolicy: null, shipToHqPolicy: ship, salvagePushPolicy: null, spotCheckpointPolicy: policy, interruptionPoll: async () => null, env: { ...process.env, [ship!.env]: ship!.value } });
  const { ref } = await driver.spawn({ owner: 'sim', budget: JSON.stringify({ turns: 1 }), goal: 'half', params: { repo, runtime: ship!.from, goalId: 'HALF' } }, fleet, () => {});
  await driver.cleanup!(ref, fleet);
  const kept = git(repo, 'rev-parse', `refs/heads/${ship!.branchPrefix}${ref}`), named = `${policy.capsule.refPrefix}${LEFT}${kept.slice(0, 12)}`;
  assert.equal(git(repo, 'show', `${kept}:half`), 'not finished', driver.end(ref)!.reason);
  assert.equal(git(repo, 'rev-parse', named), kept, 'the commit of the handing over has a name when the body is over');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHAT-A-BODY-LEAVES-REACHES-HQ', title: 'Every commit a body leaves gets a name and reaches HQ, and the last look finds the one lost commit among 2,000 repositories of tests',
  async run(ctx) {
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(resolve(import.meta.dir, '../../../..')));
    await world(w => endOfABody(w.repo, policy));
    await world(async w => {
      const at = (name: string, files: Record<string, string>) => {
        git(w.repo, 'checkout', '-q', '-B', name, 'origin/main');
        for (const [f, text] of Object.entries(files)) writeFileSync(join(w.repo, f), text);
        git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', name); return git(w.repo, 'rev-parse', 'HEAD');
      };
      const base = at('with-key', { 'has-key.test': `old\n${madeUp('A')}\n` });   // main holds a made-up key in a test
      git(w.repo, 'push', '-q', 'origin', 'with-key:main');
      const branch = at('capsule/one', { one: 'finished' }), wrap = at('gone', { two: 'put back' }), pushed = at('pushed', { three: 'x' });
      const known = at('capsule/known', { 'has-key.test': `new words\n${madeUp('A')}\n` }), fresh = at('capsule/fresh', { 'key.test': madeUp('B'), rest: 'goes' });
      git(w.repo, 'push', '-q', 'origin', 'pushed'); git(w.repo, 'update-ref', 'refs/body-wrap/a/1', wrap); git(w.repo, 'branch', '-qD', 'gone');
      git(w.repo, 'checkout', '-q', 'main'); writeFileSync(join(w.repo, 'a'), 'aside'); git(w.repo, 'stash', '-q'); const stash = git(w.repo, 'rev-parse', 'stash@{0}');
      const lone = join(w.home, 'lone'), live = join(w.home, 'live');
      for (const [dir, text] of [[lone, 'no branch'], [live, 'still at work']] as const) { git(w.repo, 'worktree', 'add', '-q', '--detach', dir, 'main'); writeFileSync(join(dir, 'w'), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', text); }

      // The end of a body, and HQ's next pull after the batch is over.
      const said = await nameLeftWork({ repo: w.repo, policy: policy.capsule, live: [live] });
      assert.deepEqual([said.named, said.reduced, said.waiting], [6, 1, 0], said.line);
      assert.equal((await nameLeftWork({ repo: w.repo, policy: policy.capsule, live: [live] })).named, 0, 'a second end names nothing twice');
      const store = join(w.root, 'store'), ledger = { batches: { b: { host: HOST, state: 'harvested', ship: true, goals: [], finishedAt: w.s.now.toISOString() } }, goals: {} }, state = emptyCheckpointState();
      const pull = (min: number) => checkpointPass({ ledger, state, policy: policy.hq, now: new Date(+w.s.now + min * 60_000), ports: { goingAway: () => false,
        fetchCheckpoints: () => liveFetchCheckpoints(HOST, { policy, storeAbs: store, objectsFromAbs: join(w.root, 'hq.git'), remoteRepo: '', url: () => w.repo }) } }).pulled;
      assert.deepEqual([pull(1), pull(9)], [[HOST], []], 'read once after its last batch, and then left alone');
      const names = new Map(git(store, 'for-each-ref', '--format=%(refname) %(objectname)', `${policy.hq.fetchRefPrefix}${HOST}/`).split('\n').map(l => l.split(' ') as [string, string]));
      const held = (sha: string) => names.get(`${policy.hq.fetchRefPrefix}${HOST}/${LEFT}${sha.slice(0, 12)}`);
      for (const sha of [branch, wrap, known, stash, git(lone, 'rev-parse', 'HEAD')]) assert.equal(held(sha), sha);
      assert.deepEqual([held(pushed), held(base), held(git(live, 'rev-parse', 'HEAD'))], [undefined, undefined, undefined]);
      assert.equal(git(store, 'show', `${held(fresh)}:rest`), 'goes');
      assert.equal(git(store, 'ls-tree', '--name-only', held(fresh)!, 'key.test'), '', 'a new key stays on the server');
      assert.match(git(store, 'log', '-1', '--format=%B', held(fresh)!), /key\.test/);
      assert.ok(!git(store, 'log', '--format=%H', held(fresh)!).includes(fresh), 'nor does the commit that holds it');

      // The last look, in a crowd of repositories that tests left.
      const crowd = w.s.tmp = join(w.home, 'tmp'), one = join(w.root, 'one-test'); mkdirSync(crowd); mkdirSync(one);
      git(one, 'init', '-q', '--template='); writeFileSync(join(one, 'f'), 'x'); git(one, 'add', '-A');
      git(one, '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'made by a test');
      // A program at work in a clean repository of a test: nothing there is worth saving, but the server stays for it.
      const sub = join(crowd, 'busy', 'deep'), program = (cpSync(one, join(crowd, 'busy'), { recursive: true }), mkdirSync(sub), spawn('sleep', ['600'], { cwd: sub, stdio: 'ignore' }));
      try {
        if (process.platform !== 'linux') writeFileSync(join(w.root, 'bin/readlink'), `#!/bin/sh\n[ "$1" = /proc/${program.pid}/cwd ] && echo '${sub}'\n`, { mode: 0o755 });   // no /proc on a Mac
        w.s.ps = `${program.pid} 1 61 sleep`;
        const busy = await checkBeforeRetire(w.deps.readiness!.ssh, HOST, w.dir, w.deps.policy.retireCheck, w.deps.keepWork!);
        assert.deepEqual(busy, { hold: OTHER_WORK + 'sleep' });
      } finally { program.kill('SIGKILL'); w.s.ps = ''; }
      const made = spawnSync('bash', ['-c', `mkdir "$1/d-0" && i=0 && while [ $i -lt ${TESTS / 50} ]; do i=$((i+1)); cp -R "$0" "$1/d-0/t-$i" || exit 1; done
        i=0; while [ $i -lt 49 ]; do i=$((i+1)); cp -R "$1/d-0" "$1/d-$i" || exit 1; done`, one, crowd]); assert.equal(made.status, 0);
      const own = join(crowd, 'd-3', 't-7'); writeFileSync(join(own, 'by-hand'), 'a person'); git(own, 'add', '-A'); git(own, 'commit', '-qm', 'the lost one');
      const lost = git(own, 'rev-parse', 'HEAD'), took: number[] = [];
      const r = await checkBeforeRetire(async (...a) => { const since = performance.now(); const said = await w.deps.readiness!.ssh(...a); took.push(performance.now() - since); return said; },
        HOST, w.dir, w.deps.policy.retireCheck, w.deps.keepWork!);
      assert.ok(!('hold' in r), JSON.stringify(r));
      const kept = new Set(w.kept().map(l => l.split(' ')[0]));
      assert.ok(kept.has(lost), 'the one lost commit is at HQ');
      assert.ok(!kept.has(git(join(crowd, 'd-3', 't-8'), 'rev-parse', 'HEAD')), 'what tests made is not taken');
      assert.ok(took.length === 2 && took.every(ms => ms < ANSWER_MS), `each answer in under a minute: ${took.map(Math.round).join(', ')} ms`);
      ctx.recorder.event('left-work.reached-hq', { named: said.named, tests: TESTS, kept: kept.size });
    });
    return { ok: true };
  },
}];
