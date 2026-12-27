import { afterEach, expect, spyOn, test } from 'bun:test';
import type { AcpTurnContext } from '../acp/server.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../boot/daemon-runtime.js';
import * as coreTurn from '../core-turn/run-core-turn.js';
import { choicesOf } from '../../apps/pwa/src/lib/choices.js';
import { pageDraftOf, pickedDraftLine } from '../design/page-drafts.js';
import { draftEditNote } from './draft-edit-note.js';
import { pageOfChat } from '../works/chat-part.js';

const drafts = { question: 'Pick one', about: 'salon website', choices: [
  { name: 'One', why: 'Warm', page: { theme: 'sand', first: 'nook', picture: 'cafe', seed: 1, title: 'A longer title one', text: 'Welcome', button: 'Visit' } },
  { name: 'Two', why: 'Calm', page: { theme: 'sand', first: 'nook', picture: 'cafe', seed: 1, title: 'A longer title two', text: 'Welcome', button: 'Visit' } },
  { name: 'Three', why: 'Bright', page: { theme: 'sand', first: 'nook', picture: 'cafe', seed: 1, title: 'A longer title three', text: 'Welcome', button: 'Visit' } },
] };
const block = (value: unknown) => '```choices\n' + JSON.stringify(value) + '\n```';
const short = { ...drafts, choices: drafts.choices.map((one, i) => ({ ...one, page: { ...one.page, title: ['One', 'Two', 'Three'][i]! } })) };
afterEach(() => { spyOn(coreTurn, 'runCoreTurn').mockRestore(); });

test('editing unpicked drafts instructs the brain to redraw all three cards', async () => {
  const systems: string[] = [];
  spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (ctx) => {
    const system = ctx.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
    systems.push(system);
    const content = systems.length === 1 ? block(drafts) : system.includes('[Unpicked page drafts]') ? block(short) : 'Changed.';
    ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content }]);
    return {} as never;
  });
  const history = new DaemonSessionHistory();
  const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: process.cwd() });
  const noop = async () => {};
  const say = (userText: string) => run({ sessionId: 'draft-chat', cwd: process.cwd(), codexArgs: [], userText, promptBlocks: [{ type: 'text', text: userText }], promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext);
  await say('Show three drafts of a salon website');
  const visibleTitles = () => {
    const answer = history.get('draft-chat').filter((m) => m.role === 'assistant').at(-1)?.content;
    const json = typeof answer === 'string' ? /```choices\n([\s\S]*?)\n```/.exec(answer)?.[1] : undefined;
    return json ? choicesOf(json)?.choices.map((c) => c.picture.kind === 'page' ? c.picture.draft.title : '') : undefined;
  };
  const before = visibleTitles();
  expect(before).toEqual(['A longer title one', 'A longer title two', 'A longer title three']);
  await say('Make the titles shorter');
  const after = visibleTitles();
  expect(after).toEqual(['One', 'Two', 'Three']);
  expect(after?.map((title, i) => title.length < before![i]!.length)).toEqual([true, true, true]);
  expect(history.get('draft-chat').filter((m) => m.role === 'user').at(-1)?.content).toBe('Make the titles shorter');
  expect(systems[1]).toContain('ONE fenced ```choices block');
});

test('editing a picked draft still changes the page', async () => {
  const systems: string[] = [];
  spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (ctx) => {
    const system = ctx.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
    systems.push(system);
    const content = systems.length === 1 ? block(drafts) : systems.length === 2
      ? '```html-page\n<!doctype html><html><head><title>Salon</title></head><body><h1>A longer title one</h1><p>Welcome</p><a href="#book">Visit</a></body></html>\n```'
      : system.includes('[The page of this chat]') && !system.includes('[Unpicked page drafts]')
        ? '```html-page\n<!doctype html><html><head><title>Salon</title></head><body><h1>One</h1><p>Welcome</p><a href="#book">Visit</a></body></html>\n```' : 'Changed.';
    ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content }]);
    return {} as never;
  });
  const history = new DaemonSessionHistory();
  const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: process.cwd() });
  const noop = async () => {};
  const say = (userText: string) => run({ sessionId: 'picked-chat', cwd: process.cwd(), codexArgs: [], userText, promptBlocks: [{ type: 'text', text: userText }], promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext);
  await say('Show three drafts of a salon website');
  await say(pickedDraftLine('One', pageDraftOf(drafts.choices[0]!.page)!, 'salon website', false));
  expect(pageOfChat(history.get('picked-chat'))).toEqual({ html: '<!doctype html><html><head><title>Salon</title></head><body><h1>A longer title one</h1><p>Welcome</p><a href="#book">Visit</a></body></html>' });
  await say('Make the title shorter');
  expect(pageOfChat(history.get('picked-chat'))).toEqual({ html: '<!doctype html><html><head><title>Salon</title></head><body><h1>One</h1><p>Welcome</p><a href="#book">Visit</a></body></html>' });
  expect(systems[2]).not.toContain('[Unpicked page drafts]');
});

test('invalid, stale, unrelated and absent cards do not activate draft editing', () => {
  expect(draftEditNote([])).toBeNull();
  expect(draftEditNote([{ role: 'assistant', content: '```choices\n{broken}\n```' }])).toBeNull();
  expect(draftEditNote([{ role: 'assistant', content: block({ choices: [] }) }])).toBeNull();
  expect(draftEditNote([{ role: 'assistant', content: block(drafts) }, { role: 'assistant', content: '```html-page\n<!doctype html><html></html>\n```' }])).toBeNull();
  expect(draftEditNote([{ role: 'assistant', content: block(drafts) }, { role: 'user', content: pickedDraftLine('One', pageDraftOf(drafts.choices[0]!.page)!, 'salon', false) }])).toBeNull();
});
