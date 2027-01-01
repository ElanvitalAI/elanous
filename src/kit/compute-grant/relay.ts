import { createHash, timingSafeEqual } from 'node:crypto';
import { KeptRuns, RunLine, type KeptRun } from './run-line.js';
import { OrgCodeBatches } from './org-batch.js';
import { browserMemberReady } from './browser-member.js';
import { spotStatus } from './spot.js';
import { bootstrapPolicy, bootstrapRoute, type BootstrapRelay } from './spot-bootstrap.js';
// kit/compute-grant — the relay: runs on the sharer's machine, holds the key, runs jobs for seat holders. 🔗 내부 문서 `COMPUTE-GRANT` §2
//
// Wire (JSON · no-store):
//   GET  /g/<code>                    landing page for a shared link (opens elanous://grant/<code> · shows the code)
//   POST /v1/grant/preview {code}     what accepting would give (sharer label · job list · $ per seat · until) — no seat taken
//   POST /v1/grant/redeem  {code, install, name} → {seat, token, badge}   one seat per install · the token is shown once
//   GET  /v1/grant/me      (Bearer seat token) → badge {from, left, until, jobs}
//   POST /v1/grant/run     (Bearer seat token) {job, input?} → {ok, output, cost, left} | {error:{code}, request_id?}
//   POST /v1/grant/recover (Bearer seat token) {request_id} → kept output at zero cost or 202 pending
// The key is read from `eln secret` on this machine per run (`keyFor`) and goes only to the provider adapter. No response,
// audit row or error text carries it. Every redeem/run writes one audit row.
import { spotBrain, type SpotUpstream } from './spot-brain.js';
import { spotJobs, spotRoutes, pullPolicy } from './spot-jobs.js';
import { spotSeat, spotRequest } from './spot.js';
import { holdMicros, normalizeShareCode, usd, type GrantJobSpec, type GrantPolicy } from './policy.js';
import type { GrantFiles } from './files.js';
import type { GrantProviderAdapter, ProviderRunResult } from './providers.js';
import { maskKey, sanitizeOutput } from './providers.js';
import type { GrantRow, GrantStore, RefusalCode, SeatRow } from './store.js';
import { issueSeatKey, llmSetup, withdrawKeys, type LlmKeysClient } from './llm-keys.js';
import { ClassBundles, type MissingBenefit } from './class-bundle.js';
import { lt } from 'semver';
import { criticalFor, desktopFeed, desktopReport, type FeedFetch } from './desktop-hint.js';
import { classResponsesSurface, seatTokenOf, relayToolSetup, type makeLlmRelay } from './llm-relay.js';

function acceptsGrantProvider(job: GrantJobSpec, provider: string): boolean {
  return job.provider === provider || job.acceptsGrantProviders?.includes(provider) === true;
}

export interface GrantAuditRow { event: 'spot' | 'desktop' | 'preview' | 'redeem' | 'run' | 'me' | 'release' | 'file' | 'recover' | 'instructor' | 'session-end'; grant?: string; seat?: string; job?: string; outcome: 'ok' | 'refused' | 'error'; code?: string; costMicros?: number; seconds?: number; ms?: number; peer?: string | null; detail?: string; request_id?: string; resetSignal?: boolean; seats?: number; codes?: number; keysDisabled?: number; keysFailed?: number }

export interface GrantRelayDeps {
  orgMembers?: ConstructorParameters<typeof OrgCodeBatches>[1];
  spot?: SpotUpstream;
  bootstrap?: BootstrapRelay;
  searchProviders?: (signal: AbortSignal) => Promise<import('../../web-search/provider.js').WebSearchProvider[]>;
  store: GrantStore;
  policy(): GrantPolicy;
  adapters: Record<string, GrantProviderAdapter>;
  /** the provider key for a grant, read on this machine (eln secret) · null = not stored */
  keyFor(grant: GrantRow): Promise<string | null>;
  peer(request: Request): string | null;
  record?(row: GrantAuditRow): void;
  /** class code v1 — the provisioning client for a key-issuing grant (OpenRouter), built from the management key on this
   *  machine · null = not stored. Only grants whose provider is a policy `llm_keys` entry use it. */
  llmKeysFor?(grant: GrantRow): Promise<LlmKeysClient | null>;
  /** GRANT-CLASS-LLM-ALL-TOOLS — the class LLM relay (`/llm/…`): a `delivery: relay` grant's seats get a seat token, not a key */
  llm?: ReturnType<typeof makeLlmRelay>;
  now?: () => number;
  feedFetch?: FeedFetch;
  /** GRANT-MESHY-GLB-KEEP — result files copied to this machine after settle (files.ts) · absent = provider links as given */
  files?: GrantFiles;
  /** GRANT-INSTRUCTOR-CONSOLE — optional bearer token or predicate authorizing desktop instructor view/actions */
  instructorToken?: string;
  isInstructor?(request: Request): boolean;
}

type NamedRefusal = RefusalCode | NonNullable<ProviderRunResult['refusal']>;
const STATUS: Record<NamedRefusal, number> = {
  'provider-credit-out': 402,
  'unknown-code': 404, 'code-revoked': 410, 'code-expired': 410, 'seats-full': 409, 'already-redeemed': 409,
  'unknown-seat': 401, 'seat-revoked': 403, 'grant-revoked': 403, 'grant-expired': 403,
  'grant-paused': 503, 'job-not-allowed': 403, 'job-not-ready': 501, 'budget-exhausted': 402, 'seat-cap-reached': 402, 'rate-limited': 429, busy: 429, 'not-yet-open': 425,
};
export const REFUSAL_TEXT: Record<NamedRefusal, string> = {
  'provider-credit-out': 'Class credit ran out — ask your instructor.',
  'unknown-code': 'This code is not valid.', 'code-revoked': 'This code was withdrawn by the person who shared it.',
  'code-expired': 'This code has expired.', 'seats-full': 'Every seat on this code is taken.',
  'already-redeemed': 'This device already has a seat on this credit.', 'unknown-seat': 'This device has no seat on this credit.',
  'seat-revoked': 'Your seat was withdrawn by the person who shared it.', 'grant-revoked': 'This credit was withdrawn by the person who shared it.',
  'grant-expired': 'This credit has expired.', 'grant-paused': 'This credit is paused — the person who shared it is checking something.', 'job-not-allowed': 'This credit cannot be used for that task.',
  'job-not-ready': 'That task is not available yet.', 'budget-exhausted': 'This credit is used up.',
  'seat-cap-reached': 'You have used your share of this credit.', 'rate-limited': 'Too many runs — try again later.',
  busy: 'One run at a time — wait for the current one to finish.',
  'not-yet-open': 'This credit opens later — try again when the class starts.',
};
export const RELAY_CODE_REFUSAL_CODES = Object.freeze([
  'unknown-code', 'code-revoked', 'code-expired', 'seats-full', 'already-redeemed',
  'unknown-seat', 'seat-revoked', 'grant-revoked', 'grant-expired', 'grant-paused',
  'job-not-allowed', 'job-not-ready', 'budget-exhausted', 'seat-cap-reached', 'provider-credit-out', 'rate-limited', 'busy', 'not-yet-open',
  'not-an-app', 'not-credit', 'bad-install', 'key-issue-failed', 'unavailable', 'nothing-wanted', 'not-found',
] as const);
export type RelayRefusalCode = (typeof RELAY_CODE_REFUSAL_CODES)[number];
type RelayStoreRefusalCode = Extract<RelayRefusalCode, RefusalCode>;
// recover-* answer the seat's recovery client (runner-video), not a person — no refusal text, so they stay out of RELAY_CODE_REFUSAL_CODES
type RelayRuntimeErrorCode = 'release-incomplete' | 'run-unconfirmed' | 'run-failed' | 'recover-unsupported' | 'recover-expired' | 'recover-exhausted' | 'unauthorized' | 'bad-request';
type RelayErrorBody = { error: { code: RelayRefusalCode | RelayRuntimeErrorCode; message?: string }; [key: string]: unknown };
const _assertStoreRefusalCodesCovered: Exclude<RefusalCode, RelayRefusalCode> extends never ? true : never = true;
void _assertStoreRefusalCodesCovered;

