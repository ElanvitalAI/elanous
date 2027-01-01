// DESIGN-RAIL-HOME — page side of /v1/design/boards (src/nexus/api/design-boards.ts). The Design home lists recent
// boards; the board (ED3) and canvas (ED2) screens load and save through the same four calls.
// Types come from the ONE design model (apps/desktop/src/design/design-model.ts) — no copy here.
// ⛔ Public signatures are a shared floor for other screens: change them only with a «변경:» line in A-api-ready.

import { randomId } from '../random-id';
import type {
  CreateDesignBoardInput,
  DesignBoard,
  DesignDevice,
} from '../../../../desktop/src/design/design-model';
import type { StyleKitUse } from '../../../../../src/design/style-kit-by-use';
import type { DaemonClient } from '../daemon-client';
import { pageProjectId, withProject } from './design-project';

export type { CreateDesignBoardInput, DesignBoard, DesignDevice };

type Client = Pick<DaemonClient, 'fetchResponse'>;

export const DESIGN_BOARDS_API = '/v1/design/boards';

/** One row of the home's «recent projects». Mirrors `DesignBoardListRow` in the nexus route. */
export interface DesignBoardRow {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly device: DesignDevice;
  readonly stepCount: number;
  readonly frameCount: number;
  readonly updatedAt: string;
  /** The project it stands in, by its name. */
  readonly project?: string;
  /** The next designs of this space follow it. Left out when nobody is signed in to a space. */
  readonly reference?: boolean;
  /** Put away by the person; never deleted. */
  readonly archivedAt?: string;
  /** The first frame, drawn; left out when it is too big. */
  readonly previewSvg?: string;
  /** Where it lives. An older daemon says nothing. */
  readonly cloud?: 'here' | 'cloud' | 'waiting';
}

/** What the last look at the member's space found. Mirrors `designCloudView` (src/design/design-sync.ts). */
export interface DesignCloudState {
  readonly state: string | null;
  readonly use?: { readonly usedBytes: number; readonly limitBytes: number; readonly designBytes: number };
  readonly needBytes?: number;
  readonly kept: readonly { readonly title: string; readonly copy: string; readonly at: string }[];
  /** Whose cloud it is, and what the person said. Missing: no sign-in, or a server that keeps no designs. */
  readonly account?: { readonly id: string; readonly company: boolean; readonly limitBytes?: number; readonly choice: 'ask' | 'on' | 'off' };
}

export type DesignDocumentAction = { readonly action: 'rename'; readonly name: string } | { readonly action: 'copy-board'; readonly name: string } | { readonly action: 'move-project'; readonly project: string } | { readonly action: 'put-away' | 'take-back' | 'approve-reference' | 'revoke-reference' };

/** One saved project component (the browser element menu's «Save Component»). Mirrors `ProjectComponentRow` in the nexus route. */
export interface DesignComponentRow {
  readonly id: string;
  readonly name: string;
  readonly layerCount: number;
}

/** Why a list is empty although the daemon answered (null = the project simply has no boards yet). */
export type DesignBoardsListReason = 'no-repository' | 'no-directory' | 'unreadable' | 'offline' | null;

export interface DesignBoardsList {
  readonly boards: readonly DesignBoardRow[];
  /** The project's saved components (an older daemon without the field = empty list). */
  readonly components: readonly DesignComponentRow[];
  readonly assets?: readonly string[];
  readonly reason: DesignBoardsListReason;
  readonly repoRoot: string | null;
  readonly defaultSystemId?: string | null;
  readonly accessError?: string;
  readonly cloud?: DesignCloudState;
}

/** Create input: id and projectId are optional (the daemon names them). */
export type NewDesignBoardInput = Omit<CreateDesignBoardInput, 'id' | 'projectId' | 'updatedAt'> & {
  readonly id?: string;
  readonly projectId?: string;
};

export type DesignBoardResult =
  | { readonly ok: true; readonly board: DesignBoard }
  | { readonly ok: false; readonly reason: string; readonly errors?: readonly string[]; readonly status: number };

async function readBody(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body = (await res.json()) as unknown;
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function readDesignCloud(client: Client): Promise<DesignCloudState | null> {
  try {
    const res = await client.fetchResponse(`${DESIGN_BOARDS_API}?cloud=1`, { credentials: 'include' }), body = await readBody(res);
    return res.ok && body?.cloud && typeof body.cloud === 'object' ? body.cloud as DesignCloudState : null;
  } catch { return null; }
}

export async function chooseDesignCloud(client: Client, account: string, on: boolean): Promise<boolean> {
  try {
    return (await client.fetchResponse(DESIGN_BOARDS_API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'cloud-choice', account, on }) })).ok;
  } catch { return false; }
}

