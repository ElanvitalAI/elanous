// PERSON-UTTERANCE-FOLD / COLOR (대표 12-01): rendered strings compared as literals (rule 11 — no product constants).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { personUtteranceRows } from './log-view.js';
import { paintQueueWaitRow, queueWaitRows } from '../input/queue-panel.js';

const env = { NO_COLOR: process.env.NO_COLOR, COLORFGBG: process.env.COLORFGBG };
beforeEach(() => { delete process.env.NO_COLOR; process.env.COLORFGBG = '15;0'; });
afterEach(() => {
  if (env.NO_COLOR === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = env.NO_COLOR;
  if (env.COLORFGBG === undefined) delete process.env.COLORFGBG; else process.env.COLORFGBG = env.COLORFGBG;
});

const seven = 'a1\na2\na3\na4\na5\na6\na7';

test('a 7-line person utterance shows 5 lines then «… +2줄»; opened, all 7 (plain rows under NO_COLOR)', () => {
  process.env.NO_COLOR = '1';
  expect(personUtteranceRows(seven, 40)).toEqual(['❯ a1', '  a2', '  a3', '  a4', '  a5', '  … +2줄']);
  expect(personUtteranceRows(seven, 40, true)).toEqual(['❯ a1', '  a2', '  a3', '  a4', '  a5', '  a6', '  a7']);
  // Six lines: one hidden line is not worth a marker — all shown.
  expect(personUtteranceRows('b1\nb2\nb3\nb4\nb5\nb6', 40)).toHaveLength(6);
});

test('the person rows carry the person band (dark: grey 236 band, sky 153 text) to the full width', () => {
  const rows = personUtteranceRows('hi', 8);
  expect(rows).toEqual(['\x1b[48;5;236;38;5;153m\x1b[1m❯\x1b[22m hi    \x1b[0m']);
});

test('a waiting utterance folds the same way and is painted in the person text colour (no band)', () => {
  const rows = queueWaitRows([{ id: 'q1', seq: 1, kind: 'user', delivery: 'queue', mode: 'chat', status: 'queued', text: seven }], false);
  expect(rows).toEqual(['사람 대기 1개', '대기 1/1 · 나: a1', '  a2', '  a3', '  a4', '  a5', '  … +2줄']);
  expect(paintQueueWaitRow('대기 1/1 · 나: a1')).toBe('\x1b[38;5;153m대기 1/1 · 나: a1\x1b[0m');
  expect(paintQueueWaitRow('  … +2줄')).toBe('\x1b[38;5;153m  … +2줄\x1b[0m');
});