const json = (body: RelayErrorBody | ({ error?: undefined } & Record<string, unknown>), status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const refuseError = (code: RelayRefusalCode, status: number, message?: string, extra?: Record<string, unknown>) =>
  json({ error: message === undefined ? { code } : { code, message }, ...extra }, status);
const refuse = (code: RelayStoreRefusalCode) => refuseError(code, STATUS[code], REFUSAL_TEXT[code]);

function bearer(request: Request): string | null {
  const t = /^Bearer\s+(egs_[A-Za-z0-9_-]{20,80})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  return t ?? null;
}

/** The body, read as a bounded stream: past `maxBytes` the read stops at once (no length header is trusted). */
async function readJson(request: Request, maxBytes: number, limitFor?: (body: Record<string, unknown>) => number): Promise<Record<string, unknown> | null> {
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
  try {
    const value = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as Record<string, unknown> | null;
    if (!value || typeof value !== 'object' || Array.isArray(value) || (limitFor && bytes > limitFor(value))) return null;
    return value;
  } catch { return null; }
}

/** What a seat holder sees: who shared it, what is left for them, until when. */
/** GRANT-BADGE-JOB-LIMITS — per job this grant allows that the policy knows, can run (an image or a serverless endpoint) and the
 *  grant's provider may use: the hold one run reserves (the same holdMicros the run is admitted with) and its time cap. Anything
 *  else is left out — the badge never shows a made-up hold. */
function jobLimitsFor(grant: GrantRow, jobs: Record<string, GrantJobSpec>) {
  const holds: Record<string, number> = {};
  const limits: Record<string, { maxSeconds: number }> = {};
  for (const id of JSON.parse(grant.allow_json) as string[]) {
    const job = Object.hasOwn(jobs, id) ? jobs[id] : undefined;
    if (!job || !(job.image || job.serverless) || !acceptsGrantProvider(job, grant.provider)) continue;
    holds[id] = holdMicros(job);
    limits[id] = { maxSeconds: job.maxSeconds };
  }
  return { holds, limits };
}

export function badge(store: GrantStore, grant: GrantRow, seat?: SeatRow, jobs?: Record<string, GrantJobSpec>) {
  const leftGrant = Math.max(0, grant.budget_micros - store.committed(grant.id));
  const leftSeat = seat ? Math.max(0, grant.per_seat_micros - store.committed(grant.id, seat.id)) : grant.per_seat_micros;
  // a key-issuing grant: what is left is the seat's live key limit minus what the provider says it used
  const live = seat ? store.seatKeys(grant.id, seat.id, true) : [];
  const left = live.length ? live.reduce((a, k) => a + Math.max(0, k.limit_micros - k.usage_micros), 0) : Math.min(leftGrant, leftSeat);
  // holds ⊕ jobLimits per job · a one-job grant also has max_seconds (the single number Atelier gen3d reads)
  const lim = jobs ? jobLimitsFor(grant, jobs) : null;
  const ids = lim ? Object.keys(lim.limits) : [];
  const perJob = lim && ids.length ? { holds: lim.holds, jobLimits: lim.limits, ...(ids.length === 1 ? { max_seconds: lim.limits[ids[0]!]!.maxSeconds } : {}) } : {};
  const resetSignal = grant.status === 'revoked' || !!seat?.revoked_at;
  return { from: grant.label, provider: grant.provider, jobs: JSON.parse(grant.allow_json) as string[], perSeat: usd(grant.per_seat_micros), left: usd(left), leftMicros: left, until: grant.expires_at, status: grant.status, ...perJob, ...(seat ? { seat: seat.id, revoked: !!seat.revoked_at } : {}), ...(resetSignal ? { resetSignal: true } : {}) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

class RebindRefused extends Error {}

export function makeGrantRelay(deps: GrantRelayDeps): { handle(request: Request, onLongRun?: () => void): Promise<Response> } {
  const now = deps.now ?? Date.now;
  let queue: ReturnType<typeof spotJobs> | undefined;
  const line = new RunLine(() => deps.policy().line, now);
  let kept: KeptRuns | undefined;
  const runs = () => kept ??= new KeptRuns(deps.store.db);
  let routes: ReturnType<typeof spotRoutes> | undefined;
  function identify(req: Request) {
    const p = deps.policy().spot;
    const s = p && spotSeat(deps.store.db, req, p, now());
    if (!s) return null;
    const roles = s.roles.flatMap(role => role === 'impl' || role === 'fleet-goal' ? ['fleet-goal', 'land-repair', 'mission', 'rail-canary']
      : role === 'gate' ? ['pregate', 'judge'] : role === 'hand' ? ['fleet-goal', 'land-repair', 'review', 'mission', 'judge', 'rail-canary']
      : role === 'test' ? ['test-shard'] : [role]);
    roles.push('heal-recipe');
    const status = spotStatus(deps.store.db, p!, s.instanceId, now());
    const browserReady = browserMemberReady(s, status.ready);
    if (browserReady) roles.push('browser');
    return { browserReady, capabilities: s.capabilities, pool: s.pool, seat: s.instanceId, host: s.instanceId, roles,
      subagentSlots: status.ready ? status.subagent.slots : 0, draining: !!status.notice };
  }
  const bundles = new ClassBundles(deps.store);
  // a seat first used before this relay started may have been served by an older one that did not record it
  deps.store.closeRebinds();
  /** the redeem being answered per code ⊕ device: the same try sent twice waits its turn (the last answer holds the working token) ·
   *  another try meanwhile is told «busy» */
  const redeeming = new Map<string, { key: string | undefined; done: Promise<void> }>();
  const deviceFailures = new Map<string, number[]>();
  const peerFailures = new Map<string, number[]>();
  const failureMapCap = 10_000;
  let lastFailureTime = -Infinity;
  let failureClockMonotonic = true;
  const recentFailures = (map: Map<string, number[]>, key: string, time: number) =>
    (map.get(key) ?? []).filter((attempt) => time - attempt < 60_000);
  const countRecent = (attempts: readonly number[], time: number) => {
    let active = 0;
    for (const attempt of attempts) if (time - attempt < 60_000) active += 1;
    return active;
  };
  const sweepExpiredBuckets = (map: Map<string, number[]>, time: number) => {
    for (const [entryKey, list] of map) {
      const newest = list[list.length - 1];
      if (newest === undefined || time - newest >= 60_000) {
        if (!list.some((attempt) => time - attempt < 60_000)) map.delete(entryKey);
      } else if (failureClockMonotonic) {
        break;
      }
    }
  };
  const isSaturatedWithCapped = (map: Map<string, number[]>, cap: number, time: number): boolean => {
    if (map.size < failureMapCap) return false;
    sweepExpiredBuckets(map, time);
    if (map.size < failureMapCap) return false;
    for (const [, list] of map) {
      if (countRecent(list, time) < cap) return false;
    }
    return true;
  };
  const retryAfterMs = (attempts: readonly number[], cap: number, time: number) => {
    const oldest = attempts[attempts.length - cap] ?? attempts[0] ?? time;
    return Math.max(1, 60_000 - (time - oldest));
  };
  /** Every live key of these seats is known to its provider with nothing spent. Not sure (no client · no answer · a lost mint) = used.
   *  A key its holder can spend without us is switched off first and read again, so nobody spends it between the answer and the rebind;
   *  `closed` lists those — `reopen` switches them on again when the seat was not taken back. */
  type ClosedKey = { seat: SeatRow; keyId: string; hash: string; client: LlmKeysClient };
  const keysUnused = async (seats: SeatRow[], closed: ClosedKey[]): Promise<boolean> => {
    for (const seat of seats) {
      const live = deps.store.keys(seat.grant_id, { seatId: seat.id });
      if (!live.length) continue;
      try {
        const client = await deps.llmKeysFor?.(deps.store.grant(seat.grant_id)!);
        for (const key of live) {
          if (key.disabled_at) { if (key.final_usage_micros !== 0) return false; continue; }
          const info = key.provider_hash && client ? await client.get(key.provider_hash) : null;
          if (!info || info.usageUsd > 0) return false;
          // relay delivery: only this relay holds the key, and every use marks the seat before the write lock looks again
          if (info.disabled || deps.policy().llmKeys[deps.store.grant(seat.grant_id)!.provider]?.delivery === 'relay') continue;
          closed.push({ seat, keyId: key.id, hash: key.provider_hash!, client: client! });
          await client!.disable(key.provider_hash!);
          const after = await client!.get(key.provider_hash!);
          if (!after || after.usageUsd > 0) return false;
        }
      } catch { return false; }
    }
    return true;
  };
  const reopen = async ({ seat, keyId, hash, client }: ClosedKey): Promise<void> => {
    // still the holder's: same token, not stopped, and the ledger never closed the key
    const theirs = () => {
      const s = deps.store.seats(seat.grant_id).find((x) => x.id === seat.id);
      return s?.token_sha256 === seat.token_sha256 && !s.revoked_at && deps.store.grant(seat.grant_id)?.status !== 'revoked' && !deps.store.key(keyId)?.disabled_at;
    };
    for (let tries = 0; tries < 3 && theirs(); tries++) {
      try {
        await client.enable(hash);
        if (!theirs()) await client.disable(hash); // stopped while we were switching it on
        return;
      } catch { /* again · if it stays off, the holder's own retry key makes a new one with what is left */ }
    }
    if (theirs()) audit({ event: 'redeem', grant: seat.grant_id, seat: seat.id, outcome: 'error', code: 'key-not-reopened' });
  };
  const redeemRateLimitRetryMs = (
    peerKey: string,
    deviceKey: string,
    peerLimit: number,
    deviceLimit: number,
    time: number,
  ): number | null => {
    const peerRecent = recentFailures(peerFailures, peerKey, time);
    const deviceRecent = deviceFailures.has(deviceKey)
      ? recentFailures(deviceFailures, deviceKey, time)
      : isSaturatedWithCapped(deviceFailures, deviceLimit, time)
        ? peerRecent
        : [];
    const peerHit = peerRecent.length >= peerLimit;
    const deviceHit = deviceRecent.length >= deviceLimit;
    if (!deviceHit && !peerHit) return null;
    return Math.max(
      deviceHit ? retryAfterMs(deviceRecent, deviceLimit, time) : 0,
      peerHit ? retryAfterMs(peerRecent, peerLimit, time) : 0,
    );
  };
  const recordFailure = (map: Map<string, number[]>, key: string, cap: number, time: number): boolean => {
    if (time < lastFailureTime) failureClockMonotonic = false;
    else lastFailureTime = time;
    const attempts = recentFailures(map, key, time);
    if (attempts.length >= cap) return true;
    attempts.push(time);
    if (map.has(key)) {
      map.delete(key);
      map.set(key, attempts);
      return true;
    }
    if (map.size >= failureMapCap) {
      sweepExpiredBuckets(map, time);
      if (map.size >= failureMapCap) {
        for (const [entryKey, list] of map) {
          if (countRecent(list, time) < cap) {
            map.delete(entryKey);
            if (map.size < failureMapCap) break;
          }
        }
      }
      if (map.size >= failureMapCap) return false;
    }
    map.set(key, attempts);
    return true;
  };
  const orgBatch = new OrgCodeBatches(deps.store, deps.orgMembers ?? (() => { throw new Error('Member service unavailable'); }), now);
  const audit = (row: GrantAuditRow) => { try { deps.record?.(row); } catch { /* audit never blocks a run */ } };

  const feed = desktopFeed(deps.feedFetch, now);
  return {
    async handle(request, onLongRun) {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/v1/grant/org-batch/')) {
        try {
          const response = await orgBatch.handle(request, () => readJson(request, deps.policy().relay.maxBodyBytes));
          audit({ event: 'redeem', outcome: response.ok ? 'ok' : 'refused', detail: 'org-batch', code: String(response.status) });
          return response;
        } catch { return new Response(null, { status: 503 }); }
      }
      const boot = /^\/v1\/spot\/(bootstrap|bootstrap-signature|credentials|notice)$/.exec(path)?.[1];
      if (boot) {
        const p = deps.policy().spot;
        if (!p || !deps.bootstrap) return refuseError('not-found', 404);
        if (request.method !== (boot.startsWith('bootstrap') ? 'GET' : 'POST')) return new Response(null, { status: 405 });
        const res = await bootstrapRoute(deps.bootstrap, bootstrapPolicy(), boot, spotSeat(deps.store.db, request, p, now()),
          boot.startsWith('bootstrap') ? {} : await readJson(request, deps.policy().relay.maxBodyBytes) ?? {}, now());
        audit({ event: 'spot', job: boot, outcome: res.ok ? 'ok' : 'refused', code: String(res.status) });
        return res;
      }
      const jobAction = /^\/v1\/spot\/(lease|events|checkpoint|result)$/.exec(path)?.[1];
      if (jobAction) {
        const p = deps.policy().spot;
        if (!p) return refuseError('not-found', 404);
        queue ??= spotJobs(deps.store.db, pullPolicy(p), now);
        routes ??= spotRoutes(queue, identify, readJson);
        const res = await routes(request, jobAction);
        audit({ event: 'spot', job: jobAction, seat: identify(request)?.seat, outcome: res.ok ? 'ok' : 'refused', code: String(res.status) });
        return res;
      }
      const action = /^\/v1\/spot\/(nonce|hello|heartbeat)$/.exec(path)?.[1];
      if (action && request.method === 'POST') {
        const { spot, relay } = deps.policy();
        if (!spot) return refuseError('not-found', 404);
        const peer = deps.peer(request), key = 'spot/' + peer;
        const limit = relay.redeemFailPerPeerPerMin;
        const body = action === 'nonce' ? {} : await readJson(request, relay.maxBodyBytes);
        const time = now();
        if (action !== 'heartbeat' && (recentFailures(peerFailures, key, time).length >= limit ||
          !recordFailure(peerFailures, key, limit, time))) return refuse('rate-limited');
        const res = spotRequest(deps.store.db, spot, action, request, body ?? {}, time);
        if (res.ok && action === 'heartbeat' && deps.bootstrap) {
          try {
            await deps.bootstrap.nexus(spotSeat(deps.store.db, request, spot, time)!, bootstrapPolicy().nexusPort,
              body?.notice ? 'notice' : 'heartbeat', body ?? {});
          } catch {
            deps.store.db.run('UPDATE expected_cells SET heartbeat=NULL WHERE instance=?', [spotSeat(deps.store.db, request, spot, time)!.instanceId]);
            return new Response(null, { status: 503 });
          }
        }
        if (res.ok && action === 'heartbeat' && (body?.lease || body?.tickets)) {
          queue ??= spotJobs(deps.store.db, pullPolicy(spot), now);
          const owner = identify(request);
          const tickets = body?.tickets ?? [body];
          if (!owner || !Array.isArray(tickets) || tickets.some(ticket => !ticket || typeof ticket !== 'object'))
            return new Response(null, { status: 400 });
          // Renew every owned lane even if another lane finished while the heartbeat was in flight.
          const renewed = tickets.map(ticket => queue!.submit(owner, action, ticket));
          if (renewed.some(ok => !ok)) return new Response(null, { status: 409 });
        }
        const { error, seat } = await res.clone().json() as { error?: { code: string }; seat?: string };
        audit({ event: 'spot', job: action, peer, seat, outcome: res.ok ? 'ok' : 'refused', code: error?.code });
        return res;
      }
      if (path === '/v1/spot/brain' || path === '/v1/spot/search') return spotBrain(request, deps, readJson, onLongRun);
      const hello = path === '/v1/desktop/hello' && request.method === 'GET';
      const report = desktopReport(request);
      if (!report && !hello) return route(request, onLongRun);
      const token = path.startsWith('/llm/') ? seatTokenOf(request) : bearer(request);
      const seat = token ? deps.store.seatByToken(token) : null;
      const hint = deps.policy().desktopHint;
      if (report && seat && !seat.revoked_at && !seat.released_at) {
        try { deps.store.recordDesktop(seat, report, hint.recordMinIntervalMs); }
        catch { audit({ event: 'desktop', outcome: 'error', seat: seat.id, grant: seat.grant_id }); }
      }
      const latest = report ? feed.cached(hint.pointerCacheMs)?.[report.platform] ?? null : null;
      const response = hello ? null : await route(request, onLongRun);
      const critical = !!report && criticalFor(report.version, hint.criticalMinConfig);
      const result = response ?? (!seat ? refuse('unknown-seat')
        : seat.revoked_at || seat.released_at ? refuse('seat-revoked') : json({ latest, critical }));
      if (report && latest && lt(report.version, latest)) {
        result.headers.set('x-elanous-desktop-latest', latest + (critical ? '; critical' : ''));
      }
      return result;
    },
  };

  async function route(request: Request, onLongRun?: () => void): Promise<Response> {
      const url = new URL(request.url);
      const policy = deps.policy();
      const peer = deps.peer(request);
      if (url.pathname.startsWith('/llm/')) return (deps.llm ? await deps.llm.handle(request) : null) ?? refuseError('not-found', 404);

      const landing = /^\/g\/([A-Za-z0-9-]{8,20})\/?$/.exec(url.pathname);
      if (request.method === 'GET' && landing) {
        const code = normalizeShareCode(landing[1]!);
        if (!code || bundles.isPrivate(code)) return new Response('Not a code', { status: 404 });
        const deep = `elanous://grant/${code}?relay=${encodeURIComponent(deps.policy().relay.publicBase ?? url.origin)}`; // behind a TLS proxy url.origin is the loopback http one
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
          + `<p>Or enter this code in Settings › Connections &amp; codes:</p><p style="font-size:1.6rem;letter-spacing:.1em"><b>${esc(code)}</b></p></body></html>`;
        return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
      }

      if (request.method === 'POST' && (url.pathname === '/v1/grant/preview' || url.pathname === '/v1/grant/redeem')) {
        const isRedeem = url.pathname.endsWith('/redeem');
        const event = isRedeem ? 'redeem' : 'preview';
        const peerKey = peer ?? 'unknown';
        const deviceLimit = policy.relay.redeemFailPerDevicePerMin;
        const peerLimit = policy.relay.redeemFailPerPeerPerMin;
        const limited = (retryMs: number) => {
          audit({ event, outcome: 'refused', code: 'rate-limited', peer });
          return json({ error: { code: 'rate-limited', message: REFUSAL_TEXT['rate-limited'] }, retryMs }, STATUS['rate-limited']);
        };
        const body = await readJson(request, policy.relay.maxBodyBytes);
        const installId = typeof body?.install === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.install) ? body.install : null;
        const deviceKey = installId ? `install:${peerKey}\0${installId}` : `peer:${peerKey}`;
        const retryMs = redeemRateLimitRetryMs(peerKey, deviceKey, peerLimit, deviceLimit, now());
        if (retryMs !== null) return limited(retryMs);
        const failed = (response: Response) => {
          const time = now();
          recordFailure(deviceFailures, deviceKey, deviceLimit, time);
          recordFailure(peerFailures, peerKey, peerLimit, time);
          return response;
        };
        const code = normalizeShareCode(String(body?.code ?? ''));
        if (!body || !code || bundles.isPrivate(code)) return failed(refuse('unknown-code'));
        try { if (!await orgBatch.permits(request, code)) return failed(refuse('unknown-code')); }
        catch { return failed(refuseError('unavailable', 503)); }
        // A redeem that asks for an app never takes a seat on a credit code (the person pasted it in the wrong place).
        if (body.kind === 'app' && !deps.store.appShare(code)) {
          if (!deps.store.code(code)) { audit({ event, outcome: 'refused', code: 'unknown-code', peer, detail: 'app' }); return failed(refuse('unknown-code')); }
          audit({ event, outcome: 'refused', code: 'not-an-app', peer });
          return failed(refuseError('not-an-app', 409, 'This code is for compute credit — redeem it in Settings › Connections & codes.'));
        }
        // A credit redeem (or preview) that meets an app code takes nothing.
        if (body.kind === 'credit' && deps.store.appShare(code)) {
          audit({ event, outcome: 'refused', code: 'not-credit', peer });
          return failed(refuseError('not-credit', 409, 'This code is for an app — add it in Apps.'));
        }
        // kind: app — preview = the manifest · redeem = the manifest for this install (no token: an app is not money).
        if (deps.store.appShare(code)) {
          const install = String(body.install ?? '');
          if (isRedeem && !/^[A-Za-z0-9-]{8,64}$/.test(install)) return failed(refuseError('bad-install', 400, 'Missing device id.'));
          const name = String(body.name ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 60) || 'member';
          const r = isRedeem ? deps.store.redeemApp(code, install, name) : (() => { const refusal = deps.store.appShareRefusal(code); return refusal ? { ok: false as const, refusal } : { ok: true as const, share: deps.store.appShare(code)! }; })();
          if (!r.ok) { audit({ event, outcome: 'refused', code: r.refusal, peer, detail: 'app' }); return failed(refuse(r.refusal)); }
          audit({ event, outcome: 'ok', peer, detail: `app:${r.share.app_id}` });
          return json({ kind: 'app', from: r.share.label, app: JSON.parse(r.share.manifest_json) as unknown });
        }
        const members = bundles.members(code);
        const refusal = deps.store.codeRefusal(code);
        // Closing the public code always closes entry to the bundle. Capacity or expiry is per benefit.
        if (refusal && (members.length === 0 ? !(isRedeem && refusal === 'seats-full')
          : refusal === 'unknown-code' || refusal === 'code-revoked' || refusal === 'grant-revoked')) {
          audit({ event, outcome: 'refused', code: refusal, peer });
          return failed(refuse(refusal));
        }
        const primary = deps.store.grant(deps.store.code(code)!.grant_id)!;
        if (!isRedeem) {
          const offers = [primary, ...members.map((member) => deps.store.grant(member.grant_id)!)];
          audit({ event, grant: primary.id, outcome: 'ok', peer });
          return json({ offer: badge(deps.store, primary, undefined, policy.jobs), ...(members.length ? { offers: offers.map((grant) => badge(deps.store, grant, undefined, policy.jobs)) } : {}) });
        }
        const install = String(body.install ?? '');
        if (!/^[A-Za-z0-9-]{8,64}$/.test(install)) return failed(refuseError('bad-install', 400, 'Missing device id.'));
        const name = String(body.name ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 60) || 'member';
        const redeemKey = typeof body.redeemKey === 'string' && /^egr_[A-Za-z0-9_-]{32,64}$/.test(body.redeemKey) ? body.redeemKey : undefined;
        // CLASS-REDEEM-REBIND-UNUSED — the device's answer was lost together with its retry key: it may take its own seats back, all of
        // the code's seats or none, and only if nobody has used any of them. The provider is asked too: a key can be used without us.
        const slot = `${code}\0${install}`;
        for (let running = redeeming.get(slot); running; running = redeeming.get(slot)) {
          if (!redeemKey || running.key !== redeemKey) { audit({ event, grant: primary.id, outcome: 'refused', code: 'busy', peer }); return refuse('busy'); }
          await running.done;
        }
        let finished!: () => void;
        redeeming.set(slot, { key: redeemKey, done: new Promise<void>((go) => { finished = go; }) });
        const closed: ClosedKey[] = [];
        try {
        const seatsHere = [code, ...members.map((member) => member.code)].map((c) => ({ code: c, seat: deps.store.seatOfDevice(c, install) })).filter((s) => s.seat);
        const lost = redeemKey && seatsHere.length > 0 && !seatsHere.some((s) => deps.store.holdsRetryKey(s.seat!, redeemKey))
          && seatsHere.every((s) => deps.store.rebindable(s.code, install, policy.relay.redeemRebindMs));
        const rebindMs = lost && await keysUnused(seatsHere.map((s) => s.seat!), closed) ? policy.relay.redeemRebindMs : 0;
        const redeemMember = async (memberCode: string, grant: GrantRow, reserved?: ReturnType<GrantStore['redeem']>): Promise<Response> => {
          const r = reserved ?? deps.store.redeem(memberCode, install, name, redeemKey, rebindMs);
          if (r.ok && r.rebound) audit({ event, grant: grant.id, seat: r.seat.id, outcome: 'ok', peer, detail: 'rebound' });
          if (!r.ok) { audit({ event, grant: grant.id, outcome: 'refused', code: r.refusal, peer }); return refuse(r.refusal); }
          const spec = policy.llmKeys[grant.provider];
          if (spec?.delivery === 'relay') {
            // relay delivery: the seat key is minted now (budget / share refusals show at once) and stays in the relay's memory; the
            // device's tools are pointed at the relay surfaces with the seat token as their credential — no provider key leaves here
            let prepared: { ok: true } | { ok: false; code: string };
            try {
              prepared = deps.llm ? await deps.llm.prepare(grant, r.seat) : { ok: false as const, code: 'unavailable' };
            } catch (err) {
              deps.store.undoRedeem(r);
              throw err;
            }
            if (!prepared.ok) {
              deps.store.undoRedeem(r);
              audit({ event, grant: grant.id, seat: r.seat.id, outcome: prepared.code === 'provider-error' || prepared.code === 'unavailable' ? 'error' : 'refused', code: prepared.code, peer });
              if (prepared.code === 'provider-error') return refuseError('key-issue-failed', 502, 'Could not prepare your access right now — try again in a minute.');
              if (prepared.code in STATUS) return refuse(prepared.code as RelayStoreRefusalCode);
              return refuseError('unavailable', 503, 'The person who shared this credit has to reconnect it.');
            }
            const tools = relayToolSetup(policy.relay.publicBase ?? url.origin, spec);
            audit({ event, grant: grant.id, seat: r.seat.id, outcome: 'ok', peer, detail: 'relay' });
            return json({ seat: r.seat.id, grant: grant.id, token: r.token, badge: badge(deps.store, grant, r.seat, policy.jobs),
              benefit: { kind: 'provider-credential', name: grant.label, until: grant.expires_at },
              // `key` is the seat token: Codex reads it from its .env as before, and the base URL is the relay's Responses surface
              llm: { ...llmSetup(spec, grant), apiBase: tools.openai ?? spec.apiBase, key: r.token, limit: usd(grant.per_seat_micros), expiresAt: grant.expires_at, via: 'relay', tools } });
          }
          if (spec) {
            // class code v1: one official key for this seat, limited to its share and ending with the class day. Shown once.
            let client: LlmKeysClient | null = null;
            try { client = (await deps.llmKeysFor?.(grant)) ?? null; } catch { client = null; }
            if (!client) {
              deps.store.undoRedeem(r);
              audit({ event, grant: grant.id, seat: r.seat.id, outcome: 'error', code: 'key-missing', peer });
              return refuseError('unavailable', 503, 'The person who shared this credit has to reconnect it.');
            }
            let issued: Awaited<ReturnType<typeof issueSeatKey>>;
            try {
              issued = await issueSeatKey(deps.store, client, spec, grant, r.seat);
            } catch (err) {
              deps.store.undoRedeem(r);
              throw err;
            }
            if (!issued.ok) {
              deps.store.undoRedeem(r);
              audit({ event, grant: grant.id, seat: r.seat.id, outcome: issued.refusal === 'provider-error' ? 'error' : 'refused', code: issued.refusal, peer, ...(issued.detail ? { detail: issued.detail } : {}) });
              if (issued.refusal === 'provider-error') return refuseError('key-issue-failed', 502, 'Could not make your key right now — try again in a minute.');
              return refuse(issued.refusal);
            }
            audit({ event, grant: grant.id, seat: r.seat.id, outcome: 'ok', peer, detail: `key:${issued.issued.keyId}` });
            return json({ seat: r.seat.id, grant: grant.id, token: r.token, badge: badge(deps.store, grant, r.seat, policy.jobs),
              // what the code gives, named by the server — the device picks the handler by `kind` (code-benefits.ts)
              benefit: { kind: 'provider-credential', name: grant.label, until: issued.issued.expiresAt },
              llm: { ...llmSetup(spec, grant),
                ...(deps.llm && classResponsesSurface(policy, grant.provider) ? { codexRelay: true } : {}),
                key: issued.issued.key, limit: usd(issued.issued.limitMicros), expiresAt: issued.issued.expiresAt } });
          }
          audit({ event, grant: grant.id, seat: r.seat.id, outcome: 'ok', peer });
          return json({ seat: r.seat.id, grant: grant.id, token: r.token, badge: badge(deps.store, grant, r.seat, policy.jobs), benefit: { kind: 'credits', name: grant.label, until: grant.expires_at } });
        };
        // `want` — what the asking app can put on the device (Atelier: credits only — it takes no class key seat). Absent = all.
        // It holds for a one-benefit code too (review r1 · #46449): an app never takes a seat it did not ask for.
        const want = Array.isArray(body.want) ? (body.want as unknown[]).filter((w): w is string => typeof w === 'string') : null;
        const kindOf = (g: GrantRow) => { const s = policy.llmKeys[g.provider]; return s?.delivery === 'relay' ? 'llm-relay' : s ? 'llm-key' : 'credits'; };
        const nothingWanted = (skippedProviders: string[]) => {
          audit({ event, grant: primary.id, outcome: 'refused', code: 'nothing-wanted', peer });
          return failed(refuseError('nothing-wanted', 409, 'This code gives nothing this app can use.', { skipped: skippedProviders }));
        };
        if (!members.length) {
          if (want && !want.includes(kindOf(primary))) return nothingWanted([primary.provider]);
          const result = await redeemMember(code, primary);
          return result.status < 500 && !result.ok ? failed(result) : result;
        }
        const seats = [];
        const missing: MissingBenefit[] = [];
        let firstFailure: Response | undefined;
        // `want` — what the asking app can put on the device (Atelier: credits only — it takes no class key seat). Absent = all.
        const skipped: string[] = [];
        // Reserve every wanted member seat synchronously before awaiting any async key mint, so a concurrent
        // device past the seat limit cannot jump ahead of awaiting redeems and claim seats in sibling credit pools.
        // Roll back token rotations and released-seat reactivation together on write failure.
        // Ordinary benefit refusals are values, so available benefits still commit.
        const planned: Array<{
          member: { code: string; grant_id: string; provider: string };
          grant: GrantRow;
          unavailable: RefusalCode | null;
          reserved: ReturnType<GrantStore['redeem']> | null;
        }> = [];
        try {
        deps.store.db.transaction(() => {
          for (const member of [{ code, grant_id: primary.id, provider: primary.provider }, ...members]) {
            const grant = deps.store.grant(member.grant_id)!;
            if (want && !want.includes(kindOf(grant))) { skipped.push(member.provider); continue; }
            const unavailable: RefusalCode | null = grant.status === 'paused' ? 'grant-paused'
              : grant.valid_from && Date.parse(grant.valid_from) > now() ? 'not-yet-open' : null;
            if (unavailable) { planned.push({ member, grant, unavailable, reserved: null }); continue; }
            planned.push({ member, grant, unavailable: null, reserved: deps.store.redeem(member.code, install, name, redeemKey, rebindMs) });
          }
          // a seat taken back comes back whole: one part refused → no token of any part is replaced
          if (rebindMs && planned.some((item) => item.reserved && !item.reserved.ok)) throw new RebindRefused();
        }).immediate();
        } catch (err) {
          if (!(err instanceof RebindRefused)) throw err;
          audit({ event, grant: primary.id, outcome: 'refused', code: 'already-redeemed', peer });
          return failed(refuse('already-redeemed'));
        }
        // Provider I/O stays outside the write lock. Clean up fresh seats if minting throws.
        try {
          for (const item of planned) {
            const response = item.unavailable ? refuse(item.unavailable) : await redeemMember(item.member.code, item.grant, item.reserved!);
            if (response.ok) seats.push(await response.json());
            else {
              firstFailure ??= response.clone();
              const { error } = await response.json() as { error: Omit<MissingBenefit, 'provider'> };
              missing.push({ provider: item.member.provider, ...error });
            }
          }
        } catch (err) {
          for (const item of planned) {
            if (item.reserved?.ok) deps.store.undoRedeem(item.reserved);
          }
          throw err;
        }
        // the same for a key that could not be made: not a partial success · a 5xx keeps the device's retry key, which owns the seats now
        if (rebindMs && missing.length) return refuseError('unavailable', 503, 'Could not prepare your access right now — try again in a minute.');
        if (!seats.length && !firstFailure) return nothingWanted(skipped);
        if (!seats.length) {
          const response = firstFailure!;
          const result = json({ ...(await response.json() as RelayErrorBody), missing }, response.status);
          return response.status < 500 ? failed(result) : result;
        }
        return json({ ...seats[0], seats, missing, ...(skipped.length ? { skipped } : {}) });
        } finally {
          for (const key of closed) await reopen(key).catch(() => { /* the answer stands */ });
          redeeming.delete(slot);
          finished();
        }
      }

      if (url.pathname === '/v1/grant/me' && request.method === 'GET') {
        const token = bearer(request);
        const seat = token ? deps.store.seatByToken(token) : null;
        if (!seat) return refuse('unknown-seat');
        const g = deps.store.grant(seat.grant_id)!;
        // a key-issuing grant: refresh what the provider says this seat's key used (best effort — the last known value otherwise)
        const keySpec = policy.llmKeys[g.provider];
        const live = !keySpec ? [] : keySpec.delivery === 'relay' ? deps.store.seatKeys(g.id, seat.id, true) : deps.store.keys(g.id, { seatId: seat.id, live: true });
        if (live.length) {
          try {
            const client = await deps.llmKeysFor?.(g);
            for (const k of live) { const i = k.provider_hash && client ? await client.get(k.provider_hash) : null; if (i) deps.store.keyUsage(k.id, Math.round(i.usageUsd * 1e6)); }
          } catch { /* last known usage */ }
        }
        return json({ badge: { ...badge(deps.store, g, seat, policy.jobs),
          ...(deps.llm?.creditBlocked(seat.id) ? { creditBlocked: true } : {}) } });
      }

      // the holder gives the seat back (e.g. «I have a paid ChatGPT account»): seat stops · its key is disabled · place freed
      if (url.pathname === '/v1/grant/release' && request.method === 'POST') {
        const token = bearer(request);
        const seat = token ? deps.store.seatByToken(token) : null;
        if (!seat) return refuse('unknown-seat');
        const g = deps.store.grant(seat.grant_id)!;
        // stop the seat first (no new key) · switch its keys off · only then is the seat given back and its place freed
        deps.store.stopSeat(g.id, seat.id);
        let failed = 0;
        if (deps.store.keys(g.id, { seatId: seat.id, live: true }).length) {
          let client: LlmKeysClient | null = null;
          try { client = (await deps.llmKeysFor?.(g)) ?? null; } catch { client = null; }
          failed = client ? (await withdrawKeys(deps.store, client, g.id, seat.id)).failed : deps.store.keys(g.id, { seatId: seat.id, live: true }).length;
        }
        if (failed) {
          // the key may still work: not «released» — the seat stays stopped and tracked, and the holder can ask again
          audit({ event: 'release', grant: g.id, seat: seat.id, outcome: 'error', code: 'key-still-live', peer });
          return json({ error: { code: 'release-incomplete', message: 'Your seat is stopped, but its key could not be switched off yet — try again in a minute.' } }, 503);
        }
        deps.store.releaseSeat(seat.id);
        deps.llm?.forget(seat.id);
        audit({ event: 'release', grant: g.id, seat: seat.id, outcome: 'ok', peer });
        return json({ released: true });
      }

      if (url.pathname === '/v1/grant/recover' && request.method === 'POST') {
        const error = (status: number, code: RelayRefusalCode | RelayRuntimeErrorCode) => json({ error: { code } }, status);
        const unavailable = () => error(503, 'unavailable');
        try {
          const token = bearer(request);
          const body = await readJson(request, policy.relay.maxBodyBytes);
          const seat = token ? deps.store.seatByToken(token) : null;
          if (!seat) return refuse('unknown-seat');
          if (seat.revoked_at || seat.released_at) return refuse('seat-revoked');
          const grant = deps.store.grant(seat.grant_id);
          if (!grant) return unavailable();
          if (grant.status === 'revoked') return refuse('grant-revoked');
          if (grant.status === 'paused') return refuse('grant-paused');
          if (Date.parse(grant.expires_at) <= now()) return refuse('grant-expired');
          const requestId = body?.request_id;
          if (typeof requestId !== 'string') return error(404, 'not-found');
          const row = deps.store.recovery(seat.id, requestId);
          if (!row) return error(404, 'not-found');
          const pending = () => json({ status: 'pending', request_id: requestId }, 202);
          const success = (output: unknown) => json({ ok: true, output, cost: usd(0) });
          if (row.recover_state === 'recovered') return row.recover_output ? success(JSON.parse(row.recover_output)) : unavailable();
          if (row.recover_state === 'failed') return error(502, 'run-failed');
          const limits = policy.recovery;
          if (!limits) return unavailable();
          const time = now();
          const settledAt = Date.parse(row.created_at);
          if (!Number.isFinite(settledAt) || !Number.isSafeInteger(row.recover_attempts)) return unavailable();
          if (time - settledAt >= limits.windowMs) return error(410, 'recover-expired');
          if (row.recover_state === 'polling' && row.recover_until !== null && row.recover_until > time) return pending();
          if (row.recover_attempts >= limits.maxAttempts) return error(429, 'recover-exhausted');
          const job = policy.jobs[row.job];
          const adapter = job && deps.adapters[job.provider];
          if (!job || !adapter?.resume || !acceptsGrantProvider(job, grant.provider)) return error(409, 'recover-unsupported');
          if (!deps.files) return unavailable();
          // The provider poll and the file copy both finish inside the polling lease, so a second caller cannot start a
          // second poller while the first is still working (single flight); a crashed relay frees the row when the lease ends.
          const pollBudgetMs = Math.min(job.maxSeconds * 1000, limits.pollLeaseMs - policy.files.timeoutMs);
          if (pollBudgetMs <= 0) return unavailable();
          const deadlineMs = time + pollBudgetMs;
          if (!deps.store.claimRecovery(row, time, time + limits.pollLeaseMs)) return pending();
          let finished = false;
          const finish = (state: 'open' | 'failed' | 'recovered', output?: Record<string, unknown>, outcome?: GrantAuditRow['outcome']) => {
            deps.store.finishRecovery(row, state, output);
            finished = true;
            audit({ event: 'recover', grant: grant.id, seat: seat.id, job: row.job, code: state,
              outcome: outcome ?? (state === 'failed' ? 'error' : 'ok'), costMicros: 0, peer });
          };
          try {
            onLongRun?.();
            const key = await deps.keyFor(grant).catch(() => null);
            if (!key) { finish('open', undefined, 'error'); return unavailable(); }
            const result = await adapter.resume(job, { key, requestId, deadlineMs, signal: request.signal }).catch(() => null);
            if (!result?.ok) {
              if (result?.detail === 'job-failed') { finish('failed'); return error(502, 'run-failed'); }
              const retry = result?.detail === 'poll-timeout' || result?.detail === 'stopped';
              finish('open', undefined, retry ? 'ok' : 'error');
              return retry ? pending() : unavailable();
            }
            const kept = await deps.files.keep({ grant: grant.id, seat: seat.id, run: row.job_ref, job: row.job,
              output: result.output, base: policy.relay.publicBase ?? url.origin }, audit);
            if (kept.fileStatus !== 'kept') { finish('open', undefined, 'error'); return unavailable(); }
            const output = { ...sanitizeOutput(result.output, job.outputFields, key), ...kept, requestId };
            finish('recovered', output);
            return success(output);
          } finally {
            if (!finished) { try { finish('open', undefined, 'error'); } catch { /* ownership lost or store unavailable */ } }
          }
        } catch {
          return unavailable();
        }
      }

      // PAVILION-3D-LINE — where this seat's run stands, or what came of it (kept until the app says it has the file)
      if (url.pathname === '/v1/grant/run' && request.method === 'GET') {
        const token = bearer(request);
        const seat = token ? deps.store.seatByToken(token) : null;
        if (!seat) return refuse('unknown-seat');
        const run = runs().latest(seat.id, url.searchParams.get('job') ?? '');
        return run ? json(standing(run)) : json({ state: 'none' });
      }
      if (url.pathname === '/v1/grant/run/taken' && request.method === 'POST') {
        const token = bearer(request);
        const seat = token ? deps.store.seatByToken(token) : null;
        if (!seat) return refuse('unknown-seat');
        const body = await readJson(request, policy.relay.maxBodyBytes);
        if (typeof body?.run === 'string') runs().take(seat.id, body.run);
        return json({ ok: true });
      }

      if (url.pathname === '/mcp' && request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      if ((url.pathname === '/v1/grant/run' || url.pathname === '/mcp') && request.method === 'POST') {
        const token = bearer(request);
        if (!token) return refuse('unknown-seat');
        const defaultLimit = policy.relay.maxBodyBytes;
        const knownSeat = deps.store.seatByToken(token);
        if (!knownSeat) return refuse('unknown-seat');
        const knownGrant = deps.store.grant(knownSeat.grant_id);
        const jobLimits = new Map<string, number>();
        for (const id of JSON.parse(knownGrant?.allow_json ?? '[]') as string[]) {
          const candidate = Object.hasOwn(policy.jobs, id) ? policy.jobs[id] : undefined;
          if (candidate?.maxBodyBytes && knownGrant && acceptsGrantProvider(candidate, knownGrant.provider)) {
            jobLimits.set(id, candidate.maxBodyBytes);
          }
        }
        if (url.pathname === '/mcp') {
          if (knownSeat.revoked_at || knownSeat.released_at || !knownGrant || knownGrant.status !== 'active'
            || Date.parse(knownGrant.expires_at) <= now() || (knownGrant.valid_from && Date.parse(knownGrant.valid_from) > now()))
            return refuse('seat-revoked');
          const allow = new Set<string>(JSON.parse(knownGrant.allow_json));
          const tools = Object.entries(policy.jobs).flatMap(([name, job]) => {
            if (!allow.has(name) || job.provider !== 'meshy' || !acceptsGrantProvider(job, knownGrant.provider)) return [];
            const field = job.meshyTask === 'image-to-3d' ? 'image_b64' : 'prompt';
            return [{ name, description: 'Generate a 3D model and return its seat-protected GLB link.',
              inputSchema: { type: 'object', properties: { [field]: { type: 'string' } }, required: [field], additionalProperties: false } }];
          });
          if (!tools.length) return refuse('job-not-allowed');
          const limits = new Map(tools.map(t => [t.name, jobLimits.get(t.name) ?? defaultLimit]));
          const rpc = await readJson(request, Math.max(defaultLimit, ...limits.values()), value =>
            limits.get((value.params as { name?: string })?.name ?? '') ?? defaultLimit);
          const id = typeof rpc?.id === 'string' || typeof rpc?.id === 'number' ? rpc.id : null;
          const reply = (result: unknown) => json({ jsonrpc: '2.0', id, result });
          const error = (code: number, message: string) => Response.json({ jsonrpc: '2.0', id, error: { code, message } });
          if (rpc?.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return error(-32600, 'Invalid request');
          if (id === null && rpc.method.startsWith('notifications/')) return new Response(null, { status: 202 });
          if (id === null) return error(-32600, 'Missing request ID');
          if (rpc.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} },
            serverInfo: { name: 'elanous-meshy', version: '1' } });
          if (rpc.method === 'ping') return reply({});
          if (rpc.method === 'tools/list') return reply({ tools });
          if (rpc.method !== 'tools/call') return error(-32601, 'Method not found');
          const params = rpc.params as { name?: string; arguments?: Record<string, unknown> } | undefined;
          const tool = tools.find(t => t.name === params?.name);
          if (!tool) return refuse('job-not-allowed');
          const field = tool.inputSchema.required[0]!;
          const value = params?.arguments?.[field];
          if (typeof value !== 'string' || !value.trim() || Object.keys(params!.arguments!).length !== 1)
            return error(-32602, 'Invalid tool arguments');
          if (!deps.files || !policy.files.keep[tool.name]) return refuse('job-not-ready');
          onLongRun?.();
          const response = await run(token, { job: tool.name, input: { [field]: value } });
          const data = await response.json() as { output?: { fileStatus?: string; fileUrl?: string }; error?: { message?: string } };
          const link = data.output?.fileStatus === 'kept' && data.output.fileUrl;
          return reply({ isError: !link, content: [{ type: 'text', text: link || data.error?.message || 'GLB unavailable.' }] });
        }
        return run(token, await readJson(request, Math.max(defaultLimit, ...jobLimits.values()),
          (value) => jobLimits.get(typeof value.job === 'string' ? value.job : '') ?? defaultLimit));
      }

      async function run(token: string, body: Record<string, unknown> | null) {
        const started = now();
        const jobId = typeof body?.job === 'string' ? body.job : '';
        const job = Object.hasOwn(policy.jobs, jobId) ? policy.jobs[jobId] : undefined;
        const adapter = job ? deps.adapters[job.provider] : undefined;
        const runnable = !!(job && adapter && adapter.ready !== false &&
          (job.serverless ? deps.files && adapter.canRun?.(job) : job.image));
        // the same photo again (a second press, a restarted app) is the same run: never a second place, never a second charge
        const inputHash = createHash('sha256').update(JSON.stringify(body?.input ?? null)).digest('hex');
        const known = deps.store.seatByToken(token);
        const earlier = body?.later === true && known ? runs().latest(known.id, jobId) : null;
        if (earlier && earlier.input_hash === inputHash && (earlier.state !== 'done' ? earlier.state !== 'again' : earlier.status === 200)) return json(standing(earlier), 202);
        const admit = deps.store.admitRun(token, { id: jobId, runnable, maxRunsPerSeat: job?.maxRunsPerSeat, holdMicros: job ? holdMicros(job) : 0 });
        if (!admit.ok) {
          audit({ event: 'run', grant: admit.grant?.id, seat: admit.seat?.id, job: jobId.slice(0, 48), outcome: 'refused', code: admit.refusal, peer });
          return refuse(admit.refusal);
        }
        const { grant, seat, jobRef } = admit;
        if (!acceptsGrantProvider(job!, grant.provider)) {
          deps.store.settle(grant.id, jobRef, 0, 0);
          audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: 'refused', code: 'job-not-allowed', peer });
          return refuse('job-not-allowed');
        }
        onLongRun?.(); // any run may stay silent for longer than the server's idle limit
        runs().open({ job_ref: jobRef, grant_id: grant.id, seat_id: seat.id, job: jobId, input_hash: inputHash, created_ms: started }, policy.line?.keepMs ?? 0);
        const work = perform().then(async (response) => {
          runs().done(jobRef, response.status, await response.clone().text());
          return response;
        }, (e) => { runs().done(jobRef, 503, JSON.stringify({ error: { code: 'unavailable' } })); throw e; }).finally(() => line.done(jobRef, false));
        if (body?.later === true) {
          // a refusal or a quick finish is told at once; anything longer is written down and the app asks for it
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([work.catch(() => {}), new Promise<void>((late) => { timer = setTimeout(late, policy.line?.answerWithinMs ?? 0); })]); // wait-reason: the first answer, compute-grant.yaml line.answer_within_ms
          clearTimeout(timer);
          const run = runs().latest(seat.id, jobId)!;
          return run.state === 'done' ? json({ ...JSON.parse(run.answer!), run: run.job_ref }, run.status!) : json(standing(run), 202);
        }
        const answer = await work;
        if (!request.signal.aborted) runs().take(seat.id, jobRef);
        return answer;

        async function perform(): Promise<Response> {
        const left = body?.later === true ? undefined : request.signal;
        const turn = await line.turn(job!.provider, jobRef, left);
        const seatNow = deps.store.seatByToken(token);
        const grantNow = deps.store.grant(grant.id);
        const ended: RefusalCode | null = !seatNow || seatNow.revoked_at || seatNow.released_at ? 'seat-revoked' : grantNow?.status === 'revoked' ? 'grant-revoked'
          : grantNow?.status === 'paused' ? 'grant-paused' : Date.parse(grant.expires_at) <= now() ? 'grant-expired' : null;
        if (!turn || ended) {
          deps.store.settle(grant.id, jobRef, 0, 0);
          audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: ended ? 'refused' : 'error', code: ended ?? 'left-the-line', costMicros: 0, ms: now() - started, peer });
          return ended ? refuse(ended) : json({ error: { code: 'run-failed', message: 'The run did not start.' } }, 502);
        }
        runs().making(jobRef);
        const beforeStart = new AbortController();
        const leftEarly = () => beforeStart.abort();
        left?.addEventListener('abort', leftEarly, { once: true });
        let key: string | null = null;
        try { key = await deps.keyFor(grant); } catch { key = null; }
        if (!key) {
          deps.store.settle(grant.id, jobRef, 0, 0);
          audit({ event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: 'error', code: 'key-missing', peer });
          return refuseError('unavailable', 503, 'The person who shared this credit has to reconnect it.');
        }
        let result;
        try {
          result = await adapter!.run(job!, { key, jobRef, deadlineMs: now() + job!.maxSeconds * 1000, signal: job!.serverless ? left : beforeStart.signal, onBegin: () => left?.removeEventListener('abort', leftEarly), onWorking: () => line.working(jobRef), onTask: (id) => runs().making(jobRef, id), input: (body?.input && typeof body.input === 'object' ? body.input : undefined) as Record<string, unknown> | undefined });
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
        line.done(jobRef, result.ok);
        // A Serverless run delivers an artifact. Close its hold only after the file is available to the seat.
        let kept: Record<string, string | null> = {};
        if (result.ok && job!.serverless) {
          kept = await deps.files!.keep({ grant: grant.id, seat: seat.id, run: jobRef, job: jobId, output: result.output, base: policy.relay.publicBase ?? url.origin }, audit);
          if (kept.fileStatus !== 'kept') result = { ...result, ok: false, costMicros: 0, detail: 'The relay could not keep the GLB' };
        }
        const cost = job!.serverless ? Math.min(result.costMicros, holdMicros(job!)) : result.costMicros;
        const detail = result.detail ? maskKey(result.detail, key) : undefined;
        // allow-list ⊕ mask: only the job's declared fields, primitives only, the key masked in every string
        const output = sanitizeOutput(result.output, job!.outputFields, key);
        // Only persist an opaque, allow-listed id with the original paid settlement.
        // A finished Meshy model gets one too: its file may still turn out too large, or not arrive, after the money is spent.
        const mayBeLost = result.ok ? !job!.serverless && !!deps.files : detail === 'poll-timeout';
        const requestId = mayBeLost && typeof output.requestId === 'string'
          && output.requestId === result.output.requestId && /^[A-Za-z0-9._~-]+$/.test(output.requestId) ? output.requestId : undefined;
        let s;
        try { s = deps.store.settle(grant.id, jobRef, cost, result.seconds, requestId); }
        catch { return json({ error: { code: 'unavailable' } }, 503); }
        // the provider's signed result link → a copy on this machine ⊕ a seat-scoped relay link (a failed copy never fails the run)
        if (job!.serverless) Object.assign(output, kept);
        else if (result.ok && deps.files) Object.assign(output, await deps.files.keep({ grant: grant.id, seat: seat.id, run: jobRef, job: jobId, output: result.output, base: policy.relay.publicBase ?? url.origin }, audit));
        const lost = result.ok && output.fileStatus !== undefined && output.fileStatus !== 'kept';
        const refusal = !result.ok && s.settled === 0
          ? result.refusal ?? (detail === 'rate-limited' ? detail : undefined) : undefined;
        const recovery = requestId && s.settled > 0 && (!result.ok || lost) ? { request_id: requestId } : {};
        audit({ ...recovery, event: 'run', grant: grant.id, seat: seat.id, job: jobId, outcome: result.ok ? 'ok' : refusal === 'provider-credit-out' ? 'refused' : 'error', costMicros: s.settled, seconds: Math.round(result.seconds), ms: now() - started, peer, ...(detail ? { detail } : {}), ...(refusal ? { code: refusal } : s.overrun ? { code: `overrun:${s.overrun}` } : {}) });
        key = null;
        const b = badge(deps.store, grant, seat, policy.jobs);
        if (!result.ok) {
          return json(
            {
              ...recovery,
              error: refusal
                ? { code: refusal, message: REFUSAL_TEXT[refusal] }
                : { code: 'run-failed', message: detail ?? 'The run did not finish.' },
              cost: usd(s.settled),
              left: b.left,
            },
            refusal ? STATUS[refusal] : 502,
          );
        }
        return json({ ok: true, ...recovery, job: jobId, output, cost: usd(s.settled), seconds: Math.round(result.seconds), max_seconds: job!.maxSeconds, left: b.left, badge: b });
        }
      }

      function standing(run: KeptRun) {
        const at = { run: run.job_ref, state: run.state, ask_again_ms: policy.line?.pollMs };
        if (run.state === 'done') return { ...at, status: run.status, answer: JSON.parse(run.answer ?? '{}') as unknown };
        return { ...at, ...line.place(run.job_ref) };
      }

      const file = /^\/v1\/grant\/files\/([A-Za-z0-9_]{1,64})$/.exec(url.pathname);
      if (file && request.method === 'GET' && deps.files) { const t = bearer(request); return deps.files.serve(file[1]!, t ? deps.store.seatByToken(t)?.id ?? null : null); }

      // GRANT-INSTRUCTOR-CONSOLE — desktop instructor view: remaining share · per-seat usage across providers · revoke-one · end-session
      if (url.pathname === '/instructor' || url.pathname === '/v1/grant/instructor'
          || url.pathname === '/v1/grant/instructor/revoke-seat' || url.pathname === '/v1/grant/instructor/end-session') {
        const authorized = deps.isInstructor
          ? deps.isInstructor(request)
          : deps.instructorToken
            ? safeTokenEqual(bearerAny(request) ?? '', deps.instructorToken)
            : isLoopbackPeer(peer);
        if (!authorized) return json({ error: { code: 'unauthorized', message: 'Instructor access required.' } }, 401);

        if (request.method === 'GET' && (url.pathname === '/instructor' || url.pathname === '/v1/grant/instructor')) {
          const grantParam = url.searchParams.get('grant') ?? undefined;
          const targetIds = grantParam ? bundles.grantIds(grantParam) : deps.store.grants().map((g) => g.id);
          // Best-effort live key usage refresh so the instructor view reflects current provider spend without failing on unreachable upstreams.
          if (deps.llmKeysFor) {
            for (const gid of targetIds) {
              const g = deps.store.grant(gid);
              if (!g || !policy.llmKeys[g.provider]) continue;
              const live = deps.store.keys(gid, { live: true });
              if (!live.length) continue;
              try {
                const client = await deps.llmKeysFor(g);
                if (client) {
                  for (const k of live) {
                    const info = k.provider_hash ? await client.get(k.provider_hash) : null;
                    if (info) deps.store.keyUsage(k.id, Math.round(info.usageUsd * 1e6));
                  }
                }
              } catch { /* last known usage */ }
            }
          }
          const view = buildInstructorSessions(deps.store, policy, grantParam, now());
          const accept = request.headers.get('accept') ?? '';
          const wantsHtml = url.pathname === '/instructor' || (accept.includes('text/html') && !accept.includes('application/json'));
          if (wantsHtml) {
            return new Response(renderInstructorConsoleHtml(view), {
              status: 200,
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
              },
            });
          }
          return json({ ...view });
        }

        if (request.method === 'POST' && url.pathname === '/v1/grant/instructor/revoke-seat') {
          const body = await readJson(request, policy.relay.maxBodyBytes);
          const seatId = typeof body?.seat === 'string' ? body.seat.trim() : '';
          const grantParam = typeof body?.grant === 'string' && body.grant.trim() ? body.grant.trim() : undefined;
          if (!seatId) return json({ error: { code: 'bad-request', message: 'seat is required.' } }, 400);
          const scopeIds = grantParam ? bundles.grantIds(grantParam) : deps.store.grants().map((g) => g.id);
          let targetSeat: SeatRow | null = null;
          let targetGrantId: string | null = null;
          for (const gid of scopeIds) {
            const found = deps.store.seats(gid).find((s) => s.id === seatId);
            if (found) { targetSeat = found; targetGrantId = gid; break; }
          }
          if (!targetSeat || !targetGrantId) return refuse('unknown-seat');
          const sessionIds = bundles.grantIds(targetGrantId);
          const matched: Array<{ grant: GrantRow; seat: SeatRow }> = [];
          for (const gid of sessionIds) {
            const g = deps.store.grant(gid);
            if (!g) continue;
            for (const s of deps.store.seats(gid)) {
              if (s.id === seatId || (targetSeat.install_hash && s.install_hash === targetSeat.install_hash)) {
                matched.push({ grant: g, seat: s });
              }
            }
          }
          let revokedCount = 0;
          const revokedSeats: string[] = [];
          deps.store.db.transaction(() => {
            for (const { grant: g, seat: s } of matched) {
              if (deps.store.revokeSeat(g.id, s.id)) revokedCount++;
              revokedSeats.push(s.id);
              deps.llm?.forget(s.id);
            }
          }).immediate();
          let keysDisabled = 0;
          let keysFailed = 0;
          for (const { grant: g, seat: s } of matched) {
            if (!deps.store.keys(g.id, { seatId: s.id, live: true }).length) continue;
            let client: LlmKeysClient | null = null;
            try { client = (await deps.llmKeysFor?.(g)) ?? null; } catch { client = null; }
            if (client) {
              const w = await withdrawKeys(deps.store, client, g.id, s.id);
              keysDisabled += w.disabled;
              keysFailed += w.failed;
            } else {
              keysFailed += deps.store.keys(g.id, { seatId: s.id, live: true }).length;
            }
          }
          audit({ event: 'instructor', grant: sessionIds[0], seat: seatId, outcome: keysFailed ? 'error' : 'ok', detail: 'revoke-seat', keysDisabled, keysFailed, peer });
          return json({ ok: keysFailed === 0, seat: seatId, revokedSeats, alreadyRevoked: revokedCount === 0, keysDisabled, keysFailed }, keysFailed ? 503 : 200);
        }

        if (request.method === 'POST' && url.pathname === '/v1/grant/instructor/end-session') {
          const body = await readJson(request, policy.relay.maxBodyBytes);
          const grantParam = typeof body?.grant === 'string' ? body.grant.trim() : '';
          const ids = grantParam ? bundles.grantIds(grantParam) : [];
          if (!ids.length) return json({ error: { code: 'unknown-code', message: 'Unknown grant or code.' } }, 404);
          let codesClosed = 0;
          let seatsRevoked = 0;
          let totalSeats = 0;
          deps.store.db.transaction(() => {
            for (const id of ids) {
              deps.store.revokeGrant(id);
              for (const c of deps.store.codes(id)) {
                if (deps.store.revokeCode(id, c.code)) codesClosed++;
              }
              for (const s of deps.store.seats(id)) {
                totalSeats++;
                if (deps.store.revokeSeat(id, s.id)) seatsRevoked++;
                deps.llm?.forget(s.id);
              }
            }
          }).immediate();
          let keysDisabled = 0;
          let keysFailed = 0;
          for (const id of ids) {
            const live = deps.store.keys(id, { live: true }).length;
            if (!live) continue;
            const g = deps.store.grant(id)!;
            let client: LlmKeysClient | null = null;
            try { client = (await deps.llmKeysFor?.(g)) ?? null; } catch { client = null; }
            if (client) {
              const w = await withdrawKeys(deps.store, client, id);
              keysDisabled += w.disabled;
              keysFailed += w.failed;
            } else {
              keysFailed += live;
            }
          }
          audit({ event: 'session-end', grant: ids[0], outcome: keysFailed ? 'error' : 'ok', seats: totalSeats, codes: codesClosed, keysDisabled, keysFailed, resetSignal: true, peer });
          return json({ ok: keysFailed === 0, grant: ids[0], grants: ids, seatsRevoked, totalSeats, codesClosed, keysDisabled, keysFailed, resetSignal: true }, keysFailed ? 503 : 200);
        }
      }

      return refuseError('not-found', 404);
  }
}

