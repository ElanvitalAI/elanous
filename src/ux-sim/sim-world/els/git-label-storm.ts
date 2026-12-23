// SIDE-GIT-LABEL-STORM (OP 12-23) — a busy shared repository does not make the side server run git for every listing.
//
// S: the side server listed panes about once a second and each pane's checkout watched the whole shared Git folder; on HQ that folder
//    serves about 570 worktrees, so some checkout always wrote to it and every pane's label was probed again (110 % CPU in children).
// Q: is a label still right after a change, while the number of git runs is bounded by time and not by the number of writes?
// A: two linked checkouts of one repository, a listing each second for a minute. Writes for another checkout never reach a label's
//    watcher; a checkout written to before every listing is probed once per gap; its last change is answered within one gap.
import { mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createGitLabels, labelWatches, type GitLabel } from '../../../els/git-label.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const SECOND = 1_000;
const GAP = 30 * SECOND; // 출처: SIDE-GIT-LABEL-STORM the side server's own gap between two probes of one checkout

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
      if (seen(calm, join(common, file))) return fail('watches-too-much', `a write to ${file} reaches the label of another checkout`);
    for (const file of ['refs/heads/calm', 'refs/remotes/origin/calm', 'worktrees/calm/HEAD', 'config', 'packed-refs'])
      if (!seen(calm, join(common, file))) return fail('watches-too-little', `a write to ${file} does not reach its own label`);

    const main = join(home, 'main'), own = join(main, '.git'); // the main checkout holds the shared folder below itself
    for (const [file, want] of [['objects/ab/cdef', false], ['worktrees/busy/index', false], ['refs/heads/x', true], ['index', true]] as const)
      if (seen(main, join(own, file), { gitDir: own, commonGitDir: own }) !== want) return fail('main-checkout', `a write to .git/${file}: reaches the main checkout's label = ${!want}`);

    ctx.recorder.step('a-minute-of-writes');
    let at = 0, version = 0;
    const calls: string[] = [];
    const changed = new Map<string, () => void>();
    const labels = createGitLabels(async (root): Promise<GitLabel> => { calls.push(root); return { branch: `v${version}`, ahead: 0, behind: 0, dirty: true, root }; },
      () => at, cwd => cwd, (root, cb) => { changed.set(root, cb); return () => {}; });
    for (; at < 60 * SECOND; at += SECOND) {
      version++; changed.get(busy)?.();
      labels.refresh([busy, calm]);
      await settle(); await settle();
    }
    const last = version;
    const runs = (root: string) => calls.filter(call => call === root).length;
    if (runs(calm) !== 1) return fail('calm-probed', `${runs(calm)} git runs for a checkout nobody wrote to, want 1`);
    if (runs(busy) > 60 * SECOND / GAP) return fail('git-storm', `${runs(busy)} git runs in a minute of 60 writes, limit ${60 * SECOND / GAP}`);

    ctx.recorder.step('last-change-answered');
    for (const end = at + GAP; at <= end; at += SECOND) { labels.refresh([busy, calm]); await settle(); await settle(); }
    const shown = labels.labelFor(busy)?.branch;
    return shown === `v${last}` ? { ok: true } : fail('last-change-lost', `shown ${shown} · last v${last}`);
  },
}];
