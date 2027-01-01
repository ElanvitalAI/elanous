// DESKTOP-SIMPLE-MODE (대표 12-06 18:0x «채팅과 단순 브라우저가 뜨는 형태 — 기본기부터 잘» · 18:1x «브라우저 화면은 명시 클릭했을 때만 ·
// 채팅 안에서 판단할 수 있는 것들이 다 나오면 굳이 브라우저까지 안 넘어가도 된다») — sim scene over the REAL chat page pieces
// (apps/pwa ElanStage · ChatMessageView · BrowserWidget in a JSDOM window) and the REAL stage policy (graphs/policies).
// Done-when: a simple request → the chat only: no stage DOM, no Work switch line, no browser widget.
// Done-when: only a real organ of the chat's project unfolds the stage (and sends the one «live» Work line).
// Done-when: a browser step running → one live «Using browser · <step>» line + Stop in the chat's browser widget; the side
//            browser does not open by itself (no expand line); Stop asks the chat to stop the turn.
// Done-when: the turn ends → the line clears to «Used browser · <last step>», Stop goes, the capsule reads «Worked for Ns».
// Done-when: a research turn through the real chat runtime (ACP updates) is decidable from the chat alone (the found value in the answer · the pages read · the step
//            list) with the browser opened 0 times; a click on the widget is the one way it opens (one expand line).
// Done-when: a sign-in wall highlights «Open browser to continue» — still no auto-open.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { renderPwa, textOf, type RenderedPage } from './overview-render.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const STAGE = '../../../../apps/pwa/src/components/chat/ElanStage.tsx';
const MESSAGE = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const ACTIVITY = '../../../../apps/pwa/src/lib/browser-activity.ts';
const RUNTIME = '../../../../apps/pwa/src/lib/chat-runtime.ts';
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Elanous/0.4.6 Electron/39.0.0';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type CreateElement = (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;

