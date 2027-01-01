import {
  deleteWritingStyleProfile,
  learnWritingStyle,
  readWritingStyleProfile,
  updateWritingStyleProfile,
  type WritingStyleScope,
} from '../../writing-style/learn.js';
import { WRITING_STYLE_PATH } from './rest-route-paths.js';
import { jsonResponse } from './json-response.js';

function parseScope(raw: unknown): WritingStyleScope | null {
  return raw === 'work' || raw === 'private' ? raw : null;
}

export async function handleWritingStyle(
  req: Request,
  pathname: string,
  opts: { readonly root?: string; readonly historyDir?: string } = {},
): Promise<Response> {
  try {
    if (req.method === 'GET' && pathname === WRITING_STYLE_PATH) {
      return jsonResponse({
        work: readWritingStyleProfile('work', opts.root),
        private: readWritingStyleProfile('private', opts.root),
      }, 200);
    }
    if (req.method === 'POST' && pathname === `${WRITING_STYLE_PATH}/learn`) {
      const body = await req.json().catch(() => null) as { scope?: unknown; addedText?: unknown; otherNames?: unknown } | null;
      const scope = parseScope(body?.scope);
      if (!scope) return jsonResponse({ error: 'invalid-scope' }, 400);
      const addedText = typeof body?.addedText === 'string' ? body.addedText : undefined;
      const otherNames = Array.isArray(body?.otherNames) ? body.otherNames.filter((n): n is string => typeof n === 'string') : undefined;
      const historyDir = opts.historyDir ?? process.env.ELANOUS_HISTORY_DIR?.trim();
      const result = await learnWritingStyle({
        scope,
        root: opts.root,
        ...(historyDir ? { historyDir } : {}),
        ...(addedText ? { addedText } : {}),
        ...(otherNames ? { otherNames } : {}),
      });
      return jsonResponse(result, result.ok ? 200 : 422);
    }
    const scopeMatch = pathname.startsWith(`${WRITING_STYLE_PATH}/`)
      ? parseScope(pathname.slice(WRITING_STYLE_PATH.length + 1))
      : null;
    if (!scopeMatch) return jsonResponse({ error: 'not-found' }, 404);
    if (req.method === 'PATCH') {
      const body = await req.json().catch(() => null) as { enabled?: unknown; body?: unknown } | null;
      if (!body || (body.enabled !== undefined && typeof body.enabled !== 'boolean') || (body.body !== undefined && typeof body.body !== 'string')) {
        return jsonResponse({ error: 'invalid-shape' }, 400);
      }
      const updated = updateWritingStyleProfile(scopeMatch, {
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.body === 'string' ? { body: body.body } : {}),
      }, opts.root);
      if (!updated) return jsonResponse({ error: 'not-found' }, 404);
      return jsonResponse({ profile: updated }, 200);
    }
    if (req.method === 'DELETE') {
      const removed = deleteWritingStyleProfile(scopeMatch, opts.root);
      return jsonResponse({ removed }, 200);
    }
    return jsonResponse({ error: 'method-not-allowed' }, 405);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'could not read writing style' }, 500);
  }
}
