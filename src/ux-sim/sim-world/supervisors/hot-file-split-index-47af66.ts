import { simWorldScenarios as real } from './bottleneck-doctor-real-bottleneck.js';
import { simWorldScenarios as stale } from './BOTTLENECK-DOCTOR-STALE-OPEN-CAUSES.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-INDEX-47AF66',
  title: 'Split supervisor expectation table retains doctor behavior',
  async run(ctx) {
    const expectations = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
    for (const id of ['supervisors/COS-V4-E1', 'supervisors/GATE-DESK-E1']) {
      if (expectations.entries[id]?.expect !== 'green') return simWorldFailure(`split expectation missing: ${id}`);
    }
    for (const scenario of [real[0], real[1], stale[0]]) {
      if (!scenario) return simWorldFailure('doctor replay missing');
      const result = await scenario.run(ctx);
      ctx.recorder.event('split-replay', { scenario: scenario.id, ok: result.ok });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
