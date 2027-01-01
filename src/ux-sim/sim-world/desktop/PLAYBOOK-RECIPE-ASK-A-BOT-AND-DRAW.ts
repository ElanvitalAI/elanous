// PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW — bots-ask-one and design-open-a-style on simulated Mac & Windows apps backed by real PWA components.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createDesignBoard } from '../../../design/design-model.js';
import { listDesignDirections } from '../../../design/design-directions.js';
import { createDesignStore } from '../../../design/design-store.js';
import { startInTheme } from '../../../design/theme-start.js';
import { PlaybookRunner, checkPlaybookFile, type StepEvent } from '../../../kit/test-playbooks/index.js';
import { createAppDriver } from '../../../kit/test-playbooks/drivers.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const AT = '2026-12-28T00:00:00.000Z';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

interface AppState {
  hasBot: boolean;
  hasSample: boolean;
  narrow: boolean;
  screen: 'chat' | 'design' | 'studio';
  typed: string;
  botChosen: boolean;
  sent: string;
  replied: boolean;
  pendingClickEl: string | null;
}

interface FakeEl {
  tagName: string;
  attrs: Record<string, string>;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  onClick?: () => void;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW',
  title: 'Two recipes: ask a bot in the chat, and open a style in the design',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../../');
    for (const id of ['bots-ask-one', 'design-open-a-style'] as const) {
      const checked = checkPlaybookFile(join(repoRoot, 'graphs/test-playbooks', `${id}.yaml`));
      if (!checked.ok) return simWorldFailure(`${id}: expected valid playbook, observed ${checked.issues.map(i => i.message).join('; ')}`);
      const machines = checked.playbook!.machines;
      if (!machines.includes('mac') || !machines.includes('windows')) return simWorldFailure(`${id}: expected mac and windows machines, observed ${machines.join(',')}`);
      const finalStep = checked.playbook!.steps.at(-1);
      if (finalStep?.shot !== true) return simWorldFailure(`${id}: expected screenshot on final step, observed ${finalStep ? `step ${finalStep.id} with shot=${String(finalStep.shot)}` : 'no final step'}`);
    }

    const { parseHTML } = requirePwa('linkedom') as { parseHTML: (html: string) => { window: Record<string, unknown> & { document: Document; HTMLElement: unknown; Node: typeof Node; Event: unknown; navigator: Navigator } } };
    const { createRoot } = requirePwa('react-dom/client') as { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };
    const { act, createElement } = requirePwa('react') as { act: (fn: () => void | Promise<void>) => Promise<void>; createElement: (c: unknown, p?: unknown, ...children: unknown[]) => unknown };
    const { DesignStudio } = await import('../../../../apps/pwa/src/components/design/DesignStudio.js');
    const { DesignHomeView } = await import('../../../../apps/pwa/src/components/design/DesignHome.js');
    const { DirectionCards } = await import('../../../../apps/pwa/src/components/design/DirectionCards.js');
    const { ChatMessageView } = await import('../../../../apps/pwa/src/components/chat/ChatMessage.js');
    const { studioDoor } = await import('../../../../apps/pwa/src/lib/design/studio-door.js');

