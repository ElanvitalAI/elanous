import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { tickRailWatch, type RailWatchDeps } from '../../../land-graph/rail-watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-INTAKE-PR-READ-CANARY',
  title: 'Train intake warns on stale PR reads and failed post-rail checks',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const target = { slug: 'fixture/train', cwd: stateRoot };
    const file = localGitLatestPath(stateRoot, target);
    mkdirSync(dirname(file), { recursive: true });
    const queue = join(stateRoot, 'queue');
    const base = liveGhGovernorPolicy();
    assert(base);
    const policy = { ...base, localGitLatest: { ...base.localGitLatest, staleMaxSec: 100, retainedGraceSec: 20 } };
    const posts: string[] = [];
    const reads: string[] = [];
    let sha = 'a'.repeat(40);
    let now = 1800000000000;
    const deps: RailWatchDeps = {
      stateRoot, now: () => new Date(now), installedSha: () => sha, runSmokes: () => [],
      landedBetween: () => [], recipients: ['TC', 'OP'],
      post(to, body) { posts.push(to + ' ' + body); ctx.recorder.event('intake.card', { to, body }); },
      intake: { target, policy, queue, owner: 'TC', git(_, args) {
        if (args[0] === 'rev-parse') reads.push(args[2]!);
        assert.notEqual(args[0], 'fetch');
        return { status: 1, stdout: '', stderr: 'missing ref' };
      } },
    };
    const tick = () => tickRailWatch(deps);
    const seed = (lastOkAt: number, lastTryAt: number, retainedHeads = false) => writeFileSync(file, JSON.stringify({
      v: 1, repo: stateRoot, slug: 'fixture/train', mainRef: 'origin/main', mainSha: 'c'.repeat(40),
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: {}, lastOkAt, lastTryAt, failures: 7,
      lastFailure: { at: retainedHeads ? lastTryAt : 1800000010000, reason: "couldn't find remote ref", retainedHeads },
    }));
    tick(); // absent, no queue
    assert.deepEqual(posts.slice(), []);
    seed(1800000000000, 1800000010000);
    now = 1800000049999;
    tick();
    assert.equal(posts.length, 0);
    now = 1800000050000;
    tick(); tick();
    assert.match(posts[0]!, /^TC \[train intake · warning\]/);
    assert.equal(posts.length, 1);
    now = 1800000101000;
    tick(); tick();
    assert.equal(posts.length, 2);
    assert.equal(posts[1], "TC [train intake · alert] local-git-latest age=101s limit=100s lastOkAt=1800000000000 failures=7 reason=couldn't find remote ref");
    seed(1800000101000, 1800000101000);
    tick(); tick();
    assert.equal(posts[2], 'TC [train intake · cleared] local-git-latest lastOkAt=1800000101000');
    now = 1800000160000;
    tick(); // historical failure after a successful refresh
    assert.equal(posts.length, 3);
    writeFileSync(queue, '41|first\n42|second\n');
    sha = 'b'.repeat(40);
    tick(); tick();
    assert.deepEqual(reads, ['refs/remotes/origin/pr/41']);
    assert.match(posts[3]!, /^TC \[train intake · alert\] post-rail bbbbbbbbbbbb PR #41: open-pr-snapshot absent/);
    assert.equal(posts.length, 4);
    seed(1800000170000, 1800000180000, true);
    now = 1800000190000;
    tick();
    assert.equal(posts[4], 'TC [train intake · cleared] local-git-latest lastOkAt=1800000170000');
    now = 1800000271000; // retained timeout, still readable past the ordinary 100s limit
    tick();
    assert.match(posts[5]!, /warning.*age=101s limit=120s/);
    now = 1800000290000;
    tick(); tick();
    assert.match(posts[6]!, /alert.*age=120s limit=120s/);
    assert.equal(posts.length, 7);

    // r1 core: intake's read wall is closed (fetch error · no successful main ref) while the age is young or unknown → alert now.
    const wallRoot = join(stateRoot, 'wall');
    const wallTarget = { slug: 'fixture/wall', cwd: wallRoot };
    const wallFile = localGitLatestPath(wallRoot, wallTarget);
    mkdirSync(dirname(wallFile), { recursive: true });
    const wallDeps: RailWatchDeps = { ...deps, stateRoot: wallRoot, intake: { ...deps.intake!, target: wallTarget, queue: join(wallRoot, 'queue') } };
    const wallSeed = (o: { lastOkAt: number | null; mainSha: string | null; lastError: string | null }) => writeFileSync(wallFile, JSON.stringify({
      v: 1, repo: wallRoot, slug: 'fixture/wall', mainRef: 'origin/main', mainSha: o.mainSha, prRefPrefix: 'refs/remotes/origin/pr',
      prHeads: {}, lastOkAt: o.lastOkAt, lastTryAt: now, failures: 1, lastError: o.lastError, lastFailure: null,
    }));
    const wallPosts = () => posts.slice(7);
    wallSeed({ lastOkAt: now - 5000, mainSha: 'c'.repeat(40), lastError: 'fatal: unable to access remote' });
    tickRailWatch(wallDeps); tickRailWatch(wallDeps);
    assert.deepEqual(wallPosts(), ['TC [train intake · alert] local-git-latest age=5s limit=100s lastOkAt=1800000285000 failures=1 reason=fatal: unable to access remote']);
    wallSeed({ lastOkAt: now, mainSha: 'c'.repeat(40), lastError: null });
    tickRailWatch(wallDeps);
    assert.equal(wallPosts()[1], `TC [train intake · cleared] local-git-latest lastOkAt=${now}`);
    wallSeed({ lastOkAt: null, mainSha: null, lastError: null });
    tickRailWatch(wallDeps); tickRailWatch(wallDeps);
    assert.equal(wallPosts()[2], 'TC [train intake · alert] local-git-latest age=unknown limit=100s lastOkAt=null failures=1 reason=local-git-latest has no successful main ref');
    assert.equal(wallPosts().length, 3);
    return { ok: true };
  },
}];
