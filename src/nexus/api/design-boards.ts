// NEXUS · /v1/design/boards — the Design home's recent projects and the board/canvas screens' load + save
// (DESIGN-RAIL-HOME · 내부 문서 `ELANOUS-DESIGN` §2 · §8).
//
//   GET  /v1/design/boards        → { ok, repoRoot, repoSource, reason, boards: summary[] (newest first),
//                                     components: { id, name, layerCount }[] } — the browser element menu's «Save Component»
//                                     rows (`.elanous/design/components` · project-components.ts · DESIGN-ELEMENT-MENU-COMPONENT)
//   GET  /v1/design/boards/<id>   → { ok, board } · 404 { ok:false, reason }
//   POST /v1/design/boards        → { action: 'import-webclone', pack: { spec, tokens } } import analysis layers and tokens
//                                 → create from CreateDesignBoardInput (id/projectId optional) · 201 { ok, board }
//   POST /v1/design/boards/<id>   → { systemId } apply a bundled design system's tokens · 200 { ok, board }
//                                → { action: 'simulate-personas' } replay the flow and save blockers · 200 { ok, board, outcomes }
//                                → { action: 'verify-screen', recipe, runId } replay in the desktop browser and keep the
//                                  frame's screen differences (COEVO-DESIGN-MOCK-SCREEN-VERIFY) · 200 { ok, board, verification }
//                                → { action: 'export-frame', frameId } the saved frame as PNG·SVG·HTML into the project's
//                                  git-ignored outputs folder (DESIGN-EXPORT-PNG-HTML) · 200 { ok, files: project-relative[] }
//   PUT  /v1/design/boards/<id>   → save a whole DesignBoard (validateDesignBoard must pass) · 400 { reason, errors }
//                                   board.revision (from the last GET/POST/PUT) must match the stored board, else 409 stale-revision
//
// Storage is the desktop design store as-is (`apps/desktop/src/design/design-store.ts` →
// `<project>/.elanous/design/boards/<id>.json` · not git). The model is NOT copied here: this route imports the
// desktop model + store directly (both are node-only, no Electron), and package.json ships those three files.
// The project root is the same one design-check reads (the desktop's open folder project, else harness.defaultRepo, else
// the daemon checkout · resolveDesignRepository · DESIGN-PROJECT-SOURCE-ONE-1213) — unless the request
// names a project (`?project=<id>`, every method): then that project's folder, the same project the desktop shows and
// saves browser picks into (DESIGN-ELEMENT-MENU-COMPONENT · apps/pwa/src/lib/design/design-project.ts).
// An unresolved project is an empty list with a reason, not an error page. Writes are owner-authenticated at
// http-server before these handlers run.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { basename, relative } from 'node:path';

import {
  createDesignBoard,
  validateDesignBoard,
  type CreateDesignBoardInput,
  type DesignBoard,
} from '../../../apps/desktop/src/design/design-model.js';
import {
  createDesignStore,
  exportDesignFrame,
  type DesignBoardSummary,
  type DesignStore,
} from '../../../apps/desktop/src/design/design-store.js';
import {
  projectComponentRows,
  type ProjectComponentRow,
} from '../../../apps/desktop/src/design/project-components.js';
import { importWebcloneBoard, WEBCLONE_IMPORT_ACTION } from '../../design/design-library.js';
import { simulateDesignPersonas } from '../../persona/presets.js';
import { getProject } from '../../project/project-store.js';
import { debug } from '../../debug/log.js';
import { webOrigin } from '../../browser-shared/browser-playtest.js';
import { bridgeLayoutDriver, parseMockScreenRecipe, verifyMockScreen, type ScreenBridgeCall } from '../../rtcu/mock-screen-verify.js';
import { designCheckLiveDeps, resolveDesignRepository, type DesignRepository } from './design-check.js';
import { handleDesignApply } from './design-apply.js';
import { jsonResponse } from './json-response.js';
import { DESIGN_BOARD_PATH_PREFIX, DESIGN_BOARDS_PATH } from './rest-route-paths.js';