export async function copyDesignProject(client: Client, boardId: string): Promise<{ ok: true; projectId: string } | { ok: false; reason: string }> {
  try {
    const res = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}`), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'copy-project' }),
    });
    const body = await readBody(res);
    if (res.ok && body?.ok === true && typeof body.projectId === 'string') return { ok: true, projectId: body.projectId };
    return { ok: false, reason: 'Could not copy project' };
  } catch { return { ok: false, reason: 'Could not reach the service' }; }
}

async function boardCall(client: Client, path: string, init?: RequestInit): Promise<DesignBoardResult> {
  let res: Response;
  try {
    const headers = new Headers(init?.headers);
    if (init?.method && init.method !== 'GET') headers.set('x-design-operation-id', randomId());
    res = await client.fetchResponse(path, { ...init, headers });
  } catch {
    return { ok: false, reason: 'offline', status: 0 };
  }
  const body = await readBody(res);
  if (res.ok && body?.ok === true && body.board && typeof body.board === 'object') {
    return { ok: true, board: body.board as DesignBoard };
  }
  return {
    ok: false,
    reason: typeof body?.reason === 'string' ? body.reason : `http-${res.status}`,
    ...(Array.isArray(body?.errors) ? { errors: (body!.errors as unknown[]).map(String) } : {}),
    status: res.status,
  };
}

/**
 * Boards and saved components of the current project, newest first. Never throws: offline / no project → empty list +
 * reason. `project` = the page's `?project=` by default (design-project.ts).
 */
export async function listDesignBoards(client: Client, project: string | null = pageProjectId(), homeOperationId?: string): Promise<DesignBoardsList> {
  let res: Response;
  try {
    res = await client.fetchResponse(withProject(DESIGN_BOARDS_API, project), { credentials: 'include', ...(homeOperationId ? { headers: { 'x-design-home': '1', 'x-design-operation-id': homeOperationId } } : {}) });
  } catch {
    return { boards: [], components: [], reason: 'offline', repoRoot: null };
  }
  const body = await readBody(res);
  if (!res.ok || !body) return { boards: [], components: [], reason: 'offline', repoRoot: null, ...(res.status === 403 ? { accessError: 'Space design system access refused' } : {}) };
  const boards = Array.isArray(body.boards) ? (body.boards as DesignBoardRow[]) : [];
  const components = Array.isArray(body.components) ? (body.components as DesignComponentRow[]) : [];
  const reason = (typeof body.reason === 'string' ? body.reason : null) as DesignBoardsListReason;
  const assets = Array.isArray(body.assets) ? body.assets.filter((name): name is string => typeof name === 'string') : [];
  return { boards, components, assets, reason, repoRoot: typeof body.repoRoot === 'string' ? body.repoRoot : null, defaultSystemId: typeof body.defaultSystemId === 'string' ? body.defaultSystemId : null, ...(body.cloud && typeof body.cloud === 'object' ? { cloud: body.cloud as DesignCloudState } : {}) };
}

export async function getDesignAsset(client: Client, boardId: string, name: string): Promise<Blob> {
  const path = `${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}?asset=${encodeURIComponent(name)}`;
  const response = await client.fetchResponse(withProject(path), { credentials: 'include' });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw new Error('Could not open Design asset');
  return response.blob();
}

export function getDesignBoard(client: Client, id: string, projectId?: string | null): Promise<DesignBoardResult> {
  return boardCall(client, withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(id)}`, projectId));
}

