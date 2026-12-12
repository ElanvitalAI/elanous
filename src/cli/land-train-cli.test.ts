import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerLandTrainCommand, trainIdentityPorts } from './land-train-cli.js';

test('live land train plan delegates to the extracted command and keeps invalid PR handling', async () => {
  const land = new Command('land');
  registerLandTrainCommand(land);
  const train = land.commands.find(command => command.name() === 'train');
  const plan = train?.commands.find(command => command.name() === 'plan');
  expect(plan?.options.some(option => option.long === '--json')).toBe(true);
  expect(train?.commands.map(command => command.name())).toEqual(['plan', 'status', 'serve', 'resolve', 'run']);

  const error = spyOn(console, 'error').mockImplementation(() => {});
  const previousExitCode = process.exitCode;
  try {
    await land.parseAsync(['train', 'plan', 'not-a-pr'], { from: 'user' });
    expect(error).toHaveBeenCalledWith('land train plan: PR numbers required (eln land train run 123 456 …)');
    expect(process.exitCode).toBe(1);
  } finally {
    error.mockRestore();
    process.exitCode = previousExitCode ?? 0;
  }
});

test('serve identity ports use the train checkout and propagate unreadable results', () => {
  const calls: unknown[][] = [];
  const ports = trainIdentityPorts({
    liveReviewSettled: (stateRoot, repo) => {
      calls.push(['review', stateRoot, repo]);
      return (_pr, head) => head === 'unreadable' ? null : head === 'settled';
    },
    liveSameReceiptIdentity: repo => {
      calls.push(['identity', repo]);
      return (_pr, oldHead, newHead) => oldHead === 'old' && newHead === 'same';
    },
  }, { stateRoot: '/state', repo: '/train-checkout' });
  expect(calls).toEqual([['review', '/state', '/train-checkout'], ['identity', '/train-checkout']]);
  expect(ports.reviewSettled(1, 'settled')).toBe(true);
  expect(ports.reviewSettled(1, 'unreadable')).toBeNull();
  expect(ports.sameIdentity(1, 'old', 'same')).toBe(true);
  expect(ports.sameIdentity(1, 'old', 'unknown')).toBe(false);
});
