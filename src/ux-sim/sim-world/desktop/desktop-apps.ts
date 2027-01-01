// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x «마켓플레이스에서 강사가 배포한 Photo Booth 앱을 검색하고 실행하는 과정을 일단 심플하게» ·
// DESKTOP-SHELL-REDESIGN §5h) — sim scene over the REAL daemon routes (src/nexus/api/http-server.ts routeRequest:
// GET /v1/apps/catalog · POST /v1/apps/catalog/<id>/run), the REAL policies (graphs/policies/desktop-apps.yaml ·
// desktop-menu-tree.yaml · desktop-layout.yaml) and the REAL page flow (apps/pwa/src/lib/apps-client.ts — the same functions
// the Apps screen and the pinned apps call; apps/pwa/src/lib/cell-layout.ts — the chat page's one-shot open request).
// Done-when: the side menu shows «Apps» to a normal desktop user (no advanced switch).
// Done-when: an app the instructor shared (Photo Booth · the Booth Studio manifest contract · via «demo class») is kept.
// Done-when: a student searches «photo» → one search answers all three rows; the card sits in «Shared with you» with its
//            icon · «Instructor · demo class» · one line · Verified; the marketplace copy of the same id is hidden.
// Done-when: Run the first time asks one line («Uses: camera, files in this project») and installs nothing until accepted;
//            an app re-published between the confirm and the click asks again (the agreement is bound to what was shown).
// Done-when: accepted → installed · the chat page opens it in an app cell that takes the focus (camera allowed in the frame).
// Done-when: the second run is one click (no confirm) · the app shows in «My apps» only · the same app twice = one cell.
// Done-when: the pinned list under Apps holds the last 3 run, newest first.
// Done-when: the REAL pages: the Apps screen (AppsView) is rendered, Run on a card → its one line → «Allow and run» → the chat
//            page's REAL cell host (CellShell, desktop window) renders the app's frame: its address, camera on / microphone
//            'none', sandboxed with no top-navigation or popup escape, named elanous-app:<id>.
// Done-when: with every cell taken, a new app takes the oldest app cell's place; with no app cell to give, it is refused
//            (the page says so) and no terminal or chat is closed.
// Done-when: a manifest with an unknown permission or a non-https entry is refused at publish.
// Done-when: an entry on this computer, a private network or a link-local/metadata address is refused (the daemon never
//            fetches an entry; redirects in the real frame are the desktop frame guard's · apps/desktop/src/app-frame-guard.ts).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createAppCatalogStore } from '../../../nexus/apps/app-catalog.js';
import { desktopRailShown, parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import type { AppRow } from '../../../maturity/desktop-apps.js';
import { openAppInCell, readRecentApps, runApp, searchApps } from '../../../../apps/pwa/src/lib/apps-client.js';
import { cellLayoutPolicy, defaultCellState, openCell, takeAppOpenRequest, adoptOpenedApp, type CellState } from '../../../../apps/pwa/src/lib/cell-layout.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactLike = { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; act: (fn: () => Promise<void>) => Promise<void> };
type ReactDomClientLike = { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };
const OWNER = 'sim-owner';

/** Booth Studio (demo 01-04 practice app) — the manifest an instructor ships; Photo Booth uses the same contract. */
const PHOTO_BOOTH = {
  id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor',
  description: 'Take a photo, pick a frame, save it to this project.',
  permissions: ['camera', 'project.files:write'], entry: 'https://photo-booth--kd.elanous.app/', version: '1.0.0',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-APPS',
  title: 'Apps: Photo Booth shared by the instructor · a student finds it, runs it in a cell · pinned',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const instanceRoot = join(ctx.universeRoot, 'instance');
    const asked: string[] = [];
    const client = {
      async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        asked.push(`${init?.method ?? 'GET'} ${path}`);
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${OWNER}`);
        const res = await routeRequest(new Request(`http://nexus.sim${path}`, { ...init, headers }),
          { metaApi: { bearerToken: OWNER, noAuth: false }, appCatalogRoot: instanceRoot } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
        return res ?? new Response(null, { status: 404 });
      },
    };
    const memory = new Map<string, string>();
    const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };
    const went: string[] = [];
    const rowOf = (rows: AppRow[], id: string) => rows.find((r) => r.id === id)?.apps.map((a) => a.id) ?? [];

    // 1 · the side menu.
    const tree = parseDesktopMenuTree(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-menu-tree.yaml'), 'utf8')));
    check('the side menu shows Apps without the advanced switch', desktopRailShown(tree, '/apps', { advanced: false, enterprise: false }), true);

    // 2 · the instructor's app is shared with the student (the redeem itself = DESKTOP-APPS-SHARE) · the marketplace has a copy.
    const store = createAppCatalogStore(instanceRoot);
    const published = store.addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: PHOTO_BOOTH });
    store.listInMarket({ manifest: { ...PHOTO_BOOTH, publisher: 'Someone else' } });
    store.listInMarket({ manifest: { id: 'photo-filters', name: 'Photo Filters', icon: '🎞️', publisher: 'Elanous', description: 'Add a filter to a photo.', permissions: [], entry: 'https://photo-filters.elanous.app/' } });
    store.listInMarket({ manifest: { id: 'daily-brief', name: 'Daily Brief', icon: '📰', publisher: 'Elanous', description: 'A morning summary.', permissions: [], entry: 'https://daily-brief.elanous.app/' } });
    store.listInMarket({ manifest: { id: 'timer', name: 'Class Timer', icon: '⏱️', publisher: 'Elanous', description: 'A big countdown.', permissions: [], entry: 'https://timer.elanous.app/' } });
    check('the app shared by the instructor lands in Shared with you', published.ok ? published.entry.via : published, { code: 'ELN-KDCL-ASS2', name: 'KD class', relay: 'https://relay.test' });
    const badPerm = store.addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: { ...PHOTO_BOOTH, id: 'bad-one', permissions: ['root'] } });
    const badEntry = store.addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: { ...PHOTO_BOOTH, id: 'bad-two', entry: 'http://evil.example/' } });
    check('an unknown permission or a non-https entry is refused at publish', [badPerm.ok, badEntry.ok], [false, false]);

    // 3 · the student searches «photo»: three rows at once.
    const found = await searchApps(client, 'photo');
    check('one search answers the three rows', found.map((r) => ({ id: r.id, label: r.label, apps: r.apps.map((a) => a.id) })), [
      { id: 'mine', label: 'My apps', apps: [] },
      { id: 'shared', label: 'Shared with you', apps: ['photo-booth'] },
      { id: 'market', label: 'Marketplace', apps: ['photo-filters'] },
    ]);
    const card = found.find((r) => r.id === 'shared')!.apps[0]!;
    check('the card: icon · publisher with who shared it · one line · verified · asks once',
      { icon: card.icon, publisher: card.publisher, description: card.description, verified: card.verified, needsConsent: card.needsConsent, consent: card.consent },
      { icon: '📸', publisher: 'Instructor · KD class', description: PHOTO_BOOTH.description, verified: true, needsConsent: true, consent: 'Uses: camera, files in this project' });

    // 4 · Run without accepting: the one line, nothing installed.
    const first = await runApp(client, 'photo-booth', null);
    const shownKey = first.kind === 'consent' ? first.consentKey : '';
    check('the first run asks one line and installs nothing', { outcome: first.kind, consent: first.kind === 'consent' ? first.consent : null, sameAsCard: shownKey === card.consentKey, installed: store.installed().length },
      { outcome: 'consent', consent: 'Uses: camera, files in this project', sameAsCard: true, installed: 0 });
    // The instructor re-publishes with the microphone between the confirm and the student's click: asked again, nothing installed.
    store.addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: { ...PHOTO_BOOTH, permissions: [...PHOTO_BOOTH.permissions, 'microphone'] } });
    const stale = await runApp(client, 'photo-booth', shownKey);
    store.addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: PHOTO_BOOTH });
    check('an app changed after the confirm asks again', { kind: stale.kind, consent: stale.kind === 'consent' ? stale.consent : null, installed: store.installed().length },
      { kind: 'consent', consent: 'Uses: camera, files in this project, microphone', installed: 0 });

    // 5 · accepted → installed → the chat page opens it in a focused app cell.
    const accepted = await runApp(client, 'photo-booth', shownKey);
    if (accepted.kind !== 'opened') { failures.push(`accepted run: ${JSON.stringify(accepted)}`); return { ok: false, diff: failures.join('\n') }; }
    const url = openAppInCell(accepted.open, accepted.app.permissions, { storage, projectId: null, go: (u) => went.push(u) });
    const policy = cellLayoutPolicy();
    const request = takeAppOpenRequest(storage, policy, null);
    let n = 0;
    const mint = (kind: string) => `${kind}-${++n}`;
    const page = request ? adoptOpenedApp(defaultCellState(policy, mint), request, policy, mint).state : null;
    const appCell = page?.cells.find((c) => c.kind === 'app');
    check('accepted: installed and opened in a focused app cell (camera allowed in the frame)', {
      firstRun: accepted.firstRun, url, went, focus: page?.focus === appCell?.id, app: appCell?.app, requestCleared: takeAppOpenRequest(storage, policy, null),
    }, {
      firstRun: true, url: '/app/chat/', went: ['/app/chat/'], focus: true,
      app: { id: 'photo-booth', name: 'Photo Booth', entry: PHOTO_BOOTH.entry, allow: ['camera'] }, requestCleared: null,
    });

    // 6 · the second time: one click, My apps only, the same app = the same cell.
    const second = await runApp(client, 'photo-booth', null);
    const again = second.kind === 'opened' ? (openAppInCell(second.open, second.app.permissions, { storage, projectId: null, go: (u) => went.push(u) }), takeAppOpenRequest(storage, policy, null)) : null;
    const pageAgain = page && again ? adoptOpenedApp(page, again, policy, mint).state : null;
    const after = await searchApps(client, 'photo');
    check('the second run is one click · My apps only · the same cell', {
      kind: second.kind, firstRun: second.kind === 'opened' ? second.firstRun : null,
      mine: rowOf(after, 'mine'), shared: rowOf(after, 'shared'), market: rowOf(after, 'market'),
      cells: pageAgain?.cells.filter((c) => c.kind === 'app').length, runs: store.installed()[0]?.runs,
    }, { kind: 'opened', firstRun: false, mine: ['photo-booth'], shared: [], market: ['photo-filters'], cells: 1, runs: 2 });

    // 7 · pinned under Apps: the last 3 run, newest first.
    for (const id of ['daily-brief', 'timer', 'photo-filters']) {
      const r = await runApp(client, id, null);
      if (r.kind === 'opened') openAppInCell(r.open, r.app.permissions, { storage, projectId: null, go: (u) => went.push(u) });
    }
    check('the side menu pins the last 3 apps run, newest first', readRecentApps(storage).map((a) => a.id), ['photo-filters', 'timer', 'daily-brief']);

    // 8 · a full grid: the oldest app cell gives its place; none to give → refused, nothing closed.
    const fill = (start: CellState, kind: 'terminal' | 'app'): CellState => {
      let s = start;
      while (s.cells.length < policy.cells.maxCells) {
        const id = `${kind}-fill-${s.cells.length}`;
        s = openCell(s, kind === 'app' ? { id, kind, app: { id: `filler-${s.cells.length}`, name: 'Filler', entry: 'https://filler.elanous.app/', allow: [] } } : { id, kind, terminalId: `split-${id}`, launcher: 'shell' }, policy);
      }
      return s;
    };
    const boothCell = { id: 'photo-booth', name: 'Photo Booth', entry: PHOTO_BOOTH.entry, allow: ['camera'] };
    const withApps = adoptOpenedApp(fill(defaultCellState(policy, mint), 'app'), boothCell, policy, mint);
    const onlyTerminals = fill(defaultCellState(policy, mint), 'terminal');
    const noRoom = adoptOpenedApp(onlyTerminals, boothCell, policy, mint);
    check('a full grid: the oldest app cell gives its place · none to give = refused, nothing closed', {
      swapped: withApps.refused === false && withApps.state.cells.filter((c) => c.app?.id === 'photo-booth').length === 1 && withApps.state.cells.length === policy.cells.maxCells,
      refused: noRoom.refused, unchanged: noRoom.state === onlyTerminals,
    }, { swapped: true, refused: true, unchanged: true });
    // 9 · an app on this computer, a private network or the cloud metadata address never enters the catalogue (no cell).
    const privateHosts = ['https://127.0.0.1/', 'https://192.168.0.10/', 'https://169.254.169.254/', 'https://[::1]/', 'https://printer.local/'];
    check('an entry on this computer, a private network or a link-local/metadata address is refused at publish',
      privateHosts.map((entry, i) => store.listInMarket({ manifest: { ...PHOTO_BOOTH, id: `private-${i}`, entry } }).ok), privateHosts.map(() => false));
    check('every step went through the daemon routes', asked.filter((a) => a.includes('/v1/apps/catalog')).length, asked.length);
    // 10 · the REAL pages (after the route check: the chat page also asks for its launchers and projects): Apps screen → Run → one line → Allow → the chat page's REAL cell host renders the frame (desktop).
    store.listInMarket({ manifest: { id: 'sketch-pad', name: 'Sketch Pad', icon: '✏️', publisher: 'Elanous', description: 'Draw with your camera as a guide.', permissions: ['camera'], entry: 'https://sketch-pad.elanous.app/' } });
    const rendered = await renderPagesRun(client, 'sketch-pad', 'Sketch Pad');
    check('the real Apps screen and chat-page cell host: Run → one line → Allow → a guarded frame', rendered, {
      consent: 'Uses: camera', went: '/app/chat/', src: 'https://sketch-pad.elanous.app/', allow: "camera; microphone 'none'",
      name: 'elanous-app:sketch-pad', sameOrigin: true, escape: false,
    });

    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];