export interface InstructorProviderSummary {
  grantId: string;
  provider: string;
  label: string;
  status: GrantRow['status'];
  budgetMicros: number;
  perSeatMicros: number;
  spentMicros: number;
  committedMicros: number;
  remainingMicros: number;
  budget: string;
  perSeatShare: string;
  spent: string;
  remainingShare: string;
}

export interface InstructorSeatProviderUsage {
  grantId: string;
  provider: string;
  seatId: string;
  usedMicros: number;
  committedMicros: number;
  limitMicros: number;
  remainingMicros: number;
  used: string;
  remaining: string;
  runs: number;
  revoked: boolean;
}

export interface InstructorSeatView {
  seatId: string;
  seatIds: string[];
  name: string;
  redeemedAt: string;
  revoked: boolean;
  released: boolean;
  providers: InstructorSeatProviderUsage[];
  totalUsedMicros: number;
  totalRemainingMicros: number;
  totalUsed: string;
  totalRemaining: string;
  totalRuns: number;
}

export interface InstructorSessionView {
  grant: string;
  label: string;
  status: GrantRow['status'];
  resetSignal: boolean;
  totalBudgetMicros: number;
  totalSpentMicros: number;
  totalCommittedMicros: number;
  totalRemainingMicros: number;
  perSeatShareMicros: number;
  budget: string;
  spent: string;
  remainingShare: string;
  perSeatShare: string;
  providers: InstructorProviderSummary[];
  codes: Array<{ code: string; seats: number; used: number; revoked: boolean; until: string | null }>;
  seats: InstructorSeatView[];
}

