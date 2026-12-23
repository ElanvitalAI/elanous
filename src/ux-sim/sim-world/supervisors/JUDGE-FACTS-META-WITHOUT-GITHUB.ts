import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'JUDGE-FACTS-META-WITHOUT-GITHUB';

/** A landing inventory disappears, then a judge pass runs while the GitHub body refuses every request. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: ID, title: 'A landed snapshot supplies judge facts when GitHub refuses',
  async run(ctx) {
    const root = join(ctx.universeRoot, `meta-without-github-${ctx.engine}-${ctx.seed}`);
    const repo = join(root, 'repo'), state = join(root, 'state');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'base'), 'base'); git('add', 'base'); git('commit', '-qm', 'base');
    git('remote', 'add', 'origin', repo);
    git('checkout', '-qb', 'feature');
    writeFileSync(join(repo, 'change.ts'), 'export const scene = 1;\n'); git('add', 'change.ts'); git('commit', '-qm', 'feature');
    const head = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/pull/41/head', head);
    writeFileSync(join(repo, 'change.ts'), 'export const scene = 2;\n'); git('add', 'change.ts'); git('commit', '-qm', 'moved');
    git('update-ref', 'refs/pull/42/head', git('rev-parse', 'HEAD'));
    git('checkout', '-q', 'main');
    const row = (number: number) => ({ number, headRefOid: head, headRefName: 'feature', baseRefName: 'main', title: `Cell C-${number}`, body: `칸: C-${number}`, labels: [{ name: 'ready' }], files: [{ path: 'change.ts' }], changedFiles: 1 });
    const target = { slug: 'sim/example', root: null };
    const path = snapshotPath(state, target);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, slug: target.slug, fetchedAt: Date.now(), prs: [row(41), row(42), { ...row(43), changedFiles: 2 }] }));
    const inventory = readLandTickSnapshot(state, {}, target, { cachedOnly: true });
    if (inventory.prs.length !== 3) return { ok: false, diff: 'landing entrypoint did not read the synthetic inventory' };
    const metaFile = join(butlerHome(state), 'pr-meta.json');
    const saved = JSON.parse(readFileSync(metaFile, 'utf8'));
    if (saved['41']?.head !== head || saved['41']?.body !== '칸: C-41' || saved['41']?.files?.[0] !== 'change.ts' || saved['43']) return { ok: false, diff: 'complete inventory was not preserved or incomplete row was accepted' };
    // Landing removes the inventory; only persisted metadata and the local pull refs remain.
    writeFileSync(path, JSON.stringify({ v: 1, slug: target.slug, fetchedAt: Date.now(), prs: [] }));
    readLandTickSnapshot(state, {}, target, { cachedOnly: true });
    const store = fileDeskStore(join(state, 'gate-desk'));
    const cache = signingCache(state, () => 'land', () => {}, { epoch: () => 'rules', inactiveRefreshTicks: 10 });
    const sources: CollectorDeps = { merged: new Map([[41, 'a'.repeat(40)], [42, 'b'.repeat(40)], [43, 'c'.repeat(40)]]), landedHead: () => null, mergedHead: () => head,
      cacheDir: butlerHome(state), prMeta: () => { throw Error('unexpected GitHub metadata read'); }, receipt: (_pr, h) => ({ head: h, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 } }), security: () => [] };
    let calls = 0;
    const result = collectLocalFacts({ store, open: () => ({ cache, sources }), metaFile, repo, budgetMs: 30_000, restMax: 10,
      mirror: prs => judgeMirror(repo, prs, repo), merged: () => { calls++; return { rows: new Map(), refused: true }; } }, [41, 42, 43]);
    const good = cache.cached(41, sources), moved = cache.cached(42, sources), missing = cache.cached(43, sources);
    ctx.recorder.event('judge.facts.meta-without-github', { result, calls, saved: Object.keys(saved), good: !!good, moved: !!moved, missing: !!missing });
    if (result.published !== 1 || !result.refused || calls !== 1 || good?.files?.[0] !== 'change.ts' || moved || missing)
      return { ok: false, diff: `judge pass did not safely publish only the verified snapshot: ${JSON.stringify({ result, calls, good: !!good, moved: !!moved, missing: !!missing })}` };
    return { ok: true };
  },
}];