const SAFE_BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** Wire row for the home's «recent projects». */
export interface DesignBoardListRow {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly device: DesignBoardSummary['activeDevice'];
  readonly stepCount: number;
  readonly frameCount: number;
  readonly updatedAt: string;
}

export type DesignBoardsListReason = 'no-repository' | 'no-directory' | 'unreadable' | null;

/** Where the boards live: design-check's repository, or (`project`) the folder of the project the request names. */
export type DesignBoardsRepository = { repoRoot: string | null; repoSource: DesignRepository['repoSource'] | 'project' };

export interface DesignBoardsRouteDeps {
  resolveRepository: () => DesignBoardsRepository;
  /** A registered project's folder (`?project=<id>`) · null = unknown project or no folder. */
  projectFolder: (projectId: string) => string | null;
  isDirectory: (path: string) => boolean;
  store: (projectRoot: string) => DesignStore;
  /** The project's saved components (the element menu's «Save Component») — the Design home's «Project components». */
  components: (projectRoot: string) => readonly ProjectComponentRow[];
  now: () => string;
  newId: () => string;
  /** COEVO-DESIGN-MOCK-SCREEN-VERIFY — the desktop in-app browser the screen replay drives (default: the desktop bridge). */
  screen: ScreenBridgeCall;
}

const liveDeps: DesignBoardsRouteDeps = {
  resolveRepository: () => resolveDesignRepository(designCheckLiveDeps),
  projectFolder: (projectId) => {
    try { return getProject(projectId)?.primaryFolder ?? null; } catch { return null; }
  },
  isDirectory: (path) => {
    try { return existsSync(path) && statSync(path).isDirectory(); } catch { return false; }
  },
  store: (projectRoot) => createDesignStore({ projectRoot }),
  components: (projectRoot) => projectComponentRows(projectRoot),
  now: () => new Date().toISOString(),
  newId: () => `board-${randomUUID().slice(0, 8)}`,
  screen: async (tool, args) => (await import('../../tool-runtime/desktop-browser-runtimes.js')).callDesktopBrowser(tool, args),
};

function toRow(s: DesignBoardSummary): DesignBoardListRow {
  return {
    id: s.id, projectId: s.projectId, title: s.title, device: s.activeDevice,
    stepCount: s.stepCount, frameCount: s.frameCount, updatedAt: s.updatedAt,
  };
}

/**
 * Optimistic-concurrency token: a hash of the stored board's content (never a timestamp — two writes can share one,
 * and clients pin their own clock). It rides on the wire as `board.revision`; it is not stored in the board file.
 */
export function boardRevision(board: DesignBoard): string {
  return createHash('sha256').update(JSON.stringify(board)).digest('hex').slice(0, 16);
}

