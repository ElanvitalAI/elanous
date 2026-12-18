import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publicDiffMeasures } from '../../../../scripts/tech1-public-measure.js';
import { measuresFromRunEvents } from '../../../self-implement/off-diff-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALL-ELANOUS-DIFF-PAGE-1',
  title: 'Public comparison reads all seven measures from live results',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'results.json');
    const summary = [
      'RESULT: stray', 'RESULT: stray', 'EVIDENCE: private || check', 'RESULT: ' + 'x'.repeat(600),
      'EVIDENCE: missing command', 'EVIDENCE: || check', 'EVIDENCE: || check',
    ].join('\n');
    const live = measuresFromRunEvents([{ type: 'receipt', receipt: { summary } }]);
    writeFileSync(path, JSON.stringify(live));
    const counts = publicDiffMeasures(path);
    ctx.recorder.event('diff.public', counts);
    if (!isDeepStrictEqual(counts, {
      items: 1, discardedMissingVerify: 1, discardedEmptyClaim: 2, missingResult: 3,
      orphanResult: 2, anchoredEvidence: 4, truncatedResult: 1,
    })) return simWorldFailure('Incorrect public counts', JSON.stringify(counts));

    // Progress text alone produces a measured zero, even when it resembles a receipt.
    writeFileSync(path, JSON.stringify(measuresFromRunEvents([{ type: 'pane-message', text: summary }])));
    const empty = publicDiffMeasures(path);
    if (!isDeepStrictEqual(empty, {
      items: 0, discardedMissingVerify: 0, discardedEmptyClaim: 0, missingResult: 0,
      orphanResult: 0, anchoredEvidence: 0, truncatedResult: 0,
    })) return simWorldFailure('Progress text leaked into measures', JSON.stringify(empty));
    return { ok: true };
  },
}];
