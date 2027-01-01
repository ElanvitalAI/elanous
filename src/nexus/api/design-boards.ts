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
import { recordDesignEvent, type DesignEvent } from '../../design/design-events.js';
import { listGeneratedMedia } from '../../design/genjob-media-ref.js';
import { noteOwner, mayTouch } from '../../graph-runner/run-owner.js';
import { createGuardedDesignDevice } from '../../graph-runner/capability-providers/design-gen-registry.js';
import { listDesignOrders, startDesignOrder, retryDesignOrder } from './design-orders.js';
import type { DesignGenPorts } from '../../graph-runner/genjob-design-provider.js';
import { SubmitRefused } from '../../graph-runner/gen-job.js';
import { designRunEngine } from './graphs-api.js';
import { isProjectPngName } from '../../design/png-name.js';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { openMemberServerStore } from '../members/open-member-store.js';
import { canLockSpaceSystem, lockSpaceSystem, resolveSpaceSystemDefault, unlockSpaceSystem } from '../../design/space-system-default.js';
import { libraryDir } from '../../design/design-library.js';
import { defaultDesignSystemsDir, listDesignSystems, readDesignSystemTokens } from '../../design/design-systems.js';
import { readCssRootTokens } from '../../design/css-root-tokens.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { noteStep } from '../../rtcu/run-undo.js';

import {
  createDesignBoard,
  DESIGN_IMAGE_MAX_BYTES,
  DESIGN_IMAGE_MAX_DIMENSION,
  validateDesignBoard,
  type CreateDesignBoardInput,
  type DesignBoard,
} from '../../../apps/desktop/src/design/design-model.js';
import { isHeic, jpegOfHeic } from '../../image/heic.js';
import { frameSvg } from '../../design/free-canvas.js';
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
import { loadPalettes, savePalette, type PaletteRoles, type PaletteScope } from '../../design/palette-store.js';
import { frameFromWindow, maskText } from '../../rtcu/window-to-frame.js';
import type { ScreenView } from '../../graph-runner/capability-providers/computer-use-recipe.js';
import { paletteFromImage, paletteFromPage } from '../../design/palette-extract.js';
import { styleGuideFromWorks } from '../../design/style-guide-from-works.js';
import { promotePaletteToSystem } from '../../design/system-from-extract.js';
import { boardFromPrompt, BrainUnavailableError, StyleGuideUnavailableError } from '../../design/board-from-prompt.js';
import { approvedReferences, approveReference, selectedReferenceText, revokeReference } from '../../design/approved-references.js';
import { isStyleKitUse, CostApprovalRequiredError, type StyleKitCostEstimate, type StyleKitUse } from '../../design/style-kit-by-use.js';
import { saveStyleGuide, readStyleGuide, confirmStyleGuide, listConfirmedStyleGuides } from '../../design/style-guide-store.js';
import { proposeEdit } from '../../design/propose-edit.js';
import { applyCanvasOps, CanvasOpRefused, describeBoard, type CanvasOp } from '../../design/canvas-ops.js';
import { projectDesignMd } from '../../design/project-design-md.js';
import { listDocs, readDoc } from '../../design/docs/doc-files.js';
import { embedSaid, embedsOf, EmbedRefused, freshEmbeds, settleEmbeds, takeEmbedsAlong, touchesDocuments } from '../../design/embeds/embed-files.js';
import { freshLaid } from '../../design/embeds/laid-files.js';
import { laidOf, withoutOriginal } from '../../design/embeds/laid.js';
import { embedOf, isEmbedKind } from '../../design/embeds/embed-ref.js';
import { askCanvas, CANVAS_ANSWER_TOKENS, CANVAS_SILENCE_MS, CANVAS_WISH_MAX } from '../../design/canvas-ask.js';
import { findDesignLayer } from '../../design/layer-style-edit.js';
import { executeAllNotes, executeLayerNote, executeMomentNote } from '../../design/note-execution.js';
import { simulateDesignPersonas } from '../../persona/presets.js';
import { getProject } from '../../project/project-store.js';
import { copyDesignProject } from '../../design/project-copy.js';
import { canonical, mergeDocuments } from '../../design/design-sync-merge.js';
import { debug } from '../../debug/log.js';
import { replayRecipe, webOrigin } from '../../browser-shared/browser-playtest.js';
import { playtestFrameHtml, walkPlaytest } from '../../design/playtest-browser.js';
import { bridgeLayoutDriver, parseMockScreenRecipe, verifyMockScreen, type MockScreenRecipe, type ScreenBridgeCall } from '../../rtcu/mock-screen-verify.js';
import { comparePins, type ScreenMeasure, type ScreenName } from '../../design/three-screens.js';
import { designCheckLiveDeps, resolveDesignRepository, type DesignRepository } from './design-check.js';
import { handleDesignApply } from './design-apply.js';
import { noteRun } from '../../rtcu/run-surfaces.js';
import { setDesignCloudChoice } from '../../design/design-cloud-choice.js';
import { designCloudView, type DesignCloudSign, type DesignCloudView } from '../../design/design-sync.js';
import { saveWithHistory } from './design-docs.js';
import { jsonResponse } from './json-response.js';
import { DESIGN_BOARD_PATH_PREFIX, DESIGN_BOARDS_PATH } from './rest-route-paths.js';

const DOCUMENTS_NAMED = 80; // not-policy: names in one question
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
  readonly project?: string;
  readonly archivedAt?: string;
  readonly previewSvg?: string;
  readonly unreadable?: string;
  /** Where the document lives: on this computer only, in the member's cloud space too, or on its way there. */
  readonly cloud?: DesignCloudSign;
}

export type DesignBoardsListReason = 'no-repository' | 'no-directory' | 'unreadable' | null;

/** Where the boards live: design-check's repository, or (`project`) the folder of the project the request names. */
export type DesignBoardsRepository = { repoRoot: string | null; repoSource: DesignRepository['repoSource'] | 'own' };

/** Where the first board of a person without a project folder goes: `~/Elanous/Design`. Not in Documents: the system would ask there. */
export function ownDesignFolder(found: DesignRepository, home: string = homedir()): DesignBoardsRepository {
  return found.repoRoot === null && found.repoSource === null ? { repoRoot: join(home, 'Elanous', 'Design'), repoSource: 'own' } : found;
}

export interface DesignBoardsRouteDeps {
  /** Override the instance ledger location for an isolated caller. */
  undoRoot?: string;
  /** External member-session verifier; production uses the member server store. */
  authenticateGuideMember?: (req: Request) => Promise<string>;
  resolveRepository: () => DesignBoardsRepository;
  /** The folder of a request that names no project, where the request does name one. */
  ownRepository?: () => DesignBoardsRepository;
  /** false: this caller sees a document on a board as the picture it is; it reads, names and writes no file of the project (a web link).
   *  'open': it is also told which document of docs/ that is, so that its page can open it; putting one on a board stays refused (the outside door). */
  embeds: boolean | 'open';
  /** A registered project's folder (`?project=<id>`) · null = unknown project or no folder. */
  projectFolder: (projectId: string) => string | null;
  isDirectory: (path: string) => boolean;
  store: (projectRoot: string) => DesignStore;
  /** The project's saved components (the element menu's «Save Component») — the Design home's «Project components». */
  components: (projectRoot: string) => readonly ProjectComponentRow[];
  now: () => string;
  newId: () => string;
  ask: (system: string, user: string) => Promise<string>;
  /** COEVO-DESIGN-MOCK-SCREEN-VERIFY — the desktop in-app browser the screen replay drives (default: the desktop bridge). */
  screen: ScreenBridgeCall;
  /** Reads the size of a running Windows virtual PC, away from the daemon thread. */
  windowsSize: () => Promise<import('../../rtcu/multi-os/windows-screen.js').WindowsScreenResult>;
  phoneScreen?: ScreenBridgeCall;
  windowsScreen?: ScreenBridgeCall;
  /** A trusted desktop reader must enforce the person's window approval. Never accept a view from the request. */
  readApprovedWindow: (approvalId: string) => Promise<ScreenView | null>;
  /** TRIO-ONE-RUN — the instance folder that keeps what each surface did under a run number. */
  instanceRoot: () => string;
  askEdit: (system: string, user: string, maxTokens?: number) => Promise<string>;
  askCanvasAuthor?: (system: string, user: string, maxTokens: number) => Promise<{ text: string; provider: string; model: string }>;
  /** iPhone photo to JPEG; null = this computer cannot. */
  heic?: (bytes: Uint8Array) => Promise<Buffer | null>;
  designRun: typeof designRunEngine;
  designDevice: (root: string, project: string) => DesignGenPorts;
  person: string | null;
  costLimitUsd?: number;
  onCostEstimate?: (estimate: StyleKitCostEstimate) => void;
}

