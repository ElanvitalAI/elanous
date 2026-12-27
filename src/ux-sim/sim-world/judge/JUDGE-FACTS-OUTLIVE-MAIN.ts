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
const PRS = 40; // not-policy: landed PRs of the scene
const MOVES = 20; // not-policy: landings during one pass over the PRs, as on 12-26

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-OUTLIVE-MAIN',
  title: 'What the judge read about landed PRs is used again after main moved',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'outlive'), repo = join(root, 'repo'), home = join(root, 'home');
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
    const settledMain = git('rev-parse', 'HEAD'), store = fileDeskStore(join(root, 'desk'));
    let reads = 0;
    const open = () => {
      const mirror = judgeMirror(repo, [], repo);
      const cache = signingCache(home, () => null, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' });
      const sources: CollectorDeps = { signingCache: cache, ownChangeMain: () => mirror.main?.() ?? null, ownChangeSettled: (then, landing) => !!mirror.settled?.(then, landing),
        cacheDir: home, merged: landings, landedHead: pr => heads.get(pr) ?? null, prMeta: () => null, receipt: () => null, security: () => [] };
      return { cache, sources };
    };
    const read = (list: readonly number[]) => collectLocalFacts({ store, open, metaFile, repo, budgetMs: 60_000, restMax: 0,
      mirror: batch => { const m = judgeMirror(repo, batch, repo); return { ...m, ownChange: (pr: number, head: string) => { reads++; return m.ownChange(pr, head); } }; } }, list);
    // The judge's own round: how many PRs it can use from what is saved.
    const usable = () => { const { cache, sources } = open(); return fleetFacts({ cache, sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'v', pending: () => {} })(prs, true, 'cache-only').size; };

    // E1: the reader's main is behind every landing. That reading does not settle anything.
    show(base); read(prs);
    if (usable() !== PRS) return simWorldFailure('a reading was not usable under its own main');
    show(settledMain);
    if (usable() !== 0) return simWorldFailure('a reading older than the landing was used after main took the landing in');
    // C1: read once with the landings in main; then main moves again and again.
    read(prs); const once = reads;
    if (usable() !== PRS) return simWorldFailure(`after one full reading ${usable()} of ${PRS} are usable`);
    for (let i = 0; i < MOVES; i++) {
      writeFileSync(join(repo, 'src', `part-${prs[i]}.ts`), `export const part = ${prs[i]}; // changed again on main\n`); git('add', '.'); git('commit', '-qm', `later ${i}`);
      show(git('rev-parse', 'HEAD'));
      const n = usable();
      if (n !== PRS) return simWorldFailure(`main moved ${i + 1} time(s): ${n} of ${PRS} are usable`);
    }
    const again = read(prs);
    if (again.asked !== 0 || reads !== once) return simWorldFailure(`main moved, and ${again.asked} PRs were read again`);
    // C2: only the new landing is read.
    land(FIRST + PRS); writeFileSync(metaFile, JSON.stringify(meta)); show(git('rev-parse', 'HEAD'));
    const more = read([...prs, FIRST + PRS]);
    if (more.asked !== 1 || more.published !== 1) return simWorldFailure(`one new landing asked for ${more.asked} readings`);
    // C3: another head of a PR is another change.
    const moved = heads.get(FIRST)!; heads.set(FIRST, heads.get(FIRST + 1)!);
    if (usable() !== PRS - 1) return simWorldFailure('facts of another head were used');
    heads.set(FIRST, moved);
    // E2: main was rewritten: the commit that was read against is gone from it.
    show(base);
    if (usable() !== 0) return simWorldFailure('facts were used after main was rewritten');
    ctx.recorder.event('judge.facts-outlive-main', { prs: PRS, moves: MOVES, reads: once });
    return { ok: true } as const;
  },
}];
