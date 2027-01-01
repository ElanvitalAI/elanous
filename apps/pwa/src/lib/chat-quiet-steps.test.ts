import { describe, expect, test } from 'bun:test';
import type { ChatMessage } from './chat-message-types';
import { WORKING_WORDS, foldPersistedToolMarkers, quietTurns, workKind, workingNow } from './chat-quiet-steps';

describe('quiet chat (DESKTOP-DIRECTOR-CHAT)', () => {
  test('a reloaded answer: tool-call lines and the narration before the last one fold into the steps', () => {
    const folded = foldPersistedToolMarkers('Checking the board.\n🔧 Bash\n🔧 Bash\nNow the mail.\n🔧 Read\n![kpi](https://x/kpi.png)\n\nLanded 11/h.');
    expect(folded).toEqual({ prior: 'Checking the board.\nNow the mail.', final: '![kpi](https://x/kpi.png)\n\nLanded 11/h.', tools: ['Bash', 'Bash', 'Read'] });
  });
  test('no marker → the text is the answer · a marker inside a sentence is prose · [tool_use] counts', () => {
    expect(foldPersistedToolMarkers('Use 🔧 Bash to run it.')).toBe(null);
    expect(foldPersistedToolMarkers('[tool_use]\nDone.')).toEqual({ prior: '', final: 'Done.', tools: [''] });
    // a code example that shows a marker line is not a tool call
    expect(foldPersistedToolMarkers('Example:\n```\n🔧 Bash\n[tool_use]\n```\nThat is the stored form.')).toBe(null);
    expect(foldPersistedToolMarkers('Example:\n```\n```not-close\n🔧 Bash\n```\nEnd.')).toBe(null);
    expect(foldPersistedToolMarkers('Indented code:\n\n    🔧 Bash\n    [tool_use]\n\nEnd.')).toBe(null);
  });
  test('a tool name becomes a kind of step', () => {
    const kinds = { Bash: 'command', Read: 'read', 'mcp__x__read_file': 'read', 'Read src/web/run.ts': 'read', Grep: 'find', WebSearch: 'web', desktop_browser_click: 'web', Edit: 'write', Agent: 'helper', terminal_team: 'team', AskUserQuestion: 'ask', mcp__x__y: 'step', '': 'step', list_tools: 'find' };
    for (const [name, kind] of Object.entries(kinds)) expect(`${name} ${workKind(name)}`).toBe(`${name} ${kind}`);
  });
  const said = (id: string, role: ChatMessage['role'], more: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, text: id, timestamp: 1, ...more });
  test('the work of a turn is opened at one place: its last answer, once the turn is finished', () => {
    const rows = [said('u1', 'user'), said('a1', 'assistant'), said('a2', 'assistant'), said('note', 'meta'), said('u2', 'user'), said('b1', 'assistant'), said('b2', 'assistant', { streaming: true })];
    expect(quietTurns(rows).map((entry) => entry.turn?.map((message) => message.id) ?? null)).toEqual([null, null, ['a1', 'a2'], null, null, null, null]);
    expect(quietTurns(rows).map((entry) => entry.message.id)).toEqual(rows.map((row) => row.id));
  });
  test('the tool rows of the terminal chat are work, and a tool result is nobody’s words', () => {
    const rows = [said('u', 'user'), said('t', 'meta', { text: '🛠️ Bash' }), said('r', 'user', { text: '🛠️ result' }), said('a', 'assistant')];
    expect(quietTurns(rows).map((entry) => [entry.message.role, entry.turn?.length ?? 0])).toEqual([['user', 0], ['assistant', 0], ['assistant', 0], ['assistant', 3]]);
  });
  test('the working line: what is done now, in words, and nothing when nobody works', () => {
    const live = (more: Partial<ChatMessage>) => workingNow([said('u', 'user'), said('a', 'assistant', { text: '', streaming: true, ...more })], true)?.kind;
    expect(workingNow([said('a', 'assistant')], false)).toBe(null);
    expect(workingNow([said('u', 'user')], true)?.kind).toBe('think');
    expect(live({ blocks: [{ kind: 'tool_use', id: '1', name: 'Bash', status: 'done' }, { kind: 'tool_use', id: '2', name: 'Read', status: 'running' }] })).toBe('read');
    expect(live({ blocks: [{ kind: 'tool_use', id: '1', name: 'Bash', status: 'done' }] })).toBe('think');
    expect(live({ text: 'The answer', finalTextStart: 0 })).toBe('answer');
    expect(workingNow([said('a', 'assistant', { streaming: true })], true, true)?.kind).toBe('ask');
    for (const words of Object.values(WORKING_WORDS)) expect(words).toMatch(/^Working · [a-z ]+$/);
  });
});
