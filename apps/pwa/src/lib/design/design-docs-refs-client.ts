// The ids of a project's documents and the map of the whole, seen from the page: /v1/design/docs (src/nexus/api/design-docs.ts).
import type { MapAnswer, Refs } from '../../../../../src/design/docs/doc-answers';
import { DESIGN_DOCS_API, type DocsClient } from './design-docs-client';
import { withProject } from './design-project';

export type { MapAnswer, Refs };

async function answer<T>(client: DocsClient, address: string, init?: RequestInit): Promise<T> {
  const response = await client.fetchResponse(address, init);
  const body = await response.json().catch(() => null) as { ok?: unknown } | null;
  if (body?.ok === true || (body?.ok === false && response.status !== 401 && response.status !== 403 && response.status < 500)) return body as T;
  throw new Error(`design documents: HTTP ${response.status}`);
}

export const readRefs = (client: DocsClient): Promise<Refs> => answer<Refs>(client, withProject(`${DESIGN_DOCS_API}?refs=1`));
export const makeMap = (client: DocsClient): Promise<MapAnswer> => answer<MapAnswer>(client, withProject(`${DESIGN_DOCS_API}?action=map`), { method: 'POST' });
