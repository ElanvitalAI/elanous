import { expect, test } from 'bun:test';
import { runElanSimFile } from './run.js';

test('DSP receipt includes the assignments executed by the real body', async () => {
  const result = await runElanSimFile('src/ux-sim/elan-sim/scenes/dsp/ELAN-SIM-BIND-DSP.yaml', 'dsp');
  expect(result.receipt?.verdict).toBe('pass');
  expect(result.receipt?.ticks[0]?.actions.filter(action => action.row === 'assign')).toHaveLength(1);
});
