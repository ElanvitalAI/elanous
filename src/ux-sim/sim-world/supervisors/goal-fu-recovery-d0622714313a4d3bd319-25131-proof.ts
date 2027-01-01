// Partial evidence: the launch lint rejects an uncovered target and accepts an imported one.
// The original WSL target and launch inputs are unavailable in this checkout.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-D0622714313A4D3BD319-25131-PROOF',
  title: 'Launch lint detects an uncovered scene target',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lint-coverage');
    const packDir = join(root, 'src/ux-sim/worlds/packs/graph');
    const sceneDir = join(root, 'src/ux-sim/sim-world/graph');
    const targetDir = join(root, 'src/kit');
    for (const dir of [packDir, sceneDir, targetDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(packDir, 'fixture.yaml'), 'schema: 1\nworld: graph\nscenarios:\n  - { id: FIXTURE, module: src/ux-sim/sim-world/graph/fixture.ts }\n');
    writeFileSync(join(targetDir, 'fixture.ts'), 'export {};\n');
    const scene = join(sceneDir, 'fixture.ts');
    const proof = { kind: 'sim' as const, ref: 'graph/FIXTURE', status: 'exists' as const };
    const check = () => checkCoreEdgeProof('launch', {
      subject: 'goal', id: 'FIXTURE', evidenceTags: [], repoRoot: root,
      targetPaths: ['src/kit/fixture.ts'],
      contract: { value: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'it holds', security4: 'none', proof }], sim: { device: 'graph', status: 'exists' }, edges: [], universe: [] } },
    } as never).error ?? '';
    writeFileSync(scene, 'export {};\n');
    const uncovered = check();
    assert.match(uncovered, /No sim scene imports src\/kit\/fixture\.ts/);
    writeFileSync(scene, "import '../../../kit/fixture.js';\n");
    const covered = check();
    assert.equal(covered.includes('No sim scene imports'), false, 'importing the target removes the coverage refusal');
    assert.equal(covered.includes('scene must import a targeted entry point'), false);
    ctx.recorder.event('launch.target-coverage', { uncovered, covered });
    return { ok: true };
  },
}];
