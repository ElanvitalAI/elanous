import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openEpisodeLedger } from '../../../../apps/desktop/src/atelier-storyboard/episode-ledger.js';
import { deliverReviewedShowcase, releaseShowcase } from '../../../../scripts/release-loop/release-showcase.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-2CF3BF824940-PROOF',
  title: 'Type repairs preserve ledger and reviewed delivery',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'main-types-'));
    try {
      writeFileSync(join(root, 'cost-ledger.jsonl'), [
        JSON.stringify({ shot: 'shot', outcome: 'ok', artifact: 'first', usd: 0 }),
        JSON.stringify({ shot: 'shot', outcome: 'failed', artifact: null, usd: 0 }),
        JSON.stringify({ shot: 'shot', outcome: 'ok', artifact: 'last', usd: 0 }),
      ].join('\n'));
      const ledger = openEpisodeLedger(root, 'board', 'shot');
      const artifact = ledger.artifact;
      ledger.release();
      if (artifact !== 'last') return { ok: false, diff: `ledger artifact: ${artifact}` };
      const sent: number[] = [];
      const result = await releaseShowcase({
        input: { version: '1.2.3', previousVersion: '1.2.2' },
        outputs: { publish: { outcome: 'ok', tag: 'v1.2.3', showcaseFeatures: ['A real feature'] } },
      }, {
        root, encode: () => Buffer.from('0000ftypmdat'),
        store: async () => 'https://example.invalid/film?private=token',
        send: async (_link, details) => { sent.push(details.costUsd); },
        review: { measure: async () => [], perceiveAv: async ({ meter }) => ({ cards: [], flagged: [], complete: true,
          audioSupported: true, costUsd: 0, budgetDowngraded: false, meter }) },
      });
      if (result.videos !== 1 || sent.length !== 1 || sent[0] !== 0) return { ok: false, diff: 'reviewed delivery failed' };
      let uploads = 0, sends = 0;
      const missing = await deliverReviewedShowcase(undefined, Buffer.from('film'), 60, '1.2.3', 30,
        async () => { uploads++; return 'https://example.invalid/film'; },
        async () => { sends++; });
      if (missing !== undefined || uploads !== 0 || sends !== 0) return { ok: false, diff: 'unreviewed delivery attempted' };
      ctx.recorder.event('main-types.paths', { artifact, videos: result.videos, reviewCost: sent[0] });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
