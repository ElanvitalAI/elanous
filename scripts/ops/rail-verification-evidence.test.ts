import { expect, test } from 'bun:test';
import { recordRailVerification, type RailVerificationPlan } from './rail-verification-evidence.js';

test('binds every scenario to both exact commands and preserves failed command output', () => {
  const plan: RailVerificationPlan = {
    scenarios: ['A worker joins', 'An unsafe hostname is rejected'],
    focusedTest: ['bun', 'test', 'worker.test.ts'],
    simKit: ['bun', 'bin/elanous.mjs', '--test', 'sim', 'world', 'run', 'ops', '--only', 'RAIL'],
  };
  const head = 'a'.repeat(40);
  const commands: Array<readonly string[]> = [];
  const focusedTest = { status: 1, stdout: 'partial\n', stderr: '1 fail\n\n' };
  const simKit = { status: 0, stdout: '{"ok":true}\n', stderr: '' };
  const record = recordRailVerification(plan, argv => {
    commands.push(argv);
    if (argv[0] === 'git') {
      return { status: 0, stdout: argv[1] === 'rev-parse' ? head + '\n' : '', stderr: '' };
    }
    return argv[1] === 'test' ? focusedTest : simKit;
  });
  expect(commands.filter(argv => argv[0] !== 'git')).toEqual([plan.focusedTest, plan.simKit]);
  expect(record).toEqual({
    head,
    scenarios: plan.scenarios,
    focusedTest: { argv: plan.focusedTest, ...focusedTest },
    simKit: { argv: plan.simKit, ...simKit },
  });
});

test('refuses to attach command results to a different or dirty implementation', () => {
  const plan: RailVerificationPlan = {
    scenarios: ['Verification must use one clean commit'],
    focusedTest: ['bun', 'test', 'focused.test.ts'],
    simKit: ['bun', 'bin/elanous.mjs', '--test', 'sim', 'world', 'run', 'ops'],
  };
  let reads = 0;
  expect(() => recordRailVerification(plan, argv => ({
    status: 0,
    stdout: argv[1] === 'rev-parse' ? (++reads === 1 ? 'a' : 'b').repeat(40) + '\n' : '',
    stderr: '',
  }))).toThrow('Implementation HEAD changed');

  expect(() => recordRailVerification(plan, argv => {
    if (argv[0] !== 'git') throw new Error('Unexpected verification run');
    return {
      status: 0,
      stdout: argv[1] === 'rev-parse' ? 'a'.repeat(40) + '\n' : ' M changed.ts\n',
      stderr: '',
    };
  })).toThrow('requires a clean implementation checkout');
});