const liveDeps: DesignBoardsRouteDeps = {
  embeds: true,
  designRun: designRunEngine,
  designDevice: (root, projectRoot) => createGuardedDesignDevice({ root, projectRoot }),
  person: null,
  instanceRoot: effectiveInstanceRoot,
  resolveRepository: () => ownDesignFolder(resolveDesignRepository(designCheckLiveDeps)),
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
  ask: async (system, user) => {
    const { loadCopilotPolicy } = await import('../../copilot/goal.js');
    const { roleLlm } = await import('../../loop-agent/role-llm.js');
    const policy = loadCopilotPolicy();
    const brain = roleLlm(policy.clarify.llmRole, { maxTokens: policy.clarify.maxTokens, site: 'design-board', timeoutMs: policy.clarify.timeoutMs });
    if (!brain) throw new BrainUnavailableError();
    return (await brain.complete(system, user)).text;
  },
  screen: async (tool, args) => (await import('../../tool-runtime/desktop-browser-runtimes.js')).callDesktopBrowser(tool, args),
  windowsSize: async () => (await import('../../rtcu/multi-os/windows-screen-process.js')).measureWindowsScreenInChild(),
  readApprovedWindow: async (app) => {
    const reply = await (await import('../../tool-runtime/desktop-browser-runtimes.js')).callDesktopBrowser('desktop_browser_design_window', { app });
    return reply.ok === true && isObj(reply.view) && Array.isArray(reply.view.elements) ? reply.view as unknown as ScreenView : null;
  },
  askCanvasAuthor: async (system, user, maxTokens) => {
    let provider = '', model = '';
    const text = await (await import('../../llm.js')).streamLLM([{ role: 'system', content: system }, { role: 'user', content: user }], () => {}, { maxTokens, temperature: 0, streamIdleTimeoutMs: CANVAS_SILENCE_MS, onResolvedProvider: (name, id) => { provider = name; model = id; } });
    return { text, provider, model };
  },
  askEdit: async (system, user, maxTokens = 800) => (await import('../../llm.js')).streamLLM(
    [{ role: 'system', content: system }, { role: 'user', content: user }], () => {}, { maxTokens, temperature: 0, ...(maxTokens >= CANVAS_ANSWER_TOKENS ? { streamIdleTimeoutMs: CANVAS_SILENCE_MS } : {}) },
  ),
};

function toRow(s: DesignBoardSummary): DesignBoardListRow {
  return {
    id: s.id, projectId: s.projectId, title: s.title, device: s.activeDevice,
    stepCount: s.stepCount, frameCount: s.frameCount, updatedAt: s.updatedAt,
    ...(s.project === undefined ? {} : { project: s.project }),
    ...(s.archivedAt === undefined ? {} : { archivedAt: s.archivedAt }),
    ...(s.unreadable === undefined ? {} : { unreadable: s.unreadable }),
  };
}

/**
 * Optimistic-concurrency token: a hash of the stored board's content (never a timestamp — two writes can share one,
 * and clients pin their own clock). It rides on the wire as `board.revision`; it is not stored in the board file.
 */
export function boardRevision(board: DesignBoard): string {
  return createHash('sha256').update(JSON.stringify(board)).digest('hex').slice(0, 16);
}

function screenBoardRevision(board: DesignBoard): string {
  return boardRevision({ ...board, frames: board.frames.map(({ verification: _verification, ...frame }) => frame) });
}

