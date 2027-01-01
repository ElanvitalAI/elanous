import { expect, test } from 'bun:test';
import { simCli } from '../../in-process-cli.js';

test('device frame recovery proof runs the shipped checks', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/FU-MAIN-40EDEF9F28F004CD72C3-REST-OPEN', '--cell', 'FU-MAIN-40EDEF9F28F004CD72C3-REST-OPEN', '--seeds', '1'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(result.stderr + result.stdout).toContain('GREEN supervisors:supervisors/FU-MAIN-40EDEF9F28F004CD72C3-REST-OPEN');
  expect(result.exitCode).toBe(0);
// source: src/ux-sim/sim-world/ops/design-device-frames-ui.test.ts
}, 130_000);