function withRevision(board: DesignBoard): DesignBoard & { revision: string } {
  return { ...board, revision: boardRevision(board) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolve the project; `null` root carries the reason the list is empty. */
function project(deps: DesignBoardsRouteDeps): DesignBoardsRepository & { reason: DesignBoardsListReason } {
  const repo = deps.resolveRepository();
  if (!repo.repoRoot) return { ...repo, reason: 'no-repository' };
  if (!deps.isDirectory(repo.repoRoot)) return { ...repo, reason: 'no-directory' };
  return { ...repo, reason: null };
}

/** `?project=<id>` → the deps read that project's folder (unknown id → no-repository); no id → unchanged. */
function forProject(deps: DesignBoardsRouteDeps, projectId: string | null): DesignBoardsRouteDeps {
  if (!projectId) return deps;
  return { ...deps, resolveRepository: () => ({ repoRoot: deps.projectFolder(projectId), repoSource: 'project' }) };
}

/** The list body (exported for tests and the sim scene without booting HTTP). */
export function listDesignBoardRows(overrides: Partial<DesignBoardsRouteDeps> = {}, projectId: string | null = null): {
  ok: true; repoRoot: string | null; repoSource: DesignBoardsRepository['repoSource']; reason: DesignBoardsListReason;
  detail?: string; boards: DesignBoardListRow[]; components: ProjectComponentRow[];
} {
  const deps = forProject({ ...liveDeps, ...overrides }, projectId);
  const p = project(deps);
  if (p.reason) {
    debug.log('design.boards', 'listed', { repoRoot: p.repoRoot, reason: p.reason });
    return { ok: true, repoRoot: p.repoRoot, repoSource: p.repoSource, reason: p.reason, boards: [], components: [] };
  }
  // One unreadable component file must not hide the boards (and the other way round): each list fails on its own.
  let components: ProjectComponentRow[] = [];
  try { components = [...deps.components(p.repoRoot!)]; }
  catch (error) { debug.log('design.boards', 'components-unreadable', { repoRoot: p.repoRoot, error: errorText(error) }); }
  try {
    const boards = deps.store(p.repoRoot!).listBoards().map(toRow)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id.localeCompare(b.id)));
    debug.log('design.boards', 'listed', { repoRoot: p.repoRoot, count: boards.length, components: components.length });
    return { ok: true, repoRoot: p.repoRoot, repoSource: p.repoSource, reason: null, boards, components };
  } catch (error) {
    // One unreadable board file must not look like «the daemon is down»: the home shows the reason line.
    debug.log('design.boards', 'listed', { repoRoot: p.repoRoot, reason: 'unreadable', error: errorText(error) });
    return { ok: true, repoRoot: p.repoRoot, repoSource: p.repoSource, reason: 'unreadable', detail: errorText(error), boards: [], components };
  }
}

async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try { return { ok: true, body: await req.json() }; } catch { return { ok: false }; }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** GET list · GET one · POST create · PUT save. `pathname` is the full request path. */
export async function handleDesignBoards(
  req: Request,
  pathname: string,
  overrides: Partial<DesignBoardsRouteDeps> = {},
): Promise<Response> {
  let projectId: string | null = null;
  try { projectId = new URL(req.url).searchParams.get('project') || null; } catch { projectId = null; }
  const deps = forProject({ ...liveDeps, ...overrides }, projectId);
  const method = req.method.toUpperCase();

  if (pathname === DESIGN_BOARDS_PATH) {
    if (method === 'GET') return jsonResponse(listDesignBoardRows(deps), 200);
    if (method === 'POST') return createBoard(req, deps);
    return jsonResponse({ ok: false, reason: 'method-not-allowed' }, 405);
  }
  if (!pathname.startsWith(DESIGN_BOARD_PATH_PREFIX)) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
  const tail = pathname.slice(DESIGN_BOARD_PATH_PREFIX.length);
  const applyPath = tail.endsWith('/apply-to-code');
  let id: string;
  try { id = decodeURIComponent(applyPath ? tail.slice(0, -'/apply-to-code'.length) : tail); } catch { id = ''; }
  if (!SAFE_BOARD_ID.test(id)) return jsonResponse({ ok: false, reason: 'invalid-id' }, 400);
  if (applyPath) {
    if (method !== 'POST') return jsonResponse({ ok: false, reason: 'method-not-allowed' }, 405);
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
    return handleDesignApply(req, p.repoRoot!, id, () => deps.store(p.repoRoot!).loadBoard(id));
  }
  if (method === 'GET') return getBoard(id, deps);
  if (method === 'POST') return runBoardAction(req, id, deps);
  if (method === 'PUT') return saveBoard(req, id, deps);
  return jsonResponse({ ok: false, reason: 'method-not-allowed' }, 405);
}

