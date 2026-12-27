import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import { lintSimPackOwners } from '../pack-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-BAD-SCENE-ROW-STOPS-ONLY-ITSELF',
  title: 'A doubled scene stops only its own goal and its landing',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'scene-row-repo');
    const root = join(repo, 'src/ux-sim/worlds');
    const dir = join(root, 'packs/supervisors');
    mkdirSync(dir, { recursive: true });
    const first = join(dir, 'first.yaml');
    const second = join(dir, 'second.yaml');
    const pack = (id: string) => `schema: 1\nworld: supervisors\nscenarios: [{id: ${id}, module: src/ux-sim/sim-world/supervisors/scene.ts}]\n`;
    writeFileSync(first, pack('DOUBLED'));
    writeFileSync(second, pack('DOUBLED'));
    writeFileSync(join(dir, 'good.yaml'), pack('GOOD'));
    const check = (id: string) => checkCoreEdgeProof('launch', {
      subject: 'goal', id: 'SCENE-ROW', evidenceTags: [], repoRoot: repo,
      contract: { value: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'The scene is available', security4: 'none', proof: { kind: 'sim', ref: `supervisors/${id}`, status: 'exists' } }],
        edges: [], universe: [] } },
    } as never).error ?? '';
    const good = check('GOOD');
    const bad = check('DOUBLED');
    const landing = lintSimPackOwners(root, new Set([second])).join('\n');
    const ok = !good && bad.includes(first) && bad.includes(second) && landing.includes(first) && landing.includes(second);
    ctx.recorder.event('scene-row.result', { good, bad, landing });
    return ok ? { ok: true } : simWorldFailure('scene row isolation failed', JSON.stringify({ good, bad, landing }));
  },
}];
