import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-9FA53F440F07D5B0AF3D-20559-PROOF',
  title: 'A duplicate desktop registration refuses only its own launch proof',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'recovery-repo');
    const dir = join(repo, 'src/ux-sim/worlds/packs/desktop');
    mkdirSync(dir, { recursive: true });
    const first = join(dir, 'ATELIER-MOTION-CAPTURE-INGEST.yaml');
    const second = join(dir, 'duplicate.yaml');
    const row = (id: string) => `schema: 1\nworld: desktop\nscenarios: [{id: ${id}, module: src/ux-sim/sim-world/desktop/example.ts}]\n`;
    writeFileSync(first, row('ATELIER-MOTION-CAPTURE-INGEST'));
    writeFileSync(second, row('ATELIER-MOTION-CAPTURE-INGEST'));
    writeFileSync(join(dir, 'good.yaml'), row('GOOD'));
    const check = (id: string) => checkCoreEdgeProof('launch', {
      subject: 'goal', id: 'RECOVERY', evidenceTags: [], repoRoot: repo,
      contract: { value: { contract: 'goal-contract@1', sim: { device: 'desktop', status: 'exists' },
        core: [{ id: 'C1', claim: 'The scene is available', security4: 'none', proof: { kind: 'sim', ref: `desktop/${id}`, status: 'exists' } }],
        edges: [], universe: [] } },
    } as never).error ?? '';
    const bad = check('ATELIER-MOTION-CAPTURE-INGEST');
    const good = check('GOOD');
    rmSync(second);
    const repaired = check('ATELIER-MOTION-CAPTURE-INGEST');
    const checks = { duplicateRefused: bad.includes('C1 proof unavailable') && bad.includes(first) && bad.includes(second), unrelatedAvailable: good === '', repairedAvailable: repaired === '' };
    ctx.recorder.event('recovery.scene-row', { checks, bad, good, repaired });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('desktop proof isolation failed', JSON.stringify({ checks, bad, good, repaired }));
  },
}];
