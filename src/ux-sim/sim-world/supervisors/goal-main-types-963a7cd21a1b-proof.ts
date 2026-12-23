import { join } from 'node:path';
import { sealRecord, sealedOnly } from '../../../kit/undo-records/seal.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { simWorldScenarios as research } from '../browser/BROWSER-SUBAGENT-L0-RESEARCH-DOOR.js';
import { simWorldScenarios as kpi } from './GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-963A7CD21A1B-PROOF',
  title: 'Research, browser KPI and undo record recovery paths',
  async run(ctx) {
    const researchScene = research.find(scene => scene.id === 'BROWSER-SUBAGENT-L0-RESEARCH-DOOR');
    const kpiScene = kpi.find(scene => scene.id === 'GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF');
    if (!researchScene || !kpiScene) return { ok: false, diff: 'Required research or KPI scenario missing' };
    const researchResult = await researchScene.run(ctx);
    if (!researchResult.ok) return { ok: false, diff: `Research path failed: ${JSON.stringify(researchResult)}` };
    const kpiResult = await kpiScene.run(ctx);
    if (!kpiResult.ok) return { ok: false, diff: `KPI path failed: ${JSON.stringify(kpiResult)}` };
    const root = join(ctx.universeRoot, 'type-recovery-undo');
    const record: Measurement = { cell: 'cell', row: 'C1', part: 'part', rowHash: 'hash', scene: 'world/scene', sceneFiles: { scene: 'hash' }, productFiles: { product: 'hash' }, commit: 'commit', patch: 'patch', firstRedLine: 'red', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'server', time: 'time' };
    const sealed = sealRecord(root, record);
    const checked = sealedOnly(root, [record, sealed, { ...sealed, part: 'tampered' }]);
    if (checked.records.length !== 1 || checked.records[0]?.part !== 'part' || checked.unsealed !== 2) {
      return { ok: false, diff: `Undo record acceptance differs: ${JSON.stringify(checked)}` };
    }
    ctx.recorder.event('main-types.paths', { research: 'verified', kpi: 'verified', accepted: 1, rejected: 2 });
    return { ok: true };
  },
}];
