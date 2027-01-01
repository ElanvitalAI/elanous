import { opsCacheDir, pregateScratchPolicy } from '../../kit/ops-values/reader.js';
import { readHistory, setOpsValue, showRows, syncSnapshot, unsetOpsValue, type WriteIn } from '../../kit/ops-values/door.js';
import { join } from 'node:path';
import { appendTriggerEvent } from '../../loops/trigger-events.js';
import { checkAuth, ownerCredentialAuth } from './meta-auth.js';
import type { MetaApiOpts } from './meta-api-opts.js';
import { operatorSignal } from './operator.js';

export async function handleValues(req: Request, opts?: MetaApiOpts): Promise<Response> {
  const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
  const read = req.method === 'GET';
  if (!opts || (!checkAuth(req, opts) && !(read && operatorSignal(req, opts).operator)))
    return reply({ error: 'Unauthorized' }, 401);
  if (read) {
    const q = new URL(req.url).searchParams;
    if (q.has('scratch')) return reply(pregateScratchPolicy());
    return reply(q.has('history') ? readHistory(q.get('history') || undefined, Math.max(1, Math.floor(Number(q.get('limit')) || 30))) : showRows());
  }
  if (!ownerCredentialAuth(req)) return reply({ error: 'Owner credential required' }, 403);
  const w = await req.json().catch(() => null) as (WriteIn & { sync?: boolean }) | null;
  if (req.method === 'POST' && w?.sync === true) return reply(syncSnapshot());
  if (!['PUT', 'DELETE'].includes(req.method)) return reply({ error: 'Method not allowed' }, 405);
  if (!w || typeof w.key !== 'string' || typeof w.by !== 'string' || typeof w.why !== 'string'
    || (w.ref != null && typeof w.ref !== 'string') || (w.ends != null && typeof w.ends !== 'boolean') || (w.untilMs != null && (typeof w.untilMs !== 'number' || !Number.isFinite(new Date(w.untilMs).getTime())))
    || (req.method === 'PUT' && w.value == null)) return reply({ error: 'Invalid operating value request' }, 400);
  const result = req.method === 'PUT' ? await setOpsValue(w) : await unsetOpsValue(w.key, w.by, w.why, {}, w.ref);
  if (!result.ok) return reply(result, result.forbidden ? 403 : 422);
  const detail = { key: w.key, rev: result.rev!, operation: req.method };
  opts.eventBus?.publish({ kind: 'ops-value.changed', ts: Date.now(), detail });
  try { appendTriggerEvent(join(opsCacheDir(), 'changes.jsonl'), 'ops-value.changed', detail); }
  catch { return reply({ ...result, warning: 'Committed but event delivery failed. Check Guardian reader revisions.' }); }
  return reply(result);
}