export interface InstructorViewResponse {
  generatedAt: string;
  sessions: InstructorSessionView[];
}

function safeTokenEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function bearerAny(request: Request): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '');
  return m?.[1]?.trim() || null;
}

function isLoopbackPeer(peer: string | null): boolean {
  return peer === '127.0.0.1' || peer === '::1';
}

function seatUsedMicros(store: GrantStore, policy: GrantPolicy, grant: GrantRow, seatId: string): number {
  if (policy.llmKeys[grant.provider]) {
    const keys = store.keys(grant.id, { seatId });
    if (keys.length) {
      return keys.reduce((sum, k) => sum + (k.disabled_at ? (k.final_usage_micros ?? k.limit_micros) : k.usage_micros), 0);
    }
  }
  return store.spent(grant.id, seatId);
}

function grantUsedMicros(store: GrantStore, policy: GrantPolicy, grant: GrantRow): number {
  if (policy.llmKeys[grant.provider]) {
    const keys = store.keys(grant.id);
    if (keys.length) {
      return keys.reduce((sum, k) => sum + (k.disabled_at ? (k.final_usage_micros ?? k.limit_micros) : k.usage_micros), 0);
    }
  }
  return store.spent(grant.id);
}

/** Build the instructor console snapshot for one session (by grant ID or share code) or all sessions in the store. */
export function buildInstructorSessions(store: GrantStore, policy: GrantPolicy, grantOrCode?: string, nowMs = Date.now()): InstructorViewResponse {
  const bundles = new ClassBundles(store);
  const seenPrimary = new Set<string>();
  const sessionGroups: string[][] = [];

  if (grantOrCode) {
    const ids = bundles.grantIds(grantOrCode);
    if (ids.length) sessionGroups.push(ids);
  } else {
    for (const g of store.grants()) {
      const ids = bundles.grantIds(g.id);
      const primaryId = ids[0] ?? g.id;
      if (seenPrimary.has(primaryId)) continue;
      seenPrimary.add(primaryId);
      sessionGroups.push(ids);
    }
  }

  const sessions: InstructorSessionView[] = [];
  for (const ids of sessionGroups) {
    const primary = store.grant(ids[0]!);
    if (!primary) continue;
    const providers: InstructorProviderSummary[] = [];
    const seatMap = new Map<string, {
      seatId: string;
      seatIds: string[];
      name: string;
      redeemedAt: string;
      revokedFlags: boolean[];
      releasedFlags: boolean[];
      providers: InstructorSeatProviderUsage[];
    }>();

    for (const gid of ids) {
      const g = store.grant(gid);
      if (!g) continue;
      const spentMicros = grantUsedMicros(store, policy, g);
      const committedMicros = store.committed(g.id);
      const remainingMicros = Math.max(0, g.budget_micros - committedMicros);
      providers.push({
        grantId: g.id,
        provider: g.provider,
        label: g.label,
        status: g.status,
        budgetMicros: g.budget_micros,
        perSeatMicros: g.per_seat_micros,
        spentMicros,
        committedMicros,
        remainingMicros,
        budget: usd(g.budget_micros),
        perSeatShare: usd(g.per_seat_micros),
        spent: usd(spentMicros),
        remainingShare: usd(remainingMicros),
      });

      const runs = store.runs(g.id);
      for (const s of store.seats(g.id)) {
        const groupKey = s.install_hash || s.id;
        const usedMicros = seatUsedMicros(store, policy, g, s.id);
        const seatCommitted = store.committed(g.id, s.id);
        const seatRemaining = policy.llmKeys[g.provider]
          ? Math.max(0, g.per_seat_micros - usedMicros)
          : Math.max(0, g.per_seat_micros - Math.max(usedMicros, seatCommitted));
        const runCount = runs.filter((r) => r.seat_id === s.id).length;
        const revoked = !!(s.revoked_at || s.withdrawn_at);
        const released = !!s.released_at;

        let entry = seatMap.get(groupKey);
        if (!entry) {
          entry = {
            seatId: s.id,
            seatIds: [],
            name: s.name,
            redeemedAt: s.redeemed_at,
            revokedFlags: [],
            releasedFlags: [],
            providers: [],
          };
          seatMap.set(groupKey, entry);
        }
        entry.seatIds.push(s.id);
        entry.revokedFlags.push(revoked);
        entry.releasedFlags.push(released);
        entry.providers.push({
          grantId: g.id,
          provider: g.provider,
          seatId: s.id,
          usedMicros,
          committedMicros: seatCommitted,
          limitMicros: g.per_seat_micros,
          remainingMicros: seatRemaining,
          used: usd(usedMicros),
          remaining: usd(seatRemaining),
          runs: runCount,
          revoked,
        });
      }
    }

    const seats: InstructorSeatView[] = [...seatMap.values()].map((entry) => {
      const totalUsedMicros = entry.providers.reduce((sum, p) => sum + p.usedMicros, 0);
      const totalRemainingMicros = entry.providers.reduce((sum, p) => sum + p.remainingMicros, 0);
      const totalRuns = entry.providers.reduce((sum, p) => sum + p.runs, 0);
      return {
        seatId: entry.seatId,
        seatIds: entry.seatIds,
        name: entry.name,
        redeemedAt: entry.redeemedAt,
        revoked: entry.revokedFlags.length > 0 && entry.revokedFlags.every(Boolean),
        released: entry.releasedFlags.length > 0 && entry.releasedFlags.every(Boolean),
        providers: entry.providers,
        totalUsedMicros,
        totalRemainingMicros,
        totalUsed: usd(totalUsedMicros),
        totalRemaining: usd(totalRemainingMicros),
        totalRuns,
      };
    });

    const totalBudgetMicros = providers.reduce((sum, p) => sum + p.budgetMicros, 0);
    const totalSpentMicros = providers.reduce((sum, p) => sum + p.spentMicros, 0);
    const totalCommittedMicros = providers.reduce((sum, p) => sum + p.committedMicros, 0);
    const totalRemainingMicros = providers.reduce((sum, p) => sum + p.remainingMicros, 0);
    const perSeatShareMicros = providers.reduce((sum, p) => sum + p.perSeatMicros, 0);
    const codes = store.codes(primary.id).map((c) => ({
      code: c.code,
      seats: c.seats,
      used: store.seatsUsed(c.code),
      revoked: !!c.revoked_at,
      until: c.expires_at,
    }));

    sessions.push({
      grant: primary.id,
      label: primary.label,
      status: primary.status,
      resetSignal: primary.status === 'revoked',
      totalBudgetMicros,
      totalSpentMicros,
      totalCommittedMicros,
      totalRemainingMicros,
      perSeatShareMicros,
      budget: usd(totalBudgetMicros),
      spent: usd(totalSpentMicros),
      remainingShare: usd(totalRemainingMicros),
      perSeatShare: usd(perSeatShareMicros),
      providers,
      codes,
      seats,
    });
  }

  return { generatedAt: new Date(nowMs).toISOString(), sessions };
}

