import { expect, test } from 'bun:test';
import { firstWords, observeLaunch, type Said } from './said.js';

test('only the protocol answer or result is shown', () => {
  expect(firstWords('{"answer":"hello","shared":["hidden"]}')).toBe('hello');
  expect(firstWords('{"result":"finished"}')).toBe('finished');
  expect(firstWords('{"other":"hidden"}')).toBe('');
  expect(firstWords('{"answer":')).toBe('');
});

test('listener exceptions and unresolved promises do not alter launch result', async () => {
  const events: Said[] = [];
  const result = await observeLaunch('A', 'part', async () => ({ ok: true, output: '{"answer":"hello"}' }), event => {
    events.push(event);
    if (event.state === 'started') throw new Error('listener');
    return new Promise<void>(() => {});
  });
  expect(result.output).toBe('{"answer":"hello"}');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(events.map(e => e.state)).toEqual(['started', 'said', 'ended']);
});

test('split streamed JSON is reported once before the member finishes', async () => {
  const events: Said[] = [];
  let release!: () => void;
  let notified!: () => void;
  let ended!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const said = new Promise<void>(resolve => { notified = resolve; });
  const finished = new Promise<void>(resolve => { ended = resolve; });
  const run = observeLaunch('A', 'part', async progress => {
    await Promise.resolve();
    progress.text('{"answer":"hel');
    progress.text('lo"}');
    progress.text('ignored');
    await held;
    return { ok: true, output: '{"answer":"hello"}' };
  }, event => {
    events.push(event);
    if (event.state === 'said') notified();
    if (event.state === 'ended') ended();
  });
  try {
    await said;
    expect(events.filter(event => event.state === 'said').map(event => event.text)).toEqual(['hello']);
    expect(events.some(event => event.state === 'ended')).toBe(false);
  } finally {
    release();
    await run;
    await finished;
  }
  expect(events.map(event => event.state)).toEqual(['started', 'said', 'ended']);
});
