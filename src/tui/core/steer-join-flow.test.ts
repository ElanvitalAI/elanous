// TUI-STEER-ECHO-BELOW-LATEST-TOOL (대표 11-30 16:1x) — a person's line that joins a running turn shows right under the
// latest tool row / streamed text the model had produced, never above the turn's tool rows. Literal expectations only.
import { expect, test } from 'bun:test';
import type { SerializedMessage } from '../../session/index.js';
import { toolActivityLines, type ToolActivityRow } from '../chat/tool-activity.js';
import { nextTuiPublicHistory } from './public-history.js';
import { renderNextTuiLogFrame } from './render.js';
import {
  hideLiveJoinedSteers, liveJoinedSteerIndexes, settledToolParts, splitTurnAtSteers, steerJoinedFlowLines, type SteerJoinMark,
} from './steer-join-flow.js';

const row = (id: string): ToolActivityRow => ({ id, name: 'Read', target: `/tmp/${id}.txt`, startedAt: 1_000, finishedAt: 1_000 });
/** A stand-in part renderer (not the product's): one line per row, one line per non-blank text chunk. */
const part = (rows: readonly { id: string }[], offsets: ReadonlyMap<string, number>, text: string): string[] => {
  const lines: string[] = [];
  let cursor = 0;
  for (const item of rows) {
    const at = Math.min(text.length, offsets.get(item.id) ?? text.length);
    if (text.slice(cursor, at).trim()) lines.push(`text:${text.slice(cursor, at)}`);
    cursor = Math.max(cursor, at);
    lines.push(`tool:${item.id}`);
  }
  if (text.slice(cursor).trim()) lines.push(`text:${text.slice(cursor)}`);
  return lines;
};

test('two tool rows, then the line joins: its echo sits right after the second tool row, the third tool below it', () => {
  const marks: SteerJoinMark[] = [{ text: 'check the logs too', toolIds: ['t1', 't2'], textAt: 0 }];
  const lines = steerJoinedFlowLines([row('t1'), row('t2'), row('t3')], new Map(), '', marks, part);
  expect(lines).toEqual(['tool:t1', 'tool:t2', '❯ check the logs too', 'tool:t3']);
  expect(lines.indexOf('❯ check the logs too')).toBe(2);
});

test('a line that joins in the middle of streamed text sits after that text, the rest of the stream below it', () => {
  const text = 'Reading the mailbox. Done reading.';
  const marks: SteerJoinMark[] = [{ text: 'stop, use the ledger', toolIds: ['t1'], textAt: 21 }];
  const lines = steerJoinedFlowLines([row('t1')], new Map([['t1', 21]]), text, marks, part);
  expect(lines).toEqual(['text:Reading the mailbox. ', 'tool:t1', '❯ stop, use the ledger', 'text:Done reading.']);
});

test('Ctrl+Enter (urgent) follows the same rule: the stream stopped mid-text, the line is the next flow item', () => {
  // The urgent steer cut the stream after «Checking», with one tool finished; nothing came before the cut is below it.
  const marks: SteerJoinMark[] = [{ text: 'interrupt: do X now', toolIds: ['t1'], textAt: 8 }];
  const lines = steerJoinedFlowLines([row('t1'), row('t2')], new Map([['t1', 0], ['t2', 8]]), 'Checking', marks, part);
  expect(lines).toEqual(['tool:t1', 'text:Checking', '❯ interrupt: do X now', 'tool:t2']);
});

test('two lines in one turn each sit at their own join point; a multi-line text keeps its continuation indented', () => {
  const marks: SteerJoinMark[] = [
    { text: 'first', toolIds: ['t1'], textAt: 0 },
    { text: 'second\nmore', toolIds: ['t1', 't2'], textAt: 0 },
  ];
  expect(steerJoinedFlowLines([row('t1'), row('t2'), row('t3')], new Map(), '', marks, part))
    .toEqual(['tool:t1', '❯ first', 'tool:t2', '❯ second', '  more', 'tool:t3']);
});

test('no join = the flow exactly as before (one part)', () => {
  expect(splitTurnAtSteers([row('t1')], 'abc', [])).toEqual([{ rows: [row('t1')], text: 'abc', textStart: 0 }]);
  expect(steerJoinedFlowLines([row('t1')], new Map([['t1', 1]]), 'abc', [], part)).toEqual(['text:a', 'tool:t1', 'text:bc']);
});