function withRevision(board: DesignBoard): DesignBoard & { revision: string } {
  const measuredBoard = screenBoardRevision(board);
  const frames = board.frames.map(frame => {
    const verification = frame.verification;
    if (!verification?.checkedBoard || verification.checkedBoard === measuredBoard) return frame;
    return { ...frame, verification: { ...verification, old: true, cards: verification.cards.map(card => ({ ...card, detail: card.detail.endsWith(' - old') ? card.detail : `${card.detail} - old` })) } };
  });
  return { ...board, frames, revision: boardRevision(board) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolve the project; `null` root carries the reason the list is empty. */
function project(deps: DesignBoardsRouteDeps): DesignBoardsRepository & { reason: DesignBoardsListReason } {
  const repo = deps.resolveRepository();
  if (!repo.repoRoot) return { ...repo, reason: 'no-repository' };
  if (repo.repoSource !== 'own' && !deps.isDirectory(repo.repoRoot)) return { ...repo, reason: 'no-directory' };
  return { ...repo, reason: null };
}

/** `?project=<id>` → the deps read that project's folder (unknown id → no-repository); no id → unchanged. */
function forProject(deps: DesignBoardsRouteDeps, projectId: string | null): DesignBoardsRouteDeps {
  if (!projectId) return deps;
  return { ...deps, ownRepository: deps.resolveRepository, resolveRepository: () => ({ repoRoot: deps.projectFolder(projectId), repoSource: 'project' }) };
}

/** One grey point, drawn over the whole place of a photo. */
const PHOTO_FIELD = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" preserveAspectRatio="none"><rect width="9" height="9" fill="#d6d9e0"/></svg>')}`;

/** The list body (exported for tests and the sim scene without booting HTTP). */
export function listDesignBoardRows(overrides: Partial<DesignBoardsRouteDeps> = {}, projectId: string | null = null): {
  ok: true; repoRoot: string | null; repoSource: DesignBoardsRepository['repoSource']; reason: DesignBoardsListReason;
  detail?: string; boards: DesignBoardListRow[]; components: ProjectComponentRow[]; cloud?: Omit<DesignCloudView, 'signOf'>;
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
    const summaries = deps.store(p.repoRoot!).listBoards(), { signOf, ...cloud } = designCloudView(deps.instanceRoot(), p.repoRoot!);
    // one broken file never hides the others: it is named in `detail`
    const unreadable = summaries.find((summary) => summary.unreadable)?.unreadable;
    const boards = summaries.filter((summary) => !summary.unreadable).map((summary) => {
      const row = { ...toRow(summary), cloud: signOf(summary.id) };
      if (summary.unreadable) return row;
      try {
        const board = deps.store(p.repoRoot!).loadBoard(summary.id);
        const face = board?.frames.find((f) => f.layers.length > 0) ?? board?.frames[0], whole = board && face ? frameSvg(board, face) : undefined; // an empty first screen says nothing
        const fits = (svg: string) => Buffer.byteLength(svg, 'utf8') <= 200 * 1024; // not-policy: preview response cap
        // A photo of the document is too big for a card: a grey field stands where it is, the rest of the picture stays.
        const svg = whole && !fits(whole) ? whole.replace(/href="data:image[^"]*"/gu, `href="${PHOTO_FIELD}" data-photo=""`) : whole;
        return svg && fits(svg)
          ? { ...row, previewSvg: svg } : row;
      } catch (error) { debug.log('design.boards', 'preview-failed', { id: summary.id, error: errorText(error) }); return row; }
    })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id.localeCompare(b.id)));
    debug.log('design.boards', 'listed', { repoRoot: p.repoRoot, count: boards.length, components: components.length });
    return { ok: true, repoRoot: p.repoRoot, repoSource: p.repoSource, reason: unreadable && boards.length === 0 ? 'unreadable' : null, ...(unreadable ? { detail: unreadable } : {}), boards, components, cloud };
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

/** What names a document is taken out of an answer; the picture stays. */
async function withoutDocuments(response: Response, open: boolean): Promise<Response> {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return response;
  const text = await response.text();
  if (!text.includes('"imageData"') && !text.includes('"summary"')) return new Response(text, response);
  const bare = JSON.parse(text, (key, value: unknown) => key === 'summary' ? undefined : isObj(value) && value.kind === 'image' && typeof value.imageData === 'string' ? (embedOf(value as { kind: string; imageData: string }) ? (open && embedOf(value as { kind: string; imageData: string })!.path.startsWith('docs/') ? value : { ...value, imageData: undefined }) : laidOf(value as { kind: string; imageData: string }) ? { ...value, imageData: withoutOriginal(value.imageData) } : value) : value) as unknown;
  return jsonResponse(bare, response.status);
}

// Observe only completed user actions; bodies and board contents never enter the log.
export async function handleDesignBoards(req: Request, pathname: string, overrides: Partial<DesignBoardsRouteDeps> = {}): Promise<Response> {
  let action: DesignEvent['action'] | undefined;
  const method = req.method.toUpperCase();
  if (method === 'GET' && pathname === DESIGN_BOARDS_PATH && req.headers.has('x-design-home')) action = 'home';
  if (method === 'PUT') action = 'edit';
  if (method === 'POST') {
    const body = await readJson(req.clone());
    const input = body.ok && isObj(body.body) ? body.body : {};
    if (pathname === DESIGN_BOARDS_PATH && input.action !== 'extract-palette' && input.action !== 'draft-style-guide') action = 'create';
    else if (pathname.endsWith('/apply-to-code') && (input.action === 'apply' || input.action === 'reject')) action = 'apply';
    else if (pathname !== DESIGN_BOARDS_PATH && !pathname.endsWith('/apply-to-code') && (typeof input.systemId === 'string' || !input.action)) action = 'apply';
  }
  const answered = await handleDesignBoardsInner(req, pathname, overrides), response = overrides.embeds === false || overrides.embeds === 'open' ? await withoutDocuments(answered, overrides.embeds === 'open') : answered;
  if (action) {
    let body: Record<string, unknown> = {};
    try { const parsed = await response.clone().json(); if (isObj(parsed)) body = parsed; } catch { /* no structured reason */ }
    // A clarification is not a created board; a deliberate reject is a refusal.
    if (!(action === 'create' && response.ok && !body.board)) {
      const refused = !response.ok || body.status === 'rejected';
      try {
        recordDesignEvent({ operationId: req.headers.get('x-design-operation-id') || randomUUID(), action,
          outcome: refused ? 'refused' : 'success', ...(refused ? { reason: typeof body.reason === 'string' ? body.reason : 'other' } : {}) });
      } catch { console.error('Could not record design event'); }
    }
  }
  return response;
}

/** GET list · GET one · POST create · PUT save. `pathname` is the full request path. */
async function handleDesignBoardsInner(
  req: Request,
  pathname: string,
  overrides: Partial<DesignBoardsRouteDeps> = {},
): Promise<Response> {
  let projectId: string | null = null;
  try { projectId = new URL(req.url).searchParams.get('project') || null; } catch { projectId = null; }
  const deps = forProject({ ...liveDeps, ...overrides, ...(overrides.askEdit && !overrides.askCanvasAuthor ? { askCanvasAuthor: undefined } : {}) }, projectId);
  const method = req.method.toUpperCase();

  if (pathname === DESIGN_BOARDS_PATH) {
    if (method === 'GET' && new URL(req.url).searchParams.has('themes')) {
      // The themes a board can take: every bundled system, with the colors its card is drawn in.
      return jsonResponse({ ok: true, themes: listDesignSystems(defaultDesignSystemsDir()).map(({ id: themeId, name, category, summary, swatch, fonts }) => ({ id: themeId, name, category, summary, swatch, fonts })) }, 200);
    }
    if (method === 'GET' && new URL(req.url).searchParams.has('cloud')) {
      const { signOf: _signOf, ...cloud } = designCloudView(deps.instanceRoot(), '/');
      return jsonResponse({ ok: true, cloud }, 200);
    }
    if (method === 'GET') {
      try {
        const p = project(deps);
        const dir = p.repoRoot && join(p.repoRoot, '.elanous', 'design');
        let assets: string[] = [];
        if (dir && existsSync(dir) && lstatSync(dir).isDirectory() && lstatSync(join(p.repoRoot!, '.elanous')).isDirectory()) {
          assets = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile() && isProjectPngName(entry.name)).map(entry => entry.name).sort();
        }
        const spaceId = new URL(req.url).searchParams.get('space');
        const hasSession = (req.headers.get('cookie') ?? '').includes('__Host-elanous_member_session=');
        const lock = await spaceLock(req);
        const canLock = !!spaceId && hasSession && await canLockSpaceSystem(spaceId, await authenticatedMember(req));
        const listed = listDesignBoardRows(deps);
        // Only a person who is signed in to the space can approve; nobody else is told what is approved.
        const approved = spaceId && lock.known && p.repoRoot ? new Set(approvedReferences({ spaceId, projectRoot: p.repoRoot }, REFERENCE_USE)) : undefined;
        const rows = approved ? { ...listed, boards: listed.boards.map(row => ({ ...row, reference: approved.has(row.id) })) } : listed;
        const systems = spaceId ? [...new Map([defaultDesignSystemsDir(), libraryDir()].flatMap(dir => listDesignSystems(dir)).map(system => [system.id, { id: system.id, name: system.name }])).values()] : [];
        return jsonResponse({ ...rows, assets, defaultSystemId: lock.systemId, choiceKnown: lock.known, systemMissing: lock.missing, canLock, systems }, 200);
      } catch { return jsonResponse({ ok: false, reason: 'Space design system access refused' }, 403); }
    }
    if (method === 'POST') {
      const said = await readJson(req.clone()), body = said.ok && isObj(said.body) ? said.body : {};
      if (body.action !== 'cloud-choice') return createBoard(req, deps);
      // The answer counts for the account the question named, never for one that signed in meanwhile.
      const { account } = designCloudView(deps.instanceRoot(), '/');
      if (!account || body.account !== account.id || typeof body.on !== 'boolean') return jsonResponse({ ok: false, reason: 'another-account' }, 409);
      setDesignCloudChoice(deps.instanceRoot(), account.id, body.on);
      return jsonResponse({ ok: true }, 200);
    }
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
  if (method === 'GET') {
    const assetName = new URL(req.url).searchParams.get('asset');
    if (assetName !== null) {
      if (!isProjectPngName(assetName)) return jsonResponse({ ok: false, reason: 'invalid-asset' }, 400);
      const p = project(deps);
      if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
      try {
        if (!deps.store(p.repoRoot!).loadBoard(id)) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
        const parent = join(p.repoRoot!, '.elanous');
        const dir = join(parent, 'design');
        const file = join(dir, assetName);
        if (![parent, dir].every(path => lstatSync(path).isDirectory()) || !lstatSync(file).isFile()) throw new Error('Not a regular asset');
        return new Response(new Uint8Array(readFileSync(file)), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
      } catch { return jsonResponse({ ok: false, reason: 'unreadable' }, 404); }
    }
    const frameId = new URL(req.url).searchParams.get('playtest-frame');
    if (frameId !== null) return playtestFrame(req, id, frameId, deps);
    return getBoard(id, deps, new URL(req.url).searchParams.get('since'));
  }
  if (method === 'POST') return runBoardAction(req, id, deps);
  if (method === 'PUT') return saveBoard(req, id, deps);
  return jsonResponse({ ok: false, reason: 'method-not-allowed' }, 405);
}

async function runBoardAction(req: Request, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const parsed = await readJson(req);
  if (!parsed.ok || !isObj(parsed.body)) return jsonResponse({ ok: false, reason: 'invalid-system' }, 400);
  const { action, systemId } = parsed.body;
  if (action === 'approve-reference' || action === 'revoke-reference') {
    const spaceId = new URL(req.url).searchParams.get('space');
    const use = parsed.body.use ?? REFERENCE_USE;
    if (!spaceId || (use !== REFERENCE_USE && !isStyleKitUse(use))) return jsonResponse({ ok: false, reason: 'Choose a space and use' }, 400);
    try { await resolveSpaceSystemDefault(spaceId, await authenticatedMember(req)); }
    catch { return jsonResponse({ ok: false, reason: 'Space access refused' }, 403); }
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
    const board = deps.store(p.repoRoot!).loadBoard(id);
    if (!board) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    const scope = { spaceId, projectRoot: p.repoRoot! };
    if (action === 'approve-reference') approveReference(scope, id, use, deps.now());
    else revokeReference(scope, id, use);
    debug.log('design.boards', action, { id, use });
    return jsonResponse({ ok: true, board: withRevision(board) }, 200);
  }
  if (action === 'design-order-list' || action === 'design-order-start' || action === 'design-order-retry') {
    const person = deps.person;
    if (!person) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    const p = project(deps);
    if (p.reason || !p.repoRoot) return jsonResponse({ ok: false, reason: p.reason }, 409);
    try { if (!deps.store(p.repoRoot).loadBoard(id)) return jsonResponse({ ok: false, reason: 'not-found' }, 404); }
    catch { return jsonResponse({ ok: false, reason: 'not-found' }, 404); }
    const space = new URL(req.url).searchParams.get('space');
    if (space !== null) {
      if (!space.trim()) return jsonResponse({ ok: false, reason: 'invalid-space' }, 400);
      try { await resolveSpaceSystemDefault(space, await authenticatedMember(req)); }
      catch { return jsonResponse({ ok: false, reason: 'not-found' }, 404); }
    }
    const scope = { root: deps.instanceRoot(), project: p.repoRoot, board: id, person, space: space ?? undefined };
    const device = deps.designDevice(scope.root, scope.project);
    try {
      if (action === 'design-order-list') return jsonResponse({ ok: true, orders: await listDesignOrders(scope, device) });
      if (action === 'design-order-start') {
        if (typeof parsed.body.ask !== 'string' || !parsed.body.ask.trim()) return jsonResponse({ ok: false, reason: 'invalid-request' }, 400);
        return jsonResponse({ ok: true, order: await startDesignOrder(scope, device, parsed.body.ask) });
      }
      if (typeof parsed.body.orderId !== 'string') return jsonResponse({ ok: false, reason: 'invalid-request' }, 400);
      return jsonResponse({ ok: true, order: await retryDesignOrder(scope, device, parsed.body.orderId) });
    } catch (error) {
      return jsonResponse({ ok: false, reason: error instanceof SubmitRefused ? error.message : 'Order status is not known.' }, error instanceof SubmitRefused ? 409 : 503);
    }
  }
  if (action === 'one-line-start' || action === 'one-line-state' || action === 'one-line-pick') {
    const notFound = () => jsonResponse({ ok: false, reason: 'not-found' }, 404);
    const person = deps.person;
    if (!person) return notFound();
    const root = deps.instanceRoot();
    if (action === 'one-line-start') {
      const ask = parsed.body.ask;
      if (typeof ask !== 'string' || !ask.trim()) return jsonResponse({ ok: false, reason: 'invalid-request' }, 400);
      const p = project(deps);
      if (p.reason || !p.repoRoot) return jsonResponse({ ok: false, reason: p.reason }, 409);
      try { if (!deps.store(p.repoRoot).loadBoard(id)) return notFound(); } catch { return notFound(); }
      const runId = `design-${randomUUID()}`;
      if (!noteOwner(root, { runId, graph: 'design-one-line', person, at: deps.now() }))
        return jsonResponse({ ok: false, reason: 'could-not-start' }, 503);
      try { return jsonResponse({ ok: true, run: await deps.designRun.start(root, runId, person, ask, p.repoRoot) }); }
      catch { return jsonResponse({ ok: false, reason: 'could-not-start' }, 503); }
    }
    const runId = parsed.body.runId;
    if (typeof runId !== 'string' || !mayTouch(root, runId, person)) return notFound();
    try {
      if (action === 'one-line-state') {
        const run = await deps.designRun.state(root, runId);
        return run ? jsonResponse({ ok: true, run }) : notFound();
      }
      const choice = parsed.body.choice;
      if (choice !== 'A' && choice !== 'B') return jsonResponse({ ok: false, reason: 'invalid-request' }, 400);
      return jsonResponse({ ok: true, run: await deps.designRun.pick(root, runId, person, choice) });
    } catch { return notFound(); }
  }
  if (action === 'copy-project') {
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
    try {
      if (!deps.store(p.repoRoot!).loadBoard(id)) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
      const result = copyDesignProject(p.repoRoot!, dirname(p.repoRoot!), `${basename(p.repoRoot!).slice(0, 60)} copy`);
      const from = deps.store(p.repoRoot!);
      for (const row of from.listBoards()) { const board = from.loadBoard(row.id); if (board) await takeEmbedsAlong(p.repoRoot!, result.projectRoot, board); }
      return jsonResponse({ ok: true, ...result }, 201);
    } catch (error) {
      return jsonResponse({ ok: false, reason: 'copy-failed', errors: [errorText(error)] }, 400);
    }
  }
  if (parsed.body.action === 'rename' || parsed.body.action === 'put-away' || parsed.body.action === 'take-back' || parsed.body.action === 'move-project' || parsed.body.action === 'copy-board') {
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
    const store = deps.store(p.repoRoot!);
    const current = store.loadBoard(id);
    if (!current) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    const body = parsed.body as Record<string, unknown>;
    if (body.action === 'rename' && typeof body.name === 'string' && body.name.trim()) {
      return jsonResponse({ ok: true, board: withRevision(store.saveBoard({ ...current, title: body.name.trim(), updatedAt: deps.now() })) });
    }
    if (body.action === 'put-away' || body.action === 'take-back') {
      const next = { ...current, ...(body.action === 'put-away' ? { archivedAt: deps.now() } : { archivedAt: undefined }), updatedAt: deps.now() };
      return jsonResponse({ ok: true, board: withRevision(store.saveBoard(next)) });
    }
    if (body.action === 'move-project' && typeof body.project === 'string' && body.project.trim()) {
      return jsonResponse({ ok: true, board: withRevision(store.saveBoard({ ...current, project: body.project.trim(), updatedAt: deps.now() })) });
    }
    if (body.action === 'copy-board') {
      const copy = { ...current, id: deps.newId(), title: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : `${current.title} copy`, archivedAt: undefined, updatedAt: deps.now() };
      return jsonResponse({ ok: true, board: withRevision(store.saveBoard(copy)) }, 201);
    }
    return jsonResponse({ ok: false, reason: 'invalid-request' }, 400);
  }
  if (action === 'export-frame') return exportFrame(parsed.body, id, deps);
  if (action === 'verify-screen') return verifyScreen(parsed.body, id, deps);
  if (action === 'measure-windows-screen') return jsonResponse({ ok: true, windowsScreen: await deps.windowsSize() }, 200);
  if (action === 'three-screens') return threeScreens(parsed.body, id, deps);
  if (action === 'playtest') return playtest(req, id, deps);
  if (action === 'undo' || action === 'redo') {
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, why: p.reason }, 409);
    try {
      const store = deps.store(p.repoRoot!);
      const board = store.loadBoard(id);
      if (!board) return jsonResponse({ ok: false, why: 'Board not found' }, 404);
      if (typeof parsed.body.revision === 'string' && parsed.body.revision !== withRevision(board).revision) return jsonResponse({ ok: false, why: 'The board changed' }, 409);
      const previous = store.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: action, boardId: id } }).board;
      if (JSON.stringify(previous) === JSON.stringify(board)) return jsonResponse({ ok: false, why: action === 'undo' ? 'Nothing to undo' : 'Nothing to redo' }, 422);
      return jsonResponse({ ok: true, board: withRevision(await fresh(p.repoRoot!, store, previous, 'all')) });
    } catch { return jsonResponse({ ok: false, why: action === 'undo' ? 'Could not undo' : 'Could not redo' }, 422); }
  }
  if (action === 'add-layer-note' || action === 'add-moment-note' || action === 'change-moment-note' || action === 'execute-layer-note' || action === 'execute-moment-note' || action === 'execute-all-notes') {
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, why: p.reason }, 409);
    try {
      const store = deps.store(p.repoRoot!);
      const board = store.loadBoard(id);
      if (!board) return jsonResponse({ ok: false, why: 'Board not found' }, 404);
      if (typeof parsed.body.revision !== 'string' || parsed.body.revision !== boardRevision(board)) return jsonResponse({ ok: false, why: 'The board changed' }, 409);
      if (action === 'add-layer-note') {
        const { frameId, layerId, text } = parsed.body;
        if (typeof frameId !== 'string' || typeof layerId !== 'string' || typeof text !== 'string' || !text.trim() || text.length > 4000) return jsonResponse({ ok: false, why: 'Invalid note' }, 400);
        const frame = board.frames.find(f => f.id === frameId);
        if (!frame || !findDesignLayer(frame.layers, layerId)) return jsonResponse({ ok: false, why: 'Layer not found' }, 422);
        const note = { id: randomUUID(), frameId, layerId, text: text.trim(), status: 'open' as const };
        const saved = store.saveBoard({ ...board, layerNotes: [...(board.layerNotes ?? []), note] });
        return jsonResponse({ ok: true, board: withRevision(saved), note }, 201);
      }
      if (action === 'add-moment-note') {
        const { momentSeconds, text } = parsed.body;
        if (typeof momentSeconds !== 'number' || !Number.isFinite(momentSeconds) || momentSeconds < 0 || typeof text !== 'string' || !text.trim() || text.length > 4000) return jsonResponse({ ok: false, why: 'Invalid note' }, 400);
        const cut = board.timeline?.cuts.find(candidate => momentSeconds >= candidate.startSeconds && momentSeconds < candidate.endSeconds);
        if (!cut) return jsonResponse({ ok: false, why: 'Cut not found' }, 422);
        const note = { id: randomUUID(), cutId: cut.id, momentSeconds, text: text.trim(), status: 'open' as const };
        const saved = store.saveBoard({ ...board, momentNotes: [...(board.momentNotes ?? []), note] });
        return jsonResponse({ ok: true, board: withRevision(saved), note }, 201);
      }
      if (action === 'change-moment-note') {
        const { noteId, text } = parsed.body;
        if (typeof noteId !== 'string' || typeof text !== 'string' || !text.trim() || text.length > 4000) return jsonResponse({ ok: false, why: 'Invalid note' }, 400);
        const note = board.momentNotes?.find(candidate => candidate.id === noteId);
        if (!note) return jsonResponse({ ok: false, why: 'Note not found' }, 422);
        const updated = { ...note, text: text.trim(), status: 'open' as const, failureReason: undefined };
        const saved = store.saveBoard({ ...board, momentNotes: board.momentNotes!.map(candidate => candidate.id === noteId ? updated : candidate) });
        return jsonResponse({ ok: true, board: withRevision(saved), note: updated });
      }
      if (action === 'execute-all-notes') {
        const result = await executeAllNotes(board, deps.askEdit, deps.now());
        const current = store.loadBoard(id);
        if (!current || boardRevision(current) !== boardRevision(board)) return jsonResponse({ ok: false, why: 'The board changed' }, 409);
        const saved = store.saveBoard(result.board);
        return jsonResponse({ ok: result.executions.every(execution => execution.ok), board: withRevision(saved), executions: result.executions }, 200);
      }
      const noteId = parsed.body.noteId;
      if (action === 'execute-layer-note') {
        const note = board.layerNotes?.find(candidate => candidate.id === noteId);
        if (!note || note.status !== 'open') return jsonResponse({ ok: false, why: 'Open note not found' }, 422);
        const result = await executeLayerNote(board, note, deps.askEdit, deps.now());
        const current = store.loadBoard(id);
        if (!current || boardRevision(current) !== boardRevision(board)) return jsonResponse({ ok: false, why: 'The board changed' }, 409);
        const saved = store.saveBoard(result.board);
        return jsonResponse({ ok: result.execution.ok, board: withRevision(saved), edits: result.execution.edits, ...(result.execution.why ? { why: result.execution.why } : {}) }, result.execution.ok ? 200 : 422);
      }
      const note = board.momentNotes?.find(candidate => candidate.id === noteId);
      if (!note || note.status !== 'open') return jsonResponse({ ok: false, why: 'Open note not found' }, 422);
      const result = await executeMomentNote(board, note, deps.askEdit, deps.now());
      const current = store.loadBoard(id);
      if (!current || boardRevision(current) !== boardRevision(board)) return jsonResponse({ ok: false, why: 'The board changed' }, 409);
      const saved = store.saveBoard(result.board);
      return jsonResponse({ ok: result.execution.ok, board: withRevision(saved), edits: result.execution.edits, ...(result.execution.why ? { why: result.execution.why } : {}) }, result.execution.ok ? 200 : 422);
    } catch { return jsonResponse({ ok: false, why: 'Could not read or save board' }, 422); }
  }
  if (action === 'canvas-ops' || action === 'canvas-ask') return changeCanvas(parsed.body, id, deps);
  if (action === 'upload-asset') return uploadAsset(parsed.body, id, deps);
  if (action === 'propose-edit') {
    const { frameId, say, layerId } = parsed.body;
    if (typeof frameId !== 'string' || typeof say !== 'string' || (layerId !== undefined && typeof layerId !== 'string')) return jsonResponse({ ok: false, why: 'Invalid request' }, 400);
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, why: p.reason }, 409);
    try {
      const board = deps.store(p.repoRoot!).loadBoard(id);
      if (!board) return jsonResponse({ ok: false, why: 'Board not found' }, 404);
      const result = await proposeEdit({ board, frameId, say, ...(typeof layerId === 'string' ? { layerId } : {}) }, deps.askEdit);
      return jsonResponse(result, result.ok ? 200 : 422);
    } catch { return jsonResponse({ ok: false, why: 'Could not read board' }, 422); }
  }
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

