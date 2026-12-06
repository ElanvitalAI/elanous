import { creativeActions } from '../../creative/widget-contract.js';
import { getCreativeWidgetExecutor } from '../../creative/widget-executor.js';
import { isObject } from '../../primitives/guards.js';
import { jsonResponse } from './json-response.js';
import { readWidgetJsonBody } from './mcp-widget-call-route.js';

const operations = new Set(['poll', 'approve', 'cancel', 'save', 'select', ...creativeActions]);

export async function handleCreativeWidget(
  req: Request,
  authorize: (req: Request) => boolean,
  executor = getCreativeWidgetExecutor,
): Promise<Response> {
  if (!authorize(req)) return jsonResponse({ error: 'Unauthorized' }, 401);
  if (req.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return jsonResponse({ error: 'Expected a JSON request' }, 415);
  }
  let body: unknown;
  try { body = await readWidgetJsonBody(req); }
  catch { return jsonResponse({ error: 'Invalid creative job request' }, 400); }
  if (!isObject(body) || typeof body.id !== 'string' || typeof body.operation !== 'string' || !operations.has(body.operation)) {
    return jsonResponse({ error: 'Invalid creative job request' }, 400);
  }
  try {
    const widget = await executor().update(body.id, body.operation,
      typeof body.assetId === 'string' ? body.assetId : undefined,
      typeof body.reason === 'string' ? body.reason : undefined,
      typeof body.estimated === 'number' ? body.estimated : undefined);
    if (widget) return jsonResponse(widget);
    return jsonResponse({ error: 'Creative job unavailable' }, 404);
  } catch {
    return jsonResponse({ error: 'Creative job could not be updated' }, 502);
  }
}
