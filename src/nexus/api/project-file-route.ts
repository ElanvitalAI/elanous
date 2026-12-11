// DESKTOP-DIRECTOR-CHAT (대표 12-09 15:5x «채팅 위젯에 이미지가 바로 나와야 한다») — a picture, PDF or HTML page that a
// project-bound chat turn wrote into its project folder is shown in the chat from the daemon, wherever the chat window runs
// (the desktop on another machine reaches the daemon over the tailnet and cannot read the daemon's disk).
//   GET /v1/project-files/raw?path=<absolute path>
// Served only when the real path (links resolved) lies inside a registered project's folder and its extension is a viewable
// kind below. HTML/SVG run under a CSP sandbox (an opaque origin: no cookie, no daemon API). Owner-only (the caller checks
// the credential like every /v1/projects route). Errors are English (user-facing).
import { constants, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname, isAbsolute, sep } from 'node:path';
import { debug } from '../../debug/log.js';
import { loadProjectKnowledgePolicy } from '../../project/project-knowledge.js';
import { listProjects, type Project } from '../../project/project-store.js';

export const PROJECT_FILE_RAW_PATH = '/v1/project-files/raw';

/** Viewable kinds only — a project folder also holds secrets (.env · keys), which never leave through this door. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
};
/** Scripted kinds get their own opaque origin. */
const SANDBOXED = new Set(['.svg', '.html', '.htm']);

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** The project whose folder holds `real` (both sides real paths), or null. */
function projectHolding(real: string, projects: readonly Project[]): Project | null {
  for (const project of projects) {
    if (!project.primaryFolder) continue;
    const root = realOrNull(project.primaryFolder);
    if (root && (real === root || real.startsWith(root.endsWith(sep) ? root : root + sep))) return project;
  }
  return null;
}

export async function handleProjectFileRaw(
  req: Request,
  deps: { readonly projects?: () => readonly Project[] } = {},
): Promise<Response> {
  if (req.method.toUpperCase() !== 'GET') return json({ error: 'Method not allowed.' }, 405);
  const asked = new URL(req.url).searchParams.get('path') ?? '';
  if (!asked || !isAbsolute(asked)) return json({ error: 'Give the file as an absolute path.' }, 400);
  const ext = extname(asked).toLowerCase();
  const mediaType = MEDIA_TYPES[ext];
  if (!mediaType) return json({ error: 'This kind of file is not shown in the chat.' }, 415);
  const real = realOrNull(asked);
  if (!real || extname(real).toLowerCase() !== ext) return json({ error: 'File not found.' }, 404);
  const projects = (deps.projects ?? listProjects)();
  const project = projectHolding(real, projects);
  if (!project) {
    debug.log('project.file', 'outside-projects', { ext }, { level: 'warn' });
    return json({ error: 'The file is not inside a project folder.' }, 403);
  }
  // Read through one open descriptor and prove from THAT descriptor where it lives (`/dev/fd/<n>` resolves to the open
  // file's own path on macOS and Linux): a folder or the file swapped for a link at any moment cannot pass, because the
  // path checked is the one the descriptor actually points at (never a second lookup of the path). Non-blocking open: a FIFO named *.png never stalls a worker.
  let handle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return json({ error: 'File not found.' }, 404);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return json({ error: 'File not found.' }, 404);
    // No descriptor path (a platform without /dev/fd) → fail closed: a path re-check could be raced.
    const held = realOrNull(`/dev/fd/${handle.fd}`);
    if (held === null) {
      debug.log('project.file', 'no-descriptor-path', { ext }, { level: 'warn' });
      return json({ error: 'Showing project files is not available on this platform yet.' }, 501);
    }
    if (held !== real || !projectHolding(held, projects)) {
      debug.log('project.file', 'changed-under-read', { ext }, { level: 'warn' });
      return json({ error: 'The file changed while it was being read.' }, 409);
    }
    if (stat.size > loadProjectKnowledgePolicy().maxChatRawBytes) return json({ error: 'The file is too large to show in the chat.' }, 413);
    const headers: Record<string, string> = {
      'content-type': mediaType,
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
    };
    if (SANDBOXED.has(ext)) headers['content-security-policy'] = 'sandbox allow-scripts';
    debug.log('project.file', 'served', { project: project.id, ext, bytes: stat.size });
    return new Response(await handle.readFile(), { status: 200, headers });
  } finally {
    await handle.close();
  }
}
