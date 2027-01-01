// A second order for Claude Code in a tile on Windows. There the program leaves the cursor anywhere, so «is its box empty?»
// was not known, or an older order above was taken for it. The rows here were read on a Windows 11 PC with Claude Code 2.1.358; the real program took the
// second order in PowerShell 5.1 and 7 (in the PR). Nothing may go in over words of the person or over a question.
import assert from 'node:assert/strict';
import { boxHolds, boxOf, type ScreenCells } from '../../../terminal-hand/box.js';
import type { SimWorldScenario } from '../types.js';

const rule = '─'.repeat(120), status = '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents';
const screen = (rows: readonly (string | { text: string; firm: string })[]): ScreenCells => ({
  rows: rows.map((row) => (typeof row === 'string' ? { text: row, firm: row } : row)), cursor: { row: rows.length - 1, col: 119 },
});
const before = ['❯ Read the first order and do what it says.', '● Order 1 is done.', '✻ Baked for 5s · done 2:26 PM'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-CLAUDE-BOX-IS-KNOWN',
  title: 'Claude Code on Windows takes a second order, and never over words of the person or over a question',
  async run(ctx) {
    const at = (rows: Parameters<typeof screen>[0]) => boxOf(screen(rows), 'claude', 'win32');
    assert.deepEqual(at([...before, rule, '❯', rule, status]), { state: 'empty', text: '' }, 'an empty box after the first order');
    const grey = '❯ Try "how do I log an error?"';
    assert.equal(at([rule, { text: grey, firm: '❯' }, rule, status]).state, 'empty', 'a grey hint is no text');

    const typed = at([...before, rule, '❯ 내가 쓰던 말', '  둘째 줄', rule, status]);
    assert.deepEqual(typed, { state: 'text', text: '내가 쓰던 말\n둘째 줄' }, 'words of the person stand in the box');
    const order = 'Read C:\\op\\집 폴더\\orders\\2.md and do what it says.';
    assert.ok(boxHolds(at([...before, rule, `❯ ${order}`, rule, status]), order), 'the order is seen in the box before Enter');

    const beside = { ...screen([...before, rule, `❯ ${order}`, rule, status]), cursor: { row: 1, col: 9 } };
    assert.ok(boxHolds(boxOf(beside, 'claude', 'win32'), order), 'the cursor stands beside the older order');

    for (const question of [
      [rule, ' Do you trust the files in this folder?', '', ' ❯ 1. Yes', '   2. No, exit', '', ' Enter to confirm'],
      [...before, rule, ' ❯ 1. Yes', '   2. No', rule, status],
      [...before, '❯', rule, status],
    ]) assert.equal(at(question).state, 'unknown', question.join(' | '));
    ctx.recorder.event('terminal.box', { program: 'claude', platform: 'win32' });
    return { ok: true };
  },
}];
