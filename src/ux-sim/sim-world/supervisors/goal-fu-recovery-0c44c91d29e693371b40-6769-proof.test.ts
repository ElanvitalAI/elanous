import { expect, test } from 'bun:test';
import { simCli } from '../../in-process-cli.js';
import expected from '../../worlds/expect/supervisors/goal-fu-recovery-0c44c91d29e693371b40-6769-proof.json';

test('registered scene expects green', () => {
  expect(expected.schema).toBe(1);
  expect(expected.entries['supervisors/GOAL-FU-RECOVERY-0C44C91D29E693371B40-6769-PROOF']).toEqual({
    expect: 'green',
    reason: 'The recorded capacity state reaches the real desk tick and advances through recheck and escalation.',
    greenSince: '2026-12-30',
  });
});

// source: 내부 문서 `SIMKIT` (both engines run in isolated universes)
test('recorded capacity recovery scene passes on both engines', async () => {
  const env = { ...process.env };
  delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
  const result = await simCli([
    'sim', 'run', 'supervisors/GOAL-FU-RECOVERY-0C44C91D29E693371B40-6769-PROOF', '--seeds', '1', '--engine', 'both',
  ], { env, allowPaths: [['sim']] });
  expect({ code: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toMatchObject({
    code: 0, stdout: expect.stringContaining('pass 1/1'), stderr: expect.stringContaining('legacy=pass graph=pass'),
  });
}, 60000);
