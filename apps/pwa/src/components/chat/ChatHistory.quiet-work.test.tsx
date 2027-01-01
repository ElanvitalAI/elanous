// CHAT-QUIET-WORK (CEO 12-28) — internal work does not stand in the talk: one line while it goes on, one small «What was done» after it.
import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { restorableChatMessages } from '@/lib/session-restore';
import { mapServerHistoryToChat } from '@/lib/dock-history-hydrate';
import type { ChatBlock, ChatMessage } from '@/lib/chat-runtime';
import { ChatHistory } from './ChatHistory';

const html = (messages: ChatMessage[], pending = false, waitingForPerson = false) => renderToStaticMarkup(<ChatHistory messages={messages} pending={pending} waitingForPerson={waitingForPerson} />);
const plain = (markup: string) => markup.replace(/<details[\s\S]*<\/details>/g, '').replace(/<[^>]+>/g, ' ');
const count = (markup: string, part: string) => markup.split(part).length - 1;
const user: ChatMessage = { id: 'u', role: 'user', text: 'Look at the board', timestamp: 1 };
const tools = (n: number, last: 'done' | 'running' = 'done'): ChatBlock[] => Array.from({ length: n }, (_, i) => ({
  kind: 'tool_use', id: `t${i}`, name: i % 2 ? 'Read' : 'Bash', status: i === n - 1 ? last : 'done', args: { command: 'ls /private/tmp' } }));

/** What the store keeps of a turn of twenty calls: the row of the call, then the model's own line for it. */
const stored = (answer: string | null) => [
  { role: 'user', content: 'Look at the board' },
  ...Array.from({ length: 20 }, () => [{ role: 'tool', toolName: 'Bash', toolResult: '{}', content: '' }, { role: 'assistant', content: '🔧 Bash' }, { role: 'user', content: '[tool_result]' }]).flat(),
  ...(answer ? [{ role: 'assistant', content: answer }] : []),
] as never;

let tree: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => { tree?.unmount(); }); tree = undefined; });

