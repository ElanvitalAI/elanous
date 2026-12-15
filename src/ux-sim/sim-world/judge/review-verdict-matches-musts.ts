// REVIEW-VERDICT-MATCHES-MUSTS: exercise the review writer and landing graph with fake external devices.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { harness, HEAD_NORMAL, OPTS } from './review-verdict-devices.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-VERDICT-MATCHES-MUSTS', title: 'Saved verdict follows blocking findings',
  async run(ctx) {
    const root = ctx.universeRoot;
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const cases = [
        { pr: '60101', verdict: 'fail' as const, mustFix: [], shouldFix: ['edge one', 'edge two', 'edge three'], expected: 'warn' },
        { pr: '60102', verdict: 'fail' as const, mustFix: [], shouldFix: [], expected: 'pass' },
        { pr: '60103', verdict: 'warn' as const, mustFix: ['Core functionality is broken'], shouldFix: [], expected: 'fail' },
        { pr: '60104', verdict: 'warn' as const, mustFix: [], shouldFix: ['edge only'], expected: 'warn' },
      ];
      for (const c of cases) {
        const h = harness({ review: { verdict: c.verdict, mustFix: c.mustFix, shouldFix: c.shouldFix, reviewed: true } });
        const result = await runSelfReviewCliCommand([c.pr], { ...OPTS, json: true }, h.deps);
        const path = join(root, 'review-results', `pr-${c.pr}-${HEAD_NORMAL.slice(0, 12)}.json`);
        let row: Record<string, any>;
        try { row = JSON.parse(readFileSync(path, 'utf8')); } catch { return { ok: false, diff: `missing saved review ${c.pr}: ${JSON.stringify(result)} ${h.errs.join(' ')}` }; }
        ctx.recorder.event('saved-review', { pr: c.pr, verdict: row.verdict, modelVerdict: row.modelVerdict, must: row.mustFix.length, edges: row.shouldFix.length });
        if (row.verdict !== c.expected || row.modelVerdict !== c.verdict || row.mustFix.length !== c.mustFix.length || row.shouldFix.length !== c.shouldFix.length)
          return { ok: false, diff: `incorrect review ${c.pr}: ${JSON.stringify(row)}` };
      }
      const head = HEAD_NORMAL;
      const pr: PrInfo = { number: 60101, head, base: 'main', draft: false, state: 'OPEN', title: 'edge-only review', author: 'SIM', files: ['src/x.ts'] };
      const org = join(root, 'federation.yaml');
      writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const dir = join(root, 'receipt'); mkdirSync(dir, { recursive: true });
      const bytes = JSON.stringify({ pr: 60101, head, host: 'simhost', status: 'GREEN', security: { status: 'OK', candidates: [] } });
      writeFileSync(join(dir, 'receipt.json'), bytes);
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ pr: 60101, head, host: 'simhost', status: 'GREEN', receipt: join(dir, 'receipt.json'), receiptSha256: createHash('sha256').update(bytes).digest('hex') }));
      const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'different-head' }) });
      const landed: number[] = [];
      const deps: LandDeps = { now: () => new Date(), stateRoot: root, mode: 'live', slots: 4, org: { path: org }, listPrs: async () => [pr],
        prNow: async () => ({ ...pr, state: landed.length ? 'MERGED' : 'OPEN' }),
        receipt: () => ({ dir, head, host: 'simhost', focused: ['src/x.test.ts'], rawDir: '', focusedExit: 0 }), olderReceiptHead: () => null,
        focused: () => ({ pass: 3, fail: 0 }), security: () => [], terra: (n, h) => readTerraReview(join(root, 'review-results'), n, h),
        reviewHold: (p, r) => hold.admission(p, r?.dir ?? null, null), staleRevert: () => ({ ok: true }),
        land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {}, synthetic: true };
      const result = await tickLand(deps);
      ctx.recorder.event('train', { decisions: result.decisions, landed });
      if (!landed.includes(60101)) return { ok: false, diff: `edge-only PR did not board: ${JSON.stringify(result.decisions)}` };
      return { ok: true };
    } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
  },
}];