export function formatStaleAge(ms: number): string {
  const clamped = Math.max(0, ms);
  if (clamped < 1000) return 'stale (just now)';
  if (clamped < 60_000) return `stale (${Math.floor(clamped / 1000)}s ago)`;
  if (clamped < 3_600_000) return `stale (${Math.floor(clamped / 60_000)}m ago)`;
  return `stale (${Math.floor(clamped / 3_600_000)}h ago)`;
}

export interface InstructorPollResult {
  ok: boolean;
  stale: boolean;
  staleAgeMs: number | null;
  staleLabel: string | null;
  snapshot: InstructorViewResponse | null;
  error?: string;
}

/** Stateful desktop instructor console poller: keeps the last valid snapshot and surfaces stale age when the relay is unreachable — never zeros. */
export class InstructorConsolePoller {
  private lastSnapshot: InstructorViewResponse | null = null;
  private lastUpdatedMs: number | null = null;

  constructor(private readonly options: { instructorToken?: string } = {}) {}

  current(nowMs = Date.now()): { snapshot: InstructorViewResponse | null; staleAgeMs: number | null; staleLabel: string | null } {
    if (this.lastUpdatedMs === null) return { snapshot: null, staleAgeMs: null, staleLabel: null };
    const staleAgeMs = Math.max(0, nowMs - this.lastUpdatedMs);
    return { snapshot: this.lastSnapshot, staleAgeMs, staleLabel: formatStaleAge(staleAgeMs) };
  }

