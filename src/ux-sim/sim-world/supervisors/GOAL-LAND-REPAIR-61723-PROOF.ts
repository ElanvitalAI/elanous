import { moduleRelativePolicies } from '../../../../scripts/ratchets/module-relative-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61723-PROOF',
  title: 'Module-relative policy paths are detected without slowing the scan',
  async run(ctx) {
    const direct = moduleRelativePolicies("readFileSync(join(import.meta.dir, '../../graphs/policies/example.yaml'))");
    const split = moduleRelativePolicies("const ROOT = resolve(import.meta.dir, '../..'); readFileSync(join(ROOT, 'graphs', 'policies', 'example.yaml'))");
    const sharedResolver = moduleRelativePolicies("readFileSync(join(policiesDir(), 'example.yaml'))");
    ctx.recorder.event('land-repair-61723-module-relative-policy', {
      direct: direct.length,
      split: split.length,
      sharedResolver: sharedResolver.length,
    });
    if (direct.length === 0 || split.length === 0 || sharedResolver.length !== 0) {
      return simWorldFailure('Direct and split policy reads must be detected while the shared resolver stays clear', `direct=${direct.length} split=${split.length} shared=${sharedResolver.length}`);
    }
    return { ok: true };
  },
}];