test('a tool row evicted from the recent list is not invented; an unknown row goes below the last line', () => {
  const marks: SteerJoinMark[] = [{ text: 'x', toolIds: ['gone', 't2'], textAt: 0 }];
  expect(steerJoinedFlowLines([row('t2'), row('t9')], new Map(), '', marks, part)).toEqual(['tool:t2', '❯ x', 'tool:t9']);
});

const ts = (second: number) => `2026-11-30T07:10:${String(second).padStart(2, '0')}.000Z`;
const since = Date.parse(ts(10));
const turn: SerializedMessage[] = [
  { role: 'user', content: 'older steer', ts: ts(1), from: { kind: 'human' }, steerJoined: true },
  { role: 'assistant', content: 'older answer', ts: ts(2), replyFinal: true },
  { role: 'user', content: 'do the thing', ts: ts(10) },
  { role: 'tool', content: '⚙️ Read', ts: ts(11) },
  { role: 'tool', content: '⚙️ Read', ts: ts(12) },
  { role: 'user', content: 'check the logs too', ts: ts(13), from: { kind: 'human' }, steerJoined: true },
  { role: 'tool', content: '⚙️ Read', ts: ts(14) },
];

test('while the turn runs only its own joined rows leave the transcript; indexes stay, an older steer stays', () => {
  expect(liveJoinedSteerIndexes(turn, since)).toEqual([5]);
  const hidden = hideLiveJoinedSteers(turn, since);
  expect(hidden.length).toBe(7);
  expect(hidden[5]).toEqual({ role: 'system', content: '', ts: ts(13) });
  expect(hidden[0]!.content).toBe('older steer');
  // Nothing to hide → the very same array (render caches key on identity).
  const before = turn.slice(0, 5);
  expect(hideLiveJoinedSteers(before, since)).toBe(before);
});

test('settle: tool rows before the join stay under the turn line, the rows after it go under the joined row', () => {
  const marks: SteerJoinMark[] = [{ text: 'check the logs too', toolIds: ['t1', 't2'], textAt: 0 }];
  const parts = settledToolParts([row('t1'), row('t2'), row('t3')], 2, liveJoinedSteerIndexes(turn, since), marks);
  expect(parts.map((entry) => [entry.anchor, entry.rows.map((item) => item.id)])).toEqual([[2, ['t1', 't2']], [5, ['t3']]]);
  // A joined row count that does not match the marks keeps the old layout (every row under the turn line).
  expect(settledToolParts([row('t1')], 2, [], marks).map((entry) => [entry.anchor, entry.rows.length])).toEqual([[2, 1]]);
});

test('frame: chat view during the turn — the echo row is below the latest tool row, not under the turn line', () => {
  const marks: SteerJoinMark[] = [{ text: 'check the logs too', toolIds: ['a', 'b'], textAt: 0 }];
  const rows: ToolActivityRow[] = [
    { id: 'a', name: 'Read', target: '/tmp/a.txt', startedAt: 0, finishedAt: 0 },
    { id: 'b', name: 'Grep', target: 'needle', startedAt: 0, finishedAt: 0 },
    { id: 'c', name: 'Bash', target: 'ls', startedAt: 0 },
  ];
  const activity = steerJoinedFlowLines(rows, new Map(), '', marks, (partRows) => toolActivityLines(partRows, 0, { expanded: true }));
  const frame = renderNextTuiLogFrame({
    messages: nextTuiPublicHistory(hideLiveJoinedSteers(turn, since), { since }), messageBlocks: [], columns: 80, rows: 30,
    header: [], footer: [], belowPrompt: [], promptLine: "> ", notices: [], activity, scroll: 0, expandedToolIndexes: new Set<number>(),
  });
  // eslint-disable-next-line no-control-regex
  const screen = frame.lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').trimEnd()).filter((line) => line.length > 0);
  const turnLine = screen.indexOf('❯ do the thing');
  const grep = screen.findIndex((line) => line.startsWith('✓ Grep'));
  const echo = screen.indexOf('❯ check the logs too');
  const bash = screen.findIndex((line) => line.startsWith('⏺ Bash'));
  expect(turnLine).toBeGreaterThanOrEqual(0);
  expect(screen.filter((line) => line === '❯ check the logs too').length).toBe(1);
  expect(echo).toBe(grep + 1);
  expect(bash).toBe(echo + 1);
  expect(turnLine).toBeLessThan(grep);
});
