import { isDeepStrictEqual } from 'node:util';
import { extractCommitments, type ExtractedCommitment } from '../../../commitment/commitment-extract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASSIC-DEL-SHIMS-COMMITMENT-1',
  title: 'Extract one commitment and its wait hint from a synthetic assistant reply',
  async run({ recorder, seed }) {
    const text = `report back in ${seed} minutes`;
    const sentence = `Next step: ${text}.`;
    const reply = [
      'The checks passed.',
      '> Next step: publish the quoted example.',
      '```text',
      'Next step: publish the fenced example.',
      '```',
      sentence,
      `- ${sentence}`,
      'Should I publish now?',
    ].join('\n');
    const expected: ExtractedCommitment[] = [{
      text,
      evidence: sentence,
      pattern: 'declared-next-step',
      waitHint: { kind: 'time', minutes: seed },
    }];
    recorder.event('commitment:assistant-reply', { reply });
    const commitments = extractCommitments(reply);
    recorder.event('commitment:extracted', { commitments });
    if (!isDeepStrictEqual(commitments, expected)) {
      return {
        ok: false,
        reason: 'Commitment extraction did not match the synthetic reply contract',
        diff: JSON.stringify({ expected, commitments }),
      };
    }
    return { ok: true };
  },
}];
