import { decideApp, type AppAnswers } from '../../app-rules/decide.js';
import { loadAppRules } from '../../app-rules/load.js';
import { decideLadder } from '../../app-rules/ladder.js';
import { jsonResponse } from './json-response.js';

/** The daemon entry for the answers; policy is checked on every load. */
export async function handleAppBuildRules(req: Request, authorize: (req: Request) => boolean): Promise<Response> {
  if (!authorize(req)) return jsonResponse({ error: 'unauthorized' }, 401);
  if (req.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'invalid JSON' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'expected answers object' }, 400);
  const decision = decideApp(body as AppAnswers, loadAppRules());
  const requirements = (body as { requirements?: unknown }).requirements;
  return jsonResponse({ ...decision, ladder: decideLadder(decision, Array.isArray(requirements) ? requirements.filter((item): item is string => typeof item === 'string') : []) });
}
