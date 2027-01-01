// Exercise the real chat turn and card parser; the model alone is scripted.
// Changes: tests only — the existing daemon already handles unpicked redraws and picked pages; this scene verifies both.
import { spyOn } from 'bun:test';
import { join } from 'node:path';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { choicesOf } from '../../../../apps/pwa/src/lib/choices.js';
import { pageDraftOf, pickedDraftLine } from '../../../design/page-drafts.js';
import { pageOfChat } from '../../../works/chat-part.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const draft = (title: string) => ({ theme: 'sand', first: 'nook', picture: 'cafe', seed: 1, title, text: 'Welcome', button: 'Visit' });
const block = (titles: string[]) => '```choices\n' + JSON.stringify({ question: 'Pick one', about: 'salon', choices: titles.map((title, i) => ({ name: ['One', 'Two', 'Three'][i], why: 'A design', page: draft(title) })) }) + '\n```';
const initial = block(['Long title one', 'Long title two', 'Long title three']);
const revised = block(['One', 'Two', 'Three']);
const originalHtml = '```html-page\n<!doctype html><html><head><title>Salon</title></head><body><h1>Long title one</h1><p>Welcome</p><a href="#book">Visit</a></body></html>\n```';
const html = '```html-page\n<!doctype html><html><head><title>Salon</title></head><body><h1>One</h1><p>Welcome</p><a href="#book">Visit</a></body></html>\n```';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-DRAFTS-EDIT-REDRAWS-CARDS-REST-REMAINING',
  title: 'Edited unpicked drafts redraw as three cards',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const history = new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'history') });
    const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: ctx.universeRoot });
    let calls = 0;
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => {
      calls++;
      const system = turn.messages.filter(m => m.role === 'system').map(m => String(m.content)).join('\n');
      const text = calls === 1 || calls === 3 ? initial : calls === 2
        ? system.includes('[Unpicked page drafts]') && system.includes('ONE fenced ```choices block') ? revised : 'Changed.'
        : calls === 4 ? originalHtml : system.includes('[The page of this chat]') && !system.includes('[Unpicked page drafts]') ? html : 'Wrong draft mode.';
      turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: text }]);
      return {} as never;
    });
    const noop = async () => {};
    const say = (sessionId: string, userText: string) => run({ sessionId, cwd: ctx.universeRoot, codexArgs: [], userText, promptBlocks: [{ type: 'text', text: userText }], promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext);
    const titles = (session: string) => {
      const content = history.get(session).filter(m => m.role === 'assistant').at(-1)?.content;
      const json = typeof content === 'string' ? /```choices\n([\s\S]*?)\n```/.exec(content)?.[1] : undefined;
      return json ? choicesOf(json)?.choices.map(c => c.picture.kind === 'page' ? c.picture.draft.title : '') : undefined;
    };
    const fail = (name: string, observed: unknown) => simWorldFailure(`${name}: ${JSON.stringify(observed)}`, `${name} failed`);
    try {
      await say('unpicked', 'Show three drafts of a salon website');
      if (JSON.stringify(titles('unpicked')) !== JSON.stringify(['Long title one', 'Long title two', 'Long title three'])) return fail('U1 initial cards', titles('unpicked'));
      await say('unpicked', 'Make the titles shorter');
      const after = titles('unpicked');
      ctx.recorder.event('synthetic-redraw', { titles: after, brain: 'scripted' });
      if (JSON.stringify(after) !== JSON.stringify(['One', 'Two', 'Three'])) return fail('C1 revised cards', after);
      const page = pageDraftOf(draft('Long title one'));
      if (!page) return fail('E1 fixture', 'invalid');
      await say('picked', 'Show three drafts of a salon website');
      await say('picked', pickedDraftLine('One', page, 'salon', false));
      if (JSON.stringify(pageOfChat(history.get('picked'))) !== JSON.stringify({ html: '<!doctype html><html><head><title>Salon</title></head><body><h1>Long title one</h1><p>Welcome</p><a href="#book">Visit</a></body></html>' })) return fail('E1 initial picked page', pageOfChat(history.get('picked')));
      await say('picked', 'Make the title shorter');
      if (JSON.stringify(pageOfChat(history.get('picked'))) !== JSON.stringify({ html: '<!doctype html><html><head><title>Salon</title></head><body><h1>One</h1><p>Welcome</p><a href="#book">Visit</a></body></html>' })) return fail('E1 picked page', pageOfChat(history.get('picked')));
      return { ok: true };
    } finally { brain.mockRestore(); }
  },
}];
