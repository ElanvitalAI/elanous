import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assessSimEvidence, checkoutSourceAtRoot, loadSimEvidencePolicy, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-48613-PROOF',
  title: 'Checkout scene sources stay inside the repository',
  async run(ctx) {
    const head = 'ab'.repeat(20);
    const fixtureRoot = join(ctx.universeRoot, 'checkout-fixture');
    const outside = join(ctx.universeRoot, 'outside.ts');
    const linkPath = join(fixtureRoot, 'src/ux-sim/sim-world/supervisors/goal-one-48613-link.ts');
    const internalPath = join(fixtureRoot, 'src/ux-sim/sim-world/supervisors/judge-criterion.ts');
    mkdirSync(dirname(linkPath), { recursive: true });
    writeFileSync(outside, 'export const harmless = true;\n');
    writeFileSync(internalPath, 'export const internal = true;\n');
    symlinkSync(outside, linkPath);

    const policy = { ...loadSimEvidencePolicy(), roots: [ctx.universeRoot] };
    for (const scene of ['GOAL-48613-LINK', 'JB-CRIT-EMPTY']) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const runId = `40700-abababababab-s${seed}-${scene}`;
        const dir = join(ctx.universeRoot, 'sim-world', runId);
        mkdirSync(dir, { recursive: true });
        const scenarios = ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir, wallMs: 1 }));
        writeFileSync(join(dir, 'summary.json'), JSON.stringify({ runId, sourceHead: head, seed, scenarios }));
      }
    }
    const summaries = readSimSummaries(policy);
    const sourceAt = checkoutSourceAtRoot(fixtureRoot);
    for (const scene of ['GOAL-48613-LINK', 'JB-CRIT-EMPTY']) {
      const result = assessSimEvidence({ cellId: 'TEST-BOUNDARY', criterion: `${scene} green`, e4Line: null, prs: [{ pr: 40700, head, scenes: [] }] }, { summaries, sourceAt });
      ctx.recorder.event('checkout-boundary', { scene, result });
      if (scene === 'JB-CRIT-EMPTY' ? result.need !== 'met' : result.need !== 'missing' || !result.why.includes('is missing at all cited PR heads')) {
        return simWorldFailure(JSON.stringify({ scene, result }), 'External scene source must be unreadable; internal source must remain readable');
      }
    }
    return { ok: true };
  },
}];
