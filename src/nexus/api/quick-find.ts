import { tmpdir } from 'node:os';
import { basename } from 'node:path';
import {
  findProgramsAndFiles,
  isHiddenOrKeyPath,
  openLocalEntry,
  type FindLocalOptions,
  type OpenLocalOptions,
} from '../../quick/files-and-programs.js';
import { QUICK_FIND_PATH, QUICK_OPEN_PATH } from './rest-route-paths.js';

const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });

/** Owner-only program and file search for Quick things and the desktop command palette. */
export async function handleQuickFind(req: Request, deps: FindLocalOptions = {}): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname !== QUICK_FIND_PATH) return reply({ error: 'not-found' }, 404);
  if (req.method !== 'GET') return reply({ error: 'method-not-allowed' }, 405);
  const query = url.searchParams.get('q') ?? '';
  const result = await findProgramsAndFiles(query, deps);
  return reply({ ok: true, items: result.items, timedOut: result.timedOut });
}

/** Owner-only local open (when sitting at the computer) or phone offer (when asked from a phone). */
export async function handleQuickOpen(req: Request, deps: OpenLocalOptions = {}): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname !== QUICK_OPEN_PATH) return reply({ error: 'not-found' }, 404);
  if (req.method !== 'POST') return reply({ error: 'method-not-allowed' }, 405);
  let body: unknown;
  try { body = await req.json(); } catch { return reply({ error: 'invalid' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid' }, 400);
  const data = body as Record<string, unknown>;
  const targetPath = typeof data.path === 'string' ? data.path.trim() : '';
  if (!targetPath) return reply({ error: 'invalid' }, 400);
  if (isHiddenOrKeyPath(targetPath, deps.baseDir ?? tmpdir())) {
    return reply({ error: 'hidden-or-key-refused', message: 'Hidden folders and key files are never offered.' }, 403);
  }
  const kind = data.kind === 'program' ? 'program' : 'file';
  const onPhone = data.on === 'phone';
  const confirmed = data.confirm === true;
  const name = basename(targetPath);

  if (onPhone && !confirmed) {
    return reply({
      ok: true,
      offered: true,
      where: 'computer',
      kind,
      path: targetPath,
      name,
      said: 'Open on your computer?',
    });
  }

  const outcome = await openLocalEntry(targetPath, deps);
  if (!outcome.ok) {
    const status = outcome.error === 'hidden-or-key-refused' ? 403 : outcome.error === 'not-found' ? 404 : 502;
    return reply({ error: outcome.error, message: outcome.message }, status);
  }
  return reply({
    ok: true,
    opened: true,
    where: 'local',
    kind,
    path: outcome.path,
    name,
    said: 'Opened on this computer.',
  });
}
