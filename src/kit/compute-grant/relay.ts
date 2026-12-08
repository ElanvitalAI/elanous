// kit/compute-grant — the relay: runs on the sharer's machine, holds the key, runs jobs for seat holders. 🔗 내부 문서 `COMPUTE-GRANT` §2
//
// Wire (JSON · no-store):
//   GET  /g/<code>                    landing page for a shared link (opens elanous://grant/<code> · shows the code)
//   POST /v1/grant/preview {code}     what accepting would give (sharer label · job list · $ per seat · until) — no seat taken
//   POST /v1/grant/redeem  {code, install, name} → {seat, token, badge}   one seat per install · the token is shown once
//   GET  /v1/grant/me      (Bearer seat token) → badge {from, left, until, jobs}
//   POST /v1/grant/run     (Bearer seat token) {job, input?} → {ok, output, cost, left} | {error:{code}}
// The key is read from `eln secret` on this machine per run (`keyFor`) and goes only to the provider adapter. No response,
// audit row or error text carries it. Every redeem/run writes one audit row.
import { holdMicros, normalizeShareCode, usd, type GrantPolicy } from './policy.js';
import type { GrantProviderAdapter } from './providers.js';
import { maskKey, sanitizeOutput } from './providers.js';
import type { GrantRow, GrantStore, RefusalCode, SeatRow } from './store.js';

export interface GrantAuditRow { event: 'preview' | 'redeem' | 'run' | 'me'; grant?: string; seat?: string; job?: string; outcome: 'ok' | 'refused' | 'error'; code?: string; costMicros?: number; seconds?: number; ms?: number; peer?: string | null; detail?: string }

export interface GrantRelayDeps {
  store: GrantStore;
  policy(): GrantPolicy;
  adapters: Record<string, GrantProviderAdapter>;
  /** the provider key for a grant, read on this machine (eln secret) · null = not stored */
  keyFor(grant: GrantRow): Promise<string | null>;
  peer(request: Request): string | null;
  record(row: GrantAuditRow): void;
  now?: () => number;
}

const STATUS: Record<RefusalCode, number> = {
  'unknown-code': 404, 'code-revoked': 410, 'code-expired': 410, 'seats-full': 409, 'already-redeemed': 409,
  'unknown-seat': 401, 'seat-revoked': 403, 'grant-revoked': 403, 'grant-expired': 403,
  'grant-paused': 503, 'job-not-allowed': 403, 'job-not-ready': 501, 'budget-exhausted': 402, 'seat-cap-reached': 402, 'rate-limited': 429, busy: 429,
};
export const REFUSAL_TEXT: Record<RefusalCode, string> = {
  'unknown-code': 'This code is not valid.', 'code-revoked': 'This code was withdrawn by the person who shared it.',
  'code-expired': 'This code has expired.', 'seats-full': 'Every seat on this code is taken.',
  'already-redeemed': 'This device already has a seat on this credit.', 'unknown-seat': 'This device has no seat on this credit.',
  'seat-revoked': 'Your seat was withdrawn by the person who shared it.', 'grant-revoked': 'This credit was withdrawn by the person who shared it.',
  'grant-expired': 'This credit has expired.', 'grant-paused': 'This credit is paused — the person who shared it is checking something.', 'job-not-allowed': 'This credit cannot be used for that task.',
  'job-not-ready': 'That task is not available yet.', 'budget-exhausted': 'This credit is used up.',
  'seat-cap-reached': 'You have used your share of this credit.', 'rate-limited': 'Too many runs — try again later.',
  busy: 'One run at a time — wait for the current one to finish.',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const refuse = (code: RefusalCode) => json({ error: { code, message: REFUSAL_TEXT[code] } }, STATUS[code]);

function bearer(request: Request): string | null {
  const t = /^Bearer\s+(egs_[A-Za-z0-9_-]{20,80})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  return t ?? null;
}

/** The body, read as a bounded stream: past `maxBytes` the read stops at once (no length header is trusted). */
async function readJson(request: Request, maxBytes: number): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return null;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) { await reader.cancel().catch(() => {}); return null; }
        chunks.push(value);
      }
    } catch { return null; } finally { try { reader.releaseLock(); } catch { /* cancelled */ } }
  }
  try { const v = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}

