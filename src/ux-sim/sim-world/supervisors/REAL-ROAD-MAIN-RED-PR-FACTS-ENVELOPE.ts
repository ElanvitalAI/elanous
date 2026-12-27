import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'REAL-ROAD-MAIN-RED-PR-FACTS-ENVELOPE';
const SCENE = 'CHILD-HARNESS-BG-SUBAGENT-WAIT';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Real local collector remeasures a fixed head when main moves',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'real-road'), repo = join(root, 'repo'), home = join(root, 'home');
    mkdirSync(repo, { recursive: true }); mkdirSync(home, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'base'), 'base\n'); git('add', 'base'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('switch', '-qc', 'pr');
    const file = 'src/ux-sim/worlds/packs/supervisors/fixture.yaml';
    mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
    writeFileSync(join(repo, file), `scenarios:\n  - id: ${SCENE}\n    module: src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts\n`);
    git('add', file); git('commit', '-qm', 'PR scene');
    const head = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/pull/42/head', head);
    git('switch', '-q', 'main'); git('remote', 'add', 'origin', repo);
    git('update-ref', 'refs/remotes/origin/main', base);
    // GitHub landed the PR; the reader's copy of main is still behind it.
    git('switch', '-q', '--detach'); git('merge', '--no-ff', '-m', 'land PR', head); const next = git('rev-parse', 'HEAD');
    const metaFile = join(home, 'pr-meta.json');
    writeFileSync(metaFile, JSON.stringify({ '42': { head, files: [file], title: 'fixture', body: '', headRef: 'pr' } }));
    const store = fileDeskStore(join(root, 'desk'));
    let reads = 0;
    const main = () => { const r = gitAt(repo)(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']); return r.status === 0 ? r.stdout.trim() : null; };
    const open = () => {
      const cache = signingCache(home, () => null, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', inactiveRefreshTicks: 100 });
      const sources: CollectorDeps = { signingCache: cache, ownChangeMain: main, cacheDir: home, merged: new Map([[42, next]]), landedHead: () => head,
        prMeta: () => null, receipt: () => null, security: () => [] };
      return { cache, sources };
    };
    const deps = { store, open, metaFile, repo, budgetMs: 60_000, restMax: 0,
      mirror: (prs: number[]) => { const m = judgeMirror(repo, prs, repo); return { ...m, ownChange: (pr: number, h: string) => { reads++; return m.ownChange(pr, h); } }; } };
    const facts = () => { const { cache, sources } = open(); return cache.cached(42, sources); };
    const first = collectLocalFacts(deps, [42]);
    const a = facts();
    if (first.published !== 1 || !a?.diffScenes?.includes(SCENE) || reads !== 1) return simWorldFailure(`first collection: ${JSON.stringify({ first, a, reads })}`);
    const unchanged = collectLocalFacts(deps, [42]);
    if (unchanged.asked !== 0 || reads !== 1 || !facts()?.diffScenes?.includes(SCENE)) return simWorldFailure(`unchanged: ${JSON.stringify({ unchanged, reads })}`);
    // The same change lands on main, so main...head is now empty while head stays fixed.
    git('update-ref', 'refs/heads/main', next); git('update-ref', 'refs/remotes/origin/main', next);
    if (facts() !== undefined) return simWorldFailure('old facts were served after main moved');
    const second = collectLocalFacts(deps, [42]); const b = facts();
    if (second.published !== 1 || !b || b.diffScenes?.includes(SCENE) || Number(reads) !== 2) return simWorldFailure(`moved: ${JSON.stringify({ second, b, reads })}`);
    git('switch', '-q', '--detach'); git('update-ref', '-d', 'refs/heads/main');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    if (facts() !== undefined) return simWorldFailure('facts served while main is unreadable');
    const unreadable = collectLocalFacts(deps, [42]);
    if (unreadable.published !== 0 || facts() !== undefined) return simWorldFailure(`unreadable main was published: ${JSON.stringify(unreadable)}`);
    ctx.recorder.event('pr-facts.real-road', { base, next, head, reads });
    return { ok: true } as const;
  },
}];
