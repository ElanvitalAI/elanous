import { screenWords } from './screen-words';
import { describe, expect, test } from 'bun:test';
import {
  chatViewFor, conductorContext, conductorNoteFor, conductorPolicy, conductorSuggest, conductorSummary, conductorToolsOn, conductorTurnMeta, parseConductorPolicy, planCellsSend,
} from './conductor-view';

// Fixtures as YAML text (the policy's own shape): '<cap> <tail> <note> <chat view>'.
const pack = (spec: string): string => {
  const [cap, tail, note, chat = 'plain'] = spec.split('|');
  return `cells:\n  max_cells: 9\nmodes:\n  chat: { chat_view: ${chat} }\n  terminal: { chat_view: conductor }\n  conductor: { max_cells: ${cap}, tail_lines: ${tail}, empty_note: '${note}' }\n`;
};

describe('conductor view (DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT)', () => {
  test('the shipped policy: Terminal = conductor · Chat = plain', () => {
    expect(chatViewFor('terminal')).toBe('conductor');
    expect(chatViewFor('chat')).toBe('plain');
    expect(String(conductorPolicy().maxCells)).toBe('6');
    expect(String(conductorPolicy().tailLines)).toBe('3');
  });

  test('max_cells is clamped to cells.max_cells and a bad field throws naming it', () => {
    expect(String(parseConductorPolicy(pack('40|2|x')).maxCells)).toBe('9');
    expect(() => parseConductorPolicy(pack('0|2|x'))).toThrow('conductor.max_cells');
    expect(() => parseConductorPolicy(pack('3|2| '))).toThrow('empty_note');
    expect(() => parseConductorPolicy(pack('3|2|x|grid'))).toThrow('chat_view');
  });

  test('cells without a launcher are not in the context; an unread cell is unknown; the last line skips blanks', () => {
    const policy = parseConductorPolicy(pack('3|2|x'));
    const context = conductorContext([
      { id: 'a', kind: 'terminal', terminalId: 'ta', launcher: null },
      { id: 'b', kind: 'terminal', terminalId: 'tb', launcher: 'eln' },
      { id: 'c', kind: 'chat' },
    ], () => undefined, () => ['old', 'last', ''], policy);
    expect(context).toEqual({ rows: [{ id: 'b', terminalId: 'tb', body: 'eln', state: 'unknown', lastLine: 'last' }], more: 0 });
    expect(conductorSuggest(context, (text, values) => screenWords(text, true, values))?.id).toBe('b');
    // the note that joins a Korean conversation is Korean
    expect(conductorSummary(context, (text, values) => screenWords(text, true, values))).toEqual(['eln · 알 수 없음 · last']);
  });

  test('send: chosen open cells once each · blank line sends nothing · plain view carries nothing', () => {
    const policy = parseConductorPolicy(pack('3|2|x'));
    const context = conductorContext([{ id: 'b', kind: 'terminal', terminalId: 'tb', launcher: 'shell' }], () => 'idle', () => [], policy);
    expect(planCellsSend(context, ['b', 'b', 'gone'], ' ls ')).toEqual([{ terminalId: 'tb', body: context.rows.find((row) => row.id === 'b')!.body, line: 'ls' }]);
    expect(planCellsSend(context, ['b'], '  ')).toEqual([]);
    expect(conductorTurnMeta('plain', context)).toBeNull();
    expect(conductorToolsOn('plain', context)).toBe(false);
    expect(conductorToolsOn('conductor', { rows: [], more: 0 })).toBe(false);
  });

  test('a note is only for the conversation it names', () => {
    expect(conductorNoteFor({ id: 'n', text: 't', sessionId: 'a' }, 'a')).toEqual({ id: 'n', text: 't' });
    expect(conductorNoteFor({ id: 'n', text: 't', sessionId: 'a' }, 'b')).toBeNull();
    expect(conductorNoteFor({ id: 'n', text: 't' }, 'a')).toBeNull();
    expect(conductorNoteFor({ id: 'n', text: 't', sessionId: 'a' }, null)).toBeNull();
  });
});

test('turn keeps layout positions when attention changes the row order', () => {
  const cells = [
    { id: 'left', kind: 'terminal', terminalId: 'tl', launcher: 'shell' },
    { id: 'right', kind: 'terminal', terminalId: 'tr', launcher: 'shell' },
  ];
  const context = conductorContext(cells, (id) => id === 'tr' ? 'needs-reply' : 'idle', () => []);
  expect(conductorTurnMeta('conductor', context, cells)?.cells.map(({ id, position }) => ({ id, position })))
    .toEqual([{ id: 'right', position: 1 }, { id: 'left', position: 0 }]);
});
