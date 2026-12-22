import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CANARY_SURFACES, runCanarySweep, type CanaryEvidence } from '../../../browser-shared/autofill-canary-sweep.js';
import { redactSecretText } from '../../../debug/secret-redaction.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Synthetic export events pass through the production text redactor before the real
 * file scanner. Frame transcripts model the extraction boundary, not a video decoder. */
export function autofillEvidence(): CanaryEvidence {
  const canary = 'ghp_' + 'AutofillCanary1234567890';
  const safe = redactSecretText(`Saved credential ${canary}`);
  return { canaries: [canary], surfaces: {
    chat: { text: [safe] }, logs: { text: [safe] }, receipts: { text: [safe] },
    recording: { text: [safe, 'Signed in'], totalFrames: 2 },
    motion: { text: ['Sign in', safe], totalFrames: 2 },
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map(inject => ({
  id: inject ? 'BROWSER-AUTOFILL-CANARY-SWEEP-LEAK' : 'GOAL-BROWSER-AUTOFILL-CANARY-SWEEP-PROOF',
  title: inject ? 'Injected motion frame leak is RED' : 'Five autofill export surfaces contain zero canaries',
  async run(ctx) {
    const evidence = autofillEvidence();
    if (inject) evidence.surfaces.motion.text[1] = evidence.canaries[0]!;
    const path = join(ctx.universeRoot, 'autofill-evidence.json');
    writeFileSync(path, JSON.stringify(evidence));
    const result = runCanarySweep(path);
    ctx.recorder.event('browser-autofill-canary-sweep', { ...result });
    if (result.scanned.length !== CANARY_SURFACES.length || result.missing.length)
      return simWorldFailure('Five complete surfaces required');
    if (result.verdict === 'RED') return simWorldFailure(
      `Expected zero canary hits; observed ${result.hits.length}`, 'Autofill canary exposed');
    if (inject) return simWorldFailure('Injected leak escaped the scanner', 'Canary detector disabled');
    return { ok: true };
  },
}));