async function runBoardAction(req: Request, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const parsed = await readJson(req);
  if (!parsed.ok || !isObj(parsed.body)) return jsonResponse({ ok: false, reason: 'invalid-system' }, 400);
  const { action, systemId } = parsed.body;
  if (action === 'export-frame') return exportFrame(parsed.body.frameId, id, deps);
  if (action === 'verify-screen') return verifyScreen(parsed.body, id, deps);
  if (action !== 'simulate-personas' && typeof systemId !== 'string') return jsonResponse({ ok: false, reason: 'invalid-system' }, 400);
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  const store = deps.store(p.repoRoot!);
  try {
    const board = store.loadBoard(id);
    if (!board) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    if (action === 'simulate-personas') {
      if (!board.steps.length || !board.frames.length) return jsonResponse({ ok: false, reason: 'empty-project' }, 422);
      const result = simulateDesignPersonas(board);
      const changed = boardRevision(result.board) !== boardRevision(board);
      const saved = changed ? store.saveBoard({ ...result.board, updatedAt: deps.now() }) : board;
      debug.log('design.boards', 'personas-simulated', { boardId: id, outcomes: result.outcomes, changed });
      return jsonResponse({ ok: true, board: withRevision(saved), outcomes: result.outcomes }, 200);
    }
    if (typeof systemId !== 'string') return jsonResponse({ ok: false, reason: 'invalid-system' }, 400);
    const result = store.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'apply-design-system', boardId: id, systemId } });
    return jsonResponse({ ok: true, board: withRevision(result.board) }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, reason: action === 'simulate-personas' ? 'simulation-failed' : 'apply-failed', errors: [errorText(error)] }, 400);
  }
}

/** COEVO-DESIGN-MOCK-SCREEN-VERIFY: the board's «screen check» — replay the recipe in the desktop browser, measure the
 *  rendered page against the frame's layout contract and keep the differences on the frame (its badges) for this run. */
async function verifyScreen(body: Record<string, unknown>, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const recipe = parseMockScreenRecipe(body.recipe, id);
  const runId = body.runId;
  if (!recipe || typeof runId !== 'string' || !SAFE_BOARD_ID.test(runId)) return jsonResponse({ ok: false, reason: 'invalid-recipe' }, 400);
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  const store = deps.store(p.repoRoot!);
  try {
    const result = await verifyMockScreen(recipe, runId, store, {
      mode: 'canvas-api', driver: bridgeLayoutDriver(deps.screen, recipe.url),
      scope: { origins: [webOrigin(recipe.url)], maxSteps: recipe.steps.length },
    });
    const verification = 'verification' in result ? result.verification : undefined;
    if (!verification) {
      debug.log('design.boards', 'screen-verify-refused', { boardId: id, runId, result });
      return jsonResponse({ ok: false, reason: 'screen-refused', result }, 409);
    }
    debug.log('design.boards', 'screen-verified', { boardId: id, runId, cards: verification.cards.length });
    return jsonResponse({ ok: true, board: withRevision(store.loadBoard(id)!), verification }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'screen-verify-failed', errors: [errorText(error)] }, 400);
  }
}

/** DESIGN-EXPORT-PNG-HTML: the frame screen's «내보내기» — the saved frame, never the unsaved canvas. */
async function exportFrame(frameId: unknown, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  if (typeof frameId !== 'string' || !SAFE_BOARD_ID.test(frameId)) return jsonResponse({ ok: false, reason: 'invalid-frame' }, 400);
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  try {
    const files = await exportDesignFrame(p.repoRoot!, id, frameId);
    const rows = files.map((file) => relative(p.repoRoot!, file));
    debug.log('design.boards', 'frame-exported', { boardId: id, frameId, files: rows });
    // DESKTOP-SHARP-LAZY: no PNG in the export = sharp could not load here — SVG/HTML exported, PNG reported unavailable
    return jsonResponse({ ok: true, files: rows, ...(rows.some((row) => row.endsWith('.png')) ? {} : { unavailable: ['png'] }) }, 200);
  } catch (error) {
    const text = errorText(error);
    const status = text === 'design frame not found' ? 404 : text === 'empty frame' ? 422 : 400;
    debug.log('design.boards', 'frame-export-refused', { boardId: id, frameId, error: text });
    return jsonResponse({ ok: false, reason: status === 404 ? 'not-found' : status === 422 ? 'empty-frame' : 'export-failed', errors: [text] }, status);
  }
}

function getBoard(id: string, deps: DesignBoardsRouteDeps): Response {
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 404);
  try {
    const board = deps.store(p.repoRoot!).loadBoard(id);
    if (!board) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    return jsonResponse({ ok: true, board: withRevision(board) }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'unreadable', detail: errorText(error) }, 422);
  }
}

