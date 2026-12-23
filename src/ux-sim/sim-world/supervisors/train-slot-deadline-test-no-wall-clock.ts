import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deadlineTrial } from './train-slot-deadline-device.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SLOT-DEADLINE-TEST-NO-WALL-CLOCK',
  title: 'Type-check deadline stays bounded without wall-clock timing',
  async run(ctx) {
    const expected = [
      { budget: 140, steps: [['SIGTERM', 70], ['SIGKILL', 140], ['result', 140]] },
      { budget: 15000, steps: [['SIGTERM', 5000], ['SIGKILL', 15000], ['result', 15000]] },
    ];
    for (const row of expected) {
      const root = join(ctx.universeRoot, String(row.budget)); mkdirSync(root, { recursive: true });
      const actual = await deadlineTrial(root, row.budget);
      ctx.recorder.event('deadline', { budget: row.budget, ...actual });
      if (actual.verdict !== 'unmeasured' || JSON.stringify(actual.steps) !== JSON.stringify(row.steps))
        return simWorldFailure(JSON.stringify(actual), JSON.stringify(row));
    }
    return { ok: true as const };
  },
}];
