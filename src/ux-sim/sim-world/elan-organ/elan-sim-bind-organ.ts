import { readFileSync } from 'node:fs';
import { defaultScenes, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BIND-ORGAN',
  title: 'Organ receipts track recruitment, aggregation and dissolution',
  async run(ctx) {
    const file = defaultScenes('organ:event-prep')[0];
    if (!file) return { ok: false, diff: 'Missing default event-prep scene' };
    const { scene, errors } = parseElanSimScene(readFileSync(file, 'utf8'));
    if (!scene || scene.agent !== 'organ:event-prep') return { ok: false, diff: errors.join(', ') || 'Wrong organ' };
    const opts = { universeRoot: ctx.universeRoot };
    const receipt = await runElanSimScene(scene, opts);
    ctx.recorder.event('organ.receipt', { receipt });
    const stages = receipt.ticks.map(t => t.events[0]?.row);
    const lifecycle = stages.filter(s => ['member.joined', 'node.done', 'aggregate', 'organ.dissolved', 'memory.saved'].includes(s ?? ''));
    if (receipt.verdict !== 'pass' || receipt.kind !== 'organTick'
      || lifecycle.join(',') !== 'member.joined,member.joined,member.joined,member.joined,node.done,node.done,node.done,aggregate,organ.dissolved,memory.saved'
      || receipt.ticks[stages.indexOf('aggregate')]?.events[0]?.detail !== 'Collected 3 parts for Proposal package.'
      || receipt.ticks[stages.indexOf('memory.saved')]?.kpi.value !== 3) {
      return { ok: false, diff: receipt.reason ?? 'Expected three completed units, one checked package and one dissolution memory' };
    }
    const empty = await runElanSimScene({ ...scene, world: { ...scene.world, members: {} }, expect: [
      { tick: null, kind: 'refused', row: 'needs-human', count: 1 },
      { tick: null, kind: 'acted', row: 'node.started', none: true },
      { tick: null, kind: 'acted', row: 'memory.saved', none: true },
    ] }, opts);
    ctx.recorder.event('organ.empty', { receipt: empty });
    return empty.verdict === 'pass' ? { ok: true } : { ok: false, diff: empty.reason ?? 'No members must request human help once' };
  },
}];