async function createBoard(req: Request, deps: DesignBoardsRouteDeps): Promise<Response> {
  const parsed = await readJson(req);
  if (!parsed.ok || !isObj(parsed.body)) return jsonResponse({ ok: false, reason: 'invalid-json' }, 400);
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  const input = parsed.body as Partial<CreateDesignBoardInput>;
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : deps.newId();
  if (!SAFE_BOARD_ID.test(id)) return jsonResponse({ ok: false, reason: 'invalid-id' }, 400);
  const projectId = typeof input.projectId === 'string' && input.projectId.trim()
    ? input.projectId.trim()
    : basename(p.repoRoot!) || 'project';
  if (parsed.body.action === WEBCLONE_IMPORT_ACTION) {
    try {
      const result = importWebcloneBoard(deps.store(p.repoRoot!), { id, projectId, updatedAt: deps.now() }, parsed.body.pack);
      if (result.status === 'rejected') {
        debug.log('design.boards', 'webclone-rejected', { id, reason: result.reason, layerCount: result.layerCount });
        return jsonResponse({ ok: false, reason: 'invalid-asset-pack', errors: [result.reason], layerCount: result.layerCount }, 400);
      }
      if (result.status === 'exists') return jsonResponse({ ok: false, reason: 'exists' }, 409);
      const { board, guidance } = result;
      debug.log('design.boards', 'webclone-imported', { id, frames: board.frames.length, tokens: Object.keys(board.themeTokens).length });
      return jsonResponse({ ok: true, board: withRevision(board), guidance }, 201);
    } catch (error) {
      return jsonResponse({ ok: false, reason: 'import-save-failed', errors: [errorText(error)] }, 400);
    }
  }
  let board: DesignBoard;
  try {
    board = createDesignBoard({ ...input, id, projectId, title: String(input.title ?? ''), updatedAt: deps.now() } as CreateDesignBoardInput);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'invalid-board', errors: [errorText(error)] }, 400);
  }
  const store = deps.store(p.repoRoot!);
  try {
    if (store.loadBoard(id)) return jsonResponse({ ok: false, reason: 'exists' }, 409);
    const saved = store.saveBoard(board);
    debug.log('design.boards', 'created', { repoRoot: p.repoRoot, id });
    return jsonResponse({ ok: true, board: withRevision(saved) }, 201);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'invalid-board', errors: [errorText(error)] }, 400);
  }
}

async function saveBoard(req: Request, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const parsed = await readJson(req);
  if (!parsed.ok) return jsonResponse({ ok: false, reason: 'invalid-json' }, 400);
  const raw = isObj(parsed.body) && isObj(parsed.body.board) ? parsed.body.board : parsed.body;
  const baseRevision = isObj(raw) && typeof raw.revision === 'string' ? raw.revision : null;
  const checked = validateDesignBoard(raw);
  if (!checked.ok) return jsonResponse({ ok: false, reason: 'invalid-board', errors: checked.errors }, 400);
  if (checked.board.id !== id) return jsonResponse({ ok: false, reason: 'id-mismatch' }, 400);
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  const store = deps.store(p.repoRoot!);
  // Compare-and-save: no await between this read and the write, so in this daemon two saves cannot interleave.
  try {
    const current = store.loadBoard(id);
    if (!current) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    if (baseRevision !== boardRevision(current)) {
      return jsonResponse({ ok: false, reason: 'stale-revision', board: withRevision(current) }, 409);
    }
  } catch (error) {
    // Never overwrite a board we cannot read: the person's old file stays as it is.
    return jsonResponse({ ok: false, reason: 'unreadable', detail: errorText(error) }, 422);
  }
  try {
    const saved = store.saveBoard(checked.board);
    debug.log('design.boards', 'saved', { repoRoot: p.repoRoot, id });
    return jsonResponse({ ok: true, board: withRevision(saved) }, 200);
  } catch (error) {
    // data-el lint (desktop frames) or a refused path: still the caller's board that is wrong.
    return jsonResponse({ ok: false, reason: 'invalid-board', errors: [errorText(error)] }, 400);
  }
}
