import { expect, test } from 'bun:test';
import { simWorldScenarios } from './desktop-built-launch-receipt.js';

test('synthetic packaged launch evidence runs the done-when scene', async () => {
  const events: string[] = [];
  const outcome = await simWorldScenarios[0]!.run({
    recorder: { event: (name: string) => { events.push(name); } },
  } as never);
  expect(outcome).toEqual({ ok: true });
  expect(events).toEqual([
    'desktop.launch-rejected', 'desktop.launch-rejected', 'desktop.launch-rejected',
    'desktop.launch-rejected', 'desktop.launch-rejected', 'desktop.launch-receipt',
  ]);
});
