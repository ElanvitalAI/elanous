import { expect, test } from 'bun:test';
import { simWorldScenarios } from './desktop-terminal-mode-conductor-chat.js';

test('The Terminal mode chat conducts the open terminals and stays the same conversation', async () => {
  const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
  const events: string[] = [];
  const outcome = await simWorldScenarios[0]!.run({ recorder: { event: (name: string, data: { name: string; ok: boolean; observed: unknown }) => {
    events.push(name);
    if (name === 'desktop.conductor.check') checks.push(data);
  } } } as never);
  expect(events).toContain('desktop.conductor.turn-meta');
  expect(checks.map(({ name, ok }) => [name, ok])).toEqual([
    ['a context claude first', true], ['a2 other conversation no context', true], ['b send to chosen cells once', true], ['b3 other window chat untouched', true], ['b2 failed write said in the chat', true], ['c summary one line per cell', true],
    ['d suggest one item no run', true], ['g chat mode same conversation', true], ['e no cells tools off', true],
    ['f capped with more', true],
  ]);
  expect(outcome).toEqual({ ok: true });
}, 60_000);
