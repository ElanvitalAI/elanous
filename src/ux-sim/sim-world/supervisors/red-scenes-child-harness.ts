// Partial evidence: incomplete children keep their worktrees and refused starts create no process.
import { join } from 'node:path';
import { simWorldScenarios as artifactScenes } from '../fleet/child-harness-done-needs-artifact.js';
import { simWorldScenarios as modelScenes } from '../fleet/child-harness-eln-model-argv.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-CHILD-HARNESS',
  title: 'Incomplete children keep their folders and refused starts create no process',
  async run(ctx) {
    const artifact = artifactScenes.find(s => s.id === 'CHILD-HARNESS-DONE-NEEDS-ARTIFACT');
    if (!artifact) return simWorldFailure('Missing child artifact scene');
    const retained = await artifact.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'artifact') });
    if (!retained.ok) return retained;
    const scene = modelScenes.find(s => s.id === 'CHILD-HARNESS-ELN-MODEL-ARGV');
    if (!scene) return simWorldFailure('Missing child model scene');
    const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'model') });
    if (!result.ok) return result;
    ctx.recorder.event('red-scenes.refusal', { passed: true });
    return { ok: true };
  },
}];
