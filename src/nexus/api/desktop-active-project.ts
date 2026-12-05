// DESKTOP-NOTICED-CROSS-PROJECT — «the project the desktop has open». File → Open Folder as Project… (Electron main) tells the
// daemon here, so Home can aim Noticed at that folder's project even when it has no conversation yet.
//   GET  /v1/desktop/active-project → { projectId, at } | { projectId: null }
//   POST /v1/desktop/active-project   { projectId }   (the page-executed fetch of the main process · same-origin)
// One small file under the instance root; the project must exist (a stale or invented id is refused).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface ActiveProject { readonly projectId: string | null; readonly at: string | null }

export function activeProjectPath(stateRoot: string): string {
  return join(stateRoot, 'desktop-active-project.json');
}

export function readActiveProject(stateRoot: string, exists: (id: string) => boolean): ActiveProject {
  try {
    const path = activeProjectPath(stateRoot);
    if (!existsSync(path)) return { projectId: null, at: null };
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { projectId?: unknown; at?: unknown };
    if (typeof parsed.projectId === 'string' && typeof parsed.at === 'string' && exists(parsed.projectId)) return { projectId: parsed.projectId, at: parsed.at };
  } catch { /* unreadable = none */ }
  return { projectId: null, at: null };
}

export async function handleDesktopActiveProject(req: Request, deps: {
  readonly authorize: (req: Request) => boolean;
  readonly stateRoot: string;
  readonly exists: (id: string) => boolean;
  readonly now?: () => Date;
}): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method === 'GET') return Response.json(readActiveProject(deps.stateRoot, deps.exists), { headers: { 'cache-control': 'no-store' } });
  if (req.method !== 'POST') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const body = await req.json().catch(() => null) as { projectId?: unknown } | null;
  if (!body || typeof body.projectId !== 'string' || !deps.exists(body.projectId)) return Response.json({ error: 'Project not found.' }, { status: 404 });
  const value: ActiveProject = { projectId: body.projectId, at: (deps.now?.() ?? new Date()).toISOString() };
  const path = activeProjectPath(deps.stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
  return Response.json(value);
}