function playtestFrame(req: Request, id: string, frameId: string, deps: DesignBoardsRouteDeps): Response {
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  try {
    const board = deps.store(p.repoRoot!).loadBoard(id);
    const frame = board?.frames.find((f) => f.id === frameId);
    if (!board || !frame) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    return new Response(playtestFrameHtml(board, frame, req.url), { headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox allow-same-origin",
      'x-content-type-options': 'nosniff',
    } });
  } catch (error) { return jsonResponse({ ok: false, reason: 'preview-failed', errors: [errorText(error)] }, 400); }
}

async function playtest(req: Request, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  const store = deps.store(p.repoRoot!);
  try {
    const board = store.loadBoard(id);
    if (!board) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    if (!board.steps.length) return jsonResponse({ ok: false, reason: 'empty-project' }, 422);
    const at = deps.now();
    const pins = await walkPlaytest(board, req.url, deps.screen, at);
    const current = store.loadBoard(id);
    if (!current || boardRevision(current) !== boardRevision(board)) return jsonResponse({ ok: false, reason: 'board-changed' }, 409);
    const saved = store.saveBoard({ ...current, updatedAt: at, frames: current.frames.map((frame) =>
      pins.has(frame.id) ? { ...frame, playtestPins: pins.get(frame.id)! } : frame) });
    return jsonResponse({ ok: true, board: withRevision(saved), pins: [...pins.values()].flat() }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'playtest-failed', errors: [errorText(error)] }, 502);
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
    noteRun(deps.instanceRoot(), { run: runId, surface: 'design', what: verification.cards.length ? 'differences' : 'matches' });
    debug.log('design.boards', 'screen-verified', { boardId: id, runId, cards: verification.cards.length });
    return jsonResponse({ ok: true, board: withRevision(store.loadBoard(id)!), verification }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'screen-verify-failed', errors: [errorText(error)] }, 400);
  }
}

