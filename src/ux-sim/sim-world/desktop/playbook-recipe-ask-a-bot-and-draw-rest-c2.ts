// PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW-REST-C2 — opening a style shows its name, colours and sample,
// and the back action returns to the exact screen or context (project, space, room, or default Design home) from which it began.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { startInTheme } from '../../../design/theme-start.js';
import { PlaybookRunner, checkPlaybookFile, type StepEvent } from '../../../kit/test-playbooks/index.js';
import { createAppDriver } from '../../../kit/test-playbooks/drivers.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const AT = '2026-12-30T00:00:00.000Z';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

interface FakeEl {
  tagName: string;
  attrs: Record<string, string>;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  onClick?: () => void;
}

interface RecipeState {
  screen: 'chat' | 'design' | 'studio';
  originPath: string;
  currentPath: string;
  pendingClickEl: string | null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW-REST-C2',
  title: 'The opened style shows name, colours and a sample, and the way back leads to where it began',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../../');
    // E1: Both playbooks from PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW remain valid on mac & windows with final screenshot.
    for (const id of ['bots-ask-one', 'design-open-a-style'] as const) {
      const checked = checkPlaybookFile(join(repoRoot, 'graphs/test-playbooks', `${id}.yaml`));
      if (!checked.ok) return simWorldFailure(`${id}: expected valid playbook, observed ${checked.issues.map(i => i.message).join('; ')}`);
      const machines = checked.playbook!.machines;
      if (!machines.includes('mac') || !machines.includes('windows')) return simWorldFailure(`${id}: expected mac and windows machines, observed ${machines.join(',')}`);
      if (checked.playbook!.steps.at(-1)?.shot !== true) return simWorldFailure(`${id}: expected screenshot on final step`);
    }

    const { parseHTML } = requirePwa('linkedom') as { parseHTML: (html: string) => { window: Record<string, unknown> & { document: Document; HTMLElement: unknown; Node: typeof Node; Event: typeof Event; navigator: Navigator } } };
    const { createRoot } = requirePwa('react-dom/client') as { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };
    const { act, createElement } = requirePwa('react') as { act: (fn: () => void | Promise<void>) => Promise<void>; createElement: (c: unknown, p?: unknown, ...children: unknown[]) => unknown };
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { StudioOf } = await import('../../../../apps/pwa/src/components/design/StudioOf.js');
    const { DesignStudio } = await import('../../../../apps/pwa/src/components/design/DesignStudio.js');
    const { DesignHomeView } = await import('../../../../apps/pwa/src/components/design/DesignHome.js');
    const { DirectionCards } = await import('../../../../apps/pwa/src/components/design/DirectionCards.js');
    const { designStudioHref } = await import('../../../../apps/pwa/src/lib/design/design-boards-client.js');
    const { studioDoor } = await import('../../../../apps/pwa/src/lib/design/studio-door.js');

