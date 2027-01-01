import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { collectLocalFacts, mergedPrsAtOnce } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { readMetaPr } from '../../../kit/pr-facts/meta-batch.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/JUDGE-FACTS-GRAPHQL-BATCH.yaml'), 'utf8')).fixtures as { prs: number[] };

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-GRAPHQL-BATCH',
  title: 'Unread facts are batched, refused once, and retried without signing incomplete answers',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'graphql-retry');
    mkdirSync(root, { recursive: true });
    const metaFile = join(root, 'meta.json');
    const store = fileDeskStore(join(root, 'desk'));
    const prs = fixture.prs;
    const open = () => {
      const cache = signingCache(root, () => undefined, () => {}, { file: join(root, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 2 });
      const sources = { signingCache: cache, cacheDir: root, merged: new Map(prs.map(pr => [pr, 'a'.repeat(40)])), landedHead: () => null, mergedHead: () => null, prMeta: () => null, cells: [], security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }), receipt: () => null } as unknown as CollectorDeps;
      return { cache, sources };
    };
    let refuse = true;
    const calls: number[][] = [];
    const gh = ((args: string[]) => {
      const batch = [...args.at(-1)!.matchAll(/pullRequest\(number:(\d+)\)/g)].map(m => Number(m[1]));
      calls.push(batch);
      if (refuse) return { ok: false, refused: 'cooldown', stdout: Buffer.alloc(0) };
      // Incomplete/non-merged answers cannot become a signing fact.
      const repository = Object.fromEntries(batch.map(pr => [`p${pr}`, { number: pr, state: 'OPEN', headRefOid: 'a'.repeat(40), baseRefOid: 'b'.repeat(40), changedFiles: 1 }]));
      return { ok: true, stdout: Buffer.from(JSON.stringify({ data: { repository } })) };
    }) as unknown as typeof runGhCliWithResult;
    const deps = { store, open, metaFile, repo: root, budgetMs: 60_000, restMax: 10, perCall: 2, merged: (batch: readonly number[]) => mergedPrsAtOnce(root, batch, gh) };
    const first = collectLocalFacts(deps, prs);
    if (first.calls !== 1 || calls.length !== 1) return { ok: false, diff: `expected exactly one call on refusal; observed ${JSON.stringify({ first, calls })}` };
    if (!first.refused || first.calls !== 1 || first.published !== 0 || first.unread !== 3 || calls.length !== 1 || existsSync(metaFile)) return { ok: false, diff: `refusal did not pin all facts: ${JSON.stringify({ first, calls })}` };
    refuse = false;
    const second = collectLocalFacts(deps, prs);
    const retried = calls.slice(1).flat();
    if (second.refused || second.calls !== 2 || second.published !== 0 || second.unread !== 3 || existsSync(metaFile) || prs.some(pr => !retried.includes(pr))) return { ok: false, diff: `next tick did not retry and pin incomplete answers: ${JSON.stringify({ second, calls })}` };
    // A separate valid input keeps the incomplete-answer check above intact.
    // Git's pull refs and diffs are real; only the GitHub process is faked.
    const validRoot = join(ctx.universeRoot, 'graphql-merged');
    const repo = join(validRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'base.txt'), 'base');
    git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    const heads = new Map<number, string>();
    for (const pr of prs) {
      git('checkout', '-q', '-b', `b${pr}`, base);
      writeFileSync(join(repo, 'change.txt'), `change ${pr} seed ${ctx.seed}`);
      git('add', '.'); git('commit', '-qm', `change ${pr}`);
      heads.set(pr, git('rev-parse', 'HEAD'));
      git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
    }
    git('checkout', '-q', 'main');
    git('update-ref', 'refs/remotes/origin/main', base);
    const validMeta = join(validRoot, 'pr-meta.json');
    const validOpen = () => {
      const cache = signingCache(validRoot, () => undefined, () => {}, { file: join(validRoot, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 2 });
      const sources = { signingCache: cache, cacheDir: validRoot, merged: new Map(prs.map(pr => [pr, base])), landedHead: () => null, mergedHead: (pr: number) => readMetaPr(validMeta, pr)?.head ?? null, prMeta: () => null, cells: [], security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }), receipt: () => null } as unknown as CollectorDeps;
      return { cache, sources };
    };
    const validCalls: number[][] = [];
    let validRefuse = true;
    const validGh = ((args: string[]) => {
      const batch = [...args.at(-1)!.matchAll(/pullRequest\(number:(\d+)\)/g)].map(m => Number(m[1]));
      validCalls.push(batch);
      if (validRefuse) return { ok: false, refused: 'cooldown', stdout: Buffer.alloc(0) };
      const repository = Object.fromEntries(batch.map(pr => [`p${pr}`, { number: pr, state: 'MERGED', headRefOid: heads.get(pr), headRefName: `b${pr}`, baseRefOid: base, baseRefName: 'main', title: `PR ${pr}`, body: `PR ${pr} body`, changedFiles: 1, additions: 1, deletions: 0, labels: { nodes: [] } }]));
      return { ok: true, stdout: Buffer.from(JSON.stringify({ data: { repository } })) };
    }) as unknown as typeof runGhCliWithResult;
    const validDeps = { store: fileDeskStore(join(validRoot, 'desk')), open: validOpen, metaFile: validMeta, repo, budgetMs: 60_000, restMax: 10, perCall: 2, now: () => 1_700_000_000_000, mirror: (batch: number[]) => judgeMirror(repo, batch, repo), merged: (batch: readonly number[]) => mergedPrsAtOnce(repo, batch, validGh) };
    const refused = collectLocalFacts(validDeps, prs);
    if (!refused.refused || refused.calls !== 1 || refused.published !== 0 || refused.unread !== 3 || JSON.stringify(validCalls) !== JSON.stringify([prs.slice(0, 2)]) || existsSync(validMeta)) return { ok: false, diff: `expected one refused call for first two and three unread; observed ${JSON.stringify({ refused, validCalls })}` };
    validRefuse = false;
    const recovered = collectLocalFacts(validDeps, prs);
    const expectedCalls = [prs.slice(0, 2), prs.slice(0, 2), prs.slice(2)];
    const rows = prs.map(pr => readMetaPr(validMeta, pr));
    if (recovered.refused || recovered.calls !== 2 || recovered.published !== 3 || recovered.unread !== 0 || JSON.stringify(validCalls) !== JSON.stringify(expectedCalls) || prs.some((pr, i) => rows[i]?.head !== heads.get(pr) || rows[i]?.body !== `PR ${pr} body` || JSON.stringify(rows[i]?.files) !== JSON.stringify(['change.txt']))) return { ok: false, diff: `expected retry batches of two and one, three published merged rows with verified heads, bodies and files; observed ${JSON.stringify({ recovered, validCalls, rows })}` };
    ctx.recorder.event('judge.facts.graphql.merged', { refused, recovered, validCalls, rows });
    ctx.recorder.event('judge.facts.graphql.retry', { first, second, calls });
    return { ok: true };
  },
}];
