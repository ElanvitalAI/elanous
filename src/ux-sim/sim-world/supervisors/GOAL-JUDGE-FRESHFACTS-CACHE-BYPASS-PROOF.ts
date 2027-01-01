import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { batchMeta } from '../../../kit/pr-facts/meta-batch.js';
import { createFreshFacts } from '../../../kit/pr-facts/port.js';
import { roundFacts, signingCache, writeFacts } from '../../../kit/pr-facts/sign-cache.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-FRESHFACTS-CACHE-BYPASS-PROOF',
  title: 'Signing reuses 100 fresh PRs and invalidates only the changed generation',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'judge-cache-'));
    const store = new LogStore(join(root, 'logs.db'), { instance: 'judge-test' });
    try {
      const prs = Array.from({ length: 100 }, (_, i) => i + 1);
      const cells = prs.map(pr => ({ id: String(pr), status: 'yellow' }));
      const head = 'a'.repeat(40), moved = 'b'.repeat(40);
      const land = join(root, 'land.jsonl'), review = stageLedgerPath(root, 'review');
      mkdirSync(dirname(review), { recursive: true });
      const landed = (pr: number, head: string) => JSON.stringify({ event: 'landed', pr, head }) + '\n';
      writeFileSync(land, prs.map(pr => landed(pr, head)).join(''));
      let active = 0, peak = 0;
      const batch = await batchMeta(root, prs, {}, prs.length, 2, 5000, async (_, query) => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return Object.fromEntries([...query.matchAll(/p(\d+):pullRequest/g)].map(([, n]) => ['p' + n,
          { number: Number(n), headRefOid: head, baseRefOid: head, state: 'MERGED', changedFiles: 1, labels: { nodes: [] }, body: '',
            files: { nodes: [{ path: 'example.ts' }], pageInfo: { hasNextPage: false } } }]));
      }, { calls: 2, size: 50 });
      if (peak !== 2 || batch.size !== prs.length) return { ok: false, diff: 'batch concurrency' };
      const facts = roundFacts((event, data) => writeFacts(event, data, store));
      const cache = signingCache(root, pr => indexLandLedger(land).generation(pr), facts);
      const reads: number[] = [];
      let blocked = false;
      const deps: CollectorDeps = {
        signingCache: cache, merged: new Map(prs.map(pr => [pr, head])), cacheDir: root,
        landedHead: pr => indexLandLedger(land).landedHead(pr), prMeta: pr => batch.get(pr)!,
        envelope: pr => { reads.push(pr); return undefined; },
        receipt: () => null, security: () => blocked ? ['hold'] : [],
      };
      const view = collectPrFacts(prs, deps);
      const fresh = createFreshFacts(deps, c => [Number(c.id)]);
      if (reads.length !== prs.length) return { ok: false, diff: 'cold collection' };
      reads.length = 0;
      const sweep = () => cells.map(c => fresh(c).get(Number(c.id)));
      const samples = cells.map(c => {
        const start = performance.now();
        const facts = fresh(c);
        if (facts.get(Number(c.id)) !== view.get(Number(c.id)) || !fresh(c, facts).has(Number(c.id))) throw Error('cache bypass');
        return performance.now() - start;
      });
      const p50 = samples.sort((a, b) => a - b)[50]!;
      ctx.recorder.event('judge.freshFacts', { cells: cells.length, p50, recollects: reads.length });
      if (reads.length || p50 > 500) return { ok: false, diff: 'unchanged recollection or latency' };
      facts.end();   // the end of the round
      const rows = store.query({ categories: ['judge-butler.pr-facts'], limit: 500 });
      const hits = rows.filter(r => r.event === 'hit').map(r => JSON.parse(String(r.data)) as { count: number; prs: number });
      if (hits.length !== 1 || hits[0]!.count !== 200 || hits[0]!.prs !== 100 || rows.filter(r => r.event === 'miss').length !== 100 ||
          rows.some(r => !(JSON.parse(String(r.data)).ms >= 0))) return { ok: false, diff: 'log store outcomes' };
      appendFileSync(land, landed(3, moved));
      batch.set(3, { ...batch.get(3)!, head: moved });
      if (sweep()[2]?.landedHead !== moved || reads.join() !== '3') return { ok: false, diff: 'head invalidation' };
      appendFileSync(review, JSON.stringify({ stage: 'review', subject: '5@' + head, id: 'decision', at: '2026-01-01' }) + '\n');
      sweep();
      if (reads.join() !== '3,5') return { ok: false, diff: 'review invalidation ' + reads };
      appendFileSync(land, JSON.stringify({ event: 'decision', pr: 7, head }) + '\n');
      sweep();
      if (reads.join() !== '3,5,7') return { ok: false, diff: 'land invalidation' };
      const prior = fresh(cells[0]!);
      blocked = true;
      if (!fresh(cells[0]!, prior).get(1)?.securityFindings.length) return { ok: false, diff: 'stale security' };
      return { ok: true };
    } finally { store.close(); }
  },
}];
