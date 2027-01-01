// DESIGN-RAIL-HOME (0.4.13 P0 · 대표 12-12 · ELANOUS-DESIGN §2 · Figma xq2JyLt9 ED1 24:2) — sim scene over the REAL menu policy,
// the REAL /v1/design/boards route (src/nexus/api/design-boards.ts → the desktop design store) and the REAL PWA screens.
//   C1 — the rail's 🎨 Design row goes to /design; the page renders data-el=design.home with the start-in-words input, five
//        start cards and the recent-projects list.
//   U1 — a test-universe project gets two synthetic design boards through the route (POST) → the home shows exactly those two,
//        newest first, each opening /design/studio?board=.
//   E1 — a project with no boards → the one empty line (no error) · no project at all → an empty list with its reason · the
//        Check tab (/design-check) opens without a project and the design-check verdict is a result, not an HTTP error.
// Seeds: each run drives three seeds (ctx.seed, +1, +2) — different titles, devices and order of creation.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { desktopRailOwner, desktopRailRows, desktopRailTarget, parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import { buildDesignCheckView } from '../../../nexus/api/design-check.js';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const DEVICES = ['web', 'mobile', 'desktop'] as const;

type Row = { id: string; title: string; device: string; updatedAt: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-RAIL-HOME',
  title: 'Rail 🎨 Design opens the Design home — start in words · three start cards · recent projects from the design store · Check tab',
  async run(ctx) {
    const failures: string[] = [];
    let checks = 0;
    const check = (name: string, actual: unknown, expected: unknown): void => {
      checks += 1;
      ctx.recorder.event('design.rail-home.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    const { createElement } = requirePwa('react') as { createElement: (c: unknown, p?: unknown, ...children: unknown[]) => unknown };
    const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (n: unknown) => string };
    const home = await import(new URL('../../../../apps/pwa/src/components/design/DesignHome.tsx', import.meta.url).href);
    const boardsClient = await import(new URL('../../../../apps/pwa/src/lib/design/design-boards-client.ts', import.meta.url).href);
    const checkPage = (await import(new URL('../../../../apps/pwa/src/app/design-check/page.tsx', import.meta.url).href)).default;
    const designPage = (await import(new URL('../../../../apps/pwa/src/app/design/page.tsx', import.meta.url).href)).default;
    type Node = { type: unknown; props: Record<string, any>; findAll(pred: (n: Node) => boolean): Node[] };
    const renderer = requirePwa('react-test-renderer') as { act(fn: () => Promise<void>): Promise<void>; create(el: unknown): { root: Node; unmount(): void } };
    const { DaemonContext } = await import(new URL('../../../../apps/pwa/src/components/providers/DaemonProvider.tsx', import.meta.url).href);
    // The page asks Next for its router: the context comes from the same place the page itself loads it.
    const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime') as { AppRouterContext: { Provider: unknown } };
    const pushed: string[] = [];
    const router = { push(href: string) { pushed.push(href); }, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
    const withRouter = (child: unknown): unknown => createElement(AppRouterContext.Provider, { value: router }, child);
    const mountDesignPage = async (client: unknown) => {
      let view!: { root: Node; unmount(): void };
      const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
      await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value }, withRouter(createElement(designPage)))); });
      for (let i = 0; i < 3; i += 1) await renderer.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      return view;
    };
    const renderHome = (boards: readonly Row[], reason: string | null): string =>
      renderToStaticMarkup(createElement(home.DesignHomeView, { boards, reason }));

    // C1 · the rail: Design is a row of its own, its click goes to /design, and that page exists; Check lives inside Design.
    const tree = parseDesktopMenuTree(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-menu-tree.yaml'), 'utf8')));
    const rows = desktopRailRows(tree, { advanced: false });
    const designRow = [...rows.top, ...rows.bottom].find((r) => r.entry.label === 'Design');
    const target = designRow ? desktopRailTarget(designRow.entry) : null;
    check('rail Design → /design', target, { kind: 'link', href: '/design' });
    check('rail Design glyph', designRow?.entry.emoji, '🎨');
    check('Check is not offered beside Design', designRow?.inside.map((c) => c.route), []);
    check('both pages exist', ['design', 'design-check'].map((r) => existsSync(join(REPO_ROOT, 'apps/pwa/src/app', r, 'page.tsx'))), [true, true]);
    const page = renderToStaticMarkup(withRouter(createElement(designPage)));
    check('C1 the page is the Design home', ['data-el="design.home"', 'data-el="design.home.prompt.input"', 'data-el="design.home.recent"', 'design.tabs']
      .map((needle) => page.includes(needle)), [true, true, true, false]);
    check('C1 three start cards', (page.match(/data-el="design\.home\.start\.[a-z]+"/g) ?? []).length, 3);

    const roots: string[] = [];
    try {
      const universe = (): Partial<DesignBoardsRouteDeps> => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'design-rail-home-'));
        roots.push(repoRoot);
        let t = 0;
        return { resolveRepository: () => ({ repoRoot, repoSource: 'config' }), now: () => `2026-12-12T0${(t += 1)}:00:00.000Z` };
      };
      const call = async (deps: Partial<DesignBoardsRouteDeps>, method: string, body?: unknown) => {
        const res = await handleDesignBoards(new Request(`http://sim${DESIGN_BOARDS_PATH}`, {
          method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
        }), DESIGN_BOARDS_PATH, deps);
        return { status: res.status, body: (await res.json()) as { boards?: Row[]; reason?: string | null; board?: { id: string } } };
      };

      let seedsGreen = 0;
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2]) {
        const before = failures.length;
        // U1 · two synthetic design projects in the test universe → the home's recent list shows exactly those two.
        const deps = universe();
        const first = { id: `seed${seed}-a`, title: `Booking ${seed}`, activeDevice: DEVICES[seed % 3] };
        const second = { id: `seed${seed}-b`, title: `Dashboard ${seed}`, activeDevice: DEVICES[(seed + 1) % 3] };
        // The page's own client talks to the real route; only the HTTP hop is replaced by a direct call.
        const client = { fetchResponse: (path: string, init?: RequestInit) =>
          handleDesignBoards(new Request(`http://sim${path}`, init), path.split('?')[0]!, deps) };
        const made = [await boardsClient.createDesignBoard(client, first), await boardsClient.createDesignBoard(client, second)].map((r: { ok: boolean }) => r.ok);
        check(`seed ${seed} U1 two boards created`, made, [true, true]);
        // Mount the REAL /design page (DesignTabs + live DesignHome) under the daemon context; only the HTTP hop is a direct
        // call into the real route. Its mount effect reads the list, and the rendered tree must show the two boards.
        const view = await mountDesignPage(client);
        const recent = view.root.findAll((n) => typeof n.type === 'string' && typeof n.props['data-el'] === 'string'
          && n.props['data-el'].startsWith('design.home.recent.') && n.props['data-el'] !== 'design.home.recent.empty');
        check(`seed ${seed} U1 mounted /design shows the two recent, newest first`, recent.map((n) => n.props['data-el']),
          [`design.home.recent.${second.id}`, `design.home.recent.${first.id}`]);
        check(`seed ${seed} U1 recent cards open the board`, recent.map((n) => n.props.href), [`/design/studio?board=${second.id}`, `/design/studio?board=${first.id}`]);
        check(`seed ${seed} U1 no empty line`, view.root.findAll((n) => n.props?.['data-el'] === 'design.home.recent.empty').length, 0);
        await renderer.act(async () => { view.unmount(); });

        // E1 · no boards → the one empty line · no project → empty list with its reason (still 200).
        const empty = await call(universe(), 'GET');
        check(`seed ${seed} E1 empty project`, [empty.status, empty.body.boards, empty.body.reason], [200, [], null]);
        check(`seed ${seed} E1 empty line`, renderHome([], null).includes('data-el="design.home.recent.empty" data-reason="none"'), true);
        const none = await call({ resolveRepository: () => ({ repoRoot: null, repoSource: null }) }, 'GET');
        check(`seed ${seed} E1 no project`, [none.status, none.body.boards, none.body.reason], [200, [], 'no-repository']);
        if (failures.length === before) seedsGreen += 1;
      }

      // C1 · «새 캔버스» on the mounted /design: a real click → the page's client → the real route → a stored board with one
      // screen step linked to one frame, and the page shows the canvas link for that frame.
      {
        const deps = universe();
        const client = { fetchResponse: (path: string, init?: RequestInit) =>
          handleDesignBoards(new Request(`http://sim${path}`, init), path.split('?')[0]!, deps) };
        const view = await mountDesignPage(client);
        const card = view.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'design.home.start.canvas')[0];
        await renderer.act(async () => { card?.props.onClick(); });
        for (let i = 0; i < 3; i += 1) await renderer.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        const listed = await call(deps, 'GET');
        const id = listed.body.boards?.[0]?.id ?? '';
        const stored = (await handleDesignBoards(new Request(`http://sim${DESIGN_BOARDS_PATH}/${id}`), `${DESIGN_BOARDS_PATH}/${id}`, deps).then((r) => r.json())) as
          { board?: { steps: Array<{ id: string; frameId: string | null }>; frames: Array<{ id: string; stepId: string | null }> } };
        const link = pushed.at(-1); // a new canvas opens at once, there is no link to press
        check('C1 new canvas card makes a linked one-screen board and opens the canvas',
          [listed.body.boards?.length, stored.board?.steps.map((st) => [st.id, st.frameId]), stored.board?.frames.map((f) => [f.id, f.stepId]), link],
          [1, [['screen-1', 'frame-1']], [['frame-1', 'screen-1']], `/design/studio?board=${id}`]);
        await renderer.act(async () => { view.unmount(); });
      }

      // E1 · no daemon on the page → the list says so and the prompt and start cards are disabled (no silent dead click).
      const offline = await home.loadDesignHomeState(null) as { boards: Row[]; reason: string | null };
      const offlineHtml = renderToStaticMarkup(createElement(home.DesignHomeView, { boards: offline.boards, reason: offline.reason, offline: true }));
      check('E1 offline home', [offline.reason, offlineHtml.includes('data-reason="offline"'), /data-el="design\.home\.prompt\.input"[^>]*disabled/.test(offlineHtml), /data-el="design\.home\.start\.canvas"[^>]*disabled/.test(offlineHtml)],
        ['offline', true, true, true]);

      // E1 · the Check tab opens without a project: the verdict is a result (no-repository), and the tab renders.
      const verdict = buildDesignCheckView({ defaultRepo: () => undefined, repoRoot: () => null });
      check('E1 Check verdict without a project', [verdict.ok, verdict.blockedOn], [false, 'no-repository']);
      const tab = renderToStaticMarkup(createElement(checkPage));
      check('E1 Check still opens by its address', [tab.length > 0, tab.includes('design.tabs')], [true, false]);
      ctx.recorder.event('design.rail-home.observed', { seeds: 3, seedsGreen, checks, failed: failures.length });
    } finally {
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    }
    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
