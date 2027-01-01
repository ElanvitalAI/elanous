import { glance } from '../../glance/glance.js';
import { jsonResponse } from './json-response.js';

export function handleGlance(req: Request, root: string): Response {
  if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
  try {
    const lang = /^\s*en\b/i.test(req.headers.get('accept-language') ?? '') ? 'en' : 'ko';
    const response = jsonResponse(glance(root, lang));
    response.headers.set('cache-control', 'no-store');
    return response;
  } catch { return jsonResponse({ error: 'selection-unavailable' }, 503); }
}
