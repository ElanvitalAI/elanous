// SIDE-GIT-LABEL-STORM (OP 12-23) — a busy shared repository does not make the side server run git for every listing.
//
// S: the side server listed panes about once a second and each pane's checkout watched the whole shared Git folder; on HQ that folder
//    serves about 570 worktrees, so some checkout always wrote to it and every pane's label was probed again (110 % CPU in children).
// Q: is a label still right after a change, while the number of git runs is bounded by time and not by the number of writes?
// A: two linked checkouts of one repository, a listing each second for a minute. Writes for another checkout never reach a label's
//    watcher; a checkout written to before every listing is probed once per gap; its last change is answered within one gap.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createGitLabels, gitLabelRunner, labelWatches, type GitLabel } from '../../../els/git-label.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (_reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason: diff, diff });
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const SECOND = 1_000;
const GAP = 30 * SECOND; // 출처: SIDE-GIT-LABEL-STORM the side server's own gap between two probes of one checkout
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// A real repository, real Git child processes and the same core.list used by the server's `ls` request.
async function realWrites(home: string): Promise<SimWorldScenarioOutcome | undefined> {
  const repo = join(home, 'real-label-repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-b', 'main');
  writeFileSync(join(repo, 'tracked'), 'initial\n');
  git('add', 'tracked');
  git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'initial');
  const roots = [repo, ...[1, 2, 3].map(n => join(home, `window-${n}`))];
  const writer = join(home, 'writer');
  for (const [i, root] of [...roots.slice(1), writer].entries()) git('worktree', 'add', '-b', `window-${i}`, root);
  const head = git('rev-parse', 'HEAD');
  git('pack-refs', '--all');
  const common = join(repo, '.git');
  const local = join(common, 'refs', 'heads', 'sim-probe');
  const remote = join(common, 'refs', 'remotes', 'origin', 'sim-probe');
  const audit = join(common, 'refs', 'op-audit', 'sim-probe');
  const object = join(common, 'objects', 'ab', 'sim-probe');
  for (const file of [local, remote, audit, object]) mkdirSync(dirname(file), { recursive: true });
  writeFileSync(local, `${head}\n`); writeFileSync(remote, `${head}\n`);
  const calls: string[] = [];
  const labels = createGitLabels(async root => { calls.push(root); return gitLabelRunner(root); }, undefined, undefined, undefined, 80);
  let journal = emptyJournal();
  let ptyId = 0;
  const core = createElsCore({ load: () => journal, save: next => { journal = next; }, gitLabels: labels,
    mailBadges: () => new Map(),
    spawn: () => ({ id: `sim-pty-${++ptyId}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} }) });
  core.start();
  for (const root of roots) {
    const made = core.newPane({ ws: 'SIM', cwd: root, command: ['sh'] });
    if (made.exitCode !== 0) return fail('real-window-create', `Each of ${roots.length} real windows should open; observed ${made.message}.`);
  }
  const list = () => JSON.parse(core.list().message) as { panes: Array<{ cwd: string; git?: GitLabel }> };
  list();
  await wait(400);
  const first = list();
  const shown = first.panes.filter(p => roots.includes(p.cwd) && p.git?.root === p.cwd).length;
  if (shown !== roots.length) return fail('real-list-path', `The real list should return ${roots.length} Git-labelled windows; observed ${shown}.`);
  const count = (root: string) => calls.filter(call => call === root).length;
  for (const root of roots) if (count(root) !== 1) return fail('first-real-read', `The first real list should run one Git status for ${root}; observed ${count(root)}.`);

  // E1 and U1: real unrelated writes, with repeated real list requests, must not spawn a status process.
  const writerIndex = join(common, 'worktrees', 'writer', 'index');
  for (let i = 0; i < 4; i++) {
    const writes: Array<[string, string, string | Buffer]> = [
      ['objects', object, `object-${i}`], ['audit refs', audit, `${head}\n`],
      ['FETCH_HEAD', join(common, 'FETCH_HEAD'), `fetch-${i}\n`], ['writer index', writerIndex, readFileSync(writerIndex)],
    ];
    for (const [name, file, data] of writes) {
      writeFileSync(file, data);
      list(); await wait(120);
      if (count(roots[1]!) !== 1) return fail('edge-unrelated-process', `${name} writes should leave the other linked window at one Git status process; observed ${count(roots[1]!)}.`);
      for (const root of roots) if (count(root) !== 1) return fail('unrelated-real-process', `${name} writes should leave each window at one Git status process; observed ${count(root)} for ${root}.`);
    }
  }

  // C1: each actual file event must probe precisely the worktrees whose label it can affect.
  const linked = roots[1]!;
  const cases: Array<[string, string, string[]]> = [
    ['main HEAD', join(common, 'HEAD'), [repo]], ['main index', join(common, 'index'), [repo]],
    ['linked HEAD', join(common, 'worktrees', 'window-1', 'HEAD'), [linked]],
    ['linked index', join(common, 'worktrees', 'window-1', 'index'), [linked]],
    ['config', join(common, 'config'), roots], ['packed-refs', join(common, 'packed-refs'), roots],
    ['local refs', local, roots], ['remote refs', remote, roots],
    ['main work file', join(repo, 'tracked'), [repo]], ['linked work file', join(linked, 'tracked'), [linked]],
  ];
  for (const [name, file, expected] of cases) {
    const before = roots.map(count);
    writeFileSync(file, readFileSync(file));
    await wait(300);
    const observed = roots.filter((root, i) => count(root) > before[i]!);
    if (observed.length !== expected.length || roots.some((root, i) => count(root) - before[i]! !== Number(expected.includes(root))))
      return fail('real-file-event', `${name} should start exactly one Git status for ${expected.join(', ')}; observed ${roots.map((root, i) => `${root}=${count(root) - before[i]!}`).join(', ')}.`);
  }
  labels.refresh([]);
  return undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDE-GIT-LABEL-STORM',
  title: 'A checkout written to all the time is probed once per gap and still shows its last change',
  async run(ctx) {
    const home = realpathSync(ctx.universeRoot);
    const common = join(home, 'repo.git');
    const busy = join(home, 'busy'), calm = join(home, 'calm');
    for (const dir of [busy, calm, join(common, 'objects'), join(common, 'refs', 'heads'), join(common, 'refs', 'remotes')]) mkdirSync(dir, { recursive: true });
    const gitOf = (root: string) => ({ gitDir: join(common, 'worktrees', relative(home, root)), commonGitDir: common });

    ctx.recorder.step('another-checkout-writes');
    const seen = (root: string, file: string, git = gitOf(root)) => labelWatches(root, git).some(watch => {
      const below = relative(watch.dir, file);
      return !below.startsWith('..') && (watch.recursive || !below.includes('/')) && watch.matters(below);
    });
    for (const file of ['objects/ab/cdef', 'refs/op-audit/qp/1', 'worktrees/busy/index', 'FETCH_HEAD', 'packed-refs.lock'])
      if (seen(calm, join(common, file))) return fail('watches-too-much', `A write to ${file} should not reach another checkout's label; observed that it did.`);
    for (const file of ['refs/heads/calm', 'refs/remotes/origin/calm', 'worktrees/calm/HEAD', 'config', 'packed-refs'])
      if (!seen(calm, join(common, file))) return fail('watches-too-little', `A write to ${file} should reach its own label; observed that it did not.`);

    const main = join(home, 'main'), own = join(main, '.git'); // the main checkout holds the shared folder below itself
    for (const [file, want] of [['objects/ab/cdef', false], ['worktrees/busy/index', false], ['refs/heads/x', true], ['index', true]] as const)
      if (seen(main, join(own, file), { gitDir: own, commonGitDir: own }) !== want) return fail('main-checkout', `A write to .git/${file} should reach the main checkout's label = ${want}; observed ${!want}.`);

    ctx.recorder.step('a-minute-of-writes');
    let at = 0, version = 0;
    const calls: string[] = [];
    const busyTimes: number[] = [];
    const changed = new Map<string, () => void>();
    const labels = createGitLabels(async (root): Promise<GitLabel> => { calls.push(root); if (root === busy) busyTimes.push(at); return { branch: `v${version}`, ahead: 0, behind: 0, dirty: true, root }; },
      () => at, cwd => cwd, (root, cb) => { changed.set(root, cb); return () => {}; });
    for (; at < 60 * SECOND; at += SECOND) {
      version++; changed.get(busy)?.();
      labels.refresh([busy, calm]);
      await settle(); await settle();
    }
    const last = version;
    const runs = (root: string) => calls.filter(call => call === root).length;
    if (runs(calm) !== 1) return fail('calm-probed', `An unchanged checkout should have one Git run; observed ${runs(calm)}.`);
    for (let i = 1; i < busyTimes.length; i++) if (busyTimes[i]! - busyTimes[i - 1]! < GAP)
      return fail('gap-too-short', `Consecutive Git reads should be at least ${GAP}ms apart; observed ${busyTimes[i]! - busyTimes[i - 1]!}ms.`);
    if (runs(busy) > 60 * SECOND / GAP) return fail('git-storm', `A checkout with 60 writes in a minute should have at most ${60 * SECOND / GAP} Git runs; observed ${runs(busy)}.`);

    ctx.recorder.step('last-change-answered');
    for (const end = at + GAP; at <= end; at += SECOND) { labels.refresh([busy, calm]); await settle(); await settle(); }
    const shown = labels.labelFor(busy)?.branch;
    if (shown !== `v${last}`) return fail('last-change-lost', `The last change should show v${last}; observed ${shown}.`);

    ctx.recorder.step('listing-at-timer-boundary');
    let boundaryClock = 0, boundaryCalls = 0, boundaryChanged = () => {};
    const boundary = createGitLabels(async root => ({ branch: `b${++boundaryCalls}`, root, ahead: 0, behind: 0, dirty: false }),
      () => boundaryClock, cwd => cwd, (_root, cb) => { boundaryChanged = cb; return () => {}; }, 400);
    boundary.refresh([calm]); await wait(15); boundaryChanged(); await wait(100);
    boundaryClock = 400; boundary.refresh([calm]); await wait(15); boundaryChanged(); await wait(320);
    boundary.refresh([]);
    if (boundaryCalls !== 2) return fail('boundary-duplicate', `A new change just after the gap should wait for the next gap, leaving two Git reads; observed ${boundaryCalls}.`);

    ctx.recorder.step('change-without-listing');
    let changedIdle = () => {};
    let idleVersion = 0;
    const idle = createGitLabels(async root => ({ branch: `v${idleVersion}`, root, ahead: 0, behind: 0, dirty: false }),
      undefined, cwd => cwd, (_root, cb) => { changedIdle = cb; return () => {}; }, 80);
    idle.refresh([calm]);
    await new Promise(resolve => setTimeout(resolve, 15));
    idleVersion = 1;
    changedIdle();
    await new Promise(resolve => setTimeout(resolve, 120));
    const idleShown = idle.labelFor(calm)?.branch;
    idle.refresh([]);
    if (idleShown !== 'v1') return fail('no-listing-refresh', `A change without another listing should show v1; observed ${idleShown}.`);

    ctx.recorder.step('quiet-change-and-failed-watch');
    let quietChanged = () => {}, quietCalls = 0;
    const quiet = createGitLabels(async root => ({ branch: `q${++quietCalls}`, root, ahead: 0, behind: 0, dirty: false }),
      undefined, cwd => cwd, (_root, cb) => { quietChanged = cb; return () => {}; }, 200);
    quiet.refresh([calm]); await wait(250); quietChanged(); await wait(70);
    const quietShown = quiet.labelFor(calm)?.branch;
    quiet.refresh([]);
    if (quietShown !== 'q2') return fail('quiet-change-delayed', `A change after a quiet gap should promptly show q2 without a list; observed ${quietShown}.`);

    const missing = join(home, 'no-such-watched-folder');
    let failedWatchCalls = 0;
    const unwatched = createGitLabels(async root => ({ branch: `saved-${++failedWatchCalls}`, root, ahead: 0, behind: 0, dirty: false }),
      undefined, () => missing, undefined, 50);
    unwatched.refresh([missing]); await wait(60);
    for (let i = 0; i < 3; i++) { unwatched.refresh([missing]); await wait(25); }
    const retained = unwatched.labelFor(missing)?.branch;
    unwatched.refresh([]);
    if (retained !== 'saved-1' || failedWatchCalls !== 1) return fail('watch-failed-cache', `A failed filesystem watch should retain saved-1 with one Git read; observed ${retained} and ${failedWatchCalls} reads.`);

    ctx.recorder.step('change-during-probe');
    let duringChanged = () => {}, duringCalls = 0;
    let releaseFirst: ((label: GitLabel) => void) | undefined;
    const during = createGitLabels(root => {
      duringCalls++;
      if (duringCalls === 1) return new Promise<GitLabel>(resolve => { releaseFirst = resolve; });
      return Promise.resolve({ branch: 'after', root, ahead: 0, behind: 0, dirty: false });
    }, undefined, cwd => cwd, (_root, cb) => { duringChanged = cb; return () => {}; }, 0);
    during.refresh([calm]); await wait(30); duringChanged();
    releaseFirst?.({ branch: 'before', root: calm, ahead: 0, behind: 0, dirty: false });
    await wait(70);
    const duringShown = during.labelFor(calm)?.branch;
    during.refresh([]);
    if (duringCalls !== 2 || duringShown !== 'after') return fail('change-during-probe-lost', `A change during a probe should produce two reads and show after without a list; observed ${duringCalls} reads and ${duringShown}.`);

    ctx.recorder.step('real-worktree-writes-and-list');
    const realResult = await realWrites(home);
    if (realResult) return realResult;
    return { ok: true };
  },
}];
