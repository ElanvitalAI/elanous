import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 — two small on-camera lies seen in rehearsal 1 (minih 12:24): the sidebar named a chat
// «이번 주 **R&D 취합 보고 패키지 초…» / «# 이번 주 R&D 보고 패키지 — …» (the answer's raw markdown), and a 35 s turn whose one
// tool ran for a second read «Worked for 1s · 1 step» (the span of tool calls, not the turn).
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-CHAT-TITLE-AND-WORKED-FOR', title: 'Chat titles show plain words, and «Worked for» counts the turn, not only its tool calls',
    async run(ctx) {
      const list = await import(new URL('../../../../apps/pwa/src/components/chat/ChatConversationList.tsx', import.meta.url).href);
      const { ChatMessageView } = await import(new URL('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', import.meta.url).href);
      const { createElement } = requirePwa('react') as { createElement: (c: unknown, p: unknown) => unknown };
      const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (n: unknown) => string };
      const s = (preview: string) => ({ id: 'x', msgCount: 3, lastTurnAt: '', lastMsgPreview: preview });
      const bold = list.conversationTitle(s('이번 주 **R&D 취합 보고 패키지 초안**입니다'));
      const heading = list.conversationTitle(s('# 이번 주 R&D 보고 패키지 — 채팅 초안\n본문'));
      const titlesPlain = bold === '이번 주 R&D 취합 보고 패키지 초안입니다' && heading === '이번 주 R&D 보고 패키지 — 채팅 초안';
      const t0 = 1_765_000_000_000;
      const html = renderToStaticMarkup(createElement(ChatMessageView, { message: {
        id: 'm', role: 'assistant', text: '답', timestamp: t0, finalTextStart: 0,
        blocks: [{ kind: 'tool_use', id: 't', name: 'project_relations', input: {}, status: 'done', startedAt: t0 + 33_000, endedAt: t0 + 34_000, output: 'ok' }],
      } as never, minimal: true }));
      const worked = (html.match(/data-elanous-worked-for[^>]*>([^<]*)</)?.[1] ?? '').trim();
      const turnCounted = worked === 'Worked for 34s ·';
      // 예행 3 D13 — the live runtime stamps the final message at the turn's END (timestamp after the tools) and carries
      // its start in turnStartedAt: a 39 s turn whose one tool ran at 33–34 s reads «Worked for 39s», not «1s».
      const live = renderToStaticMarkup(createElement(ChatMessageView, { message: {
        id: 'm2', role: 'assistant', text: '답', timestamp: t0 + 39_000, turnStartedAt: t0, finalTextStart: 0,
        blocks: [{ kind: 'tool_use', id: 't', name: 'project_read', input: {}, status: 'done', startedAt: t0 + 33_000, endedAt: t0 + 34_000, output: 'ok' }],
      } as never, minimal: true }));
      const liveWorked = (live.match(/data-elanous-worked-for[^>]*>([^<]*)</)?.[1] ?? '').trim();
      // the first tool starting in the same millisecond as the turn still counts the whole turn (Terra #44169 r1)
      const same = renderToStaticMarkup(createElement(ChatMessageView, { message: {
        id: 'm3', role: 'assistant', text: '답', timestamp: t0 + 39_000, turnStartedAt: t0, finalTextStart: 0,
        blocks: [{ kind: 'tool_use', id: 't', name: 'project_read', input: {}, status: 'done', startedAt: t0, endedAt: t0 + 1_000, output: 'ok' }],
      } as never, minimal: true }));
      const sameWorked = (same.match(/data-elanous-worked-for[^>]*>([^<]*)</)?.[1] ?? '').trim();
      const liveCounted = liveWorked === 'Worked for 39s ·' && sameWorked === 'Worked for 39s ·';
      ctx.recorder.event('desktop.chat-title-worked-for.check', { titlesPlain, bold, heading, worked, liveWorked });
      return titlesPlain && turnCounted && liveCounted ? { ok: true }
        : { ok: false, diff: `bold=«${bold}» heading=«${heading}» worked=«${worked}» live=«${liveWorked}» same=«${sameWorked}»` };
    } },
];