/** What a seat holder sees: who shared it, what is left for them, until when. */
export function badge(store: GrantStore, grant: GrantRow, seat?: SeatRow) {
  const leftGrant = Math.max(0, grant.budget_micros - store.committed(grant.id));
  const leftSeat = seat ? Math.max(0, grant.per_seat_micros - store.committed(grant.id, seat.id)) : grant.per_seat_micros;
  const left = Math.min(leftGrant, leftSeat);
  return { from: grant.label, provider: grant.provider, jobs: JSON.parse(grant.allow_json) as string[], perSeat: usd(grant.per_seat_micros), left: usd(left), leftMicros: left, until: grant.expires_at, status: grant.status, ...(seat ? { seat: seat.id, revoked: !!seat.revoked_at } : {}) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function makeGrantRelay(deps: GrantRelayDeps): { handle(request: Request): Promise<Response> } {
  const now = deps.now ?? Date.now;
  const tries = new Map<string, number[]>();
  const tooMany = (peer: string | null): boolean => {
    const key = peer ?? 'unknown';
    const t = now();
    const list = (tries.get(key) ?? []).filter((x) => t - x < 60_000);
    list.push(t);
    tries.set(key, list);
    if (tries.size > 10_000) tries.clear();
    return list.length > deps.policy().relay.redeemPerPeerPerMin;
  };
  const audit = (row: GrantAuditRow) => { try { deps.record(row); } catch { /* audit never blocks a run */ } };

  return {
    async handle(request) {
      const url = new URL(request.url);
      const policy = deps.policy();
      const peer = deps.peer(request);

      const landing = /^\/g\/([A-Za-z0-9-]{8,20})\/?$/.exec(url.pathname);
      if (request.method === 'GET' && landing) {
        const code = normalizeShareCode(landing[1]!);
        if (!code) return new Response('Not a code', { status: 404 });
        const deep = `elanous://grant/${code}?relay=${encodeURIComponent(url.origin)}`;
        // kind: app — the same link, an app instead of credit (DESKTOP-APPS-FIND-RUN PR2).
        if (deps.store.appShare(code)) {
          const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Elanous app</title></head>`
            + `<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem"><h1>You were given an app</h1>`
            + `<p>Open it in the Elanous desktop app:</p><p><a href="${esc(deep)}" style="font-size:1.2rem">Open in Elanous</a></p>`
            + `<p>Or paste this page's address in Apps › Redeem code or link.</p><p style="font-size:1.6rem;letter-spacing:.1em"><b>${esc(code)}</b></p></body></html>`;
          return new Response(page, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
        }
        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Elanous credit</title></head>`
          + `<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem"><h1>You were given compute credit</h1>`
          + `<p>Open it in the Elanous desktop app:</p><p><a href="${esc(deep)}" style="font-size:1.2rem">Open in Elanous</a></p>`
          + `<p>Or enter this code in Settings › Credits › Redeem code:</p><p style="font-size:1.6rem;letter-spacing:.1em"><b>${esc(code)}</b></p></body></html>`;
        return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
      }

      if (request.method === 'POST' && (url.pathname === '/v1/grant/preview' || url.pathname === '/v1/grant/redeem')) {
        const isRedeem = url.pathname.endsWith('/redeem');
        const event = isRedeem ? 'redeem' : 'preview';
        if (tooMany(peer)) { audit({ event, outcome: 'refused', code: 'rate-limited', peer }); return refuse('rate-limited'); }
        const body = await readJson(request, policy.relay.maxBodyBytes);
        const code = normalizeShareCode(String(body?.code ?? ''));
        if (!body || !code) return refuse('unknown-code');
        // A redeem that asks for an app never takes a seat on a credit code (the person pasted it in the wrong place).
        if (body.kind === 'app' && !deps.store.appShare(code)) {
          if (!deps.store.code(code)) { audit({ event, outcome: 'refused', code: 'unknown-code', peer, detail: 'app' }); return refuse('unknown-code'); }
          audit({ event, outcome: 'refused', code: 'not-an-app', peer });
          return json({ error: { code: 'not-an-app', message: 'This code is for compute credit — redeem it in Settings › Credits.' } }, 409);
        }
        // A credit redeem (or preview) that meets an app code takes nothing.
        if (body.kind === 'credit' && deps.store.appShare(code)) {
          audit({ event, outcome: 'refused', code: 'not-credit', peer });
          return json({ error: { code: 'not-credit', message: 'This code is for an app — add it in Apps.' } }, 409);
        }
        // kind: app — preview = the manifest · redeem = the manifest for this install (no token: an app is not money).
        if (deps.store.appShare(code)) {
          const install = String(body.install ?? '');
          if (isRedeem && !/^[A-Za-z0-9-]{8,64}$/.test(install)) return json({ error: { code: 'bad-install', message: 'Missing device id.' } }, 400);
          const name = String(body.name ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 60) || 'member';
          const r = isRedeem ? deps.store.redeemApp(code, install, name) : (() => { const refusal = deps.store.appShareRefusal(code); return refusal ? { ok: false as const, refusal } : { ok: true as const, share: deps.store.appShare(code)! }; })();
          if (!r.ok) { audit({ event, outcome: 'refused', code: r.refusal, peer, detail: 'app' }); return refuse(r.refusal); }
          audit({ event, outcome: 'ok', peer, detail: `app:${r.share.app_id}` });
          return json({ kind: 'app', from: r.share.label, app: JSON.parse(r.share.manifest_json) as unknown });
        }
        const refusal = deps.store.codeRefusal(code);
        // a full code may still answer a redeem retry for a seat this device already holds — the store decides that case
        if (refusal && !(isRedeem && refusal === 'seats-full')) { audit({ event, outcome: 'refused', code: refusal, peer }); return refuse(refusal); }
        const grant = deps.store.grant(deps.store.code(code)!.grant_id)!;
        if (!isRedeem) { audit({ event, grant: grant.id, outcome: 'ok', peer }); return json({ offer: badge(deps.store, grant) }); }
        const install = String(body.install ?? '');
        if (!/^[A-Za-z0-9-]{8,64}$/.test(install)) return json({ error: { code: 'bad-install', message: 'Missing device id.' } }, 400);
        const name = String(body.name ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 60) || 'member';
        const redeemKey = typeof body.redeemKey === 'string' && /^egr_[A-Za-z0-9_-]{32,64}$/.test(body.redeemKey) ? body.redeemKey : undefined;
        const r = deps.store.redeem(code, install, name, redeemKey);
        if (!r.ok) { audit({ event, grant: grant.id, outcome: 'refused', code: r.refusal, peer }); return refuse(r.refusal); }
        audit({ event, grant: grant.id, seat: r.seat.id, outcome: 'ok', peer });
        return json({ seat: r.seat.id, grant: grant.id, token: r.token, badge: badge(deps.store, grant, r.seat) });
      }

      if (url.pathname === '/v1/grant/me' && request.method === 'GET') {
        const token = bearer(request);
        const seat = token ? deps.store.seatByToken(token) : null;
        if (!seat) return refuse('unknown-seat');
        return json({ badge: badge(deps.store, deps.store.grant(seat.grant_id)!, seat) });
      }

      if (url.pathname === '/v1/grant/run' && request.method === 'POST') {
        const started = now();
        const token = bearer(request);
        if (!token) return refuse('unknown-seat');
        const body = await readJson(request, policy.relay.maxBodyBytes);
        const jobId = String(body?.job ?? '');
        const job = policy.jobs[jobId];
        const adapter = job ? deps.adapters[job.provider] : undefined;
        const admit = deps.store.admitRun(token, { id: jobId, runnable: !!(job && job.image && adapter), holdMicros: job ? holdMicros(job) : 0 });
        if (!admit.ok) {
          audit({ event: 'run', grant: admit.grant?.id, seat: admit.seat?.id, job: jobId.slice(0, 48), outcome: 'refused', code: admit.refusal, peer });
          return refuse(admit.refusal);
        }
        const { grant, seat, jobRef } = admit;
        if (job!.provider !== grant.provider) {
          deps.store.settle(grant.id, jobRef, 0, 0);
          audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: 'refused', code: 'job-not-allowed', peer });
          return refuse('job-not-allowed');
        }
        let key: string | null = null;
        try { key = await deps.keyFor(grant); } catch { key = null; }
        if (!key) {
          deps.store.settle(grant.id, jobRef, 0, 0);
          audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: 'error', code: 'key-missing', peer });
          return json({ error: { code: 'unavailable', message: 'The person who shared this credit has to reconnect it.' } }, 503);
        }
        let result;
        try {
          result = await adapter!.run(job!, { key, jobRef, deadlineMs: now() + job!.maxSeconds * 1000, input: (body?.input && typeof body.input === 'object' ? body.input : undefined) as Record<string, unknown> | undefined });
        } catch (e) {
          result = { ok: false, output: {}, seconds: (now() - started) / 1000, costMicros: holdMicros(job!), detail: maskKey((e as Error)?.message ?? String(e), key) };
        }
        if (result.stillRunning) {
          // Not confirmed stopped: charge the whole hold and pause the grant — no further spend rides on an unknown until the
          // sharer checks RunPod and runs `eln grant resume`.
          deps.store.settleFullAndPause(grant.id, jobRef, result.seconds);
          const detail = maskKey(result.detail ?? 'a GPU may still be running', key);
          audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: 'error', code: 'pod-unconfirmed', costMicros: holdMicros(job!), seconds: Math.round(result.seconds), ms: now() - started, peer, detail });
          key = null;
          return json({ error: { code: 'run-unconfirmed', message: 'The run did not finish cleanly — the person who shared this credit has been told.' } }, 502);
        }
        const s = deps.store.settle(grant.id, jobRef, result.costMicros, result.seconds);
        const detail = result.detail ? maskKey(result.detail, key) : undefined;
        // allow-list ⊕ mask: only the job's declared fields, primitives only, the key masked in every string
        const output = sanitizeOutput(result.output, job!.outputFields, key);
        audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: result.ok ? 'ok' : 'error', costMicros: s.settled, seconds: Math.round(result.seconds), ms: now() - started, peer, ...(detail ? { detail } : {}), ...(s.overrun ? { code: `overrun:${s.overrun}` } : {}) });
        key = null;
        const b = badge(deps.store, grant, seat);
        if (!result.ok) return json({ error: { code: 'run-failed', message: detail ?? 'The run did not finish.' }, cost: usd(s.settled), left: b.left }, 502);
        return json({ ok: true, job: jobId, output, cost: usd(s.settled), seconds: Math.round(result.seconds), left: b.left, badge: b });
      }

      return json({ error: { code: 'not-found' } }, 404);
    },
  };
}