/** Renders the REAL Apps screen, presses Run and «Allow and run», then the REAL chat-page cell host, and reads the frame. */
async function renderPagesRun(client: { fetchResponse(path: string, init?: RequestInit): Promise<Response> }, id: string, name: string): Promise<Record<string, unknown>> {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://nexus.sim/app/chat/' });
  dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
  const saved = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, Event: globalThis.Event, CustomEvent: globalThis.CustomEvent, ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver };
  class NoResize { observe(): void {} disconnect(): void {} }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: NoResize });
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 Elanous Electron/45.6.1' }, configurable: true, writable: true });
  const { createElement, act } = requirePwa('react') as ReactLike;
  const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
  // Paths in variables: the root type-check does not compile the PWA's .tsx (bun loads them at run time · as demo-PRACTICE-10MIN).
  const appsViewModule = '../../../../apps/pwa/src/components/apps/AppsView.tsx';
  const cellShellModule = '../../../../apps/pwa/src/components/cells/CellShell.tsx';
  const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
  const { AppsView } = await import(appsViewModule) as { AppsView: unknown };
  const { CellShell } = await import(cellShellModule) as { CellShell: unknown };
  const { DaemonContext } = await import(providerModule) as { DaemonContext: { Provider: unknown } };
  const daemonClient = { ...client, fetchJson: async (path: string, init?: RequestInit) => (await client.fetchResponse(path, init)).json() };
  const daemon = { client: daemonClient, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never;
  const doc = dom.window.document;
  const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const until = async (what: string, ok: () => boolean): Promise<void> => {
    for (let i = 0; i < 200; i += 1) { if (ok()) return; await tick(25); }
    throw new Error(`timed out waiting for ${what}`);
  };
  let went = '';
  const root = createRoot(doc.getElementById('root')!);
  try {
    await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(AppsView, { go: (u: string) => { went = u; } }))); });
    await until('the card', () => !!doc.querySelector(`[data-elanous-app-card="${id}"]`));
    await act(async () => { (doc.querySelector(`button[aria-label="Run ${name}"]`) as HTMLButtonElement).click(); });
    await until('the one line', () => !!doc.querySelector('[data-elanous-app-consent]'));
    const consent = doc.querySelector('[data-elanous-app-consent]')?.textContent ?? '';
    await act(async () => { ([...doc.querySelectorAll('button')].find((b) => b.textContent === 'Allow and run') as HTMLButtonElement).click(); });
    await until('the chat page address', () => went !== '');
    await act(async () => root.unmount());
    const page = createRoot(doc.getElementById('root')!);
    await act(async () => { page.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(CellShell, { Terminal: () => null, children: createElement('p', null, 'chat') }))); });
    await until('the app frame', () => !!doc.querySelector(`iframe[data-elanous-app-cell="${id}"]`));
    const frame = doc.querySelector(`iframe[data-elanous-app-cell="${id}"]`)!;
    const sandbox = (frame.getAttribute('sandbox') ?? '').split(' ');
    const out = {
      consent, went, src: frame.getAttribute('src'), allow: frame.getAttribute('allow'), name: frame.getAttribute('name'),
      sameOrigin: sandbox.includes('allow-same-origin'), escape: sandbox.some((f) => f.startsWith('allow-top-navigation') || f === 'allow-popups-to-escape-sandbox'),
    };
    await act(async () => page.unmount());
    return out;
  } finally {
    Object.assign(globalThis, { window: saved.window, document: saved.document, Event: saved.Event, CustomEvent: saved.CustomEvent, IS_REACT_ACT_ENVIRONMENT: false, ResizeObserver: saved.ResizeObserver });
    Object.defineProperty(globalThis, 'navigator', { value: saved.navigator, configurable: true, writable: true });
  }
}