  async poll(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, relayOrigin: string, nowMs = Date.now(), grantOrCode?: string): Promise<InstructorPollResult> {
    const query = grantOrCode ? `?grant=${encodeURIComponent(grantOrCode)}` : '';
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.options.instructorToken) headers.authorization = `Bearer ${this.options.instructorToken}`;
    try {
      const response = await fetchImpl(`${relayOrigin.replace(/\/$/, '')}/v1/grant/instructor${query}`, { method: 'GET', headers });
      if (!response.ok) {
        const staleAgeMs = this.lastUpdatedMs !== null ? Math.max(0, nowMs - this.lastUpdatedMs) : null;
        return {
          ok: false,
          stale: true,
          staleAgeMs,
          staleLabel: staleAgeMs !== null ? formatStaleAge(staleAgeMs) : 'Relay unreachable',
          snapshot: this.lastSnapshot,
          error: `HTTP ${response.status}`,
        };
      }
      const data = await response.json() as Partial<InstructorViewResponse>;
      if (!data || !Array.isArray(data.sessions)) {
        const staleAgeMs = this.lastUpdatedMs !== null ? Math.max(0, nowMs - this.lastUpdatedMs) : null;
        return {
          ok: false,
          stale: true,
          staleAgeMs,
          staleLabel: staleAgeMs !== null ? formatStaleAge(staleAgeMs) : 'Relay unreachable',
          snapshot: this.lastSnapshot,
          error: 'Invalid instructor snapshot',
        };
      }
      const snapshot: InstructorViewResponse = {
        generatedAt: typeof data.generatedAt === 'string' ? data.generatedAt : new Date(nowMs).toISOString(),
        sessions: data.sessions,
      };
      this.lastSnapshot = snapshot;
      this.lastUpdatedMs = nowMs;
      return { ok: true, stale: false, staleAgeMs: 0, staleLabel: null, snapshot };
    } catch (error) {
      const staleAgeMs = this.lastUpdatedMs !== null ? Math.max(0, nowMs - this.lastUpdatedMs) : null;
      return {
        ok: false,
        stale: true,
        staleAgeMs,
        staleLabel: staleAgeMs !== null ? formatStaleAge(staleAgeMs) : 'Relay unreachable',
        snapshot: this.lastSnapshot,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export function renderInstructorConsoleHtml(initial?: InstructorViewResponse): string {
  const initialJson = JSON.stringify(initial ?? { generatedAt: '', sessions: [] }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>Elanous Instructor Console</title>`
    + `<style>body{font-family:system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem;color:#111}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:1.5rem}.badge{font-size:.85rem;padding:.2rem .6rem;border-radius:999px;background:#eef}.stale{background:#fde68a;color:#92400e}.card{border:1px solid #ddd;border-radius:10px;padding:1rem;margin-bottom:1.25rem}table{width:100%;border-collapse:collapse;margin-top:.75rem}th,td{text-align:left;padding:.45rem .5rem;border-bottom:1px solid #eee;font-size:.9rem}button{cursor:pointer;padding:.35rem .7rem;border:1px solid #ccc;border-radius:6px;background:#fff}button.danger{background:#b91c1c;color:#fff;border-color:#b91c1c}</style>`
    + `</head><body>`
    + `<header><h1>Instructor Console</h1><div><span id="relay-status" class="badge">Live</span> <button id="refresh-btn" type="button">Refresh</button></div></header>`
    + `<main id="sessions"></main>`
    + `<script>
(function(){
  var lastSnapshot = ${initialJson};
  var parsedInit = lastSnapshot.generatedAt ? Date.parse(lastSnapshot.generatedAt) : NaN;
  var lastUpdatedMs = lastSnapshot.sessions && lastSnapshot.sessions.length ? (Number.isFinite(parsedInit) ? parsedInit : Date.now()) : null;
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return '&#'+c.charCodeAt(0)+';'; }); }
  function staleText(ms){
    if (ms == null) return 'Relay unreachable';
    if (ms < 1000) return 'stale (just now)';
    if (ms < 60000) return 'stale (' + Math.floor(ms/1000) + 's ago)';
    return 'stale (' + Math.floor(ms/60000) + 'm ago)';
  }
  function render(snap, staleLabel){
    var badge = document.getElementById('relay-status');
    badge.textContent = staleLabel || 'Live';
    badge.className = staleLabel ? 'badge stale' : 'badge';
    var root = document.getElementById('sessions');
    if (!snap || !snap.sessions || !snap.sessions.length) { root.innerHTML = '<p>No active or recent sessions.</p>'; return; }
    root.innerHTML = snap.sessions.map(function(sess){
      var providers = sess.providers.map(function(p){
        return '<span><strong>' + esc(p.provider) + '</strong>: ' + esc(p.remainingShare) + ' left (used ' + esc(p.spent) + ' / ' + esc(p.budget) + ')</span>';
      }).join(' · ');
      var rows = sess.seats.map(function(seat){
        var perProv = seat.providers.map(function(p){ return esc(p.provider) + ': ' + esc(p.used) + ' (' + esc(p.remaining) + ' left)'; }).join(' · ');
        var action = seat.revoked ? '<span>Revoked</span>' : '<button type="button" data-revoke="' + esc(seat.seatId) + '" data-grant="' + esc(sess.grant) + '">Revoke now</button>';
        return '<tr><td>' + esc(seat.name) + '</td><td>' + esc(seat.totalUsed) + '</td><td>' + esc(seat.totalRemaining) + '</td><td>' + perProv + '</td><td>' + action + '</td></tr>';
      }).join('');
      var endBtn = sess.status === 'revoked' ? '<span class="badge">Session ended · reset signal sent</span>' : '<button class="danger" type="button" data-end="' + esc(sess.grant) + '">End session</button>';
      return '<section class="card"><div><strong>' + esc(sess.label) + '</strong> (' + esc(sess.status) + ') — Remaining share: <strong>' + esc(sess.remainingShare) + '</strong> · Per seat: ' + esc(sess.perSeatShare) + ' ' + endBtn + '</div>'
        + '<div style="margin-top:.4rem;font-size:.9rem">' + providers + '</div>'
        + '<table><thead><tr><th>Seat</th><th>Used</th><th>Remaining</th><th>Across providers</th><th>Action</th></tr></thead><tbody>' + (rows || '<tr><td colspan="5">No seats redeemed</td></tr>') + '</tbody></table></section>';
    }).join('');
  }
  async function refresh(){
    try {
      var res = await fetch('/v1/grant/instructor' + (location.search || ''), { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      if (!data || !Array.isArray(data.sessions)) throw new Error('Invalid');
      lastSnapshot = data;
      lastUpdatedMs = Date.now();
      render(lastSnapshot, null);
    } catch (_e) {
      render(lastSnapshot, staleText(lastUpdatedMs != null ? Date.now() - lastUpdatedMs : null));
    }
  }
  document.getElementById('refresh-btn').addEventListener('click', refresh);
  document.getElementById('sessions').addEventListener('click', async function(ev){
    var t = ev.target;
    try {
      if (t && t.getAttribute('data-revoke')) {
        await fetch('/v1/grant/instructor/revoke-seat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant: t.getAttribute('data-grant'), seat: t.getAttribute('data-revoke') }) });
        await refresh();
      } else if (t && t.getAttribute('data-end')) {
        await fetch('/v1/grant/instructor/end-session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant: t.getAttribute('data-end') }) });
        await refresh();
      }
    } catch (_e) {
      render(lastSnapshot, staleText(lastUpdatedMs != null ? Date.now() - lastUpdatedMs : null));
    }
  });
  render(lastSnapshot, null);
})();
</script></body></html>`;
}
