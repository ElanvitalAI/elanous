import { DESIGN_DOCS_API, type DocsClient } from './design-docs-client';
import { withProject } from './design-project';

/** Versions and refusals for the requested paths, in request order. */
export async function versions(client: DocsClient, paths: readonly string[]): Promise<readonly ({ path: string; version: string } | { path: string; reason: string })[]> {
  const response = await client.fetchResponse(withProject(`${DESIGN_DOCS_API}?action=versions`), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }),
  });
  if (!response.ok) throw new Error(`design document versions: HTTP ${response.status}`);
  const result = await response.json() as { ok: boolean; versions: readonly ({ path: string; version: string } | { path: string; reason: string })[] };
  if (!result.ok || !Array.isArray(result.versions)) throw new Error('Invalid document versions response');
  return result.versions;
}
