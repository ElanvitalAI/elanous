import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure } from '../types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const id = 'GOAL-FU-MAIN-A6309BB3BF0E467CC88E-PROOF';
const facts: ProofFacts = {
  kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.ts$|^src\/ux-sim\/|^scripts\/ratchets\//]],
  extra: /^tests?\//,
  body: '',
  names: ['CODE-1'],
  cells: [{ id: 'CODE-1', kind: 'code', owner: 'TC' }],
  exemptKinds: ['measure'],
  exemptIds: /^MAIN-RED-/,
};
const scene = [{ path: 'src/ux-sim/worlds/packs/land/a.yaml', removed: '0' }] as const;

export const simWorldScenarios = [{
  id,
  title: 'A scene alone does not finish a code cell; one product line does',
  async run(ctx: { recorder: Pick<SimWorldScenarioContext['recorder'], 'event'> }): Promise<SimWorldScenarioOutcome> {
    const sceneOnly = proofOnly(scene, facts);
    const withProductLine = proofOnly([...scene, { path: 'src/runtime.ts', removed: '0' }], facts);
    ctx.recorder.event('proof-only.code-cell', { sceneOnly, withProductLine });
    if (!sceneOnly || sceneOnly.cell !== 'CODE-1' || withProductLine !== null) {
      return simWorldFailure('proof-only boundary changed', JSON.stringify({ sceneOnly, withProductLine }));
    }
    return { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
