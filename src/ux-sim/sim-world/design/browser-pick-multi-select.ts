// BROWSER-PICK-MULTI-SELECT (0.4.13 · ELANOUS-DESIGN.md §3 ED5) — the product path, offline (same rig as
// design-browser-element-pick.ts: the real BrowserPane over a fake Electron whose CDP is a JSDOM page).
//   M1  Pick, click card A, Shift-click B and C (+ a hidden node, an iframe node, a repeat) → ⋯ › Send 3 Picks to Canvas
//       → ONE group layer with exactly 3 children (selectors and sizes kept) in the board's first frame
//   M2  the hidden / in-iframe / repeated picks are skipped with a reason in the note · they are not on the board
//   M3  nothing valid selected → refused · board bytes unchanged
//   U1  0 network requests
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { createDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { sendPicksToDesignProject, type DesignBrowserPicksResult } from '../../../../apps/desktop/src/design/browser-pick-multi.js';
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
    let last: DesignBrowserPicksResult | null = null;
    let notes: string[] = [];
    pane.setDesignPicksSink(async (picks) => {
      const out = sendPicksToDesignProject(projectRoot, picks);
      last = out.result;
      return { note: out.note, sent: out.result?.status === 'added' };
    });
    pane.show(false);
    const [toolbar, tab] = views as [PageWc, PageWc];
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
      'U1 network 0': loader.requests === 0 && fetchCalls === 0,
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([n]) => n);
    return { ok: failed.length === 0, diff: failed.length ? `failed: ${failed.join(' · ')} :: ${JSON.stringify({ notes, refusedReason, skipped, kids: kids.map((k) => [k.pickedFrom?.selector, k.bounds]), group: group?.bounds })}` : '' };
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
