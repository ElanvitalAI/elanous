import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIRST = 101;
const PRS = 8; // not-policy: landed PRs of the scene

/** S: 12-29 00:32–01:38 the judge's mirror stood still. Each answer read against headquarters' newer main was refused, asked for again and refused again. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-NEWER-THAN-THE-MIRROR',
  title: 'Facts read against a newer main than the mirror of the judge are used',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'outlive'), repo = join(root, 'repo'), home = join(root, 'home'), mirrorDir = join(root, 'mirror.git');
    mkdirSync(repo, { recursive: true }); mkdirSync(home, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    // The work is done on another branch, so that main is only where the scene puts it (a reader fetches it).
    const show = (sha: string) => { git('update-ref', 'refs/heads/main', sha); git('update-ref', 'refs/remotes/origin/main', sha); };
    git('init', '-q', '-b', 'work'); git('remote', 'add', 'origin', repo);
    writeFileSync(join(repo, 'base'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    // Each PR is a branch; its landing is a new commit on main with the same content (a squash).
    const heads = new Map<number, string>(), landings = new Map<number, string>(), meta: Record<string, unknown> = {};
    const land = (pr: number) => {
      const file = `src/part-${pr}.ts`;
      git('switch', '-qc', `pr-${pr}`); mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, file), `export const part = ${pr};\n`); git('add', file); git('commit', '-qm', `work ${pr}`);
      heads.set(pr, git('rev-parse', 'HEAD')); git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
      git('switch', '-q', 'work'); git('merge', '--squash', '-q', `pr-${pr}`); git('commit', '-qm', `part ${pr} (#${pr})`);
      landings.set(pr, git('rev-parse', 'HEAD'));
      meta[String(pr)] = { head: heads.get(pr), files: [file], title: `part ${pr}`, body: '', headRef: `pr-${pr}` };
    };
    const prs = Array.from({ length: PRS }, (_, i) => FIRST + i);
    for (const pr of prs) land(pr);
    const metaFile = join(home, 'pr-meta.json'); writeFileSync(metaFile, JSON.stringify(meta));
    const store = fileDeskStore(join(root, 'desk'));
    let reads = 0;
    const open = () => {
      const mirror = judgeMirror(repo, [], mirrorDir);
      const cache = signingCache(home, () => null, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' });
      const sources: CollectorDeps = { signingCache: cache, ownChangeMain: () => mirror.main?.() ?? null, ownChangeSettled: (then, landing) => !!mirror.settled?.(then, landing),
        cacheDir: home, merged: landings, landedHead: pr => heads.get(pr) ?? null, prMeta: () => null, receipt: () => null, security: () => [] };
      return { cache, sources };
    };
    const read = (list: readonly number[]) => collectLocalFacts({ store, open, metaFile, repo, budgetMs: 60_000, restMax: 0,
      mirror: batch => { const m = judgeMirror(repo, batch, repo); return { ...m, ownChange: (pr: number, head: string) => { reads++; return m.ownChange(pr, head); } }; } }, list);
    // The judge's own round: how many PRs it can use from what is saved.
    const usable = () => { const { cache, sources } = open(); return fleetFacts({ cache, sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'v', pending: () => {} })(prs, true, 'cache-only').size; };

    // The mirror stands at the first landing; headquarters goes on. The readers read against headquarters' main.
    show(landings.get(FIRST)!);
    execFileSync('git', ['clone', '-q', '--bare', repo, mirrorDir], { stdio: 'ignore' });
    execFileSync('git', ['-C', mirrorDir, 'update-ref', 'refs/remotes/origin/main', landings.get(FIRST)!], { stdio: 'ignore' });
    show(git('rev-parse', 'HEAD')); read(prs);
    const first = usable();
    if (first !== PRS) return simWorldFailure(`the mirror stands behind: ${first} of ${PRS} fresh answers are usable`);
    writeFileSync(join(repo, 'later'), 'later\n'); git('add', '.'); git('commit', '-qm', 'later'); show(git('rev-parse', 'HEAD'));
    if (usable() !== PRS) return simWorldFailure('fresh answers were lost when only headquarters moved');
    // Edge: a reading older than the landing settles nothing, whichever line knows it.
    const mirror = judgeMirror(repo, [], mirrorDir);
    if (mirror.settled!(base, landings.get(FIRST + 1))) return simWorldFailure('a reading older than its landing was taken');
    // Edge: the mirror holds a main that is not on headquarters' line (main was rewritten): neither line settles anything.
    const aside = git('commit-tree', `${base}^{tree}`, '-p', base, '-m', 'aside');
    git('push', '-q', '--force', mirrorDir, `${aside}:refs/remotes/origin/main`);
    if (usable() !== 0) return simWorldFailure('facts were used from a line that does not hold the main of the mirror');
    ctx.recorder.event('judge.facts-newer', { prs: PRS, reads });
    return { ok: true } as const;
  },
}];
