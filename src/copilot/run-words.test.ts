import { expect, test } from 'bun:test';
import { EMPTY_COPILOT_VIEW, type CopilotView } from './copilot-view.js';
import { goalFailureWords, goalRunSaid } from './run-words.js';

const view = (over: Partial<CopilotView>): CopilotView => ({ ...EMPTY_COPILOT_VIEW, ...over });
const ended = (verdict: 'done' | 'needs-you' | 'failed', reason = '') => ({ verdict, reason, rounds: 0, turns: 0, humanAsks: 0 });
const member = { body: 'elanous', via: 'native', parts: ['p'], state: 'failed', lastLine: null, seq: 1 } as const;

test('what a run says: working, made, needs an answer, not started, not finished, stopped, cut off', () => {
  const on = { active: true, error: null }, off = { active: false, error: null };
  expect(goalRunSaid(EMPTY_COPILOT_VIEW, on).state).toBe('working');
  expect(goalRunSaid(view({ progress: { done: 1, total: 2 } }), on)).toMatchObject({ state: 'working', line: '{done} of {total} checks pass', values: { done: 1, total: 2 } });
  expect(goalRunSaid(view({ finished: ended('done') }), off).state).toBe('made');
  const ask = (card: string | null) => ({ seq: 2, card, questions: ['No body can take p1 now (no body in this mode). Which body should, or should it wait?'], why: 'x' });
  expect(goalRunSaid(view({ finished: ended('needs-you'), needsYou: [ask('D-1')] }), off).state).toBe('asks');
  expect(goalRunSaid(view({ needsYou: [ask('D-1')] }), on).state).toBe('asks');
  // Asked in the chat: open while the run lives, over when it ended.
  expect(goalRunSaid(view({ needsYou: [ask('ask:copilot-1:1')] }), on).state).toBe('asks');
  expect(goalRunSaid(view({ finished: ended('needs-you'), needsYou: [ask('ask:copilot-1:1')] }), off)).toMatchObject({ state: 'stopped', title: 'It stopped because there was no answer.' });
  // The card was never raised: nothing to answer (12-24 Windows).
  expect(goalRunSaid(view({ finished: ended('needs-you'), needsYou: [ask(null)] }), off))
    .toEqual({ state: 'failed', title: 'It could not start.', line: 'No AI on this computer can do it now. Connect an AI in Settings.' });
  expect(goalRunSaid(view({ finished: ended('failed', "stopped: EPERM: operation not permitted, symlink 'C:\\x'") }), off))
    .toEqual({ state: 'failed', title: 'It could not start.', line: 'Elanous could not write a file it needs on this computer.' });
  expect(goalRunSaid(view({ finished: ended('failed', 'stopped: x'), members: [member] }), off).title).toBe('It could not be finished.');
  expect(goalRunSaid(EMPTY_COPILOT_VIEW, { active: false, error: 'boom' }).state).toBe('failed');
  expect(goalRunSaid(view({ finished: ended('failed', 'stopped: cancelled') }), off).state).toBe('stopped');
  expect(goalRunSaid(EMPTY_COPILOT_VIEW, off).line).toBe('Elanous was closed before it was done.');
});

test('an inner reason is sorted, never repeated', () => {
  for (const [inner, word] of [['HTTP 402 seat-cap-reached', 'used up'], ['brain: no brain for role planning', 'Connect an AI'], ['ENOSPC', 'disk is full'], ['fetch failed', 'connection'], ['at Foo.bar (x.ts:1)', 'inside Elanous']] as const) {
    expect(goalFailureWords(inner)).toContain(word);
    expect(goalFailureWords(inner)).not.toContain(inner);
  }
});
