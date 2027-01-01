import { authorGraph, type AuthorInput } from '../../graph-v2/author/author.js';
import { authorWeaveFromChat, readWeaveDraft } from '../../graph-v2/author/chat-weave.js';
import type { GraphWizardDeps } from '../../graph-wizard/generate.js';
import { jsonResponse } from './json-response.js';

export async function handleGraphAuthorPost(req: Request, deps: GraphWizardDeps = {}): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request', reason: 'json body required' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'bad_request', reason: 'object required' }, 400);
  const input = body as Record<string, unknown>;
  if (typeof input.request !== 'string' || !input.request.trim() || input.request.length > 4000 ||
      (input.currentYaml !== undefined && (typeof input.currentYaml !== 'string' || input.currentYaml.length > 200000)) ||
      (input.scope !== undefined && (!input.scope || typeof input.scope !== 'object' || Array.isArray(input.scope) || !Array.isArray((input.scope as { nodeIds?: unknown }).nodeIds) || !(input.scope as { nodeIds: unknown[] }).nodeIds.every(id => typeof id === 'string'))) ||
      (input.attachments !== undefined && (!Array.isArray(input.attachments) || !input.attachments.every(a => a && typeof a === 'object' && ['image-summary', 'file-summary', 'n8n-json', 'url-summary'].includes(a.kind) && typeof a.text === 'string'))))
    return jsonResponse({ error: 'bad_request', reason: 'invalid author input' }, 400);
  const result = await authorGraph({ request: input.request as string,
    ...(input.currentYaml !== undefined ? { currentYaml: input.currentYaml as string } : {}),
    ...(input.scope !== undefined ? { scope: input.scope as AuthorInput['scope'] } : {}),
    ...(input.attachments !== undefined ? { attachments: input.attachments as AuthorInput['attachments'] } : {}),
  }, deps);
  return jsonResponse(result, result.ok ? 200 : 422);
}

/** CANVAS-CHAT-TO-CANVAS — GET /v1/graphs/author/drafts/<id>: a draft the chat's `author_weave` kept, for the canvas to open.
 *  Read-only; applying stays POST /v1/graphs/<id>/v2/apply (a person's click). */
export const GRAPH_AUTHOR_DRAFT_ROUTE = /^\/v1\/graphs\/author\/drafts\/([^/]+)$/;
export function handleGraphAuthorDraftGet(draftId: string, root?: string): Response {
  const draft = readWeaveDraft(draftId, root);
  if (!draft) return jsonResponse({ error: 'not_found' }, 404);
  // The local ledger path is server-only metadata, not part of the canvas draft.
  const screenRun = draft.screenRun && { run: draft.screenRun.run, graph: draft.screenRun.graph };
  return jsonResponse({ ...draft, ...(screenRun ? { screenRun } : {}) });
}

/** CANVAS-CHAT-TO-CANVAS — POST /v1/graphs/author/chat { request, fix? }: the chat card's «고쳐 줘» (one retry) through the
 *  same tool body as `author_weave` → { weave } | { error } (200 either way — the card shows the red line itself). */
export async function handleGraphAuthorChatPost(req: Request, deps: GraphWizardDeps = {}): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request', reason: 'json body required' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'bad_request', reason: 'object required' }, 400);
  return jsonResponse(await authorWeaveFromChat(body as Record<string, unknown>, { deps }));
}