type Block = Record<string, unknown>;
const tool = (id: string, name: string, status: string, startedAt: number, endedAt: number | null, args: Record<string, unknown>, browser?: Record<string, string>): Block => ({
  kind: 'tool_use', id, name, status, startedAt, ...(endedAt !== null ? { endedAt } : {}), args, ...(browser ? { browser } : {}),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SIMPLE-MODE',
  title: 'Simple mode: chat + browser widget by default (stage only for a real organ · «Using browser · step» · Stop · Worked for Ns · the browser opens only on a click)',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const stagePolicy = elanStagePolicy(workCanvasPolicy());
    const { ChatMessageView } = await import(MESSAGE);
    const { CHAT_STOP_EVENT, BROWSER_WIDGET_LINE } = await import(ACTIVITY) as { CHAT_STOP_EVENT: string; BROWSER_WIDGET_LINE: string };
    const { createElement } = requirePwa('react') as { createElement: CreateElement };
    // The page's console lines are what the desktop reads (stage ⇄ Work links · the widget's expand).
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    const stageLines = () => lines.filter((l) => l.startsWith('elanous-stage-link ')).length;
    // The same transport also carries watch requests. Everything else, whatever its form, is counted here.
    const expands = () => lines.filter((l) => l.startsWith(BROWSER_WIDGET_LINE) && !l.startsWith(`${BROWSER_WIDGET_LINE}{"kind":"watch"`));
    const expandLines = () => expands().length;
    const pages: RenderedPage[] = [];
    const message = (blocks: Block[], extra: Record<string, unknown>) => ({ id: 'm1', role: 'assistant', timestamp: 0, text: '', blocks, ...extra });
    const chatPage = async (msg: Record<string, unknown>) => {
      const page = await renderPwa(MESSAGE, 'ChatMessageView', () => ({}), { message: msg, minimal: true }, { url: 'http://device/app/chat/', userAgent: DESKTOP_UA });
      pages.push(page);
      return page;
    };
    // A daemon for the stage: the organs list now, then long-polls that hold until the page goes.
    const stageAnswer = (organs: unknown[], events: unknown[]) => {
      let served = false;
      return (path: string): unknown => {
        if (path === '/v1/work/stage-policy') return { policy: stagePolicy };
        if (path === '/v1/organs') return { organs, version: 1 };
        if (path.startsWith('/v1/organs/') && !served) { served = true; return { organ: 'kd-event-prep', gen: 2, events, done: false, lastSeq: events.length }; }
        return new Promise(() => {});
      };
    };
    try {
      // 1 · a simple request: the chat only.
      {
        const answer = message([], { text: 'Paris is the capital of France.', finalTextStart: 0 });
        const page = await renderPwa(STAGE, 'ElanStage', stageAnswer([], []), { children: createElement(ChatMessageView, { message: answer, minimal: true }) }, { url: 'http://device/app/chat/', userAgent: DESKTOP_UA });
        pages.push(page);
        check('simple request: chat only — stage DOM 0 · Work switch line 0 · browser widget 0', {
          answer: textOf(page.doc, '[data-elanous-message] [data-chat-answer]'),
          stage: page.doc.querySelectorAll('[data-elanous-elan-stage],[data-elanous-stage-tile],[data-elanous-stage-shelf]').length,
          workLines: stageLines(),
          widget: page.doc.querySelectorAll('[data-elanous-browser-widget]').length,
        }, { answer: 'Paris is the capital of France.', stage: 0, workLines: 0, widget: 0 });
      }

      // 2 · an organ that works changes nothing in the chat; only the press on its line («Show») opens the stage.
      {
        const events = readFileSync(join(REPO_ROOT, 'test/fixtures/organ-events/kd-real4.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { seq: number }).filter((l) => l.seq <= 50);
        const organs = [{ organ: 'kd-event-prep', project: 'kd-event-prep', title: null, gen: 2, lastSeq: 50, lastAt: '2026-12-03T15:58:12.716Z', dissolved: false }];
        const other = await renderPwa(STAGE, 'ElanStage', stageAnswer(organs, events), { children: createElement('p', null, 'chat') }, { url: 'http://device/app/chat/', userAgent: DESKTOP_UA });
        pages.push(other);
        const own = await renderPwa(STAGE, 'ElanStage', stageAnswer(organs, events), { organ: 'kd-event-prep', children: createElement('p', null, 'chat') }, { url: 'http://device/app/chat/', userAgent: DESKTOP_UA });
        pages.push(own);
        check('an organ at work leaves the chat simple; the one that was opened unfolds the stage (+ one Work line)', {
          otherStage: other.doc.querySelectorAll('[data-elanous-elan-stage]').length,
          ownStage: own.doc.querySelectorAll('[data-elanous-elan-stage]').length,
          workLines: stageLines(),
        }, { otherStage: 0, ownStage: 1, workLines: 1 });
      }

      // 3 · a browser step running: one live line + Stop in the widget; the browser does not open by itself.
      const open = tool('o', 'desktop_browser_open', 'done', 1_000, 3_000, { url: 'https://shop.example/item' }, { url: 'https://shop.example/item', title: 'Item — Shop' });
      {
        const page = await chatPage(message([open, tool('c', 'desktop_browser_click', 'running', 4_000, null, { selector: '#price' })], { streaming: true }));
        const stops: string[] = [];
        page.window.addEventListener(CHAT_STOP_EVENT, () => stops.push('stop'));
        check('browser in use: one live «Using browser · <step>» line · Stop · page title — expand lines 0', {
          widget: page.doc.querySelector('[data-elanous-browser-widget]')?.getAttribute('data-live'),
          line: textOf(page.doc, '[data-elanous-browser-step]'),
          title: textOf(page.doc, '[data-elanous-action="browser-widget-open"] .font-medium'),
          stop: page.doc.querySelectorAll('[data-elanous-action="browser-widget-stop"]').length,
          expand: expandLines(),
        }, { widget: 'true', line: 'Using browser · Click #price', title: 'Item — Shop', stop: 1, expand: 0 });
        await page.act(() => { (page.doc.querySelector('[data-elanous-action="browser-widget-stop"]') as HTMLElement).click(); });
        check('Stop on the widget asks the chat to stop the turn (once)', stops, ['stop']);
      }

      // 4 · the turn ends: the line clears to the last step, Stop goes, «Worked for Ns».
      const done = [open, tool('c', 'desktop_browser_click', 'done', 4_000, 20_000, { selector: '#price' }),
        tool('s', 'desktop_browser_snapshot', 'done', 20_000, 58_000, {}, { url: 'https://shop.example/item', title: 'Item — Shop' })];
      {
        const page = await chatPage(message(done, { text: 'The item costs $12 (Item — Shop).', finalTextStart: 0 }));
        check('after the turn: «Used browser · last step» · no Stop · one small «What was done», with «Worked for 57s» inside', {
          live: page.doc.querySelector('[data-elanous-browser-widget]')?.getAttribute('data-live'),
          line: textOf(page.doc, '[data-elanous-browser-step]'),
          stop: page.doc.querySelectorAll('[data-elanous-action="browser-widget-stop"]').length,
          work: textOf(page.doc, 'summary'),
          worked: textOf(page.doc, '[data-elanous-worked-for]'),
        }, { live: 'false', line: 'Used browser · Read the page', stop: 0, work: 'What was done', worked: 'Worked for 57s' });

        // 6 · a click on the widget is the one way the side browser opens.
        await page.act(() => { (page.doc.querySelector('[data-elanous-action="browser-widget-open"]') as HTMLElement).click(); });
        check('click on the widget → one expand line (the desktop opens the side browser beside the chat)',
          expands(), [`${BROWSER_WIDGET_LINE}{"kind":"expand"}`]);

        // 7 · the desktop says its side browser is open (the event alone): the card shrinks to the one line; closed → the card.
        const side = async (open: boolean) => { await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:desktop-browser', { detail: { open } })); }); };
        const shape = () => page.doc.querySelector('[data-elanous-browser-widget]')?.getAttribute('data-elanous-browser-widget');
        await side(true);
        const opened = shape();
        await side(false);
        check('side browser open → the widget is one line · closed → the card again (from the event alone)', [opened, shape()], ['line', 'card']);
      }

      // 5 · a research turn through the REAL chat runtime (ACP updates in · only the ACP connection is faked): decidable from the
      //     chat alone — the found value, the pages read and every step — the browser opened 0 times.
      {
        const expandBefore = expandLines();
        const { runAcpForeignTurnObserver } = await import(RUNTIME) as { runAcpForeignTurnObserver: (acp: unknown, sessionId: string, h: Record<string, unknown>) => () => void };
        const handlers = new Set<(frame: unknown) => void>();
        const acp = { send: async () => null, on: (kind: string, cb: (frame: unknown) => void) => { if (kind === 'sessionUpdate') handlers.add(cb); return () => handlers.delete(cb); },
          onAny: () => () => {}, onRequest: () => () => {}, onState: () => () => {}, state: 'OPEN', close: () => {}, readyState: 1, ready: Promise.resolve('') };
        const emit = (update: Record<string, unknown>) => { for (const h of handlers) h({ kind: 'sessionUpdate', params: { sessionId: 's-research', update } }); };
        let blocks: Block[] = [];
        const dispose = runAcpForeignTurnObserver(acp, 's-research', { onPlaceholder: () => 'p1', onPartialBlocks: (_id: string, b: Block[]) => { blocks = b; }, idleFinalizeMs: 60_000 });
        const page1 = { url: 'https://shop.example/item', title: 'Item — Shop' };
        emit({ sessionUpdate: 'tool_call', toolCallId: 'o', title: 'desktop_browser_open', rawInput: { url: page1.url } });
        emit({ sessionUpdate: 'tool_call_update', toolCallId: 'o', status: 'completed', rawOutput: { output: `opened ${page1.url}`, structured: { ok: true, ...page1 } } });
        emit({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'desktop_browser_click', rawInput: { selector: '#price' } });
        emit({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed', rawOutput: { structured: { ok: true, ...page1 } } });
        emit({ sessionUpdate: 'tool_call', toolCallId: 's', title: 'desktop_browser_snapshot', rawInput: {} });
        emit({ sessionUpdate: 'tool_call_update', toolCallId: 's', status: 'completed', rawOutput: { structured: { ok: true, ...page1, text: 'Price $12' } } });
        emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The item costs $12 (Item — Shop).' } });
        dispose();
        const answer = blocks.filter((b) => b.kind === 'text').map((b) => String(b.text)).join('');
        const page = await chatPage(message(blocks, { text: answer, finalTextStart: 0 }));
        await page.act(() => { (page.doc.querySelector('[data-elanous-browser-meta]') as HTMLElement).click(); });
        check('research turn (real runtime): value in the answer · page facts · sources · step list — browser opened 0', {
          value: textOf(page.doc, '[data-elanous-message]').includes('$12'),
          title: textOf(page.doc, '[data-elanous-action="browser-widget-open"] .font-medium'),
          sources: [...page.doc.querySelectorAll('[data-elanous-browser-sources] a')].map((a) => a.getAttribute('href')),
          steps: [...page.doc.querySelectorAll('[data-elanous-browser-steps] li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim()),
          expand: expandLines() - expandBefore,
        }, {
          value: true, title: 'Item — Shop', sources: ['https://shop.example/item'],
          steps: ['1Open shop.examplehttps://shop.example/item', '2Click #pricehttps://shop.example/item', '3Read the pagehttps://shop.example/item'], expand: 0,
        });
      }

      // 8 · a sign-in wall: «Open browser to continue» — still no auto-open.
      {
        const before = expandLines();
        const page = await chatPage(message([tool('o', 'desktop_browser_open', 'done', 0, 1_000, { url: 'https://login.example/' },
          { url: 'https://login.example/', title: 'Sign in', handoff: 'Sign in, then press Done' })], { streaming: true }));
        check('sign-in wall: the widget highlights «Open browser to continue» · expand lines unchanged', {
          handoff: textOf(page.doc, '[data-elanous-browser-handoff]'),
          expand: expandLines() - before,
        }, { handoff: 'Sign in, then press DoneOpen browser to continue', expand: 0 });
      }
    } finally {
      for (const page of pages.reverse()) await page.close();
      console.log = realLog;
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