    const kept = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      HTMLElement: globalThis.HTMLElement,
      Node: globalThis.Node,
      Event: globalThis.Event,
      location: globalThis.location,
      localStorage: globalThis.localStorage,
    };
    const storeMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, v); },
      removeItem: (k: string) => { storeMap.delete(k); },
      clear: () => { storeMap.clear(); },
    };
    const locationBox = { search: '' };
    const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    Object.assign(globalThis, {
      window,
      document: window.document,
      HTMLElement: window.HTMLElement,
      Node: window.Node,
      Event: window.Event,
      navigator: window.navigator,
      location: locationBox,
      localStorage: fakeStorage,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    Object.defineProperty(globalThis.navigator, 'language', { value: 'en-US', configurable: true });
    const host = window.document.getElementById('root')!;
    const uiRoot = createRoot(host);

    const work = mkdtempSync(join(ctx.universeRoot, 'playbook-ask-draw-c2-'));
    const alphaRoot = mkdtempSync(join(work, 'proj-alpha-'));
    const defaultRoot = mkdtempSync(join(work, 'proj-default-'));

    // Synthetic input (U1): known style direction with explicit literal swatch colours.
    const syntheticDirection = {
      id: 'nordic-ink',
      label: 'Nordic Ink',
      mood: 'light ground · saturated, high-contrast accents',
      isDark: false,
      isPastel: false,
      swatch: { bg: '#f8fafc', fg: '#0f172a', text: '#0f172a', accent: '#2563eb', muted: '#94a3b8' },
      source: 'design-system' as const,
    };
    const started = startInTheme('Nordic Ink', { bg: '#f8fafc', fg: '#0f172a', accent: '#2563eb' }, 'en', AT)!;
    const saveStyleBoard = (rootDir: string, id: string, projectId: string, withSample: boolean) => {
      const board = { ...createDesignBoard({ id, projectId, title: started.title, updatedAt: AT }), frames: withSample ? started.frames : [] };
      createDesignStore({ projectRoot: rootDir }).saveBoard(board);
    };
    saveStyleBoard(alphaRoot, 'style-c2', 'alpha-proj', true);
    saveStyleBoard(defaultRoot, 'style-default', 'default-proj', true);

    const designClient = {
      fetchResponse: (path: string, init?: RequestInit) => {
        const parsed = new URL(`http://x${path}`);
        return handleDesignBoards(new Request(`http://x${path}`, init), parsed.pathname, {
          resolveRepository: () => ({ repoRoot: defaultRoot, repoSource: 'project' }),
          projectFolder: (id: string) => (id === 'alpha-proj' ? alphaRoot : null),
        });
      },
    };
    const wait = async (ms = 35) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
    const clickEl = async (el: Element) => {
      await act(async () => { el.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })); });
      await wait();
    };

    let server: ReturnType<typeof Bun.serve> | null = null;
    try {
      // 1. C1 + U1: Open style from project-scoped Design home (/design?project=alpha-proj) through DesignStudioPage -> StudioOf -> DesignStudio.
      locationBox.search = '?project=alpha-proj';
      const studioHref = designStudioHref('style-c2');
      if (studioHref !== '/design/studio?board=style-c2&project=alpha-proj') {
        return simWorldFailure(`designStudioHref expected "/design/studio?board=style-c2&project=alpha-proj", observed "${studioHref}"`);
      }

      locationBox.search = '?board=style-c2&project=alpha-proj';
      await act(async () => {
        uiRoot.render(
          createElement(
            DaemonContext.Provider,
            { value: { client: designClient } as never },
            createElement(StudioOf, { id: 'style-c2', project: 'alpha-proj' }),
          ),
        );
      });
      await wait(60);

      // Check 1a: Name
      const titleText = host.querySelector('[data-el="design.studio.title"]')?.textContent?.trim() ?? '';
      if (titleText !== 'Nordic Ink') {
        return simWorldFailure(`opened style name: expected "Nordic Ink", observed "${titleText}" (host="${(host.textContent ?? '').slice(0, 160)}")`);
      }

      // Check 1b: Sample (2 frames with rendered SVG visual samples)
      const frames = [...host.querySelectorAll('[data-el="design.studio.frame"]')];
      const frameTitles = frames.map(f => f.getAttribute('aria-label') ?? '');
      const svgCount = frames.filter(f => f.querySelector('svg') !== null).length;
      if (frames.length !== 2 || svgCount !== 2 || frameTitles[0] !== 'Phone screen' || frameTitles[1] !== 'Wide screen') {
        return simWorldFailure(`opened style sample: expected 2 SVG frames ["Phone screen","Wide screen"], observed count=${frames.length}, svgs=${svgCount}, titles=${JSON.stringify(frameTitles)}`);
      }

      // Check 1c: Colours (swatch visible + clicking reveals style palette colours on this board)
      const colourBtn = host.querySelector('[data-el="design.studio.colour"]');
      if (!colourBtn) return simWorldFailure('opened style colours: expected [data-el="design.studio.colour"] to be rendered');
      const bgStyle = (colourBtn.getAttribute('style') ?? '').toLowerCase();
      if (!bgStyle.includes('#f8fafc') && !bgStyle.includes('rgb(248, 250, 252)')) {
        return simWorldFailure(`opened style background swatch: expected #f8fafc, observed style="${bgStyle}"`);
      }
      await clickEl(colourBtn);
      const panelColours = [...host.querySelectorAll('[data-el="design.colour"] [data-colour]')].map(el => (el.getAttribute('data-colour') ?? '').toLowerCase());
      for (const expectedHex of ['#f8fafc', '#0f172a', '#2563eb']) {
        if (!panelColours.includes(expectedHex)) {
          return simWorldFailure(`opened style board colours: expected ${expectedHex} in ColourPanel, observed ${JSON.stringify(panelColours.slice(0, 12))}`);
        }
      }

      // Check 1d: Way back returns to originating project context (/design?project=alpha-proj)
      const leaveHrefAlpha = host.querySelector('[data-el="design.studio.leave"]')?.getAttribute('href') ?? '';
      if (leaveHrefAlpha !== '/design?project=alpha-proj') {
        return simWorldFailure(`back action from project-scoped style: expected href "/design?project=alpha-proj", observed "${leaveHrefAlpha}"`);
      }

      // 2. Active space + project context preserved on back link
      fakeStorage.setItem('elanous.active-space', 'acme-space');
      await act(async () => {
        uiRoot.render(
          createElement(
            DaemonContext.Provider,
            { value: { client: designClient } as never },
            createElement(StudioOf, { id: 'style-c2', project: 'alpha-proj' }),
          ),
        );
      });
      await wait(40);
      const leaveHrefSpace = host.querySelector('[data-el="design.studio.leave"]')?.getAttribute('href') ?? '';
      fakeStorage.removeItem('elanous.active-space');
      if (leaveHrefSpace !== '/design?project=alpha-proj&space=acme-space') {
        return simWorldFailure(`back action with active space: expected "/design?project=alpha-proj&space=acme-space", observed "${leaveHrefSpace}"`);
      }

      // 3. Room / custom context: StudioOf with leave callback returns to that context
      let returnedToRoom = 0;
      await act(async () => {
        uiRoot.render(
          createElement(
            DaemonContext.Provider,
            { value: { client: designClient } as never },
            createElement(StudioOf, { id: 'style-c2', project: 'alpha-proj', leave: { go: () => { returnedToRoom += 1; }, words: 'Back to the room' } }),
          ),
        );
      });
      await wait(60);
      const roomLeaveBtn = host.querySelector('[data-el="design.studio.leave"]');
      if (!roomLeaveBtn || roomLeaveBtn.tagName !== 'BUTTON' || roomLeaveBtn.getAttribute('aria-label') !== 'Back to the room') {
        return simWorldFailure(`room context leave control: expected button "Back to the room", observed ${roomLeaveBtn?.tagName ?? 'null'} (${roomLeaveBtn?.getAttribute('aria-label') ?? ''})`);
      }
      await clickEl(roomLeaveBtn);
      if (returnedToRoom !== 1) {
        return simWorldFailure(`room context leave click: expected 1 return call, observed ${returnedToRoom}`);
      }

      // 4. Error/missing board failure path: failure is not success, and back link still preserves project context
      await act(async () => {
        uiRoot.render(
          createElement(
            DaemonContext.Provider,
            { value: { client: designClient } as never },
            createElement(StudioOf, { id: 'missing-board', project: 'alpha-proj' }),
          ),
        );
      });
      await wait(60);
      const lostText = host.textContent ?? '';
      const lostLeaveHref = host.querySelector('[data-el="design.studio.leave"]')?.getAttribute('href') ?? '';
      if (!lostText.includes('This board could not be opened.') || lostLeaveHref !== '/design?project=alpha-proj') {
        return simWorldFailure(`missing board fallback: expected error text + "/design?project=alpha-proj", observed text="${lostText}" href="${lostLeaveHref}"`);
      }

      // 5. Empty sample failure path: 0 frames shows empty state, not a false sample
      saveStyleBoard(alphaRoot, 'style-empty', 'alpha-proj', false);
      const emptyDoor = studioDoor(designClient as never, 'style-empty', 'alpha-proj');
      const emptyBoard = await emptyDoor.look();
      await act(async () => { uiRoot.render(createElement(DesignStudio, { board: emptyBoard!, door: emptyDoor, leaveHref: '/design?project=alpha-proj' })); });
      if (host.querySelectorAll('[data-el="design.studio.frame"]').length !== 0 || !(host.textContent ?? '').includes('An empty board.')) {
        return simWorldFailure('empty sample board: expected 0 frames and empty-board notice');
      }

      // 6. Full PlaybookRunner end-to-end on mac & windows for both project-scoped (C1) and default no-project (E1 pinned)
      const state: RecipeState = { screen: 'chat', originPath: '/design?project=alpha-proj', currentPath: '/chat', pendingClickEl: null };
      let lastStudioLeaveHref = '';

      const renderScreen = async () => {
        if (state.screen === 'design') {
          locationBox.search = state.originPath.includes('?') ? `?${state.originPath.split('?')[1]}` : '';
          await act(async () => {
            uiRoot.render(createElement(DesignHomeView, {
              lang: 'en', boards: [], reason: null,
              themes: createElement(DirectionCards, { untitled: true, available: [syntheticDirection], declared: null, pendingId: null, onStart: () => { state.screen = 'studio'; } }),
            }));
          });
        } else if (state.screen === 'studio') {
          const isAlpha = state.originPath.includes('project=alpha-proj');
          const searchStr = isAlpha ? 'board=style-c2&project=alpha-proj' : 'board=style-default';
          locationBox.search = `?${searchStr}`;
          state.currentPath = `/design/studio?${searchStr}`;
          await act(async () => {
            uiRoot.render(
              createElement(
                DaemonContext.Provider,
                { value: { client: designClient } as never },
                createElement(StudioOf, isAlpha ? { id: 'style-c2', project: 'alpha-proj' } : { id: 'style-default' }),
              ),
            );
          });
          await wait(50);
        } else {
          locationBox.search = '';
          await act(async () => { uiRoot.render(null); });
        }
      };

      const buildDom = (): { elements: FakeEl[]; bodyText: string; url: string } => {
        const els: FakeEl[] = [];
        const add = (el: FakeEl) => { els.push(el); return el; };
        add({
          tagName: 'BUTTON',
          attrs: { 'data-el': 'desktop.rail.design', role: 'button', 'aria-label': 'Design' },
          text: 'Design',
          rect: { x: 8, y: 120, width: 44, height: 36 },
          onClick: () => { state.screen = 'design'; state.currentPath = state.originPath; },
        });
        if (state.screen === 'design') {
          const homeEl = host.querySelector('[data-el="design.home"]');
          const startEl = host.querySelector('[data-el="design.home.themes.start"]');
          if (homeEl) add({ tagName: 'DIV', attrs: { 'data-el': 'design.home' }, text: 'Design', rect: { x: 60, y: 20, width: 1200, height: 760 } });
          if (startEl) add({ tagName: 'BUTTON', attrs: { 'data-el': 'design.home.themes.start', role: 'button', 'aria-label': startEl.getAttribute('aria-label') ?? '' }, text: startEl.textContent ?? '', rect: { x: 80, y: 180, width: 160, height: 32 }, onClick: () => { state.screen = 'studio'; } });
        } else if (state.screen === 'studio') {
          const leaveEl = host.querySelector('[data-el="design.studio.leave"]');
          const titleEl = host.querySelector('[data-el="design.studio.title"]');
          const colourEl = host.querySelector('[data-el="design.studio.colour"]');
          const frameEls = [...host.querySelectorAll('[data-el="design.studio.frame"]')];
          lastStudioLeaveHref = leaveEl?.getAttribute('href') ?? '';
          if (leaveEl) {
            add({
              tagName: 'A',
              attrs: { 'data-el': 'design.studio.leave', role: 'link', href: lastStudioLeaveHref, 'aria-label': leaveEl.getAttribute('aria-label') ?? '' },
              text: leaveEl.textContent ?? '←',
              rect: { x: 16, y: 12, width: 32, height: 28 },
              onClick: () => {
                // Follow the real rendered href: returns to design screen only when href starts with /design, preserving its exact URL.
                if (lastStudioLeaveHref.startsWith('/design')) {
                  state.screen = 'design';
                  state.currentPath = lastStudioLeaveHref;
                }
              },
            });
          }
          if (titleEl) add({ tagName: 'H1', attrs: { 'data-el': 'design.studio.title' }, text: titleEl.textContent ?? '', rect: { x: 56, y: 12, width: 180, height: 28 } });
          if (colourEl) add({ tagName: 'BUTTON', attrs: { 'data-el': 'design.studio.colour', role: 'button', 'aria-label': colourEl.getAttribute('aria-label') ?? '' }, text: colourEl.textContent || (colourEl.getAttribute('aria-label') ?? ''), rect: { x: 1060, y: 120, width: 180, height: 32 } });
          frameEls.forEach((f, i) => add({ tagName: 'SECTION', attrs: { 'data-el': 'design.studio.frame', 'aria-label': f.getAttribute('aria-label') ?? '' }, text: f.textContent || (f.getAttribute('aria-label') ?? ''), rect: { x: 80 + i * 240, y: 80, width: 220, height: 320 } }));
        }
        return { elements: els, bodyText: els.map(e => e.text).filter(Boolean).join(' '), url: `http://stand-in.test${state.currentPath}` };
      };

      server = Bun.serve({
        port: 0,
        fetch(request, srv) {
          const url = new URL(request.url);
          if (url.pathname === '/json/list') return Response.json([{ type: 'page', url: `http://stand-in.test${state.currentPath}`, webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/page/1` }]);
          if (url.pathname === '/devtools/page/1' && srv.upgrade(request, { data: {} })) return undefined;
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
              value = runInNewContext(expr, { document: doc, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), location: { href: dom.url }, window: { innerWidth: 1280, innerHeight: 800 } });
            } else if (msg.method === 'Input.dispatchMouseEvent') {
              const { type, x, y } = (msg.params ?? {}) as { type?: string; x?: number; y?: number };
              const dom = buildDom();
              const hit = [...dom.elements].reverse().find(el => (x ?? -1) >= el.rect.x && (x ?? -1) <= el.rect.x + el.rect.width && (y ?? -1) >= el.rect.y && (y ?? -1) <= el.rect.y + el.rect.height);
              if (type === 'mousePressed' && hit) state.pendingClickEl = hit.attrs['data-el'] ?? null;
              if (type === 'mouseReleased') {
                const targetEl = dom.elements.find(e => e.attrs['data-el'] === state.pendingClickEl) ?? hit;
                state.pendingClickEl = null;
                targetEl?.onClick?.();
                await renderScreen();
              }
              value = { ok: true };
            } else if (msg.method === 'Page.captureScreenshot') {
              value = { data: PNG_B64 };
            }
            ws.send(JSON.stringify({ id: msg.id, result: msg.method === 'Page.captureScreenshot' ? value : { result: { type: typeof value, value } } }));
          },
        },
      });

      const readSteps = (runner: PlaybookRunner, runId: string) => readFileSync(join(runner.runsRoot, runId, 'steps.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as StepEvent);
      for (const [label, originPath] of [['project-scoped', '/design?project=alpha-proj'], ['default-home', '/design']] as const) {
        for (const kind of ['mac', 'windows'] as const) {
          state.screen = 'chat';
          state.originPath = originPath;
          state.currentPath = '/chat';
          state.pendingClickEl = null;
          lastStudioLeaveHref = '';
          await renderScreen();
          const machine = { id: `sim-${kind}`, kind, processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat', 'design'], snapshot: 'clean', owner: 'SIM' };
          const runner = new PlaybookRunner({
            root: repoRoot,
            stateRoot: join(work, `runs-${label}-${kind}`),
            by: 'SIM',
            drivers: { app: createAppDriver({ port: server.port!, timeoutMs: 3_000 }) },
            startApp: () => ({ pid: 8200, debugPort: server!.port!, stop: () => {} }),
            commit: 'abcdef1',
            acquireMachine: () => ({ row: machine, reason: 'sim', lease: {} }),
            releaseMachine: () => {},
          });
          const run = await runner.run('design-open-a-style');
          if (run.state !== 'ok') {
            return simWorldFailure(`${label}/${kind} design-open-a-style: expected ok, observed ${run.state} (${run.first_wrong?.step}: ${run.first_wrong?.says})`);
          }
          const steps = readSteps(runner, run.id);
          const seen = (id: string) => steps.find(s => s.step === id)?.seen as { visible?: { text?: string; mark?: string }; url?: string } | undefined;
          const backStep = steps.find(s => s.step === 'back');
          const expectedUrl = `http://stand-in.test${originPath}`;
          assert.deepEqual(
            [seen('open-style')?.visible?.text, seen('colours')?.visible?.mark, seen('sample')?.visible?.mark, lastStudioLeaveHref, seen('design')?.url, seen('back')?.url, seen('back')?.visible?.mark],
            ['Nordic Ink', 'design.studio.colour', 'design.studio.frame', originPath, expectedUrl, expectedUrl, 'design.home'],
          );
          assert.equal(backStep?.picture, 'back.png');
          assert(existsSync(join(runner.runsRoot, run.id, 'shots', 'back.png')));
        }
      }

      ctx.recorder.event('desktop.playbook-recipe-ask-bot-and-draw-rest-c2', {
        styleName: 'Nordic Ink',
        sampleFrames: 2,
        coloursChecked: ['#f8fafc', '#0f172a', '#2563eb'],
        projectBackHref: '/design?project=alpha-proj',
        spaceBackHref: '/design?project=alpha-proj&space=acme-space',
        roomBackCalls: returnedToRoom,
        missingBoardBackHref: lostLeaveHref,
        defaultBackHref: '/design',
      });
      return { ok: true };
    } finally {
      server?.stop(true);
      await act(async () => { uiRoot.unmount(); });
      Object.assign(globalThis, kept);
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
