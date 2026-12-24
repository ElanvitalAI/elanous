// A new SimKit scene ships its matching expectation, without changing judge row review.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeSimKitScene } from '../../simkit/scaffold.js';
import { simWorldScenarios as judgeScenes } from '../judge/judge-scene-measures-each-row.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-JUDGE-SIGNS-REST-W4',
  title: 'New scenes ship their expectation row',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'scaffold');
    const packRoot = join(root, 'src/ux-sim/worlds');
    writeSimKitScene('supervisors/NEW-ROW-PROBE', { repoRoot: root, packRoot, redReason: 'not implemented' });
    const pack = readFileSync(join(packRoot, 'packs/supervisors/new-row-probe.yaml'), 'utf8');
    const module = readFileSync(join(root, 'src/ux-sim/sim-world/supervisors/new-row-probe.ts'), 'utf8');
    const row = JSON.parse(readFileSync(join(packRoot, 'expect/supervisors/new-row-probe.json'), 'utf8'));
    ctx.recorder.event('shipped-expect', { pack, row });
    if (!pack.includes('id: NEW-ROW-PROBE') || !pack.includes('module: src/ux-sim/sim-world/supervisors/new-row-probe.ts') || !module.includes("id: 'NEW-ROW-PROBE'")) return simWorldFailure('generated pack or module missing the scene');
    if (row.schema !== 1 || row.entries?.['supervisors/NEW-ROW-PROBE']?.expect !== 'red' || row.entries?.['supervisors/NEW-ROW-PROBE']?.redReason !== 'not implemented') return simWorldFailure('generated expectation row missing or wrong');
    const judge = await judgeScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'judge') });
    if (judge.ok !== true) return simWorldFailure(`existing judge scene failed: ${JSON.stringify(judge)}`);
    return { ok: true };
  },
}];
