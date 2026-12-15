// DESIGN-PROJECT-SOURCE-ONE-1213 (P1 · mbpo 0.4.14-dev.0 실기) — the Design «project» had two sources.
//
// S: the Design home listed boards from the daemon's default repository (harness.defaultRepo, else its checkout) while the
//    browser's «Send to Canvas» / «Save Component» wrote into the desktop's open folder project.
// C: on a fresh install the home said «…harness.defaultRepo…» (a config key, a dead end) and, with defaultRepo filled in,
//    «Send to Canvas» still refused with «Open a folder as a project first».
// Q: is there ONE rule now, used by the home, every board call and every desktop Design writer?
// A: the daemon's resolveDesignRepository (the desktop's open folder project → harness.defaultRepo → its checkout) answers
//    them all — the desktop asks the daemon (GET /v1/design/boards through the app page) before its own fallback.
//
//   S0  fresh universe, nothing open → home reason no-repository · Send to Canvas = «Open a folder…» note · nothing written
//   E1  only harness.defaultRepo set → Send to Canvas saves into that project (was: refused) · the home lists the same board
//   E2  «폴더 열기» (the Design home's picker → project → active project) → home, board create (POST), Send to Canvas,
//       Send N Picks and Save Component all land in that folder · the defaultRepo board is untouched · same folder twice =
//       the same project
//   E3  the app page names a project (`?project=`) → the writers follow it
//   E4  only the desktop knew the last opened folder (the daemon had none) → the pick still lands there and the daemon is told,
//       so the next home shows the same folder
//   U1  0 network requests (the page's same-origin fetch is routed into the real handlers)
//
// 세 얼굴: 관측 = `[desktop] design project from=daemon|desktop|none` + design.boards debug rows / 판단 근거 = the daemon's
//          resolveDesignRepository (one rule) / 수복과 인계 = a folder only the desktop knew is announced to the daemon ·
//          no folder → the home's one «폴더 열기» button.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard as createBoardFile } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { listProjectComponents, saveProjectComponent } from '../../../../apps/desktop/src/design/element-menu-artifacts.js';
import { browserFeature, wireDesignProject, type DesignProjectSinks } from '../../../../apps/desktop/src/features/browser/index.js';
import type { ShownProjectSource } from '../../../../apps/desktop/src/features/browser/shown-project.js';
import type { PickWithGuard } from '../../../../apps/desktop/src/design/browser-pick-multi.js';
import type { ShellContext } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { createDesignBoard, listDesignBoards } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { openDesignProjectFolder } from '../../../../apps/pwa/src/lib/design/open-design-folder.js';
import type { PickedElement } from '../../../browser-shared/browser-agent-actions.js';
import type { PickGuard } from '../../../browser-shared/browser-element-pick.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { designCheckLiveDeps, resolveDesignRepository } from '../../../nexus/api/design-check.js';
import { handleDesktopActiveProject, readActiveProject } from '../../../nexus/api/desktop-active-project.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const CELL = 'DESIGN-PROJECT-SOURCE-ONE-1213';

const pickAt = (n: number): PickedElement => ({
  selector: `button.cta-${n}`,
  outerHTML: `<button class="cta-${n}">Book ${n}</button>`,
  rect: { x: 24 + n * 140, y: 96, width: 120, height: 40 },
  text: `Book ${n}`,
  url: 'https://rooms.sim.invalid/list',
  title: 'Rooms',
  styles: { color: 'rgb(17, 24, 39)', 'background-color': 'rgb(246, 247, 249)' },
});

const canvasInput = (title: string) => ({
  title,
  steps: [{ id: 'screen-1', title, kind: 'screen' as const, frameId: 'frame-1', nextStepIds: [] }],
  frames: [{ id: 'frame-1', title, stepId: 'screen-1', device: 'web' as const, width: 1440, height: 900, layers: [] }],
});

/** The page's guard facts for a plain visible element on the top document. */
const VISIBLE: PickGuard = { inFrame: false, frameElement: false, hidden: null };

interface Project { readonly id: string; readonly name: string; readonly primaryFolder: string }

/** One universe: the daemon's real Design / active-project handlers behind the app page's same-origin fetch, and the desktop's
 *  real browser feature (its route hook and Design writers) over that page. */
