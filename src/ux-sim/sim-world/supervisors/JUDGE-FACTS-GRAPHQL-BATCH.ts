import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { collectLocalFacts, mergedPrsAtOnce } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { simWorldScenarios as localProof } from './judge-facts-local-batch.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/JUDGE-FACTS-GRAPHQL-BATCH.yaml'), 'utf8')).fixtures as { prs: number[] };

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-GRAPHQL-BATCH',
  title: 'Unread facts are batched, refused once, and retried without signing incomplete answers',
  async run(ctx) {
    // Reuse the landed end-to-end judge tick: three unread PRs, two calls of two,
    // verified local git heads, and the two incomplete inputs remain waiting.
    const proof = await localProof[0]!.run(ctx);
    if (!proof.ok) return proof;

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
    if (!first.refused || first.calls !== 1 || first.published !== 0 || first.unread !== 3 || calls.length !== 1 || existsSync(metaFile)) return { ok: false, diff: `refusal did not pin all facts: ${JSON.stringify({ first, calls })}` };
    refuse = false;
    const second = collectLocalFacts(deps, prs);
    const retried = calls.slice(1).flat();
    if (second.refused || second.calls !== 2 || second.published !== 0 || second.unread !== 3 || existsSync(metaFile) || prs.some(pr => !retried.includes(pr))) return { ok: false, diff: `next tick did not retry and pin incomplete answers: ${JSON.stringify({ second, calls })}` };
    ctx.recorder.event('judge.facts.graphql.retry', { first, second, calls });
    return { ok: true };
  },
}];