describe('CHAT-QUIET-WORK', () => {
  test('a turn of twenty steps, while it runs: one line, no tool, command, path or count', () => {
    const markup = html([user, { id: 'a', role: 'assistant', text: '', streaming: true, timestamp: Date.now(), blocks: tools(20, 'running') }], true);
    expect(count(markup, 'data-elanous-working=')).toBe(1);
    expect(plain(markup)).toContain('Working · reading files');
    expect(markup).not.toContain('<details');
    expect(markup).not.toMatch(/Bash|\bls\b|private|20|step/);
  });

  test('its words change in place, and the time comes only after a while', async () => {
    const at = Date.now();
    const show = (name: string, timestamp: number) => <ChatHistory pending messages={[user, { id: 'a', role: 'assistant', text: '', streaming: true, timestamp, blocks: [{ kind: 'tool_use', id: 'x', name, status: 'running' }] }]} />;
    await act(async () => { tree = create(show('Bash', at)); });
    const line = () => tree!.root.findAll((node) => typeof node.type === 'string' && node.props['data-elanous-working'] !== undefined);
    expect(line()).toHaveLength(1);
    expect(line()[0]!.findByProps({ role: 'status' }).children.join('')).toBe('Working · running a command');
    expect(line()[0]!.findAllByProps({ 'data-elanous-working-time': true })).toHaveLength(0);
    await act(async () => { tree!.update(show('WebSearch', at - 45_000)); });
    expect(line()).toHaveLength(1);
    expect(line()[0]!.findByProps({ role: 'status' }).children.join('')).toBe('Working · looking on the web');
    expect(line()[0]!.findByProps({ 'data-elanous-working-time': true }).children.join('')).toMatch(/^· 4[56]s$/);
  });

  test('finished: only the answer, and one small line that opens all twenty steps', () => {
    const markup = html([user, { id: 'a', role: 'assistant', text: 'All is well.', finalTextStart: 0, timestamp: 1, blocks: [...tools(20), { kind: 'text', text: 'All is well.' }] }]);
    expect(count(markup, 'data-elanous-working=')).toBe(0);
    expect(count(markup, 'data-elanous-turn-work=')).toBe(1);
    expect(markup).not.toMatch(/data-elanous-turn-work=""[^>]* open/);
    expect(count(markup, 'data-elanous-step=')).toBe(20);
    expect(markup.indexOf('All is well.')).toBeLessThan(markup.indexOf('What was done'));
    expect(plain(markup)).toContain('All is well.');
    expect(plain(markup)).not.toMatch(/Bash|step/);
  });

  test('an old conversation with a row for each step reads the same (the picture of 12-28)', () => {
    const markup = html(restorableChatMessages(stored('The board is green.'), 1));
    expect(count(markup, 'data-elanous-turn-work=')).toBe(1);
    expect(count(markup, 'data-elanous-step=')).toBe(20);
    expect(markup).not.toContain('🔧');
    expect(plain(markup).replace(/\s+/g, ' ')).toContain('The board is green.');
    expect(plain(markup)).not.toContain('Bash');
    // the rows of the steps are empty: they take no height
    expect(count(markup, 'class="group/said empty:hidden"></div>')).toBe(19 + 1);
  });

  test('a turn that only worked shows its one small line and nothing else', () => {
    const markup = html(restorableChatMessages(stored(null), 1));
    expect(count(markup, 'data-elanous-turn-work=')).toBe(1);
    expect(count(markup, 'data-elanous-message=')).toBe(1); // the person's own
  });

  test('the chat beside the terminal, which keeps its rows in another form, follows the same rule', () => {
    const markup = html(mapServerHistoryToChat([
      { role: 'user', content: 'Look' }, { role: 'tool', toolName: 'Bash', content: 'x' }, { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash' }] },
      { role: 'user', content: [{ type: 'tool_result' }] }, { role: 'assistant', content: 'Fine.' },
    ] as never));
    expect(count(markup, '<details')).toBe(1);
    expect(markup).not.toContain('🛠️');
    expect(plain(markup)).toContain('Fine.');
  });

  test('what the person needs stays at once: a picture, an error, findings on the way, and that an answer is awaited', () => {
    const markup = html([user, { id: 'a', role: 'assistant', text: '', streaming: true, timestamp: Date.now(), interimText: 'Three of the five servers answer; the other two are being asked again.',
      blocks: [...tools(3), { kind: 'image', src: 'data:image/png;base64,AA', mediaType: 'image/png' }] }], true, true);
    expect(markup).toContain('data-elanous-image-gallery');
    expect(count(markup, 'Three of the five servers')).toBe(1);
    expect(markup).toContain('Working · waiting for your answer');
    const failed = html([user, { id: 'a', role: 'assistant', text: '', incomplete: true, timestamp: 1, blocks: tools(3), meta: { stopReason: 'error' } }]);
    expect(plain(failed)).toContain('Answer failed');
    expect(count(failed, 'data-elanous-turn-work=')).toBe(1);
  });

  test('a step that failed on the way: not on the screen while the turn goes on, in words among the steps afterwards', () => {
    const blocks: ChatBlock[] = [{ kind: 'tool_use', id: 'x', name: 'Bash', status: 'error', summary: 'exit 1' }, { kind: 'tool_use', id: 'y', name: 'Read', status: 'running' }];
    const going = html([user, { id: 'a', role: 'assistant', text: '', streaming: true, timestamp: Date.now(), blocks }], true);
    expect(plain(going)).toContain('Working · reading files');
    expect(going).not.toMatch(/did not work|exit 1|Bash/);
    const done = html([user, { id: 'a', role: 'assistant', text: 'Done another way.', timestamp: 1, blocks: [blocks[0]!, { ...blocks[1]!, status: 'done' } as ChatBlock, { kind: 'text', text: 'Done another way.' }] }]);
    expect(plain(done)).not.toMatch(/did not work|exit 1/);
    expect(done.slice(done.indexOf('<details'))).toMatch(/data-elanous-tool-status="error"[\s\S]*exit 1[\s\S]*It did not work/);
  });

  test('a turn with steps in both forms loses none, and shows none twice', () => {
    const markup = html([user, { id: 'a', role: 'assistant', text: '🔧 Bash\n🔧 Grep', timestamp: 1, blocks: [{ kind: 'tool_use', id: 'x', name: 'Bash', status: 'done' }] }, { id: 'b', role: 'assistant', text: 'Fine.', timestamp: 1 }]);
    expect([...markup.matchAll(/data-elanous-tool-name="([^"]+)"/g)].map((match) => match[1])).toEqual(['Bash', 'Grep']);
  });

  test('several at work: one working line (who works stands in the line of the team), and their lines folded once the answer is there', () => {
    const blocks: ChatBlock[] = [...tools(1, 'running'), { kind: 'tool_progress', blockId: 's:work-together:c', parentToolCallId: 't0', stream: 'generic', done: false,
      lines: ['Mina · Read the plan · waiting 65 s', 'Theo · Theo · working · It begins well', 'Ara · Debate turn · done'] }];
    const rows = (markup: string) => [...(/<ul data-elanous-member-progress[\s\S]*?<\/ul>/.exec(markup)?.[0] ?? '').matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((row) => row[1]!.replace(/<[^>]+>/g, ''));
    const going = html([user, { id: 'a', role: 'assistant', text: '', streaming: true, timestamp: Date.now(), blocks }], true);
    expect(count(going, 'data-elanous-working=')).toBe(1);
    expect(rows(going)).toEqual([]);
    const done = html([user, { id: 'a', role: 'assistant', text: 'All is well.', finalTextStart: 0, timestamp: 1, blocks: [...blocks, { kind: 'text', text: 'All is well.' }] }]);
    expect(rows(done)).toHaveLength(3);
    expect(plain(done)).not.toMatch(/Mina|Theo|Ara/);
    // the next question: the members of the last one do not come back
    expect(rows(html([user, { id: 'a', role: 'assistant', text: 'x', timestamp: 1, blocks }, { ...user, id: 'u2' }], true).split('data-elanous-working=')[1]!)).toEqual([]);
  });
});