function universe(root: string, opts: { lastOpenedByDesktop?: Project } = {}) {
  const projects = new Map<string, Project>();
  if (opts.lastOpenedByDesktop) projects.set(opts.lastOpenedByDesktop.id, opts.lastOpenedByDesktop);
  const stateRoot = join(root, 'instance');
  let defaultRepo: string | undefined;
  let requests = 0;
  const exists = (id: string) => projects.has(id);
  const activeProjectFolder = () => {
    const { projectId } = readActiveProject(stateRoot, exists);
    return projectId ? projects.get(projectId)?.primaryFolder ?? null : null;
  };
  // The daemon's one rule — only its reads are swapped for this universe (no checkout: a fresh install has none).
  const resolveRepository = () => resolveDesignRepository({
    ...designCheckLiveDeps, activeProjectFolder, defaultRepo: () => defaultRepo, repoRoot: (cwd?: string) => cwd ?? null,
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const daemonFetch = async (path: string, init?: RequestInit): Promise<Response> => {
    requests++;
    const url = new URL(`http://sim.invalid${path}`);
    const req = new Request(url, init);
    if (url.pathname === '/v1/projects') {
      if (req.method === 'GET') return json({ projects: [...projects.values()] });
      const body = await req.json() as { name: string; primaryFolder: string };
      const known = [...projects.values()].find((p) => p.primaryFolder === body.primaryFolder);
      if (known) return json({ project: known, created: false });
      const project = { id: `project-${projects.size + 1}`, name: body.name, primaryFolder: body.primaryFolder };
      projects.set(project.id, project);
      return json({ project, created: true }, 201);
    }
    if (url.pathname === '/v1/desktop/active-project') {
      return handleDesktopActiveProject(req, { authorize: () => true, stateRoot, exists });
    }
    if (url.pathname.startsWith('/v1/design/boards')) {
      return handleDesignBoards(req, url.pathname, { resolveRepository, projectFolder: (id) => projects.get(id)?.primaryFolder ?? null });
    }
    return json({ error: 'not-found' }, 404);
  };
  const client = { fetchResponse: daemonFetch };

  // The desktop: the app page runs pageFetchScript(...) through executeJavaScript — here `fetch` is the routed daemon.
  const window = {
    isDestroyed: () => false,
    webContents: { executeJavaScript: (code: string) => (new Function('fetch', `return ${code}`))(daemonFetch) as Promise<unknown> },
  };
  const desktopProjects: ShownProjectSource = {
    state: () => ({ activeProjectId: opts.lastOpenedByDesktop?.id ?? null }),
    listProjects: async () => [...projects.values()].map((p) => ({ project: { id: p.id, name: p.name }, displayPath: p.primaryFolder })),
  };
  const routeHooks: Array<(url: string) => void> = [];
  const hooks = new Proxy({}, {
    get: (_target, name) => (...args: unknown[]) => { if (name === 'onShellRoute') routeHooks.push(args[0] as (url: string) => void); },
  });
  const shell = { state: { window }, hooks, bus: { emit() {} }, capabilities: { projectFoldersController: () => desktopProjects } } as unknown as ShellContext;
  browserFeature.register(shell);
  let pickSink: ((pick: PickedElement, guard: PickGuard | null) => Promise<{ note: string }>) | null = null;
  let picksSink: ((picks: readonly PickWithGuard[]) => Promise<{ note: string; sent?: boolean }>) | null = null;
  let resolver: (() => Promise<string | null>) | null = null;
  const pane: DesignProjectSinks = {
    setDesignPickSink: (sink) => { pickSink = sink; },
    setDesignPicksSink: (sink) => { picksSink = sink; },
    setDesignProjectResolver: (resolve) => { resolver = resolve; },
  };
  wireDesignProject(shell, pane);
  const route = (url: string) => { for (const hook of routeHooks) hook(url); };
  route('app://elanous/design');
  return {
    client,
    route,
    setDefaultRepo: (dir: string) => { defaultRepo = dir; },
    sendToCanvas: (n: number) => pickSink!(pickAt(n), VISIBLE),
    sendPicks: (ns: number[]) => picksSink!(ns.map((n) => ({ pick: pickAt(n), guard: VISIBLE }))),
    saveComponentFolder: () => resolver!(),
    // The element menu's «Save Component» = BrowserPane.savePickArtifact: the pane's Design resolver, then saveProjectComponent
    // (browser-pane.ts · its CDP half is design-element-menu-component.ts's scene) — here the same two calls, in order.
    saveComponent: async (n: number) => {
      const folder = await resolver!();
      if (!folder) return null;
      return { folder, saved: saveProjectComponent(folder, pickAt(n), VISIBLE) };
    },
    requests: () => requests,
    projects,
  };
}

const layersIn = (folder: string): number[] =>
  createDesignStore({ projectRoot: folder }).listBoards().map((b) => createDesignStore({ projectRoot: folder }).loadBoard(b.id)?.frames[0]?.layers.length ?? -1);

export async function runDesignProjectSourceOneScene(
  ctx: Pick<SimWorldScenarioContext, 'seed' | 'recorder' | 'universeRoot'>,
): Promise<{ ok: boolean; diff: string }> {
  const root = join(ctx.universeRoot, `project-source-${ctx.seed}`);
  const cfgDir = join(root, 'configured-repo');
  const openedDir = join(root, 'Rooms site');
  const urlDir = join(root, 'Other site');
  const refusedDir = join(root, 'Refused site');
  const lastDir = join(root, 'Last opened');
  for (const dir of [cfgDir, openedDir, urlDir, lastDir, refusedDir]) mkdirSync(dir, { recursive: true });
  const realFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => { networkCalls++; throw new Error('network is off in this scene'); }) as unknown as typeof fetch;
  const log = console.log;
  const desktopLines: string[] = [];
  console.log = (...args: unknown[]) => { const line = args.map(String).join(' '); if (line.startsWith('[desktop] design project')) desktopLines.push(line); };
  try {
    const u = universe(root);
    // S0 — nothing open, nothing configured.
    const s0Home = await listDesignBoards(u.client, null);
    const s0Note = (await u.sendToCanvas(1)).note;
    const s0Folder = await u.saveComponentFolder();

    // E1 — only harness.defaultRepo: a board made from the home, then a pick sent to the canvas.
    u.setDefaultRepo(cfgDir);
    const e1Made = await createDesignBoard(u.client, canvasInput('Configured'));
    const e1Note = (await u.sendToCanvas(1)).note;
    const e1Home = await listDesignBoards(u.client, null);
    const e1Layers = layersIn(cfgDir);

    // E2 — «폴더 열기» on the Design home → that folder is THE project for every Design surface.
    const opened = await openDesignProjectFolder(u.client, async () => openedDir);
    const e2HomeBefore = await listDesignBoards(u.client, null);
    const e2Made = await createDesignBoard(u.client, canvasInput('Rooms'));
    const e2Note = (await u.sendToCanvas(2)).note;
    const e2Group = await u.sendPicks([3, 4]);
    const e2Component = await u.saveComponentFolder();
    const e2Saved = await u.saveComponent(6);
    const e2Home = await listDesignBoards(u.client, null);
    const e2Layers = layersIn(openedDir);
    const cfgAfter = layersIn(cfgDir);
    const reopened = await openDesignProjectFolder(u.client, async () => openedDir);
    const projectsAfterReopen = u.projects.size;
    // The daemon refuses the activation (403 · unreachable): the home must not claim the new folder.
    const refusing = { fetchResponse: async (path: string, init?: RequestInit) => path === '/v1/desktop/active-project'
      ? new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }) : u.client.fetchResponse(path, init) };
    const refusedOpen = await openDesignProjectFolder(refusing, async () => refusedDir);
    const refusedHome = await listDesignBoards(u.client, null);

    // E3 — the app page names another project: the writers follow `?project=`.
    u.projects.set('project-url', { id: 'project-url', name: 'Other site', primaryFolder: urlDir });
    u.route('app://elanous/design?project=project-url');
    const e3Folder = await u.saveComponentFolder();
    u.route('app://elanous/design');
    const e3Back = await u.saveComponentFolder();

    // E4 — a second universe: the desktop remembers its last opened folder, the daemon has no project and no defaultRepo.
    const last: Project = { id: 'project-last', name: 'Last opened', primaryFolder: lastDir };
    const v = universe(join(root, 'second'), { lastOpenedByDesktop: last });
    createDesignStore({ projectRoot: lastDir }).saveBoard(createBoardFile({
      id: 'board-last', projectId: last.id, ...canvasInput('Last'), updatedAt: '2026-12-13T00:00:00.000Z',
    }));
    const e4HomeBefore = await listDesignBoards(v.client, null);
    const e4Note = (await v.sendToCanvas(5)).note;
    await new Promise((r) => setTimeout(r, 0));
    const e4HomeAfter = await listDesignBoards(v.client, null);

    ctx.recorder.event('design.project-source-one', {
      cell: CELL, seed: ctx.seed, s0: s0Home.reason, e1: e1Home.repoRoot === cfgDir, e2: e2Home.repoRoot === openedDir, desktop: desktopLines.slice(-3),
    });
    const checks: Record<string, boolean> = {
      'S0 home: no-repository': s0Home.reason === 'no-repository' && s0Home.boards.length === 0,
      'S0 Send to Canvas asks for a folder': /^Open a folder as a project first/u.test(s0Note) && s0Folder === null,
      'E1 home board in defaultRepo': e1Made.ok && e1Home.repoRoot === cfgDir && e1Home.boards.length === 1 && e1Home.boards[0]?.title === 'Configured',
      'E1 Send to Canvas saves into defaultRepo': !/Open a folder/u.test(e1Note) && e1Layers.length === 1 && e1Layers[0] === 1,
      'E2 folder opened + made the open project': opened?.ok === true,
      'E2 activation refused → not done, says so': refusedOpen?.ok === false && refusedOpen.message.includes("Open Folder") && refusedHome.repoRoot === openedDir,
      'E2 home = opened folder (empty)': e2HomeBefore.repoRoot === openedDir && e2HomeBefore.reason === null && e2HomeBefore.boards.length === 0,
      'E2 board create lands in folder': e2Made.ok && e2Home.boards.length === 1 && e2Home.boards[0]?.title === 'Rooms' && e2Home.boards[0]?.id === e2Made.board.id,
      'E2 Send to Canvas + group in the same board': !/Open a folder/u.test(e2Note) && e2Group.sent === true && e2Layers.length === 1 && e2Layers[0] === 2,
      'E2 Save Component folder = home folder': e2Component === openedDir && e2Saved?.folder === openedDir,
      'E2 saved component is in the folder and on the home': listProjectComponents(openedDir).length === 1 && listProjectComponents(cfgDir).length === 0
        && e2Home.components.some((c) => c.id === e2Saved?.saved.id),
      'E2 defaultRepo board untouched': cfgAfter.length === 1 && cfgAfter[0] === 1,
      'E2 same folder twice = same project': reopened?.ok === true && opened?.ok === true && reopened.projectId === opened.projectId && projectsAfterReopen === 1,
      'E3 ?project= followed': e3Folder === urlDir && e3Back === openedDir,
      'E4 desktop-only folder still used': e4HomeBefore.reason === 'no-repository' && !/Open a folder/u.test(e4Note) && layersIn(lastDir)[0] === 1,
      'E4 daemon told → home agrees': e4HomeAfter.repoRoot === lastDir && e4HomeAfter.boards.length === 1,
      'O1 desktop says where it resolved': desktopLines.some((l) => l.endsWith('from=daemon')) && desktopLines.some((l) => l.endsWith('from=none')) && desktopLines.some((l) => l.endsWith('from=desktop')),
      'U1 network 0': networkCalls === 0 && u.requests() > 0,
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return {
      ok: failed.length === 0,
      diff: failed.length ? `failed: ${failed.join(' · ')} :: ${JSON.stringify({ s0Home, s0Note, e1Note, e1Layers, e1Home: e1Home.repoRoot, e2HomeBefore, e2Note, e2Group, e2Layers, cfgAfter, e2Component, e3Folder, e3Back, e4HomeBefore: e4HomeBefore.reason, e4Note, e4HomeAfter: e4HomeAfter.repoRoot, desktopLines })}` : '',
    };
  } finally {
    globalThis.fetch = realFetch;
    console.log = log;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'One Design project: home, board calls, Send to Canvas, Send N Picks and Save Component resolve the same folder · none → «Open a folder»',
  async run(ctx) {
    const result = await runDesignProjectSourceOneScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: 'the Design surfaces did not agree on one project folder', diff: result.diff };
  },
}];