export function createDesignBoard(client: Client, input: NewDesignBoardInput): Promise<DesignBoardResult> {
  return boardCall(client, withProject(DESIGN_BOARDS_API), {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
}

/** The approved designs a new one followed, by name, and how many of them are no longer there. */
export interface DesignExamples { readonly titles: readonly string[]; readonly gone: number }
function examplesOf(value: unknown): { examples?: DesignExamples } {
  const { used, missing } = (value ?? {}) as { used?: unknown; missing?: unknown };
  const titles = Array.isArray(used) ? used.flatMap((item) => (typeof item?.title === 'string' ? [item.title as string] : [])) : [], gone = Array.isArray(missing) ? missing.length : 0;
  return titles.length || gone ? { examples: { titles, gone } } : {};
}

export async function createDesignBoardFromPrompt(client: Client, prompt: string, device: DesignDevice = 'web', use?: StyleKitUse, styleGuide?: { use: string; hash: string } | null): Promise<DesignBoardResult & { readonly examples?: DesignExamples } | { ok: true; question: string }> {
  let res: Response;
  try {
    res = await client.fetchResponse(withProject(DESIGN_BOARDS_API), {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-design-operation-id': randomId() }, body: JSON.stringify({ action: 'from-prompt', prompt, device, ...(use ? { use } : {}), ...(styleGuide ? { styleGuide } : {}) }),
    });
  } catch {
    return { ok: false, reason: 'offline', status: 0 };
  }
  const body = await readBody(res);
  if (res.ok && body?.ok === true) {
    if (typeof body.question === 'string' && body.question.trim()) return { ok: true, question: body.question };
    if (body.board && typeof body.board === 'object') return { ok: true, board: body.board as DesignBoard, ...(examplesOf(body.references)) };
  }
  return { ok: false, reason: typeof body?.reason === 'string' ? body.reason : 'invalid-response', status: res.status,
    ...(Array.isArray(body?.errors) ? { errors: body.errors.map(String) } : {}) };
}

export interface DesignTheme { readonly id: string; readonly name: string; readonly category: string; readonly summary?: string; readonly swatch: { readonly bg: string; readonly fg: string; readonly accent: string }; readonly fonts: { readonly display: string; readonly body: string } }

/** Every bundled system a board can take (null = the list could not be read). */
export async function listDesignThemes(client: Client): Promise<readonly DesignTheme[] | null> {
  try {
    const res = await client.fetchResponse(`${DESIGN_BOARDS_API}?themes=1`);
    const body = await readBody(res);
    return res.ok && Array.isArray(body?.themes) ? body.themes as DesignTheme[] : null;
  } catch { return null; }
}

export function applyDesignSystem(client: Client, id: string, systemId: string): Promise<DesignBoardResult> {
  return boardCall(client, withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(id)}`), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ systemId }),
  });
}

/** Save a whole board (the daemon validates it; a refusal comes back with reasons, nothing is written). */
export function saveDesignBoard(client: Client, board: DesignBoard, runId?: string, projectId?: string | null): Promise<DesignBoardResult> {
  return boardCall(client, withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`, projectId), {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(runId === undefined ? board : { board, runId }),
  });
}

export type DesignFrameExportResult =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly reason: string; readonly status: number };

/** DESIGN-EXPORT-PNG-HTML: export the saved frame as PNG·SVG·HTML into the project's outputs folder (project-relative paths back). */
export async function exportDesignFrame(client: Client, boardId: string, frameId: string): Promise<DesignFrameExportResult> {
  let res: Response;
  try {
    res = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}`), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'export-frame', frameId }),
    });
  } catch {
    return { ok: false, reason: 'offline', status: 0 };
  }
  const body = await readBody(res);
  if (res.ok && body?.ok === true && Array.isArray(body.files) && body.files.every((file) => typeof file === 'string')) {
    return { ok: true, files: body.files as string[] };
  }
  return { ok: false, reason: typeof body?.reason === 'string' ? body.reason : `http-${res.status}`, status: res.status };
}

/** `/design/board?id=` — the board screen (static export: query, not a dynamic segment). */
export function designBoardHref(id: string): string {
  return withProject(`/design/board?id=${encodeURIComponent(id)}`);
}

/** `/design/studio?board=` — the drawing board: drafts side by side, layers, words (DESIGN-FREE-CANVAS). */
export function designStudioHref(id: string): string {
  return withProject(`/design/studio?board=${encodeURIComponent(id)}`);
}

/** The document a link of `designStudioHref` opens, or null for any other link. */
export function designStudioAt(href: string | undefined): { readonly id: string; readonly project?: string } | null {
  const [path, query = ''] = (href ?? '').split('?');
  const params = new URLSearchParams(query), id = params.get('board'), project = params.get('project');
  return path === '/design/studio' && id ? { id, ...(project ? { project } : {}) } : null;
}

/** Read the selected layer from its server-validated CSS mapping without writing. */
/** What the menu of a document on the home does: a name, a copy, another project, put away, taken back. */
export function changeDesignDocument(client: Client, id: string, action: DesignDocumentAction): Promise<DesignBoardResult> {
  return boardCall(client, withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(id)}`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) });
}

