import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { batchMeta, judgeLimits, readMeta } from '../../../kit/pr-facts/meta-batch.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import type { SimWorldScenario } from '../types.js';

// E2–E7 n/a: no changes to process lifecycle, descriptors or reaping.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-GH-GRAPHQL-BATCH-PROOF',
  title: 'REVIEW collects 300 merged PRs and resumes a budget-limited window',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'judge-batch-'));
    const mirror = join(root, 'mirror.git');
    mkdirSync(mirror);
    const git = gitAt(root);
    const prs = Array.from({ length: 300 }, (_, i) => i + 1);
    git(['init', '-q', '-b', 'main']);
    git(['init', '--bare', '-q', mirror]);
    git(['remote', 'add', 'origin', root]);
    git([...SMART_MERGE_IDENTITY, 'commit', '--allow-empty', '-qm', 'base']);
    const base = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['checkout', '-qb', 'change']);
    writeFileSync(join(root, 'proof.txt'), 'mirror evidence\n');
    git(['add', 'proof.txt']);
    git([...SMART_MERGE_IDENTITY, 'commit', '-qm', 'change']);
    const head = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['update-ref', '--stdin'], { input: prs.map(n => `create refs/pull/${n}/head ${head}\n`).join('') });
    const local = judgeMirror(root, prs, mirror);
    if (!local.ownChange(1, head)?.includes('+mirror evidence') || local.ownChange(300, base) !== null ||
        gitAt(mirror)(['rev-parse', 'refs/pull/300/head']).stdout.trim() !== head) return { ok: false, diff: 'bulk mirror or head fence' };

    const queries: number[][] = [];
    const run = async (_: string, query: string) => {
      const group = [...query.matchAll(/p(\d+):pullRequest/g)].map(m => Number(m[1]));
      queries.push(group);
      if (!['baseRefOid', 'headRefOid', 'state', 'reviewDecision', 'labels', 'changedFiles', 'additions', 'deletions'].every(k => query.includes(k)))
        throw new Error('missing metadata');
      return Object.fromEntries(group.map(number => ['p' + number, { number, headRefOid: head, baseRefOid: base,
        baseRefName: 'main', headRefName: 'change', title: '', body: '', state: 'MERGED', reviewDecision: 'APPROVED',
        labels: { nodes: [{ name: 'ready' }] }, changedFiles: 1, additions: 1, deletions: 0,
        files: { nodes: [{ path: 'proof.txt' }], pageInfo: { hasNextPage: false } } }]));
    };
    const all = await batchMeta(root, prs, {}, prs.length, 8, 5000, run);
    if (all.size !== 300 || queries.length !== 3 || queries.some(q => q.length > 100) ||
        all.get(300)?.labels?.[0] !== 'ready' || all.get(1)?.reviewDecision !== 'APPROVED') return { ok: false, diff: 'metadata fanout' };
    queries.length = 0;
    const limited = await batchMeta(root, prs, {}, prs.length, 1, 5000, async (cwd, query) =>
      queries.length === 1 ? {} : run(cwd, query));
    if (limited.size !== 100) return { ok: false, diff: 'governor refusal discarded partial work' };
    queries.length = 0;
    const window = async () => {
      const rows = await batchMeta(root, prs, readMeta(join(root, 'pr-meta.json')), prs.length, 8, 5000, run, { ...judgeLimits(), calls: 2 });
      return collectPrFacts(prs, { cacheDir: root, merged: new Map(prs.map(n => [n, base])), landedHead: () => head,
        prMeta: n => rows.get(n) ?? null, deferMissingMeta: true, receipt: () => null, security: () => [] });
    };
    const first = await window();
    if (first.size !== 200 || first.has(201)) return { ok: false, diff: 'deferred PR judged' };
    const second = await window();
    ctx.recorder.event('judge.metadata', { calls: queries.length, first: first.size, resumed: second.size });
    return second.size === 300 && queries.flat().join() === prs.join() ? { ok: true } : { ok: false, diff: 'retry window' };
  },
}];