// A screen that did not return a complete, correctly sized read is not a match.
async function measureScreen(screen: ScreenName, call: ScreenBridgeCall | undefined, recipe: MockScreenRecipe): Promise<ScreenMeasure> {
  const failed = (why: string): ScreenMeasure => ({ screen, ok: false, why, layers: {} });
  if (!call) return failed('Screen is unavailable');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = async (): Promise<ScreenMeasure> => {
      let phoneStarted = false;
      try {
        const must = async (tool: Parameters<ScreenBridgeCall>[0], args: Record<string, unknown>) => {
          const result = await call(tool, args);
          if (result.ok !== true) throw new Error('Screen action failed');
          return result;
        };
        const replay = await replayRecipe({
          async reset() {},
          async step(step) {
            if (step.kind === 'open') {
              if (screen === 'phone') phoneStarted = true;
              await must('desktop_browser_open', { url: step.url, ...(screen === 'phone' ? { designPhoneViewport: true } : {}) });
            }
            else if (step.kind === 'click') await must('desktop_browser_click', { selector: step.selector });
            else await must('desktop_browser_type', { selector: step.selector, text: step.text, clear: true });
          },
          async view() {
            const read = await must('desktop_browser_evaluate', { expression: `JSON.stringify({url:location.href,width:innerWidth,height:innerHeight,boxes:Array.from(document.querySelectorAll('[data-el]'),e=>{const r=e.getBoundingClientRect();return {id:e.getAttribute('data-el'),x:r.x,y:r.y,width:r.width,height:r.height}})})` });
            if (read.truncated === true || typeof read.value !== 'string') throw new Error('Incomplete screen');
            const view = JSON.parse(read.value);
            return { ...view, title: '', text: '' };
          },
        }, recipe.steps, { kind: 'url-is', value: recipe.url }, { origins: [webOrigin(recipe.url)], maxSteps: recipe.steps.length });
        if ('refused' in replay || 'capped' in replay || !replay.holds) return failed('Recipe was refused or reached the wrong page');
        const view = replay.view;
        if (!Array.isArray(view.boxes) || !Number.isFinite(view.width) || view.width <= 0 || !Number.isFinite(view.height) || view.height <= 0 || (screen === 'phone' && (view.width !== 390 || view.height !== 844))) return failed('Wrong screen size');
        const layers: ScreenMeasure['layers'] = Object.create(null);
        for (const box of view.boxes) {
          if (!box || typeof box.id !== 'string' || !box.id || Object.hasOwn(layers, box.id) || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width < 0 || box.height < 0) return failed('Screen read was incomplete');
          layers[box.id] = { x: box.x, y: box.y, width: box.width, height: box.height };
        }
        return { screen, ok: true, viewport: { width: view.width, height: view.height }, layers };
      } finally {
        if (phoneStarted) {
          const reset = await call('desktop_browser_evaluate', { expression: 'true', clearDesignViewport: true });
          if (reset.ok !== true) throw new Error('Could not restore the screen size');
        }
      }
    };
    // A screen that never answers is «not measured» after ten seconds; the other two are still measured.
    return await Promise.race([work(), new Promise<ScreenMeasure>(resolve => { timer = setTimeout(() => resolve(failed('Screen did not answer')), 10000); })]);
  } catch { return failed('Screen read failed'); }
  finally { if (timer) clearTimeout(timer); }
}

async function defaultWindowsScreen(): Promise<ScreenBridgeCall | undefined> {
  try {
    const { resourceFacts } = await import('../../kit/resource-facts/facts.js');
    const { fleetHosts, parseBrowserFleetPolicy } = await import('../worker-registry/browser-fleet.js');
    const facts = resourceFacts({ fresh: true, allowFallback: false });
    const eligible = fleetHosts(parseBrowserFleetPolicy().hostSelector, facts);
    const host = facts.hosts.find(row => eligible.includes(row.host) && row.source === 'ledger' && !row.preemptible
      && row.registryHealth === 'ready' && row.health !== 'unhealthy' && row.health !== 'reserved'
      && row.tags?.some(tag => tag === 'os:windows' || tag === 'platform:windows'))?.host;
    if (!host) return undefined;
    const { runFleetBrowserVerb } = await import('../worker-registry/browser-fleet-remote.js');
    return async (tool, args) => runFleetBrowserVerb(host, tool.slice('desktop_browser_'.length), args, 10000) as ReturnType<ScreenBridgeCall>;
  } catch { return undefined; }
}

async function threeScreens(body: Record<string, unknown>, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const recipe = parseMockScreenRecipe(body.recipe, id);
  const runId = body.runId;
  if (!recipe || !recipe.steps.length || recipe.steps[0]?.kind !== 'open' || typeof runId !== 'string' || !SAFE_BOARD_ID.test(runId)) return jsonResponse({ ok: false, reason: 'invalid-recipe' }, 400);
  try { if (!['http:', 'https:'].includes(new URL(recipe.url).protocol)) throw new Error('Invalid page'); }
  catch { return jsonResponse({ ok: false, reason: 'invalid-recipe' }, 400); }
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  const store = deps.store(p.repoRoot!);
  try {
    const board = store.loadBoard(id);
    const frame = board?.frames.find(f => f.id === recipe.frameId);
    if (!board || !frame) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    // The two local reads share the browser: do not race its navigation.
    const mac = await measureScreen('mac', deps.screen, recipe);
    const windows = await measureScreen('windows', deps.windowsScreen ?? await defaultWindowsScreen(), recipe);
    const phone = await measureScreen('phone', deps.phoneScreen ?? deps.screen, recipe);
    const result = comparePins(board, frame.id, [mac, windows, phone], 4);
    const current = store.loadBoard(id);
    if (!current || !current.frames.some(f => f.id === frame.id)) return jsonResponse({ ok: false, reason: 'board-changed', ...result, old: true }, 409);
    const old = boardRevision(board) !== boardRevision(current);
    const verification = { runId, recipeId: recipe.id, checkedBoard: screenBoardRevision(board), ...(old ? { old: true } : {}), cards: result.pins.map(pin => ({ dataEl: pin.dataEl, detail: `${pin.screen}: ${pin.kind} (${pin.by} px)${old ? ' - old' : ''}` })), outside: [] as string[] };
    const saved = store.saveBoard({ ...current, frames: current.frames.map(f => f.id === frame.id ? { ...f, verification } : f) });
    return jsonResponse({ ok: !old && result.notMeasured.length === 0, board: withRevision(saved), ...result, old, measures: [mac, windows, phone].map(({ screen, ok, why }) => ({ screen, ok, ...(why ? { why } : {}) })) }, 200);
  } catch (error) { return jsonResponse({ ok: false, reason: 'screen-verify-failed', errors: [errorText(error)] }, 400); }
}

/** DESIGN-EXPORT-PNG-HTML: the frame screen's «내보내기» — the saved frame, never the unsaved canvas. */
async function exportFrame(body: Record<string, unknown>, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const frameId = body.sheet === true ? null : body.frameId, scale = body.scale === undefined ? 1 : Number(body.scale);
  if (![1, 2, 3].includes(scale)) return jsonResponse({ ok: false, reason: 'invalid-scale' }, 400);
  if (frameId !== null && (typeof frameId !== 'string' || !frameId)) return jsonResponse({ ok: false, reason: 'invalid-frame' }, 400); // any id the board holds; the export looks it up there
  const shown = frameId?.slice(0, 128) ?? null; // not-policy: length of an id in the log
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  try {
    const files = await exportDesignFrame(p.repoRoot!, id, frameId, { scale, body: body.body === true });
    const rows = files.map((file) => relative(p.repoRoot!, file));
    debug.log('design.boards', 'frame-exported', { boardId: id, frameId: shown, files: rows });
    // DESKTOP-SHARP-LAZY: no PNG in the export = sharp could not load here — SVG/HTML exported, PNG reported unavailable
    return jsonResponse({ ok: true, files: rows, ...(rows.some((row) => row.endsWith('.png')) ? {} : { unavailable: ['png'] }) }, 200);
  } catch (error) {
    const text = errorText(error);
    const status = text === 'design frame not found' ? 404 : text === 'empty frame' ? 422 : 400;
    debug.log('design.boards', 'frame-export-refused', { boardId: id, frameId: shown, error: text });
    return jsonResponse({ ok: false, reason: status === 404 ? 'not-found' : status === 422 ? 'empty-frame' : 'export-failed', errors: [text] }, status);
  }
}

