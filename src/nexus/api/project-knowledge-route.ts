// DESKTOP-PROJECT-KNOWLEDGE (0.4.4) — the Project panel's API: instructions + knowledge files of one project.
//   GET    /v1/projects/:id/knowledge                 → { instructions, entries, totals, limits } (starts a quiet re-check)
//     ?include=context adds the folder inventory and skips the re-check (chat aside).
//   PUT    /v1/projects/:id/knowledge/instructions    { text }
//   POST   /v1/projects/:id/knowledge/files           { name, contentBase64 }  (drag & drop upload)
//                                                     { path }                   (a file/folder inside the project folder
//                                                                                 or an allowed folder root)
//   DELETE /v1/projects/:id/knowledge/files/:entryId
//   POST   /v1/projects/:id/knowledge/sync            → re-index changed files now
//   GET    /v1/projects/:id/knowledge/search?q=…       → the passages a turn would get, with citations
// Owner-only (the caller checks the bearer like every /v1/projects route). Errors are English (user-facing).
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { debug } from '../../debug/log.js';
import { getProjectContextReceptor } from '../../project/project-context.js';
import { getProject } from '../../project/project-store.js';
import { citationLabel, formatBytes, getProjectKnowledge, type ProjectKnowledge } from '../../project/project-knowledge.js';

const PREFIX = '/v1/projects/';

export function isProjectKnowledgePath(pathname: string): boolean {
  return pathname.startsWith(PREFIX) && /^\/v1\/projects\/[^/]+\/knowledge(?:\/.*)?$/.test(pathname);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function within(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function view(store: ProjectKnowledge, projectId: string) {
  const entries = store.list(projectId).map(({ fileStates: _fileStates, ...entry }) => entry);
  return {
    instructions: store.readInstructions(projectId),
    entries,
    totals: {
      files: entries.reduce((n, e) => n + e.files, 0),
      chunks: entries.reduce((n, e) => n + e.chunks, 0),
      bytes: entries.reduce((n, e) => n + e.bytes, 0),
    },
    limits: {
      maxFileBytes: store.policy.maxFileBytes,
      maxFileLabel: formatBytes(store.policy.maxFileBytes),
      maxInstructionsChars: store.policy.maxInstructionsChars,
      topK: store.policy.topK,
    },
  };
}

export async function handleProjectKnowledge(
  req: Request,
  pathname: string,
  deps: { readonly folderRoots?: readonly string[]; readonly store?: ProjectKnowledge } = {},
): Promise<Response> {
  const rest = pathname.slice(PREFIX.length).split('/');
  const projectId = decodeURIComponent(rest[0] ?? '');
  const tail = rest.slice(2).join('/');
  const method = req.method.toUpperCase();
  const project = getProject(projectId);
  if (!project) return json({ error: 'Project not found.' }, 404);
  const store = deps.store ?? getProjectKnowledge();
  try {
    if (tail === '' && method === 'GET') {
      if (new URL(req.url).searchParams.get('include') === 'context') {
        const contextFiles = getProjectContextReceptor().files(projectId).filter(({ kind }) => kind !== 'pinned');
        return json({ ...view(store, projectId), contextFiles });
      }
      store.syncSoon(projectId);
      return json(view(store, projectId));
    }
    if (tail === 'instructions' && method === 'PUT') {
      const body = await req.json().catch(() => null) as { text?: unknown } | null;
      if (!body || typeof body.text !== 'string') return json({ error: 'Instructions text is required.' }, 400);
      store.writeInstructions(projectId, body.text);
      return json(view(store, projectId));
    }
    if (tail === 'files' && method === 'POST') {
      const body = await req.json().catch(() => null) as { name?: unknown; contentBase64?: unknown; path?: unknown } | null;
      if (!body) return json({ error: 'Invalid request body.' }, 400);
      if (typeof body.path === 'string') {
        if (!isAbsolute(body.path) || body.path.includes('\0')) return json({ error: 'Path must be absolute.' }, 400);
        let real: string;
        try { real = realpathSync(body.path); } catch { return json({ error: 'File or folder not found.' }, 404); }
        const roots = [...(deps.folderRoots ?? [homedir()]), ...(project.primaryFolder ? [project.primaryFolder] : [])]
          .flatMap((root) => { try { return [realpathSync(root)]; } catch { return []; } });
        if (!roots.some((root) => within(real, root))) {
          debug.log('project.knowledge', 'path-refused', { reason: 'outside-roots' });
          return json({ error: 'This location is outside the folders Elanous may read. Drop the file instead.' }, 403);
        }
        const entry = await store.addPath(projectId, real);
        return json({ entry: { ...entry, fileStates: undefined }, ...view(store, projectId) }, 201);
      }
      if (typeof body.name !== 'string' || typeof body.contentBase64 !== 'string') {
        return json({ error: 'A file name and content are required.' }, 400);
      }
      const bytes = Buffer.from(body.contentBase64, 'base64');
      const entry = await store.addUpload(projectId, body.name, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return json({ entry: { ...entry, fileStates: undefined }, ...view(store, projectId) }, 201);
    }
    if (tail.startsWith('files/') && method === 'DELETE') {
      const removed = store.remove(projectId, decodeURIComponent(tail.slice('files/'.length)));
      return removed ? json(view(store, projectId)) : json({ error: 'Knowledge file not found.' }, 404);
    }
    if (tail === 'sync' && method === 'POST') {
      const result = await store.sync(projectId, { force: true });
      return json({ result, ...view(store, projectId) });
    }
    if (tail === 'search' && method === 'GET') {
      const q = new URL(req.url).searchParams.get('q') ?? '';
      const hits = store.search(projectId, q).map((hit) => ({ ...hit, citation: citationLabel(hit) }));
      return json({ query: q, hits });
    }
    return json({ error: 'Not found.' }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debug.log('project.knowledge', 'route-failed', { method, tail, reason: message }, { level: 'warn' });
    return json({ error: message }, 400);
  }
}
