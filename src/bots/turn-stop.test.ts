import { expect, test } from 'bun:test';
import { BotTurnStop } from './turn-stop.js';

test('stop aborts active work and refuses new work until restart', () => {
  const gate = new BotTurnStop();
  const first = gate.begin(); const second = gate.begin();
  first.finish();
  gate.stop();
  expect(first.signal.aborted).toBe(false);
  expect(second.signal.aborted).toBe(true);
  expect(() => gate.begin()).toThrow('All bots are stopped');
  gate.stop();
  gate.start();
  const third = gate.begin();
  expect(second.signal.aborted).toBe(true);
  expect(third.signal.aborted).toBe(false);
  second.finish();
  gate.stop();
  expect(third.signal.aborted).toBe(true);
  third.finish();
});

test('run releases its registration after success or failure', async () => {
  const gate = new BotTurnStop();
  let finishedSignal!: AbortSignal;
  expect(await gate.run(async signal => { finishedSignal = signal; return 'done'; })).toBe('done');
  let failedSignal!: AbortSignal;
  await expect(gate.run(async signal => { failedSignal = signal; throw new Error('failed'); })).rejects.toThrow('failed');
  gate.stop();
  expect(finishedSignal.aborted).toBe(false);
  expect(failedSignal.aborted).toBe(false);
  await expect(gate.run(async () => 'must not run')).rejects.toThrow('All bots are stopped');
});

test('a running turn sees stop even after a person starts new work', async () => {
  const gate = new BotTurnStop();
  let release!: () => void;
  const pending = gate.run(async signal => {
    await new Promise<void>(resolve => { release = resolve; });
    signal.throwIfAborted();
    return 'ran';
  });
  gate.stop(); gate.start();
  release();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(await gate.run(async () => 'new turn')).toBe('new turn');
});
