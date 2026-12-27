import { REVIEW_RELAY_CAPSULE_PREFIX } from '../../llm/brain-relay/policy.js';
import { runSearchWithDeadline, SEARCH_REQUEST_TIMEOUT_MS } from '../../graph-runner/capability-providers/search-web-deadline.js';
import { spotSearch } from './spot-search.js';
import { BRAIN_RELAY_PATH, tailnetAddress } from '../../llm/brain-relay/server.js';
import { sha256 } from './policy.js';
import { spotSeat } from './spot.js';
import type { GrantRelayDeps } from './relay.js';

export interface SpotUpstream {
  url(): string | undefined;
  token(): Promise<string | null>;
  send?(request: Request): Promise<Response>;
}

/** The usage of a finished turn, or undefined when HQ reported none (the estimate then stays). */
function usedTokens(line: string): number | undefined {
  try {
    const { inputTokens: input, outputTokens: output } = JSON.parse(line).done.usage;
    return Number.isSafeInteger(input) && input > 0 && Number.isSafeInteger(output) && output >= 0 ? input + output : undefined;
  } catch { return undefined; }
}

export async function spotBrain(request: Request, deps: GrantRelayDeps,
  read: (req: Request, max: number) => Promise<Record<string, unknown> | null>, long?: () => void) {
  const searching = new URL(request.url).pathname === '/v1/spot/search';
  const job = searching ? 'search' : 'brain';
  const error = (code: string, status: number) => {
    try { deps.record?.({ event: 'spot', job, outcome: 'refused', code }); } catch { /* best effort */ }
    return Response.json({ error: { code } }, { status });
  };
  if (request.method !== 'POST') return error('method-not-allowed', 405);
  const { store: { db }, spot } = deps;
  const { spotBrain: p, spot: identity } = deps.policy();
  if (!p || !identity || (!searching && !spot)) return error('disabled', 503);
  const now = deps.now ?? Date.now;
  const child = /^Bearer (ebt_[a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  const identify = () => {
    if (!child) return spotSeat(db, request, identity, now());
    if (!db.query('SELECT 1 FROM spot_brain_children WHERE hash=?').get(sha256(child))) return null;
    const row = db.query<{ launch: string }, [string, number, number]>(`SELECT e.launch FROM spot_brain_children c
      JOIN spot_jobs j ON j.id=c.job AND j.lease=c.lease JOIN expected_cells e ON e.instance=j.seat AND e.token_sha256=c.parent
      WHERE c.hash=? AND e.expires>? AND j.expires>? AND j.result IS NULL AND j.event IS NULL`).get(sha256(child), now(), now());
    return row && { ...JSON.parse(row.launch), hourly: identity.hourly } as { instanceId: string; roles: string[]; hourly: typeof identity.hourly };
  };
  const seat = identify();
  if (!seat) return error('unknown-seat', 401);
  if (!seat.roles.some(role => p.roles.includes(role))) return error('role-denied', 403);
  const body = await read(request, p.maxBytes);
  if (!body || (!searching && (!Array.isArray(body.messages) || typeof body.backend !== 'string' || typeof body.capsule !== 'string')))
    return error('invalid-request', 400);
  const options = (body.options ?? {}) as Record<string, unknown>;
  const asked = !searching && typeof options.maxTokens === 'number' ? options.maxTokens : p.maxOutput;
  const maxTokens = Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, p.maxOutput) : p.maxOutput;
  body.options = { ...options, maxTokens };
  const hold = Math.ceil(Buffer.byteLength(JSON.stringify(body)) / p.bytesPerToken) + maxTokens;
  const id = seat.instanceId;
  const start = now();
  const admission = db.transaction(() => {
    if (!identify()) return 'unknown-seat';
    db.run('DELETE FROM spot_brain_holds WHERE at<=?', [start - 3600_000]);
    const usage = db.query<{ turns: number; tokens: number }, [string]>(
      'SELECT count(*) turns, coalesce(sum(tokens),0) tokens FROM spot_brain_holds WHERE seat=?').get(id)!;
    if (usage.turns >= p.turns) return 'rate-limited';
    if (usage.tokens + hold > seat.hourly.brainTokens) return 'seat-cap-reached';
    if (!searching) {
      const all = db.query<{ tokens: number }, []>('SELECT coalesce(sum(tokens),0) tokens FROM spot_brain_holds').get()!.tokens;
      if (all + hold > p.tokensAll) return 'relay-cap-reached';
    }
    if (db.query<{ n: number }, [number]>('SELECT count(*) n FROM spot_brain_holds WHERE active_until>?').get(start)!.n >= p.concurrent)
      return 'busy';
    return db.run('INSERT INTO spot_brain_holds VALUES(?,?,?,?)', [id, start, hold, start + p.timeoutMs]).lastInsertRowid;
  }).immediate();
  if (typeof admission === 'string') return error(admission, 429);
  const finish = (ok: boolean, used?: number) => {
    if (used !== undefined) db.run('UPDATE spot_brain_holds SET tokens=? WHERE rowid=? AND at=?', [used, admission, start]);
    db.run('UPDATE spot_brain_holds SET active_until=0 WHERE rowid=? AND at=?', [admission, start]);
    try { deps.record?.({ event: 'spot', job, seat: id, outcome: ok ? 'ok' : 'error', ms: now() - start }); } catch { /* audit is best effort */ }
  };
  try {
    if (searching) {
      if (!identify()) throw Error();
      long?.();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(p.timeoutMs)]);
      const result = await runSearchWithDeadline(scope => spotSearch(body, scope, deps.searchProviders), signal, Math.min(p.timeoutMs, SEARCH_REQUEST_TIMEOUT_MS));
      if (Buffer.byteLength(JSON.stringify(result)) > p.maxBytes) throw Error();
      if (!identify()) throw Error();
      finish(true);
      return Response.json(result, { headers: { 'cache-control': 'no-store' } });
    }
    if (!spot || typeof body.capsule !== 'string') throw Error();
    const url = new URL(BRAIN_RELAY_PATH, spot.url());
    if (!/^https?:$/.test(url.protocol) || !tailnetAddress(url.hostname.replace(/^\[|\]$/g, ''))) throw Error();
    const key = await spot.token();
    if (!key || !identify()) throw Error();
    const capsule = (body.capsule.startsWith(REVIEW_RELAY_CAPSULE_PREFIX) ? REVIEW_RELAY_CAPSULE_PREFIX : 'spot-') + sha256(JSON.stringify([id, child, body.capsule]));
    long?.();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(p.timeoutMs)]);
    const ask = new Request(url, {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, capsule }),
    });
    // Bun's own clock ends a silent turn at 360 s; the policy's limit is the signal above.
    const response = await (spot.send ? spot.send(ask) : fetch(ask, { timeout: false } as RequestInit));
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('ndjson')) {
      await response.body?.cancel();
      throw Error();
    }
    // HQ ends a finished turn with one small `done` line that carries the measured usage.
    const text = new TextDecoder();
    let line = '', partial = '';
    const pipe = new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) {
      const lines = (partial + text.decode(chunk, { stream: true })).split('\n');
      partial = lines.pop()!;
      line = lines.filter(Boolean).at(-1) ?? line;
      out.enqueue(chunk);
    } });
    void response.body.pipeTo(pipe.writable, { signal }).then(() => finish(true, usedTokens(partial || line)), () => finish(false));
    return new Response(pipe.readable, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
  } catch {
    finish(false);
    return error(searching ? 'search-unavailable' : 'brain-unavailable', 502);
  }
}
