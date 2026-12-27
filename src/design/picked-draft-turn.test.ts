import { afterEach, expect, spyOn, test } from 'bun:test';
import type { AcpTurnContext } from '../acp/server.js';
import { CHAT_SHOWS_PROMPT } from '../acp/chat-shows.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../boot/daemon-runtime.js';
import * as coreTurn from '../core-turn/run-core-turn.js';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { asksToTake } from '../works/asks.js';
import { resolveTurnRoutePin } from '../plugins/core/turn-route-pin.js';
import { PAGE_DRAFTS, pageDraftOf, pickedDraftLine } from './page-drafts.js';
import { PAGE_DESIGN } from './page-kit/finish.js';
import { pageTurnNote, withPageTurn } from './picked-draft-turn.js';

afterEach(() => { spyOn(coreTurn, 'runCoreTurn').mockRestore(); });

const meta = { elanous: { chatWidgets: true } };
const surface = toolSurface('webterm');
const names = (line: string, promptMeta: Readonly<Record<string, unknown>> | undefined = meta) => withPageTurn(surface, line, promptMeta).specs.map((spec) => spec.name);
const pin = (line: string) => resolveTurnRoutePin(line, withPageTurn(surface, line, meta).specs)?.tool.name;
const drafts = Object.keys(PAGE_DESIGN.looks).flatMap((theme) => Object.keys(PAGE_DRAFTS.first).map((first) => pageDraftOf({ theme, first, picture: Object.keys(PAGE_DRAFTS.pictures)[0], title: '모래' })!));
const about = [['미용실 홈페이지', 'hair salon website'], ['카페 홈페이지', 'cafe site'], ['꽃집 사이트', 'flower shop site'], ['식당 예약 페이지', 'restaurant booking page'], ['', '']] as const;

test('a picked draft, whatever its look and trade, is never forced into the app builder and starts no web research', () => {
  let forcedBefore = 0;
  for (const draft of drafts) for (const [ko, en] of about) for (const line of [pickedDraftLine('담백한 샌드', draft, ko, true), pickedDraftLine('Plain sand', draft, en, false)]) {
    if (resolveTurnRoutePin(line, surface.specs)?.mode === 'force') forcedBefore += 1;
    expect(pin(line)).toBeUndefined();
    expect(names(line)).toEqual(asksToTake(line) ? ['PagePart'] : []);
  }
  expect(forcedBefore > drafts.length).toBe(true); // the defect is there without this
});

test('real app requests, later lines and other surfaces keep every tool and the same road', () => {
  const all = surface.specs.map((spec) => spec.name);
  for (const line of ['예약 앱 만들어 줘', '콘서트 티케팅 시스템 만들어 배포해줘', '공개해 줘', '제목을 더 짧게 고쳐 줘', '예약도 받게 해 줘', '미용실 홈페이지 시안 세 개 보여 줘']) {
    expect(names(line)).toEqual(all);
    expect(pin(line)).toBe(resolveTurnRoutePin(line, surface.specs)?.tool.name as string);
  }
  expect(pin('예약 앱 만들어 줘')).toBe('app_build');
  const picked = pickedDraftLine('담백한 샌드', drafts[0]!, '미용실 홈페이지', true);
  expect(names(picked, {})).toEqual(all); // a terminal or a messenger draws no page
  expect(names(picked, { elanous: {} })).toEqual(all);
});

test('a tool that is not there and is called anyway starts nothing', async () => {
  const picked = withPageTurn(surface, pickedDraftLine('담백한 샌드', drafts[0]!, '미용실 홈페이지', true), meta);
  const said = await picked.dispatch('app_build', { ask: 'x' }, { cwd: process.cwd(), signal: new AbortController().signal }) as { output: string };
  expect(said.output).toContain('Not started');
  expect(said.output).toContain('html-page');
});

test('a chat that has a page draws it again, and still builds, publishes and talks about other things', () => {
  const again = (line: string) => withPageTurn(surface, line, meta, true).specs.length;
  const all = surface.specs.length;
  for (const line of ['홈페이지를 더 밝게 다시 만들어 줘', 'Make the website warmer', '사이트 다시 디자인해 줘']) {
    expect(again(line)).toBe(0);
    expect(names(line)).toHaveLength(all); // no page yet: as before
    expect(pageTurnNote(line, true)).toContain('[This answer]');
  }
  for (const line of ['예약 앱 만들어 줘', '이 홈페이지 만들어서 공개해 줘', '공개해 줘', '오늘 날씨 알려줘', '제목을 더 짧게 고쳐 줘']) {
    expect(again(line)).toBe(all);
    expect(pageTurnNote(line, true)).toContain('[The page of this chat]');
    expect(pageTurnNote(line)).toBeNull();
  }
  expect(withPageTurn(surface, '예약 받는 홈페이지로 다시 만들어 줘', meta, true).specs.map((spec) => spec.name)).toEqual(['PagePart']);
});

test('the second line of a chat still knows what the chat draws, and a page there is known to the third', async () => {
  const history = new DaemonSessionHistory();
  const seen: Array<{ system: string; tools: number }> = [];
  spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (ctx) => {
    seen.push({ system: ctx.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n'), tools: ctx.tools.length });
    ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: seen.length === 1 ? '골라 보세요.' : 'ok\n\n```html-page\n<!doctype html><html><body><h1>모래</h1></body></html>\n```' }]);
    return {} as never;
  });
  const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: process.cwd() });
  const noop = async () => {};
  const say = (userText: string, promptMeta: Record<string, unknown>, sessionId: string) => run({ sessionId, cwd: process.cwd(), codexArgs: [], userText, promptBlocks: [{ type: 'text', text: userText }], promptMeta,
    isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext);
  const picked = pickedDraftLine('담백한 샌드', drafts[0]!, '미용실 홈페이지', true);
  for (const line of ['미용실 홈페이지 시안 세 개 보여 줘', picked, '제목을 더 짧게 고쳐 줘']) await say(line, meta, 'page-chat');
  expect(seen.map((turn) => turn.system.includes(CHAT_SHOWS_PROMPT))).toEqual([true, true, true]);
  expect(seen[1]!.system).toContain(`data-kit="${drafts[0]!.theme}"`);
  expect(seen[1]!.system).toContain('[This answer]');
  expect(seen.map((turn) => turn.tools > 0)).toEqual([true, false, true]);
  expect(seen[2]!.system).toContain('[The page of this chat]');
  await say('안녕', {}, 'terminal-chat'); await say(picked, {}, 'terminal-chat');
  expect(seen[4]!.system).not.toContain('[What this chat can draw]');
  expect(seen[4]!.tools).not.toBe(0);
});