export function rereadDesignLayer(client: Client, boardId: string, dataEl: string): Promise<DesignBoardResult> {
  return boardCall(client, withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}/apply-to-code`), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reread', dataEl }),
  });
}

export async function requestDesignEdit(client: Client, boardId: string, frameId: string, say: string, layerId?: string): Promise<unknown> {
  const response = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}`), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'propose-edit', frameId, say, ...(layerId === undefined ? {} : { layerId }) }),
  });
  const body = await readBody(response);
  if (!response.ok || !body) throw new Error(typeof body?.why === 'string' ? body.why : 'Could not get a proposal');
  return body;
}

export type DesignNoteRequest =
  | { action: 'add-layer-note'; frameId: string; layerId: string; text: string; revision: string }
  | { action: 'add-moment-note'; momentSeconds: number; text: string; revision: string }
  | { action: 'change-moment-note'; noteId: string; text: string; revision: string }
  | { action: 'execute-layer-note' | 'execute-moment-note'; noteId: string; revision: string }
  | { action: 'execute-all-notes'; revision: string };

export interface DesignNoteChangeResult {
  readonly board: DesignBoard;
  readonly edits?: readonly { readonly layerId: string; readonly property: string; readonly before: string | number | null; readonly after: string | number }[];
  readonly executions?: readonly { readonly noteId: string; readonly ok: boolean; readonly edits: readonly { readonly layerId: string; readonly property: string; readonly before: string | number | null; readonly after: string | number }[]; readonly why?: string }[];
  readonly why?: string;
}

export async function changeLayerNote(client: Client, boardId: string, request: DesignNoteRequest): Promise<DesignNoteChangeResult> {
  const response = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}`), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
  });
  const body = await readBody(response);
  if (!body?.board) throw new Error(typeof body?.why === 'string' ? body.why : 'Could not change note');
  if (!response.ok && body.ok !== false) throw new Error(typeof body.why === 'string' ? body.why : 'Could not change note');
  return {
    board: body.board as DesignBoard,
    ...(Array.isArray(body.edits) ? { edits: body.edits as DesignNoteChangeResult['edits'] } : {}),
    ...(Array.isArray(body.executions) ? { executions: body.executions as DesignNoteChangeResult['executions'] } : {}),
    ...(typeof body.why === 'string' ? { why: body.why } : {}),
  };
}

/** Go back to the version before the last save. Throws the daemon's one-line reason. */
export async function undoDesignBoard(client: Client, boardId: string, revision?: string, project?: string): Promise<DesignBoard> {
  const response = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}`, project), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'undo', ...(revision ? { revision } : {}) }),
  });
  const body = await readBody(response);
  if (!response.ok || !body?.board) throw new Error(typeof body?.why === 'string' ? body.why : 'Could not undo');
  return body.board as DesignBoard;
}

export type DesignApplyClient = Client;
export type DesignApplyAction =
  | { action: 'preview'; dataEl: string; properties: Record<string, string> }
  | { action: 'approve' | 'reject' | 'status' | 'rollback' | 'apply'; id: string };
export type DesignApplyResult =
  | { ok: true; status: 'ready'; id: string; file: string; diff: string }
  | { ok: true; status: 'approved'; goalFile: string; applied?: boolean }
  | { ok: true; status: 'rolled-back' | 'rejected' | 'applied' }
  | { ok: false; status: number; reason: string };

export async function requestDesignApply(client: Client, boardId: string, input: DesignApplyAction): Promise<DesignApplyResult> {
  let res: Response;
  try {
    res = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(boardId)}/apply-to-code`), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-design-operation-id': randomId() }, body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, status: 0, reason: 'offline' };
  }
  const body = await readBody(res);
  if (res.ok && body?.ok === true) {
    if (body.status === 'ready' && typeof body.id === 'string' && typeof body.file === 'string' && typeof body.diff === 'string') {
      return { ok: true, status: 'ready', id: body.id, file: body.file, diff: body.diff };
    }
    if (body.status === 'approved' && typeof body.goalFile === 'string') return { ok: true, status: 'approved', goalFile: body.goalFile, applied: body.applied === true };
    if (body.status === 'rejected' || body.status === 'rolled-back' || body.status === 'applied') return { ok: true, status: body.status };
  }
  return { ok: false, status: res.status, reason: typeof body?.reason === 'string' ? body.reason : `http-${res.status}` };
}
