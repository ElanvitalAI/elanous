// DESKTOP-PROJECT-CONTEXT — the Project screen's context API (src/project/project-context.ts · graphs/policies/project-context.yaml).
//   GET  /v1/projects/:id/context[?session=<id>]   → { folder, contextFolder, files[], reads[] } (reads = «Read: <file>» evidence,
//                                                     newest first · `session` keeps one conversation's rows)
//   POST /v1/projects/:id/context/files            { name, contentBase64 } → the file goes into <folder>/context/ and is indexed
// Owner-only (the caller checks the bearer like every /v1/projects route). Errors are English (user-facing).
import { debug } from '../../debug/log.js';
import { getProject } from '../../project/project-store.js';
import { ContextFileExistsError, evidenceLine, getProjectContextReceptor, type ProjectContextReceptor } from '../../project/project-context.js';

const PREFIX = '/v1/projects/';

export function isProjectContextPath(pathname: string): boolean {
  return /^\/v1\/projects\/[^/]+\/context(?:\/files)?$/.test(pathname);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function view(receptor: ProjectContextReceptor, projectId: string, folder: string | null, session: string | null) {
  // filter first, then cut: one conversation's rows are found even when other readers wrote many since
  const rows = receptor.reads(projectId, receptor.policy.maxReadRows).filter((r) => !session || (r.by === 'chat' && r.ref === session));
  return {
    folder,
    contextFolder: receptor.policy.contextFolder,
    instructionFiles: receptor.policy.instructionFiles,
    files: receptor.files(projectId),
    reads: rows.slice(0, 20).map((r) => ({ ...r, evidence: r.files.map(evidenceLine) })),
  };
}

export async function handleProjectContext(req: Request, pathname: string, deps: { readonly receptor?: ProjectContextReceptor } = {}): Promise<Response> {
  const rest = pathname.slice(PREFIX.length).split('/');
  const projectId = decodeURIComponent(rest[0] ?? '');
  const tail = rest.slice(2).join('/');
  const method = req.method.toUpperCase();
  const project = getProject(projectId);
  if (!project) return json({ error: 'Project not found.' }, 404);
  const receptor = deps.receptor ?? getProjectContextReceptor();
  try {
    if (tail === '' && method === 'GET') {
      // opening the Project screen indexes the context folder (files dropped straight into the folder become searchable)
      await receptor.prepare(projectId);
      return json(view(receptor, projectId, project.primaryFolder ?? null, new URL(req.url).searchParams.get('session')));
    }
    if (tail === 'files' && method === 'POST') {
      if (!project.primaryFolder) return json({ error: 'This project has no folder. Open a folder as a project to give it context files.' }, 409);
      const body = await req.json().catch(() => null) as { name?: unknown; contentBase64?: unknown } | null;
      if (!body || typeof body.name !== 'string' || typeof body.contentBase64 !== 'string') return json({ error: 'A file name and content are required.' }, 400);
      const bytes = Buffer.from(body.contentBase64, 'base64');
      const file = await receptor.addContextFile(projectId, body.name, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return json({ file, ...view(receptor, projectId, project.primaryFolder, null) }, 201);
    }
    return json({ error: 'Not found.' }, 404);
  } catch (error) {
    if (error instanceof ContextFileExistsError) return json({ error: error.message, file: error.file }, 409);
    const message = error instanceof Error ? error.message : String(error);
    debug.log('project.context', 'route-failed', { method, tail, reason: message }, { level: 'warn' });
    return json({ error: message }, 400);
  }
}