    const kept = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event };
    const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true });
    const host = window.document.getElementById('root')!;
    const uiRoot = createRoot(host);

    const work = mkdtempSync(join(ctx.universeRoot, 'playbook-ask-draw-'));
    const direction = listDesignDirections()[0]!;
    const started = startInTheme(direction.label, { bg: direction.swatch.bg ?? '#ffffff', fg: direction.swatch.fg ?? direction.swatch.text, accent: direction.swatch.accent }, 'en', AT)!;
    const designClient = {
      fetchResponse: (path: string, init?: RequestInit) =>
        handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: work, repoSource: 'project' }) }),
    };
    const saveBoard = (withSample: boolean) => {
      const board = { ...createDesignBoard({ id: 'style-1', projectId: 'p', title: started.title, updatedAt: AT }), frames: withSample ? started.frames : [] };
      createDesignStore({ projectRoot: work }).saveBoard(board);
    };

    const renderScreen = async (state: AppState) => {
      if (state.screen === 'design') {
        await act(async () => {
          uiRoot.render(createElement(DesignHomeView, {
            lang: 'en', boards: [], reason: null,
            themes: createElement(DirectionCards, { untitled: true, available: [direction], declared: null, onStart: () => { state.screen = 'studio'; } }),
          }));
        });
      } else if (state.screen === 'studio') {
        saveBoard(state.hasSample);
        const door = studioDoor(designClient as never, 'style-1');
        const first = await door.look();
        await act(async () => { uiRoot.render(createElement(DesignStudio, { board: first!, door })); });
      } else if (state.screen === 'chat' && state.replied) {
        const replyText = `Atlas answers "${state.sent}": ready to help.`;
        await act(async () => {
          uiRoot.render(createElement(ChatMessageView, {
            message: { id: 'm-1', role: 'assistant', text: replyText, timestamp: Date.parse(AT), persona: { personaId: 'atlas', displayName: 'Atlas', avatarUrl: '', brandColor: '#2457d6' } },
          }));
        });
      } else {
        await act(async () => { uiRoot.render(null); });
      }
    };

    const state: AppState = { hasBot: true, hasSample: true, narrow: false, screen: 'chat', typed: '', botChosen: false, sent: '', replied: false, pendingClickEl: null };
    let botOptions = 0, styleOptions = 0, lastChatDomOk = false, lastStudioLeaveHref = '', lastStudioFrameCount = 0;

    const buildDom = (): { elements: FakeEl[]; bodyText: string; url: string } => {
      const w = state.narrow ? 390 : 1280;
      const h = state.narrow ? 844 : 800;
      const els: FakeEl[] = [];
      const add = (el: FakeEl) => { els.push(el); return el; };
      add({ tagName: 'BUTTON', attrs: { 'data-el': 'desktop.rail.design', role: 'button', 'aria-label': 'Design' }, text: 'Design', rect: { x: 8, y: 120, width: 44, height: 36 }, onClick: () => { state.screen = 'design'; } });

      if (state.screen === 'chat') {
        add({ tagName: 'TEXTAREA', attrs: { role: 'textbox', 'aria-label': 'Message Elanous · :help for commands' }, text: state.typed, rect: { x: 24, y: h - 90, width: w - 48, height: 48 } });
        if (state.typed.includes('@') && state.hasBot) {
          add({ tagName: 'BUTTON', attrs: { 'data-el': 'chat.bot.option', role: 'button' }, text: 'Atlas', rect: { x: 24, y: h - 140, width: 200, height: 40 }, onClick: () => { state.botChosen = true; state.typed = ''; } });
        }
        if (state.botChosen) {
          add({ tagName: 'BUTTON', attrs: { role: 'button', 'aria-label': 'Remove bot recipient' }, text: '@Atlas', rect: { x: 24, y: h - 120, width: 120, height: 28 } });
        }
        if (state.replied) {
          const msgEl = host.querySelector('[data-elanous-message="assistant"]');
          const botEl = msgEl?.querySelector('[data-el="chat.answer.bot"]');
          const ansEl = msgEl?.querySelector('[data-chat-answer]');
          lastChatDomOk = !!(msgEl && botEl && ansEl && (botEl.compareDocumentPosition(ansEl) & 4));
          if (botEl) add({ tagName: 'DIV', attrs: { 'data-el': 'chat.answer.bot' }, text: botEl.textContent ?? '', rect: { x: 24, y: 80, width: 160, height: 20 } });
          if (ansEl) add({ tagName: 'DIV', attrs: { 'data-chat-answer': '' }, text: ansEl.textContent ?? '', rect: { x: 24, y: 108, width: w - 48, height: 40 } });
        }
      } else if (state.screen === 'design') {
        const homeEl = host.querySelector('[data-el="design.home"]');
        const startEl = host.querySelector('[data-el="design.home.themes.start"]');
        if (homeEl) add({ tagName: 'DIV', attrs: { 'data-el': 'design.home' }, text: 'Design', rect: { x: 60, y: 20, width: w - 80, height: h - 40 } });
        if (startEl) add({ tagName: 'BUTTON', attrs: { 'data-el': 'design.home.themes.start', role: 'button', 'aria-label': startEl.getAttribute('aria-label') ?? '' }, text: startEl.textContent ?? '', rect: { x: 80, y: 180, width: 160, height: 32 }, onClick: () => { state.screen = 'studio'; } });
      } else if (state.screen === 'studio') {
        const leaveEl = host.querySelector('[data-el="design.studio.leave"]');
        const titleEl = host.querySelector('[data-el="design.studio.title"]');
        const colourEl = host.querySelector('[data-el="design.studio.colour"]');
        const frameEls = [...host.querySelectorAll('[data-el="design.studio.frame"]')];
        lastStudioLeaveHref = leaveEl?.getAttribute('href') ?? '';
        lastStudioFrameCount = frameEls.length;
        if (leaveEl) add({ tagName: 'A', attrs: { 'data-el': 'design.studio.leave', role: 'link', href: lastStudioLeaveHref, 'aria-label': leaveEl.getAttribute('aria-label') ?? '' }, text: leaveEl.textContent ?? '←', rect: { x: 16, y: 12, width: 32, height: 28 }, onClick: () => { if (lastStudioLeaveHref === '/design') state.screen = 'design'; } });
        if (titleEl) add({ tagName: 'H1', attrs: { 'data-el': 'design.studio.title' }, text: titleEl.textContent ?? '', rect: { x: 56, y: 12, width: 180, height: 28 } });
        if (colourEl) add({ tagName: 'BUTTON', attrs: { 'data-el': 'design.studio.colour', role: 'button', 'aria-label': colourEl.getAttribute('aria-label') ?? '' }, text: colourEl.textContent || (colourEl.getAttribute('aria-label') ?? ''), rect: { x: w - 220, y: 120, width: 180, height: 32 } });
        frameEls.forEach((f, i) => add({ tagName: 'SECTION', attrs: { 'data-el': 'design.studio.frame', 'aria-label': f.getAttribute('aria-label') ?? '' }, text: f.textContent || (f.getAttribute('aria-label') ?? ''), rect: { x: 80 + i * 240, y: 80, width: 220, height: 320 } }));
      }
      const bodyText = [state.sent, ...els.map(e => e.text)].filter(Boolean).join(' ');
      return { elements: els, bodyText, url: `http://stand-in.test/${state.screen}` };
    };

    const server = Bun.serve({
      port: 0,
      fetch(request, srv) {
        const url = new URL(request.url);
        if (url.pathname === '/json/list') return Response.json([{ type: 'page', url: `http://stand-in.test/${state.screen}`, webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/page/1` }]);
        if (url.pathname === '/devtools/page/1' && srv.upgrade(request)) return undefined;
        return new Response('<html><body>stand-in</body></html>', { headers: { 'content-type': 'text/html' } });
      },
      websocket: {
        open() {},
        async message(ws, raw) {
          const msg = JSON.parse(String(raw)) as { id: number; method: string; params?: Record<string, unknown> };
          let value: unknown = null;
          if (msg.method === 'Runtime.evaluate') {
            const expr = String(msg.params?.expression ?? '');
            const dom = buildDom();
            botOptions = Math.max(botOptions, dom.elements.filter(el => el.attrs['data-el'] === 'chat.bot.option').length);
            styleOptions = Math.max(styleOptions, dom.elements.filter(el => el.attrs['data-el'] === 'design.home.themes.start').length);
            const wrapped = dom.elements.map(el => ({
              tagName: el.tagName, innerText: el.text, textContent: el.text,
              getAttribute: (k: string) => el.attrs[k] ?? null,
              hasAttribute: (k: string) => Object.prototype.hasOwnProperty.call(el.attrs, k),
              getBoundingClientRect: () => ({ ...el.rect, left: el.rect.x, top: el.rect.y, right: el.rect.x + el.rect.width, bottom: el.rect.y + el.rect.height }),
              scrollIntoView: () => {}, focus: () => {}, contains: () => false,
            }));
            const doc = {
              body: { innerText: dom.bodyText, textContent: dom.bodyText },
              querySelectorAll: () => wrapped,
              elementFromPoint: (x: number, y: number) => {
                const hit = [...wrapped].reverse().find(n => { const r = n.getBoundingClientRect(); return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height; });
                if (hit) state.pendingClickEl = hit.getAttribute('data-el');
                return hit ?? null;
              },
            };
            value = runInNewContext(expr, { document: doc, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), location: { href: dom.url } });
          } else if (msg.method === 'Input.insertText') {
            state.typed += String(msg.params?.text ?? '');
            value = { ok: true };
          } else if (msg.method === 'Input.dispatchMouseEvent' && msg.params?.type === 'mouseReleased') {
            const dom = buildDom();
            dom.elements.find(e => e.attrs['data-el'] === state.pendingClickEl)?.onClick?.();
            state.pendingClickEl = null;
            await renderScreen(state);
            value = { ok: true };
          } else if (msg.method === 'Input.dispatchKeyEvent' && msg.params?.type === 'keyUp' && msg.params?.key === 'Enter') {
            state.sent = state.typed;
            state.typed = '';
            state.replied = state.botChosen;
            await renderScreen(state);
            value = { ok: true };
          } else if (msg.method === 'Page.captureScreenshot') {
            value = { data: PNG_B64 };
          }
          ws.send(JSON.stringify({ id: msg.id, result: msg.method === 'Page.captureScreenshot' ? value : { result: { type: typeof value, value } } }));
        },
      },
    });

    const reset = async (next: Pick<AppState, 'hasBot' | 'hasSample' | 'narrow'>) => {
      Object.assign(state, { ...next, screen: 'chat', typed: '', botChosen: false, sent: '', replied: false, pendingClickEl: null });
      botOptions = 0; styleOptions = 0; lastChatDomOk = false; lastStudioLeaveHref = ''; lastStudioFrameCount = 0;
      await renderScreen(state);
    };

    try {
      const runWith = (kind: 'mac' | 'windows', stateDir: string) => {
        const machine = { id: `sim-${kind}`, kind, processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat', 'design'], snapshot: 'clean', owner: 'SIM' };
        return new PlaybookRunner({
          root: repoRoot, stateRoot: join(work, stateDir), by: 'SIM',
          drivers: { app: createAppDriver({ port: server.port!, timeoutMs: 3_000 }) },
          startApp: () => ({ pid: 8100, debugPort: server.port!, stop: () => {} }),
          commit: 'abcdef1', acquireMachine: () => ({ row: machine, reason: 'sim', lease: {} }), releaseMachine: () => {},
        });
      };
      const readSteps = (runner: PlaybookRunner, runId: string) => readFileSync(join(runner.runsRoot, runId, 'steps.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as StepEvent);

      for (const kind of ['mac', 'windows'] as const) {
        await reset({ hasBot: true, hasSample: true, narrow: false });
        const runner = runWith(kind, `ok-${kind}`);
        const botRun = await runner.run('bots-ask-one');
        if (botRun.state !== 'ok') return simWorldFailure(`${kind} bots-ask-one: expected ok, observed ${botRun.state} (${botRun.first_wrong?.step}: ${botRun.first_wrong?.says})`);
        const botSteps = readSteps(runner, botRun.id);
        const answerStep = botSteps.find(s => s.step === 'answer')?.seen as { visible?: { text?: string; box?: { y?: number } } } | undefined;
        const namedStep = botSteps.find(s => s.step === 'named');
        const namedSeen = namedStep?.seen as { visible?: { text?: string; box?: { y?: number } } } | undefined;
        assert.deepEqual([lastChatDomOk, (answerStep?.visible?.box?.y ?? 0) > (namedSeen?.visible?.box?.y ?? 999), String(namedSeen?.visible?.text ?? '').includes('Atlas'), String(answerStep?.visible?.text ?? '').includes('What can you do?')], [true, true, true, true]);
        assert.equal(namedStep?.picture, 'named.png');
        assert(existsSync(join(runner.runsRoot, botRun.id, 'shots', 'named.png')));

        const botOptionCount = botOptions;
        await reset({ hasBot: true, hasSample: true, narrow: false });
        const designRun = await runner.run('design-open-a-style');
        if (designRun.state !== 'ok') return simWorldFailure(`${kind} design-open-a-style: expected ok, observed ${designRun.state} (${designRun.first_wrong?.step}: ${designRun.first_wrong?.says})`);
        const designSteps = readSteps(runner, designRun.id);
        const backStep = designSteps.find(s => s.step === 'back');
        const seen = (id: string) => designSteps.find(s => s.step === id)?.seen as { visible?: { text?: string; mark?: string }; url?: string } | undefined;
        assert.deepEqual([seen('open-style')?.visible?.text, seen('colours')?.visible?.mark, seen('sample')?.visible?.mark, lastStudioFrameCount, lastStudioLeaveHref, seen('design')?.url, seen('back')?.url, seen('back')?.visible?.mark], [direction.label, 'design.studio.colour', 'design.studio.frame', started.frames.length, '/design', 'http://stand-in.test/design', 'http://stand-in.test/design', 'design.home']);
        assert.deepEqual([botRun.state, designRun.state, botOptionCount, styleOptions], ['ok', 'ok', 1, 1]);
        assert.equal(backStep?.picture, 'back.png');
        assert(existsSync(join(runner.runsRoot, designRun.id, 'shots', 'back.png')));
      }

      await reset({ hasBot: false, hasSample: true, narrow: false });
      const noBotRun = await runWith('mac', 'no-bot').run('bots-ask-one');
      if (noBotRun.state !== 'wrong' || noBotRun.first_wrong?.step !== 'at') {
        return simWorldFailure(`no-bot: expected wrong at step "at", observed ${noBotRun.state} (${noBotRun.first_wrong?.step ?? 'none'})`);
      }

      await reset({ hasBot: true, hasSample: false, narrow: false });
      const noSampleRun = await runWith('windows', 'no-sample').run('design-open-a-style');
      if (noSampleRun.state !== 'wrong' || noSampleRun.first_wrong?.step !== 'sample') {
        return simWorldFailure(`no-sample: expected wrong at step "sample", observed ${noSampleRun.state} (${noSampleRun.first_wrong?.step ?? 'none'})`);
      }

      await reset({ hasBot: true, hasSample: true, narrow: true });
      const narrowRunner = runWith('mac', 'narrow');
      const narrowBot = await narrowRunner.run('bots-ask-one');
      const narrowOpen = readSteps(narrowRunner, narrowBot.id).find(s => s.step === 'open')?.seen as { visible?: { box?: { width?: number } } } | undefined;
      await reset({ hasBot: true, hasSample: true, narrow: true });
      const narrowDesign = await narrowRunner.run('design-open-a-style');
      assert.deepEqual([narrowOpen?.visible?.box?.width, narrowBot.state, narrowDesign.state], [342, 'ok', 'ok']);

      ctx.recorder.event('desktop.playbook-recipes-ask-bot-and-draw', {
        mac: 'ok', windows: 'ok', noBotFailStep: noBotRun.first_wrong.step, noSampleFailStep: noSampleRun.first_wrong.step,
        narrow: 'ok', realDevice: 'not-measured', visualAesthetics: 'not-measured',
      });
      return { ok: true };
    } finally {
      server.stop(true);
      await act(async () => { uiRoot.unmount(); });
      Object.assign(globalThis, kept);
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
