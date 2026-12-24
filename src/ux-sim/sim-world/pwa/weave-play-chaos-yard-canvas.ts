import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { drillLedgerPath, readDrillLedger, chaosReport } from '../../../kit/chaos-drill/executor.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-CHAOS-YARD-CANVAS', title: 'Chaos timeline data from the real Play door',
  async run(ctx) {
    const editor = '../../../../apps/pwa/src/components/editor/';
    const [harness, helpers] = await Promise.all([
      import(new URL(`${editor}weave-play-editor-harness.tsx`, import.meta.url).href),
      import(new URL(`${editor}weave-play-test-harness.tsx`, import.meta.url).href),
    ]) as [{ mountEditor: (door: null, daemon: unknown) => Promise<{
      dropChaos(card: string, node: string): Promise<void>; el(id: string): unknown; unmount(): Promise<void>;
    }> }, { text(node: unknown): string }];
    const yaml = readFileSync(join(import.meta.dir, '../../../../apps/pwa/src/components/editor/weave-play-canvas-run.fixture.yaml'), 'utf8');
    const graphId = 'weave-play-demo';
    const detail = { id: graphId, source: 'mine', editable: true, entry_node: 'fetch', terminal_nodes: ['done', 'failed'],
      nodes: ['fetch', 'notify', 'done', 'failed'].map(node_id => ({ node_id, kind: ['fetch', 'notify'].includes(node_id) ? 'capability' : 'gate', recipe: 'none' })), edges: [] };
    const ed = await harness.mountEditor(null, { graphId, yaml, detail,
      play: (method: string, path: string, req: Request) => handleWeavePlay(method, path, req, { root: ctx.universeRoot }) });
    try {
      await ed.dropChaos('chaos.cos-down', 'fetch');
      await ed.dropChaos('chaos.trigger-tick-holder-hung', 'notify');
      await ed.dropChaos('chaos.loop-agent-killed', 'fetch');
      const rows = readDrillLedger(drillLedgerPath(ctx.universeRoot, loadChaosCatalog()));
      const verdicts = rows.filter(row => row.phase === 'verdict');
      const rendered = helpers.text(ed.el('weave.play.chaos.result'));
      const ok = verdicts.length === 3 && chaosReport(rows, 0).selfHealPct === 100 &&
        rendered.includes('Training self-heal 100%') &&
        rendered.includes('fetch · chaos.cos-down · PASS') &&
        rendered.includes('notify · chaos.trigger-tick-holder-hung · PASS') &&
        rendered.includes('fetch · chaos.loop-agent-killed · PASS') &&
        verdicts.every(row => rendered.includes(`Detection: ${row.detectedBy} → Healing: ${row.healedBy} → MTTR: ${row.mttrMin} min`));
      ctx.recorder.event('pwa.chaos-timeline', { rendered, verdictCount: verdicts.length });
      return ok ? { ok: true } : { ok: false, reason: 'timeline mismatch', diff: JSON.stringify({ rendered, verdicts }) };
    } finally { await ed.unmount(); }
  },
}];