/** DESIGN-REAL-SCREENS — keep an uploaded, dropped or pasted picture as a project PNG asset (<= 8 MB, shrunk when oversized). */
async function uploadAsset(body: Record<string, unknown>, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, why: p.reason }, 409);
  try {
    if (!deps.store(p.repoRoot!).loadBoard(id)) return jsonResponse({ ok: false, why: 'Board not found' }, 404);
  } catch (error) {
    return jsonResponse({ ok: false, why: errorText(error) }, 422);
  }
  const rawName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'picture.png';
  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
  const match = /^data:image\/(?:png|jpeg|jpg|webp|gif|heic|heif);base64,([A-Za-z0-9+/=]+)$/u.exec(dataUrl);
  if (!match) return jsonResponse({ ok: false, why: 'That is not a supported picture file.' }, 400);
  let input = Buffer.from(match[1]!, 'base64');
  if (input.byteLength === 0) return jsonResponse({ ok: false, why: 'That picture is empty.' }, 400);
  if (input.byteLength > DESIGN_IMAGE_MAX_BYTES) {
    return jsonResponse({ ok: false, why: `The picture is larger than ${Math.round(DESIGN_IMAGE_MAX_BYTES / (1024 * 1024))} MB.` }, 413);
  }
  try {
    if (isHeic(input)) {
      const jpeg = await (deps.heic ?? jpegOfHeic)(input);
      if (!jpeg) return jsonResponse({ ok: false, why: 'This iPhone photo (HEIC) cannot be read on this computer. Send it as JPG: on the iPhone, Settings › Camera › Formats › Most Compatible.' }, 415);
      input = jpeg as Buffer<ArrayBuffer>;
    }
    const sharpLoaded = await import('sharp');
    const sharpMod = (sharpLoaded.default ?? sharpLoaded) as typeof import('sharp');
    const meta = await sharpMod(input).metadata();
    if (!meta.width || !meta.height) return jsonResponse({ ok: false, why: 'That file is not a valid picture.' }, 400);
    let pipeline = sharpMod(input).rotate(); // a photo held upright says so in a mark, not in its pixels
    if (meta.width > DESIGN_IMAGE_MAX_DIMENSION || meta.height > DESIGN_IMAGE_MAX_DIMENSION) {
      pipeline = pipeline.resize({ width: DESIGN_IMAGE_MAX_DIMENSION, height: DESIGN_IMAGE_MAX_DIMENSION, fit: 'inside', withoutEnlargement: true });
    }
    const { data: outBuf, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
    if (outBuf.byteLength > DESIGN_IMAGE_MAX_BYTES) {
      return jsonResponse({ ok: false, why: `The picture is larger than ${Math.round(DESIGN_IMAGE_MAX_BYTES / (1024 * 1024))} MB.` }, 413);
    }
    const dir = join(p.repoRoot!, '.elanous', 'design');
    mkdirSync(dir, { recursive: true });
    const stem = rawName.split(/[\\/]/u).pop()!.replace(/\.(?:png|jpe?g|webp|gif|heic|heif)$/iu, '').replace(/[^\p{L}\p{N}_ .-]/gu, '-').replace(/^\.+/, '').trim().slice(0, 80) || 'picture';
    let asset = `${stem}.png`;
    for (let n = 2; existsSync(join(dir, asset)); n += 1) asset = `${stem}-${n}.png`;
    if (!isProjectPngName(asset)) asset = `picture-${Date.now()}.png`;
    const next = join(dir, `.picture-${randomUUID()}.tmp`);
    try { writeFileSync(next, outBuf, { mode: 0o600, flag: 'wx' }); renameSync(next, join(dir, asset)); } catch (error) { rmSync(next, { force: true }); throw error; }
    debug.log('design.boards', 'asset-uploaded', { id, asset, width: info.width, height: info.height, bytes: outBuf.byteLength });
    return jsonResponse({
      ok: true,
      asset,
      dataUrl: `data:image/png;base64,${outBuf.toString('base64')}`,
      width: info.width,
      height: info.height,
    }, 200);
  } catch {
    return jsonResponse({ ok: false, why: 'That file is not a valid picture.' }, 400);
  }
}

/** ROOMS-BOT-TOOLS — a change that was thought about while the document may have moved on. The same rule as between two computers: different things come
 *  together; where both changed one thing, the document stays as the other hand left it and this version becomes a document of its own. */
async function keepBothChanges(root: string, store: DesignStore, before: DesignBoard, now: DesignBoard, ops: readonly CanvasOp[], say: string | undefined, deps: DesignBoardsRouteDeps): Promise<Record<string, unknown>> {
  const mine = applyCanvasOps(before, ops, deps.now()).board;
  const { merged, clashes } = mergeDocuments(before, mine, now);
  const told = say !== undefined ? { say } : {};
  const firstOf = (was: DesignBoard, is: DesignBoard): string | undefined => is.frames.find((f) => canonical(f) !== canonical(was.frames.find((w) => w.id === f.id)))?.id ?? is.frames[0]?.id;
  if (clashes.length) {
    const titles = new Set(store.listBoards().map((row) => row.title));
    let n = 2;
    while (titles.has(`${now.title} (${n})`)) n += 1;
    const copy = await fresh(root, store, store.saveBoard({ ...mine, id: deps.newId(), title: `${now.title} (${n})` }), touchedEmbeds(before, mine));
    debug.log('design.boards', 'both-kept', { id: now.id, copy: copy.id, at: clashes.length });
    return { ok: true, ...told, changed: true, frame: firstOf(before, mine), kept: { id: copy.id, title: copy.title }, board: withRevision(now) };
  }
  const next = merged as DesignBoard, changed = canonical({ ...next, updatedAt: now.updatedAt }) !== canonical(now);
  const saved = await fresh(root, store, changed ? store.saveBoard(next) : now, touchedEmbeds(now, next));
  debug.log('design.boards', 'canvas', { id: now.id, steps: ops.length, asked: say !== undefined });
  return { ok: true, ...told, changed, frame: firstOf(now, saved), board: withRevision(saved) };
}

/** The pictures of documents, and of what lies on a photo, as they are now. */
const fresh = async (root: string, store: Parameters<typeof freshEmbeds>[1], board: DesignBoard, mine?: Parameters<typeof freshEmbeds>[3]): Promise<DesignBoard> => freshLaid(store, await freshEmbeds(root, store, board, mine));

/** Documents that a step put on the board, or made another size: their pictures are made here. */
function touchedEmbeds(was: DesignBoard, is: DesignBoard): ReadonlySet<string> {
  const before = new Map(embedsOf(was).map(({ layer }) => [layer.id, `${layer.imageData}|${layer.at?.w}|${layer.at?.h}`]));
  return new Set(embedsOf(is).filter(({ layer }) => before.get(layer.id) !== `${layer.imageData}|${layer.at?.w}|${layer.at?.h}`).map(({ layer }) => layer.id));
}
const EMBEDS_BY_LINK = 'Documents are put on a board and written on the computer the board belongs to.';

/** DESIGN-FREE-CANVAS — the steps of a hand, of a terminal at headquarters or of the assistant. They are applied to the board as it is NOW, in one save. */
async function changeCanvas(body: Record<string, unknown>, id: string, deps: DesignBoardsRouteDeps): Promise<Response> {
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, why: p.reason }, 409);
  const store = deps.store(p.repoRoot!);
  try {
    const before = store.loadBoard(id);
    if (!before) return jsonResponse({ ok: false, why: 'Board not found' }, 404);
    let ops = body.ops as readonly CanvasOp[], say: string | undefined;
    let author: { provider: string; model: string } | undefined;
    if (body.action === 'canvas-ask') {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > CANVAS_WISH_MAX) return jsonResponse({ ok: false, why: 'Say what to draw' }, 400);
      const themes = listDesignSystems(defaultDesignSystemsDir()).map(({ id: themeId, name, swatch }) => ({ id: themeId, name, swatch }));
      const assetsDir = join(p.repoRoot!, '.elanous', 'design');
      const assets = existsSync(assetsDir) ? readdirSync(assetsDir, { withFileTypes: true }).filter((e) => e.isFile() && isProjectPngName(e.name)).map((e) => e.name).sort() : [];
      const documents = deps.embeds === true ? (await listDocs(p.repoRoot!)).files.filter((f) => isEmbedKind(f.kind)).map((f) => f.path).slice(0, DOCUMENTS_NAMED) : [];
      const wish = { text, documents, ...(typeof body.frame === 'string' ? { frame: body.frame } : {}), ...(typeof body.layer === 'string' ? { layer: body.layer } : {}), themes, assets, look: projectDesignMd(p.repoRoot!) };
      let answer: Awaited<ReturnType<typeof askCanvas>>;
      try { answer = await askCanvas(before, wish, async (system, user) => {
        if (!deps.askCanvasAuthor) return deps.askEdit(system, user, CANVAS_ANSWER_TOKENS);
        const response = await deps.askCanvasAuthor(system, user, CANVAS_ANSWER_TOKENS);
        author = { provider: response.provider, model: response.model };
        return response.text;
      }, deps.now()); }
      catch (error) {
        debug.log('design.boards', 'canvas-ask-failed', { id, why: errorText(error) }, { level: 'warn' });
        if (error instanceof Error && error.name === 'StreamIdleTimeoutError') return jsonResponse({ ok: false, why: 'The AI took too long to answer. Try again.' }, 504);
        throw error;
      }
      if (!answer.ok) return jsonResponse(answer, 422);
      ({ ops, say } = answer);
      const page = before.pages?.find((p) => p.id === body.page)?.id; // what is drawn new stands on the page the person looks at
      if (page) ops = ops.map((op) => (op.op === 'add-frame' && op.page === undefined ? { ...op, page } : op));
      if (ops.length === 0) return jsonResponse({ ok: true, say, made: [], board: withRevision(before) });
    }
    const now = store.loadBoard(id);
    if (!now) return jsonResponse({ ok: false, why: 'Board not found' }, 404);
    if (touchesDocuments(ops)) {
      if (deps.embeds !== true) return jsonResponse({ ok: false, why: EMBEDS_BY_LINK }, 403);
      applyCanvasOps(now, ops, deps.now()); // a step that cannot be is refused before a file is written
      ops = await settleEmbeds(ops, now, { root: p.repoRoot!, author, folderOf: (from) => (from === '' ? (deps.ownRepository ?? deps.resolveRepository)().repoRoot : deps.projectFolder(from)), save: async (path, text) => {
        const there = await readDoc(p.repoRoot!, path), done = there.ok ? await saveWithHistory(p.repoRoot!, path, text, there.version, author) : there;
        if (!done.ok) throw new EmbedRefused(embedSaid(done.reason));
      } });
      // Only the text of a document changed: that is a version of the document, not a step of the board.
      if (ops.length === 0) { const same = await fresh(p.repoRoot!, store, now); return jsonResponse({ ok: true, ...(say !== undefined ? { say } : {}), made: [], board: withRevision(same), summary: describeBoard(same) }); }
    }
    if (body.keepBoth === true) return jsonResponse(await keepBothChanges(p.repoRoot!, store, before, now, ops, say, deps));
    const { board, made } = applyCanvasOps(now, ops, deps.now());
    const saved = await fresh(p.repoRoot!, store, store.saveBoard(board), touchedEmbeds(now, board));
    debug.log('design.boards', 'canvas', { id, steps: ops.length, asked: say !== undefined });
    return jsonResponse({ ok: true, ...(say !== undefined ? { say } : {}), made, board: withRevision(saved), summary: describeBoard(saved) });
  } catch (error) {
    return jsonResponse({ ok: false, why: errorText(error) }, error instanceof CanvasOpRefused || error instanceof EmbedRefused ? 422 : 400);
  }
}

