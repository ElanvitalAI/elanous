import { checkVerbEvidence, verbEvidenceBlock, type VerbEvidenceManifest, type VerbRunEvidence } from './verbs-default-evidence.js';
import type { SimWorldScenario } from '../types.js';

function observedRun(
  verb: string,
  completion: VerbRunEvidence['completion'],
  node = verb,
  unit = `verb-${verb}`,
): VerbRunEvidence {
  return {
    verb, completion, composition: `graphs/work/${completion}.yaml`,
    runId: `synthetic-child-${verb}`, status: 'done',
    unitCalls: [{ node, unit, version: 1, exit: 'done' }],
  };
}

/** Synthetic process observations for the cell's SimKit fallback. */
export const syntheticVerbEvidence: VerbEvidenceManifest = {
  source: 'synthetic',
  simulation: { verdict: 'green', digest: 'a20301d142e7' },
  runs: [
    observedRun('watch', 'watch-brief'),
    observedRun('research', 'decision-support'),
    observedRun('decide', 'watch-brief'),
    observedRun('make', 'watch-brief', 'make-doc', 'verb-make-doc'),
    observedRun('execute', 'ops-action'),
    observedRun('verify', 'decision-support'),
    observedRun('remember', 'ops-action'),
  ],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M1-VERBS-DEFAULT-8',
  title: 'The PR evidence agrees with the GREEN simulation and seven observed child runs',
  async run(ctx) {
    const manifest = syntheticVerbEvidence;
    ctx.recorder.event('verbs-default.simulation', { ...manifest.simulation });
    for (const run of manifest.runs) ctx.recorder.event('verbs-default.child-finished', { source: manifest.source, ...run });
    const block = verbEvidenceBlock(manifest);
    ctx.recorder.event('verbs-default.pr-evidence', { block });
    const errors = checkVerbEvidence(manifest, block);

    // Inject a stale publication that points at a different run than the manifest.
    const stale = block.replace('synthetic-child-verify', 'synthetic-child-stale');
    ctx.recorder.event('verbs-default.pr-evidence-stale', { block: stale });
    if (!checkVerbEvidence(manifest, stale).includes('PR evidence block differs from the manifest')) {
      errors.push('The stale PR evidence was accepted');
    }
    return errors.length ? { ok: false, diff: errors.join('\n') } : { ok: true };
  },
}];
