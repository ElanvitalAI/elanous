import { createRequire } from 'node:module';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { renderPwa, type RenderedPage } from '../desktop/overview-render.js';
import type { SimWorldScenario } from '../types.js';
import { exerciseConvene } from './chat-convene.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'chat-convene-simple-mode',
  title: 'One project chat answers a lookup, stays a chat while a weekly report is made, and opens the stage on a press',
  async run(ctx) {
    const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: Record<string, unknown>) => unknown };
    const messageModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
    const { ChatMessageView } = await import(messageModule);
    const direct = 'Robotics has one delayed task. [Context index](/context/CONTEXT-INDEX.md)\n\n```csv\nTask,Status\nRB-B,Delayed\n```';
    const message = (id: string, role: 'user' | 'assistant', text: string, blocks: unknown[] = []) =>
      createElement(ChatMessageView, { key: id, message: { id, text, blocks, role, timestamp: 0, finalTextStart: 0 }, minimal: true });
    const lookup = [message('lookup-question', 'user', 'Show delayed robotics tasks.'), message('lookup', 'assistant', direct)];
    const reportRequest = 'Make this week’s R&D report and list what I must decide.';

    let page: RenderedPage | undefined;
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    const stage = '[data-elanous-elan-stage]';
    const answer = '[data-elanous-sheet]';
    try {
      await exerciseConvene(ctx.universeRoot, false, {
        mission: reportRequest,
        async before(_projectId, store) {
          page = await renderPwa('../../../../apps/pwa/src/components/chat/ElanStage.tsx', 'ElanStage', async (path, _method, _body, signal) => {
            const url = new URL(path, 'http://device');
            const after = Number(url.searchParams.get('after'));
            const wait = Number(url.searchParams.get('waitMs'));
            if (url.pathname === '/v1/work/stage-policy') return { policy: elanStagePolicy(workCanvasPolicy()) };
            if (url.pathname === '/v1/organs') {
              if (url.searchParams.has('after')) await store.waitList?.(after, wait, signal ?? undefined);
              return { organs: store.list(), version: store.version?.() };
            }
            const ref = url.pathname.match(/^\/v1\/organs\/([^/]+)\/events$/)?.[1];
            if (ref) return store.wait(ref, after, wait, signal ?? undefined);
            throw new Error(`Unexpected request: ${path}`);
          }, { children: lookup }, {
            sessionId: 'fixture-session', userAgent: 'Mozilla/5.0 Elanous/0.4.6 Electron/39.0.0',
          });
          if (page.doc.querySelector(stage) || lines.some(line => line.startsWith('elanous-stage-link '))
            || !page.doc.querySelector('[data-elanous-sheet]') || !page.doc.querySelector('a[href="/context/CONTEXT-INDEX.md"]')) {
            throw new Error('The lookup must show its sheet and source with the stage closed');
          }
          ctx.recorder.event('chat.lookup', { sheet: true, source: true, stage: false });
        },
        async formed(blocks) {
          if (!page?.update) throw new Error('Expected the same project chat');
          const run = blocks[0];
          if (run?.kind !== 'organ_run') throw new Error('Expected a run receipt');
          const children = [...lookup, message('report-question', 'user', reportRequest), message('weekly-report', 'assistant', '', blocks)];
          await page.update({ children });
          if (page.doc.querySelector(stage) || !page.doc.querySelector(answer)) throw new Error('The weekly report must leave the chat a chat');
          await page.update({ organ: run.receipt.stageRef, children });
          for (let i = 0; i < 100 && !page.doc.querySelector(stage); i++) await page.act(() => new Promise(resolve => setTimeout(resolve, 10))); // source: at most a second for one read of the lines
          if (page.doc.querySelector(stage)?.getAttribute('data-elanous-elan-stage') !== run.receipt.stageRef || !page.doc.querySelector(answer)) throw new Error('«Show» must open the stage of this run, with the conversation in it');
          await page.update({ children });
          if (page.doc.querySelector(stage) || !page.doc.querySelector(answer)) throw new Error('«Back to the chat» must close the stage');
          ctx.recorder.event('chat.weekly-report', { openedByItself: false, openedOnPress: true });
        },
      });
      return { ok: true };
    } finally {
      try { await page?.close(); } finally { console.log = originalLog; }
    }
  },
}];
