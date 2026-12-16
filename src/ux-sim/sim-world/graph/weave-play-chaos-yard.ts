import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { drillLedgerPath, liveGuard, readDrillLedger } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-CHAOS-YARD',
  title: 'Weave chaos cards, training ledger and live guard',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'chaos-yard-scene-'));
    try {
      const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8');
      const catalog = loadChaosCatalog();
      const chaosCards = [
        { node: 'fetch', monkey: 'chaos.cos-down' },
        { node: 'summarize', monkey: 'chaos.trigger-tick-holder-hung' },
        { node: 'notify', monkey: 'chaos.loop-agent-killed' },
      ];
      const yard = await playWeave({ yaml, root, chaosCards });
      if (!yard.ok) return { ok: false, reason: 'Play refused the cards', diff: yard.error };
      const rows = readDrillLedger(drillLedgerPath(root, catalog));
      const live = catalog.monkeys.find(m => m.live.allowed && m.live.reversible);
      const refusal = live && liveGuard(catalog, live, 'live', undefined, new Date());
      const actual = { cards: yard.play.chaos?.cards.length, verdicts: rows.filter(r => r.phase === 'verdict').length,
        matchingReport: yard.play.chaos?.selfHealPct === 100 && chaosCards.every(({ node, monkey }) =>
          rows.some(row => row.phase === 'verdict' && row.universe === 'sim' && row.weaveNode === node && row.monkey === monkey && row.verdict === 'PASS')), liveRefused: !!refusal?.includes('--window') };
      ctx.recorder.event('graph.weave-play-chaos-yard', actual);
      const ok = actual.cards === 3 && actual.verdicts === 3 && actual.matchingReport && actual.liveRefused;
      return ok ? { ok: true } : { ok: false, reason: 'chaos yard mismatch', diff: JSON.stringify(actual) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
