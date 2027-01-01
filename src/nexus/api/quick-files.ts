import { listProjects } from '../../project/project-store.js';
import { searchQuickFiles, type QuickFileSearchOptions } from '../../quick/files.js';

/** Owner authentication is enforced by the Nexus router. */
export async function handleQuickFiles(req: Request, options?: QuickFileSearchOptions): Promise<Response> {
  const headers = { 'cache-control': 'no-store' };
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405, headers });
  try {
    const sharedFolders = options?.sharedFolders ?? listProjects().flatMap(project => project.primaryFolder ? [project.primaryFolder] : []);
    const files = await searchQuickFiles(new URL(req.url).searchParams.get('q') ?? '', { ...options, sharedFolders });
    return Response.json({ files }, { headers });
  } catch {
    return Response.json({ files: [] }, { headers });
  }
}
