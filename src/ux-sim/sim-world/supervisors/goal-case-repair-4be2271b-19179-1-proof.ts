import { transcriptForAnotherDevice } from '../../../session/leaves-the-computer.js';
import { saidWith } from '../../../share/shared-thing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-4BE2271B-19179-1-PROOF',
  title: 'Split credentials stay on the computer',
  async run(ctx) {
    const first = 'eyABCDEFGHIJKLMN';
    const second = '.eyOPQRSTUVWXYZabcdef.signature';
    const ts = '2026-01-01T00:00:00Z';
    const projected = transcriptForAnotherDevice([
      { role: 'user', ts, content: saidWith(first, [{ kind: 'file', title: 'report.txt', text: 'private-file-body' }]) },
      { role: 'assistant', ts, content: second },
      { role: 'tool', ts, content: 'private-tool-payload' },
    ]);
    const output = JSON.stringify(projected);
    const checks = {
      firstHidden: !output.includes(first),
      secondHidden: !output.includes(second),
      fileNameKept: output.includes('report.txt'),
      fileBodyHidden: !output.includes('private-file-body'),
      toolPayloadHidden: !output.includes('private-tool-payload'),
    };
    ctx.recorder.event('projection-checks', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure(`projection checks failed: ${JSON.stringify(checks)}`);
  },
}];
