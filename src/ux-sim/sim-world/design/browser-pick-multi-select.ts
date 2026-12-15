// BROWSER-PICK-MULTI-SELECT (0.4.13 · ELANOUS-DESIGN.md §3 ED5) — the product path, offline (same rig as
// design-browser-element-pick.ts: the real BrowserPane over a fake Electron whose CDP is a JSDOM page).
//   M1  Pick, click card A, Shift-click B and C (+ a hidden node, an iframe node, a repeat) → ⋯ › Send 3 Picks to Canvas
//       → ONE group layer with exactly 3 children (selectors and sizes kept) in the board's first frame
//   M2  the hidden / in-iframe / repeated picks are skipped with a reason in the note · they are not on the board
//   M3  nothing valid selected → refused · board bytes unchanged
//   U1  0 network requests
//   BROWSER-PICK-MULTI-UX-1213 (mbpo 실기):
//   X1  Pick → the FIRST click with Shift starts a selection: Pick stays on, the line says «1 selected …», nothing goes to chat
//   X2  more Shift-clicks → «3 selected …» stays on the toolbar (the start hint does not cover it) · Pick still on
//   X3  the sent group's layers are named by what a person sees (the element's words · its role), never the CSS selector
//   X4  a Shift-click on a link outside Pick (window.open «new-window» with no features) is a new tab, not a 520×680 popup ·
//       a sized window.open stays a popup — through the tab's real window-open handler (a new person tab appears)
//   X5  Pick turned off while a Shift pick is still reading the page stays off (no late re-arm)
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { createDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { sendPicksToDesignProject, type DesignBrowserPicksResult } from '../../../../apps/desktop/src/design/browser-pick-multi.js';
import { popupDecision } from '../../../../apps/desktop/src/browser-spaces.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { CountingLoader, PageWc, flush, paneRig, pickedElementAction, seedRect } from './design-browser-element-pick.js';

export const CELL = 'BROWSER-PICK-MULTI-SELECT';
const BOARD = 'board-sim-pick-multi';
const THEME_TOKENS = { '--bg': '#ffffff', '--surface': '#f6f7f9', '--fg': '#111827', '--accent': '#2f6feb', '--accent-on': '#ffffff' } as const;

const siteHtml = (): string => `<!doctype html><html><head><title>Synthetic site</title><style>
  .card { color: rgb(17, 24, 39); background-color: rgb(246, 247, 249); padding: 8px; }
  .promo { display: none; }
</style></head><body><main>
  <div class="card" data-sim-rect="24,96,300,160"><h2>Room 204</h2></div>
  <div class="card" data-sim-rect="24,280,300,140"><h2>Room 305</h2></div>
  <button class="cta" data-sim-rect="360,96,120,40">Book</button>
  <div class="promo" data-sim-rect="24,500,200,80">Hidden promo</div>
  <iframe class="map" data-sim-rect="360,200,400,300" srcdoc=""></iframe>
</main></body></html>`;

export async function runBrowserPickMultiSelectScene(
  ctx: Pick<SimWorldScenarioContext, 'seed' | 'recorder' | 'universeRoot'>,
): Promise<{ ok: boolean; diff: string }> {
  const projectRoot = join(ctx.universeRoot, `pick-multi-${ctx.seed}`);
  const home = join(ctx.universeRoot, `pick-multi-home-${ctx.seed}`);
  mkdirSync(projectRoot, { recursive: true });
  mkdirSync(home, { recursive: true });
  const store = createDesignStore({ projectRoot, now: () => '2026-12-13T00:00:00.000Z' });
  store.saveBoard(createDesignBoard({
    id: BOARD, projectId: 'project-sim-pick-multi', title: 'Rooms', themeTokens: THEME_TOKENS,
    frames: [{ id: 'frame-a', title: 'Detail', stepId: null, device: 'web', width: 1440, height: 900, layers: [] }],
    updatedAt: '2026-12-13T00:00:00.000Z',
  }));
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => { fetchCalls++; throw new Error('network is off in this scene'); }) as unknown as typeof fetch;
  const loader = new CountingLoader();
  const pageUrl = 'https://rooms.sim.invalid/list';
  const dom = new JSDOM(siteHtml(), { url: pageUrl, runScripts: 'outside-only', resources: loader, pretendToBeVisual: true });
  try {
    const doc = dom.window.document;
    for (const el of doc.querySelectorAll('[data-sim-rect]')) seedRect(el, (el.getAttribute('data-sim-rect') ?? '').split(',').map(Number));
    const frameEl = doc.querySelector('iframe.map') as HTMLIFrameElement;
    frameEl.contentDocument!.body.innerHTML = '<button class="pin">Pin</button>';
    const pin = frameEl.contentDocument!.querySelector('button.pin')!;
    seedRect(pin, [10, 10, 60, 28]);
    const cards = doc.querySelectorAll('.card');

    const { pane, views } = paneRig(home);
    const states: Array<Record<string, unknown>> = [];
    const push = (pane as unknown as { pushState: (s: Record<string, unknown>) => void }).pushState.bind(pane);
    (pane as unknown as { pushState: (s: Record<string, unknown>) => void }).pushState = (st) => { states.push(st); push(st); };
    const lastNote = (): string => String([...states].reverse().find((st) => typeof st.note === 'string')?.note ?? '');
    const picking = (): boolean => (pane as unknown as { picking: boolean }).picking === true;
    let last: DesignBrowserPicksResult | null = null;
    let notes: string[] = [];
    pane.setDesignPicksSink(async (picks) => {
      const out = sendPicksToDesignProject(projectRoot, picks);
      last = out.result;
      return { note: out.note, sent: out.result?.status === 'added' };
    });
    // X4 needs the tab's real window-open handler: capture it as the pane registers it (PageWc's own is a no-op).
    type OpenHandler = (d: { url: string; disposition?: string; features?: string }) => unknown;
    const proto = PageWc.prototype as unknown as { setWindowOpenHandler: (h: OpenHandler) => void };
    const noOpen = proto.setWindowOpenHandler;
    proto.setWindowOpenHandler = function (this: { openHandler?: OpenHandler }, h: OpenHandler) { this.openHandler = h; };
    try { pane.show(false); } finally { proto.setWindowOpenHandler = noOpen; }
    const [toolbar, tab] = views as [PageWc, PageWc];
    const openHandler = (tab as unknown as { openHandler?: OpenHandler }).openHandler;
    tab.url = pageUrl;
    tab.nodes = new Map<number, Element>([[1, cards[0]!], [2, cards[1]!], [3, doc.querySelector('.cta')!], [4, doc.querySelector('.promo')!], [5, pin]]);

    const click = async (id: number, shift: boolean): Promise<void> => {
      if (!shift) { toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick'); await flush(); }
      if (shift) tab.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Shift', shift: true });
      tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: id });
      await flush();
      if (shift) tab.emit('before-input-event', { preventDefault() {} }, { type: 'keyUp', key: 'Shift' });
    };
    const sendGroup = async (): Promise<string | null> => {
      last = null;
      const row = pane.menuTemplate().find((r) => r.label?.startsWith('Picked Element'))?.submenu?.find((r) => r.label?.startsWith('Send ') && r.label.includes('Picks'));
      if (!row?.enabled) return null;
      row.click?.();
      await flush();
      return (last as DesignBrowserPicksResult | null)?.reason ?? 'no result';
    };

    // M1 · M2 — card A, Shift: card B, button, hidden promo, iframe node, card B again.
    await click(1, false);
    const menuBeforeShift = pickedElementAction(pane, 'Send to Canvas')?.enabled === true && (await sendGroup()) === null;
    for (const id of [2, 3, 4, 5, 2]) await click(id, true);
    const reason = await sendGroup();
    const core = last as DesignBrowserPicksResult | null;
    notes = [reason ?? 'none'];
    const saved = store.loadBoard(BOARD);
    const layers = saved?.frames[0]?.layers ?? [];
    const group = layers[0];
    const kids = group?.children ?? [];
    const afterSend = await sendGroup(); // spent selection: no second group row
    const bytesBefore = readFileSync(store.boardPath(BOARD), 'utf8');

    // M3 — only invalid picks selected → refused · nothing written.
    await click(4, false);
    await click(5, true);
    const refusedReason = await sendGroup();
    const refused = last as DesignBrowserPicksResult | null;
    const boardBytesStable = readFileSync(store.boardPath(BOARD), 'utf8') === bytesBefore;
    // M4 — a Shift key-up that never arrived: the next key press re-syncs, so a plain pick is not a Shift-pick.
    await click(1, false);
    tab.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Shift', shift: true });
    tab.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'a', shift: false });
    tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: 2 });
    await flush();
    const stuckShift = await sendGroup();
    // M5 — Shift-picks of two pages never share a group: the other page's pick starts a new selection.
    await click(1, false);
    await click(2, true);
    tab.url = 'https://rooms.sim.invalid/other';
    await click(3, true);
    const crossPage = await sendGroup();
    tab.url = pageUrl;
    // Plain click after the Shift run starts a new selection (a lone pick offers no group row).
    await click(1, false);
    const reset = await sendGroup();

    // X1–X3 — BROWSER-PICK-MULTI-UX-1213: Pick, then Shift from the very first click.
    toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
    await flush();
    const attachedBefore = states.filter((st) => String(st.note ?? '').startsWith('Attached')).length;
    await click(1, true);
    const x1Note = lastNote();
    const x1Picking = picking();
    await click(2, true);
    await click(3, true);
    const x2Note = lastNote();
    const x2Picking = picking();
    const x1x2Attached = states.filter((st) => String(st.note ?? '').startsWith('Attached')).length - attachedBefore;
    const xReason = await sendGroup();
    const xGroup = store.loadBoard(BOARD)?.frames[0]?.layers.at(-1);
    const xNames = (xGroup?.children ?? []).map((k) => k.name);
    // X5 — Pick stopped while a Shift pick is still reading the page: it must stay off afterwards.
    if (!picking()) { toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick'); await flush(); }
    const x5On = picking();
    const send = tab.debugger.sendCommand;
    let stopped = false;
    (tab.debugger as { sendCommand: typeof send }).sendCommand = async (method, params) => {
      if (!stopped && method === 'Runtime.callFunctionOn') { stopped = true; toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick'); await flush(); }
      return send(method, params);
    };
    await click(2, true);
    (tab.debugger as { sendCommand: typeof send }).sendCommand = send;
    const x5StayedOff = x5On && stopped && !picking() && lastNote() === '';
    // X4 — the tab's real window-open handler: a Shift-click link opens a person tab · sized popup / sign-in = child window.
    const tabsBefore = views.length;
    const shiftOpen = openHandler?.({ url: 'https://rooms.sim.invalid/room/204', disposition: 'new-window', features: '' }) as { action?: string } | undefined;
    await flush();
    const newTabOpened = views.length === tabsBefore + 1;
    const sizedOpen = openHandler?.({ url: 'https://rooms.sim.invalid/pay', disposition: 'new-window', features: 'width=520,height=680' }) as { action?: string; overrideBrowserWindowOptions?: { width?: number } } | undefined;
    const signInOpen = openHandler?.({ url: 'https://accounts.google.com/o/oauth2/v2/auth', disposition: 'new-window', features: '' }) as { action?: string } | undefined;
    const rules = desktopBrowserPolicy().handoff;
    const shiftLink = popupDecision('https://rooms.sim.invalid/room/204', 'new-window', rules, '');
    const sizedPopup = popupDecision('https://rooms.sim.invalid/pay', 'new-window', rules, 'width=520,height=680');
    const signIn = popupDecision('https://accounts.google.com/o/oauth2/v2/auth', 'new-window', rules, '');

    const skipped = core?.status === 'added' ? core.skipped : [];
    ctx.recorder.event('design.browser-pick-multi', { cell: CELL, seed: ctx.seed, reason, refusedReason, children: kids.length, skipped: skipped.map((s) => s.code) });
    const checks: Record<string, boolean> = {
      'M1 no group row for a single pick': menuBeforeShift,
      'M1 one group': core?.status === 'added' && layers.length === 1 && group?.kind === 'container',
      'M1 three children': kids.length === 3,
      'M1 selectors kept': kids.every((k) => k.pickedFrom?.selector && doc.querySelectorAll(k.pickedFrom.selector).length === 1) &&
        kids[0]?.pickedFrom?.selector === 'div.card:nth-of-type(1)' && kids[1]?.pickedFrom?.selector === 'div.card:nth-of-type(2)',
      'M1 sizes kept': kids[0]?.bounds?.width === 300 && kids[1]?.bounds?.y === 280 && kids[2]?.bounds?.width === 120,
      'M1 group box = union': group?.bounds?.x === 24 && group?.bounds?.y === 96 && group?.bounds?.width === 456 && group?.bounds?.height === 324,
      'M1 tokens': kids[0]?.tokenRefs.fill === '--surface' && kids[0]?.tokenRefs.foreground === '--fg',
      'M2 skipped with reasons': skipped.length === 3 && skipped.some((s) => s.code === 'hidden' && /display: none/u.test(s.reason)) &&
        skipped.some((s) => s.code === 'in-frame') && skipped.some((s) => s.code === 'duplicate') && skipped.every((s) => s.reason && s.nextAction),
      'M2 note names the skips': /skipped 3/u.test(reason ?? '') && /display: none/u.test(reason ?? ''),
      'M3 all-invalid refused': refused?.status === 'refused' && refused.code === 'no-valid-picks' && refused.layersAdded === 0 && refused.skipped.length === 2 && /None of the picked/u.test(refusedReason ?? ''),
      'M3 board unchanged': boardBytesStable,
      'M1 sent selection is spent': afterSend === null,
      'M4 stuck Shift re-synced': stuckShift === null,
      'M5 other page starts a new selection': crossPage === null,
      'M3 plain pick resets selection': reset === null,
      'X1 first Shift-click starts a selection, Pick stays on': x1Note === '1 selected — Shift-click more elements to add them' && x1Picking,
      'X2 «3 selected» stays on the toolbar, Pick still on': x2Note === '3 selected — Shift-click to add more · ⋯ › Send 3 Picks to Canvas groups them' && x2Picking,
      'X1 nothing went to the chat': x1x2Attached === 0,
      'X3 group sent': typeof xReason === 'string' && xGroup?.kind === 'container' && xNames.length === 3,
      'X3 layers named by what a person sees': JSON.stringify(xNames) === JSON.stringify(['Room 204', 'Room 305', 'Book']) && xNames.every((n) => !/[>.:#]/u.test(n)),
      'X4 Shift-click link = new tab · sized popup stays · sign-in stays': shiftLink === 'same-tab' && sizedPopup === 'child-window' && signIn === 'child-window',
      'X4 real handler: Shift-click → a new person tab, no window': shiftOpen?.action === 'deny' && newTabOpened,
      'X4 real handler: sized popup and sign-in stay child windows': sizedOpen?.action === 'allow' && sizedOpen.overrideBrowserWindowOptions?.width === rules.popupWidthPx && signInOpen?.action === 'allow',
      'X5 Pick stopped during a Shift read stays off': x5StayedOff,
      'U1 network 0': loader.requests === 0 && fetchCalls === 0,
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([n]) => n);
    return { ok: failed.length === 0, diff: failed.length ? `failed: ${failed.join(' · ')} :: ${JSON.stringify({ notes, refusedReason, x1Note, x2Note, x1Picking, x2Picking, xReason, xNames, shiftLink, sizedPopup, shiftOpen, newTabOpened, sizedOpen, signInOpen, x5StayedOff, skipped, kids: kids.map((k) => [k.pickedFrom?.selector, k.bounds]), group: group?.bounds })}` : '' };
  } finally {
    dom.window.close();
    globalThis.fetch = realFetch;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PICK-MULTI-SELECT',
  title: 'Shift-click picks → one canvas group of 3 children · hidden/iframe/repeat skipped with reasons · all-invalid refused · network 0',
  async run(ctx) {
    const result = await runBrowserPickMultiSelectScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: 'multi pick did not become the expected group', diff: result.diff };
  },
}];