async function getBoard(id: string, deps: DesignBoardsRouteDeps, since: string | null = null): Promise<Response> {
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 404);
  try {
    const store = deps.store(p.repoRoot!), kept = store.loadBoard(id);
    if (!kept) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    const board = await fresh(p.repoRoot!, store, kept).catch(() => kept); // a document that changed shows on the board; a picture that cannot be made hides no board
    // An open page asks every moment whether somebody else changed the board (DESIGN-FREE-CANVAS).
    if (since !== null && since === withRevision(board).revision) return jsonResponse({ ok: true, unchanged: true }, 200);
    return jsonResponse({ ok: true, board: withRevision(board), outputReferences: listGeneratedMedia(p.repoRoot!, id) }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, reason: 'unreadable', detail: errorText(error) }, 422);
  }
}

async function authenticatedMember(req: Request): Promise<string> {
  const cookie = (req.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .find(part => part.startsWith('__Host-elanous_member_session='));
  if (!cookie) throw new Error('Member connection required');
  const token = decodeURIComponent(cookie.slice('__Host-elanous_member_session='.length));
  const members = openMemberServerStore();
  let memberId: string;
  try {
    const member = await members.memberForSession(token);
    if (!member || !await members.activeForAuth(member.id)) throw new Error('Member connection required');
    memberId = member.id;
  } finally { members.close(); }
  return memberId;
}

/** What is locked, without reading the system's files. known = false: nobody is signed in to the space, so nobody can say. */
async function spaceLock(req: Request): Promise<{ systemId: string | null; known: boolean; missing: boolean }> {
  const spaceId = new URL(req.url).searchParams.get('space');
  if (!spaceId || !(req.headers.get('cookie') ?? '').includes('__Host-elanous_member_session=')) return { systemId: null, known: false, missing: false };
  const systemId = await resolveSpaceSystemDefault(spaceId, await authenticatedMember(req));
  return { systemId, known: true, missing: systemId !== null && ![defaultDesignSystemsDir(), libraryDir()].some(root => listDesignSystems(root).some(system => system.id === systemId)) };
}

async function spaceTokens(req: Request): Promise<{ systemId: string | null; tokens: Record<string, string> | null }> {
  const spaceId = new URL(req.url).searchParams.get('space');
  if (!spaceId) return { systemId: null, tokens: null };
  // The owner of this computer has no member session. Then nothing is inherited; the boards still open.
  if (!(req.headers.get('cookie') ?? '').includes('__Host-elanous_member_session=')) return { systemId: null, tokens: null };
  const systemId = await resolveSpaceSystemDefault(spaceId, await authenticatedMember(req));
  if (!systemId) return { systemId: null, tokens: null };
  const dir = [defaultDesignSystemsDir(), libraryDir()].find(root => listDesignSystems(root).some(system => system.id === systemId));
  if (!dir) throw new Error('Space design system is unavailable');
  const groups = readCssRootTokens(readFileSync(join(dir, systemId, 'tokens.css'), 'utf8'));
  const tokens = Object.fromEntries([...groups.palette, ...groups.typography, ...groups.motion, ...groups.other].map(({ name, value }) => [name, value]));
  if (!Object.keys(tokens).length) throw new Error('Space design system is empty');
  return { systemId, tokens };
}

/** A new wireframe is drawn in the plain bundled theme, so that it has colors to change. An install without the file starts with none. */
function firstTheme(): Record<string, string> {
  try { return readDesignSystemTokens(defaultDesignSystemsDir(), 'default'); } catch { return {}; }
}

/** The use of a design that was made without choosing one. */
const REFERENCE_USE = 'screen';

async function createBoard(req: Request, deps: DesignBoardsRouteDeps): Promise<Response> {
  const parsed = await readJson(req);
  if (!parsed.ok || !isObj(parsed.body)) return jsonResponse({ ok: false, reason: 'invalid-json' }, 400);
  if (parsed.body.action === 'save-style-guide' || parsed.body.action === 'read-style-guide' || parsed.body.action === 'confirm-style-guide' || parsed.body.action === 'list-style-guides') {
    const p = project(deps);
    if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
    const { use, text, hash } = parsed.body;
    if (typeof use !== 'string') return jsonResponse({ ok: false, reason: 'invalid-guide' }, 400);
    try {
      if (parsed.body.action === 'list-style-guides') return jsonResponse({ ok: true, guides: listConfirmedStyleGuides(p.repoRoot!, use) });
      if (parsed.body.action === 'save-style-guide') {
        if (typeof text !== 'string') return jsonResponse({ ok: false, reason: 'invalid-guide' }, 400);
        return jsonResponse({ ok: true, hash: saveStyleGuide(p.repoRoot!, use, text) });
      }
      if (typeof hash !== 'string') return jsonResponse({ ok: false, reason: 'invalid-guide' }, 400);
      if (parsed.body.action === 'read-style-guide') return jsonResponse({ ok: true, text: readStyleGuide(p.repoRoot!, use, hash) });
      let member: string;
      try { member = await (deps.authenticateGuideMember ?? authenticatedMember)(req); }
      catch { return jsonResponse({ ok: false, reason: 'member-connection-required' }, 401); }
      confirmStyleGuide(p.repoRoot!, use, hash, member);
      return jsonResponse({ ok: true });
    } catch { return jsonResponse({ ok: false, reason: 'guide-unavailable' }, 400); }
  }
  if (parsed.body.action === 'unlock-space-system') {
    const spaceId = new URL(req.url).searchParams.get('space');
    if (!spaceId) return jsonResponse({ ok: false, reason: 'Choose a space' }, 400);
    try {
      await unlockSpaceSystem(spaceId, await authenticatedMember(req));
      return jsonResponse({ ok: true }, 200);
    } catch { return jsonResponse({ ok: false, reason: 'Space design system access refused' }, 403); }
  }
  if (parsed.body.action === 'save-palette' || parsed.body.action === 'load-palettes') {
    const kind = parsed.body.scope;
    let scope: PaletteScope;
    if (kind === 'user') scope = { kind: 'user' };
    else if (kind === 'project') {
      const p = project(deps);
      if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
      scope = { kind: 'project', projectRoot: p.repoRoot! };
    } else return jsonResponse({ ok: false, reason: 'Choose a palette scope.' }, 400);
    try {
      if (parsed.body.action === 'save-palette') {
        if (typeof parsed.body.name !== 'string' || !isObj(parsed.body.roles)) return jsonResponse({ ok: false, reason: 'Invalid palette.' }, 400);
        savePalette(scope, parsed.body.name, parsed.body.roles as unknown as PaletteRoles);
      }
      return jsonResponse({ ok: true, palettes: loadPalettes(scope) }, 200);
    } catch (error) {
      return jsonResponse({ ok: false, reason: errorText(error) }, 400);
    }
  }
  if (parsed.body.action === 'lock-space-system') {
    const spaceId = new URL(req.url).searchParams.get('space');
    if (!spaceId || typeof parsed.body.systemId !== 'string') return jsonResponse({ ok: false, reason: 'Choose a space and design system' }, 400);
    try {
      await lockSpaceSystem(spaceId, parsed.body.systemId, await authenticatedMember(req));
      return jsonResponse({ ok: true }, 200);
    } catch { return jsonResponse({ ok: false, reason: 'Space design system access refused' }, 403); }
  }
  if (parsed.body.action === 'draft-style-guide') {
    const works = parsed.body.works;
    if (!Array.isArray(works) || !works.length || works.length > 20 || !works.every(work => isObj(work) && typeof work.name === 'string' && work.name.trim().length > 0 && work.name.length <= 200 && typeof work.imageBase64 === 'string' && work.imageBase64.length <= 8_000_000 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(work.imageBase64))) return jsonResponse({ ok: false, reason: 'Invalid works.' }, 400);
    try {
      const draft = await styleGuideFromWorks(works as { name: string; imageBase64: string }[], deps.ask);
      return jsonResponse({ ok: true, ...draft }, 200);
    } catch { return jsonResponse({ ok: false, reason: 'Could not draft style guide.' }, 422); }
  }
  if (parsed.body.action === 'extract-palette') {
    try {
      const source = parsed.body.source;
      let palette;
      if (source === 'page') {
        palette = await paletteFromPage(async expression => {
          const reply = await deps.screen('desktop_browser_evaluate', { expression });
          if (reply.ok !== true || reply.truncated === true || typeof reply.value !== 'string') throw new Error('Could not read the page colours.');
          return JSON.parse(reply.value);
        });
      } else if (source === 'image' && typeof parsed.body.imageBase64 === 'string' && parsed.body.imageBase64.length <= 8_000_000 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed.body.imageBase64)) {
        palette = await paletteFromImage(Buffer.from(parsed.body.imageBase64, 'base64'));
      } else return jsonResponse({ ok: false, reason: 'Choose a page or a valid image.' }, 400);
      if (palette.length < 5) return jsonResponse({ ok: false, reason: 'Not enough distinct colours to map roles.', palette }, 422);
      const system = promotePaletteToSystem(palette.map(row => row.hex), { id: 'extracted-palette', name: 'Extracted palette' });
      return jsonResponse({ ok: true, palette, system }, 200);
    } catch (error) {
      return jsonResponse({ ok: false, reason: 'Could not extract colours.', detail: errorText(error) }, 422);
    }
  }
  const p = project(deps);
  if (p.reason) return jsonResponse({ ok: false, reason: p.reason }, 409);
  let inherited: Awaited<ReturnType<typeof spaceTokens>>;
  try { inherited = await spaceTokens(req); }
  catch { return jsonResponse({ ok: false, reason: 'Space design system access refused' }, 403); }
  const input = parsed.body as Partial<CreateDesignBoardInput>;
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : deps.newId();
  if (!SAFE_BOARD_ID.test(id)) return jsonResponse({ ok: false, reason: 'invalid-id' }, 400);
  const projectId = typeof input.projectId === 'string' && input.projectId.trim()
    ? input.projectId.trim()
    : basename(p.repoRoot!) || 'project';
  if (parsed.body.action === 'import-window') {
    const app = typeof parsed.body.app === 'string' ? parsed.body.app.trim() : typeof parsed.body.approvalId === 'string' ? parsed.body.approvalId : '';
    if (!app) return jsonResponse({ ok: false, reason: 'approval-required' }, 403);
    try {
      const view = await deps.readApprovedWindow(app);
      if (!view) return jsonResponse({ ok: false, reason: 'window-refused' }, 403);
      const title = maskText(typeof input.title === 'string' && input.title.trim() ? input.title.trim() : view.title);
      const { frame, leftOut } = frameFromWindow(view, { frameId: `${id}-frame`, name: title });
      const board = createDesignBoard({ id, projectId, title, updatedAt: deps.now(), activeDevice: 'desktop' });
      const store = deps.store(p.repoRoot!);
      if (store.loadBoard(id)) return jsonResponse({ ok: false, reason: 'exists' }, 409);
      const saved = store.saveBoard({ ...board, frames: [frame] });
      return jsonResponse({ ok: true, board: withRevision(saved), leftOut }, 201);
    } catch {
      return jsonResponse({ ok: false, reason: 'window-unavailable' }, 422);
    }
  }
  if (parsed.body.action === 'from-prompt') {
    const { prompt, device, use } = parsed.body;
    if (typeof prompt !== 'string' || !prompt.trim() || (device !== 'web' && device !== 'mobile' && device !== 'desktop') || (use !== undefined && !isStyleKitUse(use))) return jsonResponse({ ok: false, reason: 'invalid-prompt' }, 400);
    const rawLimit = parsed.body.costLimitUsd !== undefined ? parsed.body.costLimitUsd : deps.costLimitUsd;
    if (rawLimit !== undefined && typeof rawLimit !== 'number') return jsonResponse({ ok: false, reason: 'invalid-cost-limit' }, 400);
    const rawUnitCost = parsed.body.unitCostUsd;
    if (rawUnitCost !== undefined && typeof rawUnitCost !== 'number') return jsonResponse({ ok: false, reason: 'cost-unavailable' }, 400);
    const rawVariants = parsed.body.variants;
    if (rawVariants !== undefined && typeof rawVariants !== 'number') return jsonResponse({ ok: false, reason: 'cost-unavailable' }, 400);
    const costApproved = parsed.body.costApproved === true;
    let shownEstimate: StyleKitCostEstimate | undefined;
    // What the person approved in this space goes along as an example. The owner of this computer without a member session has no space, so nothing is sent.
    const spaceId = new URL(req.url).searchParams.get('space');
    const member = (req.headers.get('cookie') ?? '').includes('__Host-elanous_member_session='); // spaceTokens above already refused a stranger
    const scope = spaceId && member ? { spaceId, projectRoot: p.repoRoot! } : undefined;
    const examples = scope
      ? selectedReferenceText(scope, use as StyleKitUse | undefined, boardId => deps.store(p.repoRoot!).loadBoard(boardId))
      : { ids: [], text: '', used: [], missing: [] };
    const approved = examples.ids;
    if (approved.length) debug.log('design.boards', 'references', { used: examples.used.map(({ id }) => id), missing: examples.missing });
    let result: Awaited<ReturnType<typeof boardFromPrompt>>;
    try {
      const ref = parsed.body.styleGuide;
      let styleGuide: { root: string; use: string; hash: string } | undefined;
      if (ref !== undefined) {
        if (!isObj(ref) || typeof ref.use !== 'string' || typeof ref.hash !== 'string') return jsonResponse({ ok: false, reason: 'invalid-guide' }, 400);
        styleGuide = { root: p.repoRoot!, use: ref.use, hash: ref.hash };
      }
      result = await boardFromPrompt({
        prompt: prompt.trim(),
        device,
        now: deps.now(),
        ...(use ? { use: use as StyleKitUse } : {}),
        styleGuide,
        ...(rawLimit !== undefined ? { costLimitUsd: rawLimit } : {}),
        ...(costApproved ? { costApproved: true } : {}),
        ...(rawUnitCost !== undefined ? { unitCostUsd: rawUnitCost } : {}),
        ...(rawVariants !== undefined ? { variants: rawVariants } : {}),
        onCostEstimate: (estimate) => {
          shownEstimate = estimate;
          deps.onCostEstimate?.(estimate);
        },
      }, (system, user) => deps.ask(system, `${user}${examples.text}`));
    } catch (error) {
      if (error instanceof CostApprovalRequiredError) {
        return jsonResponse({
          ok: false,
          reason: error.reason,
          approvalRequired: error.reason === 'cost-approval-required',
          estimatedCostUsd: error.estimate?.estimatedCostUsd ?? null,
          costLabel: error.estimate?.label ?? null,
          limitUsd: error.limitUsd,
          question: error.message,
        }, 402);
      }
      if (error instanceof StyleGuideUnavailableError) return jsonResponse({ ok: false, reason: 'guide-unavailable' }, 400);
      if (error instanceof BrainUnavailableError || (error instanceof Error && error.message === 'Brain unavailable')) {
        return jsonResponse({ ok: false, reason: 'no-llm' }, 503);
      }
      throw error;
    }
    if ('question' in result) return jsonResponse({ ok: true, question: result.question });
    const checked = validateDesignBoard({ ...result.board, id, projectId, ...(use ? {} : { themeTokens: inherited.tokens ?? firstTheme() }) });
    if (!checked.ok) return jsonResponse({ ok: false, reason: 'invalid-board', errors: checked.errors }, 400);
    try {
      const store = deps.store(p.repoRoot!);
      if (store.loadBoard(id)) return jsonResponse({ ok: false, reason: 'exists' }, 409);
      return jsonResponse({
        ok: true,
        board: withRevision(store.saveBoard(checked.board)),
        ...(approved.length ? { references: { used: examples.used, missing: examples.missing } } : {}),
        ...(shownEstimate ? { estimatedCostUsd: shownEstimate.estimatedCostUsd, costLabel: shownEstimate.label } : {}),
      }, 201);
    } catch (error) {
      return jsonResponse({ ok: false, reason: 'save-failed', errors: [errorText(error)] }, 400);
    }
  }
  if (parsed.body.action === WEBCLONE_IMPORT_ACTION) {
    try {
      const result = importWebcloneBoard(deps.store(p.repoRoot!), { id, projectId, updatedAt: deps.now() }, parsed.body.pack, inherited.tokens ?? undefined);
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
    board = createDesignBoard({ ...input, id, projectId, title: String(input.title ?? ''), updatedAt: deps.now(), themeTokens: inherited.tokens ?? (isObj(input.themeTokens) && Object.keys(input.themeTokens).length ? input.themeTokens : firstTheme()) } as CreateDesignBoardInput);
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
  let current: DesignBoard;
  try {
    const loaded = store.loadBoard(id);
    if (!loaded) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    current = loaded;
    if (!current) return jsonResponse({ ok: false, reason: 'not-found' }, 404);
    if (baseRevision !== boardRevision(current)) {
      return jsonResponse({ ok: false, reason: 'stale-revision', board: withRevision(current) }, 409);
    }
  } catch (error) {
    // Never overwrite a board we cannot read: the person's old file stays as it is.
    return jsonResponse({ ok: false, reason: 'unreadable', detail: errorText(error) }, 422);
  }
  try {
    const runId = isObj(parsed.body) ? parsed.body.runId : undefined;
    if (runId !== undefined) {
      if (typeof runId !== 'string') return jsonResponse({ ok: false, reason: 'invalid-run-id' }, 400);
      if (!runId.trim() || runId.length > 256) return jsonResponse({ ok: false, reason: 'invalid-run-id' }, 400);
      noteStep(deps.undoRoot ?? join(effectiveInstanceRoot(), 'rtcu'), {
        id: randomUUID(), runId, kind: 'canvas', target: id,
        beforeHash: boardRevision(current), afterHash: boardRevision(checked.board),
        handle: JSON.stringify({ project: p.repoRoot, board: current }), at: deps.now(),
      });
    }
    const saved = store.saveBoard(checked.board);
    debug.log('design.boards', 'saved', { repoRoot: p.repoRoot, id });
    return jsonResponse({ ok: true, board: withRevision(saved) }, 200);
  } catch (error) {
    // data-el lint (desktop frames) or a refused path: still the caller's board that is wrong.
    return jsonResponse({ ok: false, reason: 'invalid-board', errors: [errorText(error)] }, 400);
  }
}
