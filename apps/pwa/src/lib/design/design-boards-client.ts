// DESIGN-RAIL-HOME — page side of /v1/design/boards (src/nexus/api/design-boards.ts). The Design home lists recent
// boards; the board (ED3) and canvas (ED2) screens load and save through the same four calls.
// Types come from the ONE design model (apps/desktop/src/design/design-model.ts) — no copy here.
// ⛔ Public signatures are a shared floor for other screens: change them only with a «변경:» line in A-api-ready.

import type {
  CreateDesignBoardInput,
  DesignBoard,
  DesignDevice,
} from '../../../../desktop/src/design/design-model';
import type { DaemonClient } from '../daemon-client';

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
}

/** Why a list is empty although the daemon answered (null = the project simply has no boards yet). */
export type DesignBoardsListReason = 'no-repository' | 'no-directory' | 'unreadable' | 'offline' | null;

export interface DesignBoardsList {
  readonly boards: readonly DesignBoardRow[];
  readonly reason: DesignBoardsListReason;
  readonly repoRoot: string | null;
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

async function boardCall(client: Client, path: string, init?: RequestInit): Promise<DesignBoardResult> {
  let res: Response;
  try {
    res = await client.fetchResponse(path, init);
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

/** Boards of the current project, newest first. Never throws: offline / no project → empty list + reason. */
export async function listDesignBoards(client: Client): Promise<DesignBoardsList> {
  let res: Response;
  try {
    res = await client.fetchResponse(DESIGN_BOARDS_API);
  } catch {
    return { boards: [], reason: 'offline', repoRoot: null };
  }
  const body = await readBody(res);
  if (!res.ok || !body) return { boards: [], reason: 'offline', repoRoot: null };
  const boards = Array.isArray(body.boards) ? (body.boards as DesignBoardRow[]) : [];
  const reason = (typeof body.reason === 'string' ? body.reason : null) as DesignBoardsListReason;
  return { boards, reason, repoRoot: typeof body.repoRoot === 'string' ? body.repoRoot : null };
}

export function getDesignBoard(client: Client, id: string): Promise<DesignBoardResult> {
  return boardCall(client, `${DESIGN_BOARDS_API}/${encodeURIComponent(id)}`);
}

export function createDesignBoard(client: Client, input: NewDesignBoardInput): Promise<DesignBoardResult> {
  return boardCall(client, DESIGN_BOARDS_API, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
}

export function applyDesignSystem(client: Client, id: string, systemId: string): Promise<DesignBoardResult> {
  return boardCall(client, `${DESIGN_BOARDS_API}/${encodeURIComponent(id)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ systemId }),
  });
}

/** Save a whole board (the daemon validates it; a refusal comes back with reasons, nothing is written). */
export function saveDesignBoard(client: Client, board: DesignBoard): Promise<DesignBoardResult> {
  return boardCall(client, `${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(board),
  });
}

/** `/design/board?id=` — the board screen (static export: query, not a dynamic segment). */
export function designBoardHref(id: string): string {
  return `/design/board?id=${encodeURIComponent(id)}`;
}
