// HQ-ACP-RELAY — the HQ side: one relayed brain turn per request. 🔗 내부 문서 `WORKER-UNIFY` §20.
//
// The brain stays home, the hands stay on the spot host. A spot capsule posts its conversation (messages ⊕ the tool specs of ITS
// OWN tool runtime) and names a backend id — never a model. HQ resolves the backend through hq_relay (mix.yaml) to the session
// provider it already runs (claude-agent-acp · agy acp · codex subscription · grok subscription — one `getProvider` door, no
// per-backend branch here), runs the turn under its own login, and streams the provider events back. A tool call is an event:
// the capsule executes it in its own checkout and sends the result in the next request, which continues the parked ACP turn
// (the session key is `relay:<capsule>`). No credential byte is ever written to the response: only model events and usage.
//
// Wire: POST /v1/brain/relay {capsule, backend, messages, options} → 200 application/x-ndjson frames
//         {admitted:{backend,ref,waitedMs}} · {event:LLMStreamEvent}… · {done:{usage,ms}} | {error:{code,status,retryable,detail}}
//       refused before a slot = JSON {error:{code,status,retryable,detail}} with that HTTP status (429 saturated · 503 off/at cap).
//       POST /v1/brain/relay/close {capsule} → ends that capsule's parked turns (the spot was drained / preempted).
//       GET  /v1/brain/relay/status → slots per backend (no content, no ids of other capsules).
// Every request writes one audit row (`record`): capsule · peer · backend · ref · outcome · ms · tokens · tool calls.
import { isQuotaWording, parseResetAt } from '../quota-reset.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../types.js';
import type { LLMUsage } from '../../prompt-cache/types.js';
import { HQ_UNCONFIRMED, refusedByHeadquarters } from '../../oauth/headquarters-refusal.js';
import { redactSecretText } from '../../debug/log.js';
import { RelayAdmission, type AdmitRefusal } from './admission.js';
import { accountMark, type CodexAccountPick, type CodexAnswer } from './codex-accounts.js';
import { REVIEW_RELAY_CAPSULE_PREFIX, type RelayPolicy } from './policy.js';

export const BRAIN_RELAY_PATH = '/v1/brain/relay';
export const RELAY_STATION_PATH = `${BRAIN_RELAY_PATH}/station`;
export const PREGATE_PULL_PATH = `${BRAIN_RELAY_PATH}/pregate/pull`;
export const PREGATE_RECEIPT_PATH = `${BRAIN_RELAY_PATH}/pregate/receipt`;
const CAPSULE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
/** the work a paid batch names: `pr:57749`, `goal:A,B` */
const ASKER = /^(?:pr|goal):[A-Za-z0-9][A-Za-z0-9._:,+-]{0,240}$/;

export type RelayOutcome = 'ok' | 'refused' | 'error' | 'aborted' | 'timeout' | 'closed';
export interface RelayAuditRow {
  event: 'brain-relay';
  at: string;
  capsule: string;
  peer: string | null;
  /** the brain that ran */ backend: string | null;
  /** the brain the capsule asked for (another than `backend` = the turn moved) */ asked?: string;
  /** why another brain than the asked one ran (the brain door's reason) */ why?: string;
  ref: string | null;
  /** the HQ subscription account that answered, by its name or a one-way hash — never a mail or an account id · null = not known */
  account?: string | null;
  /** the first turn of a conversation: why it was given this account, by short ids only */ accountWhy?: string;
  outcome: RelayOutcome;
  code?: string;
  ms: number;
  waitedMs?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  batch?: string;
  /** the work a paid batch was opened for (`goal:<id>…`, `pr:<number>`) · `unnamed` = the caller did not say */ asker?: string;
  route?: string;
  costUsd?: number | null;
  /** the vendor gave no price: what the turn counts for in its batch and day */ countedUsd?: number;
  /** absent = the provider did not say */
  cacheReadInputTokens?: number;
  /** the conversation had lent its seat during its tool · waitedMs = how long it then waited for one */
  lent?: true;
  toolCalls?: number;
  parkedEnded?: number;
  /** HQ-side only (never sent to the capsule): the upstream failure, secrets redacted, first 200 chars */
  error?: string;
  /** a refused mission shipment's failed step (fetch · push · pr create), credentials redacted — also sent to the shipping spot */
  detail?: string;
}

export interface BrainRelayDeps {
  start?: import('./resident.js').RelayStart;
  draining?: () => boolean;
  policy(): RelayPolicy;
  admission: RelayAdmission;
  /** the bearer this relay accepts (an `eln secret lease brain-relay` copy on the spot host) · null = relay refuses everything */
  token(): string | null;
  /** SPOT-AGY-RELAY: the backends this key may use from this address now · null = not a live spot key */
  spotKey?(bearer: string, peer: string): { backends: readonly string[] } | null;
  /** Paid turns are closed unless the host installs this batch-scoped authority and budget. */
  paid?: {
    pass(bearer: string, peer: string): { batch: string; backend: string; route: string; asker?: string | null } | null;
    reserve(batch: string, backend: string, messages: LLMMessage[], options: LLMOpts): { ok: true; turn: string } | { ok: false; reason: string } | Promise<{ ok: true; turn: string } | { ok: false; reason: string }>;
    /** `answer` prices a turn whose vendor gave no price · returns the dollars counted */
    settle(turn: string, costUsd: number | null, answer?: { route: string; usage: LLMUsage }): number | void;
    open?(peer: string, route: string, dollars: number, goals: unknown[], asker?: string): { batch: string; backend: string; pass: string };
    revoke?(batch: string): void;
  };
  /** tailnet peer address of the request (100.64/10 · fd7a:115c:a1e0::/48) · null = not a tailnet peer → refused */
  tailnetPeer(request: Request): string | null;
  /** Host group of a tailnet peer (e.g. 'spot' | 'fixed') from the world ledger · null/absent = ungrouped */
  hostGroup?(peer: string): string | null;
  /** backend → the model ref HQ runs ⊕ the runtime provider of its catalog route · null = unknown route */
  refOf(backend: string): { ref: string; provider: string } | null;
  /** the provider HQ runs for a ref on the route's provider (the same door every eln turn uses — never a per-backend branch) */
  provider(ref: string, routeProvider: string, account?: string): LLMProvider;
  /** RELAY-CODEX-PER-MEMBER: the account this conversation runs on · `wait` = none can take it now · null = this brain has no such choice */
  account?(routeProvider: string, conversation: string): CodexAccountPick | null;
  /** the provider said this account is full: it alone is left out until then, not the whole brain */
  accountFull?(account: string, until: number): void;
  /** a turn runs on this account until the answer is called */
  accountTurn?(account: string): (answer?: CodexAnswer) => void;
  /** the provider said «too many at once»: the account rests for `restMs` and takes fewer at once for `keepMs`; its window is not full */
  accountCrowded?(account: string, restMs: number, keepMs: number): void;
  /** The brain door's next relay brain after these could not take the turn, with its reason · null or absent = none. The relay itself
   *  never moves a turn to another brain (12-22: a full agy was answered by codex and nobody was told). */
  next?(tried: readonly { id: string; why: string }[], /** a spot's key: only these brains are open to it */ open?: readonly string[]): { id: string; why: string } | null;
  /** end every parked turn of one relay session (capsule closed · silent past tool_result_wait_sec) */
  endSession(sessionId: string, reason: string): number;
  record(row: RelayAuditRow): void;
  workerMissionClaim?(action: 'acquire' | 'release', goal: string, branch: string, owner: string): boolean;
  /** the login a backend uses here, for a provider that does not name its account itself */
  accountOf?(backend: string): string | null;
  missionClaim?(peer: string, body: Record<string, unknown>): { ok: boolean; active?: string };
  shipMission?(peer: string, body: Record<string, unknown>, signal: AbortSignal): Promise<
    { ok: true; head: string; url: string } | { ok: false; code: string; status: number; detail?: string }>;
  relayStation?(peer: string, body: Record<string, unknown>, signal: AbortSignal): Promise<
    import('./relay-station.js').RelayStationResult>;
  /** ASK-THE-DOCTOR: one question about the goal that runs on the asking server → one next step (ask-doctor.ts) */
  askDoctor?(peer: string, body: Record<string, unknown>, signal: AbortSignal, own?: boolean): Promise<
    { ok: true; says: import('../../kit/ask-doctor/index.js').Says } | { ok: false; code: string; status: number }>;
  /** the size of one question (ask-doctor.yaml max_bytes) */
  askMaxBytes?(): number;
  /** `own` = the call came with a spot's own key: what it says moves and stops nothing by itself: a reclaim is checked with the cloud, and advice only keeps new work away for a time. */
  spotNotice?(peer: string, body: Record<string, unknown>, signal: AbortSignal, own?: { readonly askMs: number; readonly adviceMs: number }): Promise<
    { ok: true } | { ok: false; code: string; status: number }>;
  pullPregateEnvelope?(peer: string, body: Record<string, unknown>, signal: AbortSignal): Promise<
    { ok: true; envelope: import('../../kit/gate-desk/pull.js').PregatePullEnvelope | null }
    | { ok: false; code: string; status: number; detail?: string }>;
  uploadPregateReceipt?(peer: string, body: Record<string, unknown>, signal: AbortSignal): Promise<
    { ok: true; already: boolean; collected: boolean; status?: string }
    | { ok: false; code: string; status: number; detail?: string }>;
  generations?: () => { pid: number; gen: number; buildId: string; mainListening: boolean; running: number; parked: number; startedAt: string }[];
  lookupParkedPeer?: (sessionKey: string) => { pid: number; gen: number; handoverUrl: string; alive: boolean } | null;
  lookupParkedPeersByPrefix?: (prefix: string) => { pid: number; gen: number; handoverUrl: string; alive: boolean }[];
  /** is the process at that address the generation the peer file names? Asked before the caller's key is sent there */
  provePeer?: (peer: { pid: number; gen: number; handoverUrl: string }) => Promise<boolean>;
  onParkedLost?: (peerPid: number, sessionKey: string) => void;
  onHandoverProxy?: (toPeer: { pid: number; gen: number; handoverUrl: string }, sessionKey: string) => void;
  onParkChange?: () => void;
  proxyFetch?: typeof fetch;
  now?: () => number;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const refusalStatus: Record<AdmitRefusal, number> = { 'unknown-backend': 400, disabled: 503, 'account-banned': 503, 'payer-at-cap': 503, 'near-full': 503, 'cooling-down': 503, saturated: 429, 'capsule-busy': 409, aborted: 499 };

function bearerOk(request: Request, token: string | null): boolean {
  if (!token) return false;
  const got = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!got) return false;
  const a = Buffer.from(got); const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The body, read as a bounded stream: past `maxBytes` the read stops at once (no length header is trusted). */
async function readBodyRaw(request: Request, maxBytes: number): Promise<{ raw: string; body: Record<string, unknown> } | null> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return null;
  let text = '';
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { text += decoder.decode(); break; }
        bytes += value.byteLength;
        if (bytes > maxBytes) { await reader.cancel().catch(() => {}); return null; }
        text += decoder.decode(value, { stream: true });
      }
    } finally { reader.releaseLock(); }
  }
  try { const v = JSON.parse(text) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? { raw: text, body: v as Record<string, unknown> } : null; } catch { return null; }
}

/** Limit and quota answers cool the backend down (the next capsule falls back at once instead of hitting the same wall). */
export function isLimitError(e: unknown): boolean {
  const status = (e as { status?: unknown })?.status;
  if (status === 429) return true;
  return /\b(429|rate.?limit|quota|usage limit|limit reached|too many requests)\b/i.test(String((e as Error)?.message ?? e));
}

/** A limit on how many ask at once, which is over in seconds. A used-up window, or a 429 that does not say which, is not one. */
export function isMomentLimit(e: unknown): boolean {
  const said = String((e as Error)?.message ?? e);
  return isLimitError(e) && /rate.?limit/i.test(said) && !/usage.?limit|quota|exhausted|\b(?:day|week|hour)/i.test(said);
}

/** The relay session key of a capsule — what the HQ ACP pool keys its parked turns and steering by. Bound to the authenticated
 *  tailnet peer: another peer naming the same capsule reaches a different session (it can neither continue nor close this one). */
export const relaySessionId = (peer: string, capsule: string, conversation?: string | null): string =>
  `relay:${peer}/${capsule}${conversation ? `#${conversation}` : ''}`;

export function makeBrainRelayHandler(deps: BrainRelayDeps): { handle(request: Request): Promise<Response>; idleTimers: Map<string, ReturnType<typeof setTimeout>>; parkedKeys(): string[]; endAllParked(reason: string): number } {
  const now = deps.now ?? Date.now;
  /** capsule → the timer that ends its parked turn when it does not come back with the tool result */
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const paidSettlementFailures = new Set<string>();
  const runningTurns = new Map<string, { id: string; began: string }>();
  const clearIdle = (key: string) => { const t = idleTimers.get(key); if (t) clearTimeout(t); idleTimers.delete(key); };
  /** relay session → the backend a turn of it is parked on (a move to another backend ends what is parked on the old one) */
  const lastBackend = new Map<string, string>();
  /** relay session → the slot its parked turn still holds, or `lent`: its tool runs long and nothing of it runs on HQ, so the slot serves others (a parked session counts against max_sessions until it is continued or
   *  ended — the cap is on live HQ sessions, not only on turns streaming right now) */
  const parkedLeases = new Map<string, { release?: (o?: { toOwn?: boolean }) => void; /** its seat goes to the body's other conversation now */ handOver?: () => void; capsuleKey: string; backend: string; movedWhy: string | null; lent?: boolean; returning?: boolean; lendTimer?: ReturnType<typeof setTimeout> }>();
  /** A conversation whose tool runs gives the body's seat to the other one that waits for it, at once: it may be the body's only seat. */
  const handOverParked = (capsuleKey: string) => { for (const p of parkedLeases.values()) if (p.capsuleKey === capsuleKey && !p.lent && p.handOver && deps.admission.mayHandOver(p.backend, capsuleKey)) return p.handOver(); };
  const releaseParked = (key: string) => { const p = parkedLeases.get(key); if (p) { parkedLeases.delete(key); if (p.lendTimer) clearTimeout(p.lendTimer); p.release?.(); deps.onParkChange?.(); } };
  const armIdle = (key: string, peer: string, capsule: string) => {
    clearIdle(key);
    const t = setTimeout(() => {
      idleTimers.delete(key);
      lastBackend.delete(key);
      releaseParked(key);
      const n = deps.endSession(key, 'The capsule did not return the tool result in time (relay idle).');
      if (n) deps.record({ event: 'brain-relay', at: new Date(now()).toISOString(), capsule, peer, backend: null, ref: null, outcome: 'closed', code: 'idle', ms: 0, parkedEnded: n });
    }, deps.policy().toolResultWaitSec * 1000);
    (t as { unref?: () => void }).unref?.();
    idleTimers.set(key, t);
  };

  /** when each spot said each signal in the last minute */
  const noticesSaid = new Map<string, number[]>();

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const peer = deps.tailnetPeer(request);
    // every request leaves one audit row — refusals too (no bearer, no body content: who · where · what code)
    const refuse = (code: string, status: number, capsuleId = '-', extra: Record<string, unknown> = {}, backend: string | null = null) => {
      deps.record({ event: 'brain-relay', at: new Date(now()).toISOString(), capsule: capsuleId, peer, backend, ref: null, outcome: 'refused', code, ms: 0 });
      return json({ error: { code, status, retryable: false, ...extra } }, status);
    };
    if (!peer) return refuse('tailnet-required', 403);
    // A spot's own key is asked again wherever a turn would start: the machine may have been told to leave while the turn waited.
    const asSpot = () => { try { return deps.spotKey?.(/^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '', peer) ?? null; } catch { return null; } };
    const asPaid = () => { try { return deps.paid?.pass(/^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '', peer) ?? null; } catch { return null; } };
    const paid = asPaid();
    const spot = paid || bearerOk(request, deps.token()) ? null : asSpot();
    if (!paid && !spot && !bearerOk(request, deps.token())) return refuse('unauthorized', 401);
    // SPOT-ASKS-THE-DOCTOR: `/ask` answers one question about the goal that runs on that machine, on the spots that ask-doctor.yaml lets in.
    // SPOT-KEY-CARRIES-NOTICE: `/spot` is how the machine says that the cloud takes it back. It opens this one write and no other.
    if (spot && ![BRAIN_RELAY_PATH, `${BRAIN_RELAY_PATH}/close`, `${BRAIN_RELAY_PATH}/status`, `${BRAIN_RELAY_PATH}/spot`, `${BRAIN_RELAY_PATH}/ask`, `${BRAIN_RELAY_PATH}/batch/open`, `${BRAIN_RELAY_PATH}/mission-claim`, RELAY_STATION_PATH].includes(url.pathname)) return refuse('spot-scope', 403);
    if (paid && ![BRAIN_RELAY_PATH, `${BRAIN_RELAY_PATH}/close`, `${BRAIN_RELAY_PATH}/batch/close`].includes(url.pathname)) return refuse('paid-scope', 403);
    if (url.pathname === `${BRAIN_RELAY_PATH}/status` && request.method === 'GET') {
      const p = deps.policy();
      if (spot) return json({ enabled: p.enabled, order: p.order.filter(id => spot.backends.includes(id)), slots: deps.admission.snapshot().filter(s => spot.backends.includes(s.backend)) });
      deps.record({ event: 'brain-relay', at: new Date(now()).toISOString(), capsule: '-', peer, backend: null, ref: null, outcome: 'ok', code: 'status', ms: 0 });
      return json({ ...deps.start, enabled: p.enabled, order: p.order, slots: deps.admission.snapshot(), runningTurns: [...runningTurns.values()], ...(deps.generations ? { generations: deps.generations() } : {}) });
    }
    if (request.method !== 'POST') return refuse('method-not-allowed', 405);
    const spotSays = spot && url.pathname === `${BRAIN_RELAY_PATH}/spot` ? deps.policy().spotKey?.notice : undefined;
    const asks = url.pathname === `${BRAIN_RELAY_PATH}/ask` && !!deps.askDoctor;
    let parsed: { raw: string; body: Record<string, unknown> } | null;
    try { parsed = await readBodyRaw(request, spotSays ? spotSays.maxBytes : asks ? deps.askMaxBytes?.() ?? 0 : deps.policy().maxRequestBytes); } catch { return refuse('body-read-failed', 400); }
    const body = parsed?.body ?? null;
    const capsule = typeof body?.capsule === 'string' && CAPSULE.test(body.capsule) ? body.capsule : null;
    if (!body || !parsed || !capsule) return refuse('invalid-request', 400);
    if (url.pathname === `${BRAIN_RELAY_PATH}/mission-claim` && body.action !== 'acquire' && !('owner' in body)) {
      if (!deps.missionClaim) return refuse('mission-claim-unavailable', 503, capsule);
      try {
        const claim = deps.missionClaim(peer, body);
        // A renewal comes every minute from every worker: only its refusal leaves a row.
        if (!claim.ok || body.renew !== true) deps.record({ event: 'brain-relay', at: new Date(now()).toISOString(), capsule, peer, backend: null, ref: null, outcome: claim.ok ? 'ok' : 'refused', code: 'mission-claim', ms: 0 });
        return json(claim);
      } catch { return refuse('mission-claim-failed', 503, capsule); }
    }
    // the capsule (fairness · per_capsule_max) and its conversation (the parked session) are separate ids
    const conversation = typeof body.conversation === 'string' && CAPSULE.test(body.conversation) ? body.conversation : null;
    const started = now();
    const base = { event: 'brain-relay' as const, at: new Date(started).toISOString(), capsule, peer };
    const sessionPeer = paid ? `${peer}/paid:${encodeURIComponent(paid.batch)}` : peer;
    const capsuleKey = `${sessionPeer}/${capsule}`;
    const sessionKey = relaySessionId(sessionPeer, capsule, conversation);

    if (url.pathname === `${BRAIN_RELAY_PATH}/mission-claim`) {
      if (!deps.workerMissionClaim) return refuse('mission-claim-unavailable', 503, capsule);
      const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
      if ((body.action !== 'acquire' && body.action !== 'release') || !valid(body.goal) || !valid(body.branch) ||
          typeof body.owner !== 'string' || !/^[0-9a-f-]{36}$/.test(body.owner)) return refuse('mission-claim-invalid', 400, capsule);
      try {
        if (!deps.workerMissionClaim(body.action, body.goal, body.branch, body.owner)) return refuse('mission-claim-conflict', 409, capsule);
        if (body.renew !== true) deps.record({ ...base, backend: null, ref: null, outcome: 'ok', code: `mission-claim-${body.action}`, ms: now() - started });
        return json({ ok: true });
      } catch { return refuse('mission-claim-unavailable', 503, capsule); }
    }

    if (url.pathname === `${BRAIN_RELAY_PATH}/batch/open`) {
      if (!spot || !deps.paid?.open || typeof body.route !== 'string' || typeof body.limit !== 'number' || !Array.isArray(body.goals)) return refuse('paid-batch-invalid', 400, capsule);
      const b = Object.values(deps.policy().backends).find(x => x.route === body.route && x.billing === 'credit');
      if (!b || !asSpot()?.backends.includes(b.id)) return refuse('paid-scope', 403, capsule);
      try {
        // A spend without a name is a fault: the row says so, and an older caller still gets its answer.
        const asker = typeof body.asker === 'string' && ASKER.test(body.asker) ? body.asker : undefined;
        const opened = deps.paid.open(peer, body.route, body.limit, body.goals, asker);
        deps.record({ ...base, backend: opened.backend, batch: opened.batch, asker: asker ?? 'unnamed', ref: null, outcome: 'ok', code: 'paid-open', ms: now() - started });
        return json(opened);
      } catch (e) { return refuse('paid-batch-refused', 403, capsule, { detail: String((e as Error)?.message ?? e) }); }
    }
    if (url.pathname === `${BRAIN_RELAY_PATH}/batch/close`) {
      if (!paid || !deps.paid?.revoke) return refuse('paid-scope', 403, capsule);
      deps.paid.revoke(paid.batch);
      deps.record({ ...base, backend: paid.backend, batch: paid.batch, asker: paid.asker ?? 'unnamed', ref: null, outcome: 'closed', code: 'paid-close', ms: now() - started });
      return json({ ok: true });
    }

    if (url.pathname === `${BRAIN_RELAY_PATH}/spot` && deps.spotNotice) {
      if (spot) {
        // Counted before the tailnet is asked, for each signal by itself: advice that is said too often never blocks the real notice.
        const signal = body.signal === 'interrupt' || body.signal === 'rebalance' || body.signal === 'test' ? body.signal : null;
        if (!spotSays || !signal) return refuse('invalid-notice', 400, capsule);
        const key = `${peer}/${signal}`, minuteAgo = started - 60_000, said = (noticesSaid.get(key) ?? []).filter(t => t > minuteAgo);
        if (said.length >= spotSays.perMin) return refuse('notice-rate', 429, capsule);
        for (const [k, at] of noticesSaid) if (at.at(-1)! <= minuteAgo) noticesSaid.delete(k);
        noticesSaid.set(key, [...said, started]);
      }
      const result = await deps.spotNotice(peer, body, request.signal, spotSays).catch(() => null);
      if (!result) return refuse('spot-drain-failed', 503, capsule);
      if (result.ok && spot) deps.record({ ...base, backend: null, ref: null, outcome: 'ok', code: `notice-${String(body.signal)}`, ms: 0 });
      return result.ok ? json(result) : refuse(result.code, result.status, capsule);
    }
    if (deps.draining?.() && !parkedLeases.has(sessionKey) && url.pathname !== `${BRAIN_RELAY_PATH}/close` && url.pathname !== PREGATE_RECEIPT_PATH)
      return refuse('draining', 503, capsule, { retryable: true });
    // one that another generation handed over is answered here: two generations never pass a turn back and forth
    const handedOver = request.headers.has('x-elanous-relay-peer');
    if (!parkedLeases.has(sessionKey) && (url.pathname === BRAIN_RELAY_PATH || (url.pathname === `${BRAIN_RELAY_PATH}/close` && conversation)) && !handedOver && deps.lookupParkedPeer) {
      const parkedPeer = deps.lookupParkedPeer(sessionKey);
      if (parkedPeer) {
        if (!parkedPeer.alive) {
          deps.onParkedLost?.(parkedPeer.pid, sessionKey);
          deps.record({ ...base, backend: null, ref: null, outcome: 'refused', code: 'lost', ms: 0 });
          return json({ error: { code: 'relay-session-lost', status: 503, retryable: true, detail: `previous relay process (pid ${parkedPeer.pid}) exited while session was parked` } }, 503);
        }
        try {
          if (deps.provePeer && !await deps.provePeer(parkedPeer)) throw new Error('that address is not the relay the peer file names');
          deps.onHandoverProxy?.(parkedPeer, sessionKey);
          const target = new URL(`${url.pathname}${url.search}`, parkedPeer.handoverUrl);
          const res = await (deps.proxyFetch ?? fetch)(target, {
            method: 'POST', signal: request.signal, redirect: 'error', timeout: false,
            headers: {
              authorization: request.headers.get('authorization') ?? '',
              'content-type': 'application/json',
              'x-elanous-relay-peer': peer,
            },
            body: parsed.raw,
          } as RequestInit);
          return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' } });
        } catch {
          if (request.signal.aborted) return refuse('aborted', 499, capsule);
          deps.onParkedLost?.(parkedPeer.pid, sessionKey);
          deps.record({ ...base, backend: null, ref: null, outcome: 'refused', code: 'lost', ms: 0 });
          return json({ error: { code: 'relay-session-lost', status: 503, retryable: true, detail: `previous relay process (pid ${parkedPeer.pid}) became unreachable` } }, 503);
        }
      }
    }
    if (url.pathname === PREGATE_PULL_PATH) {
      if (!deps.pullPregateEnvelope) return refuse('not-found', 404, capsule);
      if (!deps.policy().enabled) return refuse('disabled', 503, capsule);
      let result: Awaited<ReturnType<NonNullable<BrainRelayDeps['pullPregateEnvelope']>>>;
      try { result = await deps.pullPregateEnvelope(peer, body, request.signal); }
      catch { result = { ok: false, code: 'pregate-pull-failed', status: 502 }; }
      const detail = !result.ok && result.detail ? { detail: result.detail } : {};
      deps.record({ ...base, backend: null, ref: null, outcome: result.ok ? 'ok' : 'error',
        code: result.ok ? (result.envelope ? 'pregate-envelope-claimed' : 'pregate-pull-idle') : result.code, ms: now() - started, ...detail });
      return result.ok ? json({ envelope: result.envelope }) : json({ error: { code: result.code, ...detail } }, result.status);
    }
    if (url.pathname === PREGATE_RECEIPT_PATH) {
      if (!deps.uploadPregateReceipt) return refuse('not-found', 404, capsule);
      if (!deps.policy().enabled) return refuse('disabled', 503, capsule);
      let result: Awaited<ReturnType<NonNullable<BrainRelayDeps['uploadPregateReceipt']>>>;
      try { result = await deps.uploadPregateReceipt(peer, body, request.signal); }
      catch { result = { ok: false, code: 'pregate-receipt-failed', status: 502 }; }
      const detail = !result.ok && result.detail ? { detail: result.detail } : {};
      deps.record({ ...base, backend: null, ref: null, outcome: result.ok ? 'ok' : 'error',
        code: result.ok ? (result.already ? 'pregate-receipt-already' : 'pregate-receipt-accepted') : result.code, ms: now() - started, ...detail });
      return result.ok
        ? json({ ok: true, already: result.already, collected: result.collected, ...(result.status ? { status: result.status } : {}) })
        : json({ error: { code: result.code, ...detail } }, result.status);
    }
    if (url.pathname === `${BRAIN_RELAY_PATH}/ask`) {
      if (!deps.askDoctor) return refuse('not-found', 404, capsule);
      const result = await deps.askDoctor(peer, body, request.signal, !!spot).catch(() => ({ ok: false as const, code: 'ask-failed', status: 502 }));
      if (!result.ok) return refuse(result.code, result.status, capsule);
      deps.record({ ...base, backend: null, ref: null, outcome: 'ok', code: `ask-${result.says.source}`, ms: now() - started });
      return json(result.says);
    }
    if (url.pathname === `${BRAIN_RELAY_PATH}/ship-mission`) {
      if (!deps.shipMission) return refuse('not-found', 404, capsule);
      if (!deps.policy().enabled) return refuse('disabled', 503, capsule);
      let result: Awaited<ReturnType<NonNullable<BrainRelayDeps['shipMission']>>>;
      try { result = await deps.shipMission(peer, body, request.signal); }
      catch { result = { ok: false, code: 'shipment-failed', status: 502 }; }
      // RELAY-SHIP-STAGE-FAIL: the failed step (fetch · push · pr create) is in the audit row and the spot's answer — 12-21 five
      // «shipment-worker-failed» rows carried no reason, and the worker's stderr went only to a debug channel nothing kept.
      const detail = !result.ok && result.detail ? { detail: result.detail } : {};
      deps.record({ ...base, backend: null, ref: null, outcome: result.ok ? 'ok' : 'error',
        code: result.ok ? 'mission-shipped' : result.code, ms: now() - started, ...detail });
      return result.ok ? json({ head: result.head, url: result.url }) : json({ error: { code: result.code, ...detail } }, result.status);
    }
    if (url.pathname === RELAY_STATION_PATH) {
      if (!deps.relayStation) return refuse('not-found', 404, capsule);
      if (!deps.policy().enabled) return refuse('disabled', 503, capsule);
      let result: Awaited<ReturnType<NonNullable<BrainRelayDeps['relayStation']>>>;
      try { result = await deps.relayStation(peer, body, request.signal); }
      catch { result = { ok: false, code: 'station-failed', status: 502 }; }
      const detail = !result.ok && result.detail ? { detail: result.detail } : {};
      deps.record({ ...base, backend: null, ref: null, outcome: result.ok ? 'ok' : 'refused',
        code: result.ok ? (result.already ? 'station-already' : 'station-stored') : result.code, ms: now() - started, ...detail });
      return result.ok
        ? json({ ok: true, storedName: result.storedName, already: result.already, bytes: result.bytes })
        : json({ error: { code: result.code, ...detail } }, result.status);
    }

    if (url.pathname === `${BRAIN_RELAY_PATH}/close`) {
      // one conversation, or every conversation this capsule has parked (from this peer only)
      const prefix = relaySessionId(sessionPeer, capsule);
      const keys = conversation ? [sessionKey] : [...new Set([prefix, ...[...idleTimers.keys(), ...lastBackend.keys()].filter(k => k.startsWith(`${prefix}#`))])];
      let n = 0;
      for (const k of keys) { clearIdle(k); lastBackend.delete(k); n += deps.endSession(k, 'The capsule closed its relay session.'); releaseParked(k); }
      if (!conversation && !handedOver && deps.lookupParkedPeersByPrefix) {
        for (const peerInfo of deps.lookupParkedPeersByPrefix(prefix)) {
          if (!peerInfo.alive) continue;
          try {
            if (deps.provePeer && !await deps.provePeer(peerInfo)) continue;
            const target = new URL(`${url.pathname}${url.search}`, peerInfo.handoverUrl);
            const res = await (deps.proxyFetch ?? fetch)(target, {
              method: 'POST', signal: request.signal, redirect: 'error', timeout: false,
              headers: {
                authorization: request.headers.get('authorization') ?? '',
                'content-type': 'application/json',
                'x-elanous-relay-peer': peer,
              },
              body: parsed.raw,
            } as RequestInit);
            if (res.ok) {
              const data = await res.json().catch(() => null) as { parkedEnded?: number } | null;
              if (typeof data?.parkedEnded === 'number') n += data.parkedEnded;
            }
          } catch { /* peer gone */ }
        }
      }
      deps.record({ ...base, backend: null, ref: null, outcome: 'closed', code: 'close', ms: 0, parkedEnded: n });
      return json({ ok: true, parkedEnded: n });
    }
    if (url.pathname !== BRAIN_RELAY_PATH) return refuse('not-found', 404, capsule);

    const backendAsked = typeof body.backend === 'string' ? body.backend : '';
    const messages = body.messages;
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 2000
      || !messages.every(m => m && typeof m === 'object' && ['system', 'developer', 'user', 'assistant', 'tool'].includes((m as { role?: string }).role ?? '')))
      return refuse('invalid-request', 400, capsule);
    const asked = backendAsked;
    if (paid && paid.backend !== asked) return refuse('paid-scope', 403, capsule);
    if (paid && (!deps.policy().spotKey?.backends.includes(asked) || !deps.policy().backends[asked]?.enabled)) return refuse('paid-disabled', 503, capsule);
    if (paid && deps.policy().backends[asked]?.route !== paid.route) return refuse('paid-route-changed', 403, capsule);
    if (deps.policy().backends[asked]?.billing === 'credit' && (!paid || !deps.paid)) return refuse('paid-batch-required', 403, capsule, {}, asked);
    if (paid && deps.policy().backends[asked]?.billing !== 'credit') return refuse('paid-scope', 403, capsule);
    if (spot && !spot.backends.includes(asked)) {
      // Only reflect configured backend IDs; arbitrary request text may contain a bearer or prompt.
      const requested = Object.hasOwn(deps.policy().backends, asked) ? asked : 'unlisted';
      return refuse('spot-scope', 403, capsule, { detail: `requested backend: ${requested}; allowed backends: ${spot.backends.join(', ')}` }, requested);
    }
    if (!deps.policy().backends[asked] || !deps.refOf(asked)) {
      deps.record({ ...base, backend: asked, ref: null, outcome: 'refused', code: 'unknown-backend', ms: 0 });
      return json({ error: { code: 'unknown-backend', status: 400, retryable: false, detail: `«${asked}» is not an hq_relay backend with a catalog route` } }, 400);
    }
    const upstream = new AbortController();
    const onGone = () => upstream.abort();
    request.signal.addEventListener('abort', onGone, { once: true });
    // Review model identity is part of verdict validity, so a pinned turn takes only the asked slot.
    const policy = deps.policy();
    const pinned = !!paid || capsule.startsWith(REVIEW_RELAY_CAPSULE_PREFIX) && policy.bodySpill?.review === 'none';
    let slot: Awaited<ReturnType<RelayAdmission['admit']>> | null = null;
    let backendNow = asked;
    const refused: { id: string; why: string }[] = [];
    const nearFullDetails = new Map<string, string>();
    const auditReason = (item: { id: string; why: string }, separator = ' ') => `${item.id}${separator}${item.why}${nearFullDetails.has(item.id) ? ` (${nearFullDetails.get(item.id)})` : ''}`;
    let movedWhy: string | null = null;
    let accountWait: string | null = null;
    let routeNow: { ref: string; provider: string } | null = null;
    let pickedNow: CodexAccountPick | null = null;
    const takeAccount = (id: string): { route: { ref: string; provider: string }; picked: CodexAccountPick | null } | { wait: string } | null => {
      const current = deps.policy().backends[id];
      if (!current || (current.billing === 'credit') !== !!paid || paid && (id !== paid.backend || current.route !== policy.backends[asked]?.route)) return null;
      const route = deps.refOf(id);
      if (!route) return null;
      const picked = deps.account?.(route.provider, sessionKey) ?? null;
      if (picked && 'wait' in picked) return picked;
      return { route, picked };
    };
    // A brain outside the shared order is asked for by name: another brain never answers in its place (12-25: two Sonnet runs ended on Gemini).
    const byNameOnly = !policy.order.includes(asked);
    const askNext = (): { id: string; why: string } | null => {
      // A spot moves inside its own key only. The door is told which brains are open, not that the others were tried: counted as tried, they alone
      // reached its limit of brains for one run, and no refused turn of a spot ever moved on (12-28: 2,000 in two hours, codex at 12 of 58).
      try {
        const next = paid || spot?.backends.length === 1 || byNameOnly ? null : deps.next?.(refused, spot?.backends) ?? null;
        return next && policy.backends[next.id]?.billing !== 'credit' ? next : null;
      } catch { return null; }
    };
    let hostGroup: string | null = null;
    try { hostGroup = deps.hostGroup?.(peer) ?? null; } catch { /* unknown peers use the conservative group */ }
    if (spot) hostGroup = 'spot';
    // the conversation comes back to its parked turn: it continues on the slot it holds, where it is parked (no new admission)
    const parked = parkedLeases.get(sessionKey);
    let startId: string | null = asked;
    const lentOut = parked?.lent === true;
    let backWaitedMs = 0;
    const closedToIt = () => !!parked && (policy.backends[parked.backend]?.billing === 'credit' && !paid
      || (pinned ? parked.backend !== asked : !!spot && !spot.backends.includes(parked.backend)));
    const canGoOn = () => { const a = takeAccount(parked!.backend); return !!a && !('wait' in a); };
    if (parked && lentOut && !closedToIt() && !deps.admission.check(parked.backend, capsuleKey) && canGoOn()) {
      // It lent its seat while its tool ran: it waits for one ahead of every new body. An account that is full is told at once, below, without a seat.
      if (parked.returning) slot = { ok: false, refusal: 'capsule-busy', detail: 'this conversation is already coming back' };
      else {
        parked.returning = true;
        clearIdle(sessionKey);
        const coming = deps.admission.admit(parked.backend, capsuleKey, upstream.signal, { returning: true, deferStart: true, hostGroup });
        handOverParked(capsuleKey);
        const back = await coming;
        parked.returning = false;
        if (parkedLeases.get(sessionKey) !== parked) {
          if (back.ok) back.release();
          slot = { ok: false, refusal: 'aborted', detail: 'the conversation was closed while it waited for a seat' };
        } else if (back.ok) { parked.lent = false; parked.release = back.release; backWaitedMs = back.waitedMs; }
        else if (back.refusal === 'saturated' || back.refusal === 'capsule-busy' || back.refusal === 'aborted') { slot = back; armIdle(sessionKey, peer, capsule); }
      }
    }
    if (parked && !slot) {
      if (parked.lendTimer) clearTimeout(parked.lendTimer);
      parkedLeases.delete(sessionKey);
      deps.onParkChange?.();
      // re-checked on resume: the backend went off / cooled / its payer reached the cap (or lost its route or account) while the turn was parked
      // → the parked session ends and its slot goes back; this turn is admitted afresh below (spill · fallback as for any turn)
      const now_ = deps.admission.check(parked.backend, capsuleKey);
      const wrongBackend = closedToIt();
      const taken = !wrongBackend && !now_ ? takeAccount(parked.backend) : null;
      if (wrongBackend || now_ || !taken || 'wait' in taken) {
        parked.release?.();
        clearIdle(sessionKey);
        lastBackend.delete(sessionKey);
        const waitWhy = taken && 'wait' in taken ? taken.wait : null;
        const why = wrongBackend ? `the requested backend or key no longer opens ${parked.backend}`
          : now_?.detail ?? (waitWhy !== null ? `the conversation has no account: ${waitWhy}` : `${parked.backend} has no route now`);
        deps.endSession(sessionKey, `The parked turn ended: ${why}.`);
        if (waitWhy !== null) {
          accountWait = waitWhy;
          if (parked.backend === asked) {
            refused.push({ id: parked.backend, why: 'account-wait' });
            const next = pinned ? null : askNext();
            startId = next && (!spot || spot.backends.includes(next.id)) && !refused.some(x => x.id === next.id) && deps.refOf(next.id) ? next.id : null;
            if (startId && next) movedWhy = `${refused.map(x => `${x.id} ${x.why}`).join(' · ')} → ${next.why}`;
          }
        }
      } else {
        slot = { ok: true, release: parked.release!, waitedMs: backWaitedMs, queuedAt: null };
        backendNow = parked.backend;
        movedWhy = parked.movedWhy;
        routeNow = taken.route;
        pickedNow = taken.picked;
      }
    }
    if (!slot && pinned && startId) {
      const r = await deps.admission.admit(asked, capsuleKey, upstream.signal, { queue: false, deferStart: true, hostGroup });
      if (!r.ok) slot = r;
      else {
        const taken = takeAccount(asked);
        if (!taken) { r.release(); slot = { ok: false, refusal: 'disabled', detail: `${asked} has no route now (policy changed)` }; }
        else if ('wait' in taken) { r.release(); accountWait = taken.wait; refused.push({ id: asked, why: 'account-wait' }); }
        else { slot = r; backendNow = asked; routeNow = taken.route; pickedNow = taken.picked; }
      }
    }
    // The asked brain first. When it has no room (or no open account) the brain door is told so and names the next one; no answer = queue on the asked one.
    for (let id: string | null = startId; !slot && id;) {
      const asking = deps.admission.admit(id, capsuleKey, upstream.signal, { queue: false, behindOwn: true, deferStart: true, hostGroup });
      handOverParked(capsuleKey);
      const r = await asking;
      if (!r.ok && (r.refusal === 'capsule-busy' || r.refusal === 'aborted' || r.gaveWay)) { slot = r; break; }
      let why: string | null = r.ok ? null : r.refusal;
      if (!r.ok && r.refusal === 'near-full') nearFullDetails.set(id, r.detail);
      if (r.ok) {
        const taken = takeAccount(id);
        if (taken && !('wait' in taken)) { slot = r; backendNow = id; routeNow = taken.route; pickedNow = taken.picked; break; }
        r.release();
        if (!taken) why = 'disabled';
        else { why = 'account-wait'; accountWait = taken.wait; }
      }
      refused.push({ id, why: why! });
      const next = askNext();
      if (!next || spot && !spot.backends.includes(next.id) || refused.some(x => x.id === next.id) || !deps.refOf(next.id)) break;
      movedWhy = `${refused.map(x => auditReason(x)).join(' · ')} → ${next.why}`;
      id = next.id;
    }
    // A capsule that says it can wait is told at once that every brain is full and when to ask again; an older one queues here.
    const waits = body.waits === true;
    if (!slot && !refused.some(x => x.id === asked && x.why === 'account-wait')) {
      const r = await deps.admission.admit(asked, capsuleKey, upstream.signal, { queue: !waits, deferStart: true, hostGroup });
      if (!r.ok) slot = r;
      else {
        const taken = takeAccount(asked);
        if (!taken) { r.release(); slot = { ok: false, refusal: 'disabled', detail: `${asked} has no route now (policy changed)` }; }
        else if ('wait' in taken) { r.release(); accountWait = taken.wait; }
        else { slot = r; backendNow = asked; routeNow = taken.route; pickedNow = taken.picked; }
      }
    }
    if (spot && slot?.ok && !asSpot()?.backends.includes(backendNow)) {
      slot.release();
      request.signal.removeEventListener('abort', onGone);
      return refuse('unauthorized', 401, capsule);
    }
    if (!slot) {
      request.signal.removeEventListener('abort', onGone);
      deps.endSession(sessionKey, `The conversation has no account: ${accountWait}.`);
      deps.record({ ...base, backend: asked, asked, ref: null, outcome: 'refused', code: 'account-wait', ms: now() - started, error: accountWait! });
      return json({ error: { code: 'saturated', status: 429, retryable: pinned,
        detail: `${asked}: ${accountWait}${refused.length ? ` · tried ${refused.map(x => `${x.id}:${x.why}`).join(' ')}` : ''}`,
        ...(waits ? { retryAfterSec: policy.fullRetrySec, retryForSec: Math.max(policy.queueWaitSec, pinned ? 0 : policy.bodyFullWaitSec) } : {}) } }, 429);
    }
    if (!slot.ok) {
      request.signal.removeEventListener('abort', onGone);
      deps.record({ ...base, backend: asked, asked, ref: null, outcome: 'refused', code: slot.refusal, error: slot.detail, ...(refused.length ? { why: refused.map(x => auditReason(x, ': ')).join(' · ') } : slot.refusal === 'near-full' ? { why: `near-full (${slot.detail})` } : {}), ms: now() - started, ...(lentOut ? { lent: true as const } : {}) });
      const status = refusalStatus[slot.refusal];
      return json({ error: { code: slot.refusal, status, retryable: pinned && (status === 429 || status === 503), detail: `${slot.detail}${refused.length ? ` · tried ${refused.map(x => `${x.id}:${x.why}`).join(' ')}` : ''}`,
        ...(waits && (slot.refusal === 'saturated' || slot.refusal === 'capsule-busy' || refused.some(x => x.why === 'saturated')) ? { retryAfterSec: policy.fullRetrySec, retryForSec: Math.max(policy.queueWaitSec, pinned ? 0 : policy.bodyFullWaitSec) } : {}) } }, status);
    }
    deps.admission.confirmStarted(backendNow, capsuleKey);
    const turnId = randomUUID();
    runningTurns.set(turnId, { id: turnId, began: new Date(now()).toISOString() });
    const lease = slot;
    // the capsule came back: its parked turn continues (a refused ask above left the idle timer running — no orphan)
    clearIdle(sessionKey);
    const backend = backendNow;
    // the conversation moved to another backend than its last turn ran on: a turn parked there can never be continued — end it now
    const previous = lastBackend.get(sessionKey);
    if (previous && previous !== backend) deps.endSession(sessionKey, `The conversation moved from ${previous} to ${backend}.`);
    lastBackend.delete(sessionKey);
    const route = routeNow!;
    const picked = pickedNow && !('wait' in pickedNow) ? pickedNow : null;
    const ref = route.ref;
    const moved = { asked, ...(backend !== asked && movedWhy ? { why: movedWhy } : {}) };

    const wire = (body.options && typeof body.options === 'object' && !Array.isArray(body.options) ? body.options : {}) as Record<string, unknown>;
    // the relay policy alone says how long a turn may take: without it the ACP pool's own default (300 s) ends the answer first
    const opts: LLMOpts = { model: ref, signal: upstream.signal, sessionId: sessionKey, subscriptionOnly: true, streamTotalTimeoutMs: deps.policy().turnTimeoutSec * 1000 };
    if (Array.isArray(wire.tools) && wire.tools.length <= 200) opts.tools = wire.tools as LLMOpts['tools'];
    if (wire.toolChoice === 'auto' || wire.toolChoice === 'required' || wire.toolChoice === 'none') opts.toolChoice = wire.toolChoice;
    if (typeof wire.maxTokens === 'number' && Number.isSafeInteger(wire.maxTokens) && wire.maxTokens > 0 && wire.maxTokens <= 200_000) opts.maxTokens = wire.maxTokens;
    if (typeof wire.temperature === 'number' && wire.temperature >= 0 && wire.temperature <= 2) opts.temperature = wire.temperature;
    if (typeof wire.reasoningEffort === 'string' && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(wire.reasoningEffort)) opts.reasoningEffort = wire.reasoningEffort as LLMOpts['reasoningEffort'];

    let paidTurn: string | undefined;
    if (paid) {
      const failPaid = (code: string, status: number, detail?: string) => {
        runningTurns.delete(turnId);
        lease.release();
        request.signal.removeEventListener('abort', onGone);
        deps.endSession(sessionKey, 'The paid turn was not admitted.');
        return refuse(code, status, capsule, detail ? { detail } : {}, backend);
      };
      const renewed = asPaid();
      if (renewed?.batch !== paid.batch || renewed.backend !== paid.backend || renewed.route !== paid.route) return failPaid('unauthorized', 401);
      if (paidSettlementFailures.has(paid.batch)) return failPaid('paid-budget', 503, 'turn cost could not be recorded');
      opts.subscriptionOnly = false;
      opts.maxTokens = Math.min(opts.maxTokens ?? policy.contextTokens, policy.contextTokens);
      let reservation: Awaited<ReturnType<NonNullable<BrainRelayDeps['paid']>['reserve']>>;
      try { reservation = await deps.paid!.reserve(paid.batch, backend, messages as LLMMessage[], opts); }
      catch { reservation = { ok: false, reason: 'budget unavailable' }; }
      if (!reservation.ok) return failPaid('paid-budget', 403, reservation.reason);
      if (!reservation.turn) return failPaid('paid-budget', 503, 'budget unavailable');
      paidTurn = reservation.turn;
      const afterWait = asPaid();
      const latest = deps.policy();
      if (request.signal.aborted || afterWait?.batch !== paid.batch || afterWait.backend !== paid.backend || afterWait.route !== paid.route
        || !latest.enabled || !latest.spotKey?.backends.includes(backend) || !latest.backends[backend]?.enabled
        || latest.backends[backend]?.route !== policy.backends[backend]?.route || latest.backends[backend]?.billing !== 'credit') {
        try { deps.paid!.settle(paidTurn, null); } catch { paidSettlementFailures.add(paid.batch); }
        return failPaid('unauthorized', 401);
      }
    }

    const enc = new TextEncoder();
    const usage: LLMUsage = {};
    let toolCalls = 0;
    let account: string | null = null;
    let namedAccount = false;
    try { account = deps.accountOf?.(backend) ?? null; } catch { /* not known */ }
    const turnOver = picked ? deps.accountTurn?.(picked.account) : undefined;
    let finished = false;
    let upstreamError: string | undefined;
    let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
    const sendFrame = (frame: unknown) => { try { ctrl?.enqueue(enc.encode(`${JSON.stringify(frame)}\n`)); } catch { /* closed */ } };
    // The timeout ends the turn by itself: abort the HQ session, answer the capsule, free the slot and close the stream — it never
    // waits for a provider that ignores the abort.
    const turnTimer = setTimeout(() => {
      upstream.abort(new Error('turn-timeout'));
      sendFrame({ error: { code: 'turn-timeout', status: 504, retryable: false, detail: `turn over ${deps.policy().turnTimeoutSec} s` } });
      end('timeout', 'turn-timeout');
      try { ctrl?.close(); } catch { /* closed */ }
    }, deps.policy().turnTimeoutSec * 1000);
    (turnTimer as { unref?: () => void }).unref?.();
    // The slot is given back only when the HQ provider has really stopped (its iterator ended) — a provider that ignores the
    // abort keeps holding its slot, so the declared cap is never exceeded by a turn still running on HQ.
    let released = false;
    let keepForPark = false;
    let processFree = false;
    const release = (o?: { toOwn?: boolean }) => { if (!released) { released = true; lease.release(o); } };
    const end = (outcome: RelayOutcome, code?: string) => {
      if (finished) return false;
      finished = true;
      runningTurns.delete(turnId);
      turnOver?.(outcome === 'ok' ? { ms: now() - started - lease.waitedMs, outputTokens: usage.outputTokens } : undefined);
      clearTimeout(turnTimer);
      const costUsd = outcome === 'ok' && typeof usage.reportedCostUsd === 'number' && Number.isFinite(usage.reportedCostUsd) && usage.reportedCostUsd >= 0 ? usage.reportedCostUsd : null;
      let countedUsd: number | undefined;
      if (paidTurn) { try { const counted = deps.paid!.settle(paidTurn, costUsd, outcome === 'ok' ? { route: paid!.route, usage } : undefined); if (costUsd === null && typeof counted === 'number') countedUsd = counted; } catch { paidSettlementFailures.add(paid!.batch); outcome = 'error'; code = 'paid-settlement-failed'; } }
      // a failed / timed-out / abandoned turn leaves nothing parked for this session on HQ (its idle timer was cleared on admission)
      if (outcome !== 'ok') { lastBackend.delete(sessionKey); deps.endSession(sessionKey, `The relayed turn ended: ${code ?? outcome}.`); }
      request.signal.removeEventListener('abort', onGone);
      deps.record({ ...base, backend, ...moved, ...(paid ? { batch: paid.batch, asker: paid.asker ?? 'unnamed', route: policy.backends[backend]?.route, costUsd, ...(countedUsd === undefined ? {} : { countedUsd }) } : {}), ...(account ? { account } : {}), ...(picked?.chosen ? { accountWhy: picked.chosen } : {}), ref, outcome, ...(code ? { code } : {}), ms: now() - started, waitedMs: lease.waitedMs, ...(lentOut ? { lent: true as const } : {}),
        inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null,
        ...(usage.cacheReadInputTokens == null ? {} : { cacheReadInputTokens: usage.cacheReadInputTokens }), toolCalls, ...(upstreamError ? { error: upstreamError } : {}) });
      // a turn that ended on tool calls is parked on HQ — it is ended if the capsule does not come back in time
      if (outcome === 'ok' && toolCalls > 0) {
        lastBackend.set(sessionKey, backend);
        keepForPark = true;
        const parked = { release: release as ((o?: { toOwn?: boolean }) => void) | undefined, handOver: undefined as (() => void) | undefined, capsuleKey, backend, movedWhy: backend !== asked ? movedWhy : null, lent: false, lendTimer: undefined as ReturnType<typeof setTimeout> | undefined };
        parkedLeases.set(sessionKey, parked);
        armIdle(sessionKey, peer, capsule);
        deps.onParkChange?.();
        if (processFree && deps.policy().toolSeatLentMax > 0) {
          const lendLater = () => {
            parked.lendTimer = setTimeout(() => lend(), deps.policy().toolSeatKeepSec * 1000);
            (parked.lendTimer as { unref?: () => void }).unref?.();
          };
          const mayLend = () => [...parkedLeases.values()].filter(p => p.lent).length < deps.policy().toolSeatLentMax;
          const lend = (toOwn = false) => {
            if (parkedLeases.get(sessionKey) !== parked) return;
            if (!mayLend()) return lendLater();   // when one comes back
            parked.lent = true;
            const giveBack = parked.release;
            parked.release = undefined;
            giveBack?.({ toOwn });
              deps.onParkChange?.();
          };
          parked.handOver = () => { if (!mayLend()) return; if (parked.lendTimer) clearTimeout(parked.lendTimer); lend(true); };
          lendLater();
          handOverParked(capsuleKey);
        }
      }
      return outcome === 'ok';
    };
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        ctrl = controller;
        const send = sendFrame;
        send({ admitted: { backend, ref, waitedMs: lease.waitedMs, ...moved } });
        try {
          const provider = deps.provider(ref, route.provider, picked?.account);
          processFree = provider.processFreeBetweenTurns === true;
          if (!provider.streamChat) throw Object.assign(new Error(`${provider.name} cannot stream tool calls`), { status: 501 });
          let reply = '';
          const said = picked?.moved ? (messages as LLMMessage[]).map(({ codexReasoningItems: _sealed, ...m }) => m) : messages as LLMMessage[];
          for await (const event of provider.streamChat(said, { ...opts, onUsage: (u) => Object.assign(usage, u), onAccount: (name) => { namedAccount = true; account = route.provider === 'openai-codex' ? accountMark(name) : name; }, onResolvedAccount: (name) => { if (!namedAccount) account = accountMark(name); } }) as AsyncIterable<LLMStreamEvent>) {
            if (upstream.signal.aborted) break;
            if (event.type === 'usage') Object.assign(usage, event.usage);
            if (event.type === 'tool_call') toolCalls++;
            if (!toolCalls && event.type === 'text') reply += event.delta;
            send({ event });
          }
          if (upstream.signal.aborted) {
            end('aborted', 'capsule-gone');   // a timeout already ended the turn (end is once)
          } else {
            // Only a standalone warning with a provider reset is evidence. Ordinary quota
            // discussion and turns with tool calls must never close a payer's window.
            const at = now();
            const resetAt = !toolCalls && reply.trimStart().startsWith('⚠') && isQuotaWording(reply)
              ? parseResetAt(reply, new Date(at)) : undefined;
            if (resetAt && Date.parse(resetAt) > at) {
              if (picked && deps.accountFull) deps.accountFull(picked.account, Date.parse(resetAt)); else deps.admission.exhaust(backend, resetAt);
              upstreamError = `Provider quota exhausted until ${resetAt}`;
              send({ error: { code: 'quota', status: 429, retryable: pinned, detail: upstreamError } });
              end('error', 'quota');
              return;
            }
            if (paid && !toolCalls && !reply.trim() && !usage.outputTokens && typeof usage.reportedCostUsd !== 'number') {
              // On 12-26 an answer came with no tokens and no price, and it ended a batch that had spent one cent. The body asks once more.
              end('error', 'empty-answer');
              send(paidSettlementFailures.has(paid.batch) ? { error: { code: 'paid-settlement-failed', status: 503, retryable: false, detail: 'The turn cost could not be recorded.' } }
                : { error: { code: 'empty-answer', status: 502, retryable: true, detail: 'The vendor sent an empty answer.' } });
            } else {
              if (end('ok')) send({ done: { usage, ms: now() - started } });
              else send({ error: { code: 'paid-settlement-failed', status: 503, retryable: false, detail: 'The turn cost could not be recorded.' } });
            }
          }
        } catch (e) {
          upstreamError = redactSecretText(String((e as Error)?.message ?? e)).slice(0, 200);
          if (refusedByHeadquarters(e)) {   // the sentence is our own; the body may go to another subscription, never to a paid brain
            send({ error: { code: HQ_UNCONFIRMED, status: 503, retryable: false, detail: upstreamError } });
            end('error', HQ_UNCONFIRMED);
            return;
          }
          const limit = isLimitError(e);
          if (limit && picked && deps.accountCrowded && isMomentLimit(e)) deps.accountCrowded(picked.account, deps.policy().fullRetrySec * 1000, deps.policy().cooldownSec * 1000);
          else if (limit && picked && deps.accountFull) deps.accountFull(picked.account, now() + deps.policy().cooldownSec * 1000);
          else if (limit) deps.admission.coolDown(backend, String((e as Error)?.message ?? e).slice(0, 160));
          const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : 502;
          // only a message of our own making goes back — a vendor error text could name an account
          // Retry after a limit rechecks admission. A pinned review waits if its backend is cooling down.
          send({ error: { code: limit ? 'limit' : 'upstream-failed', status, retryable: true, detail: limit ? `${backend} answered a usage limit` : `${backend} turn failed (${status})` } });
          end(upstream.signal.aborted ? 'aborted' : 'error', limit ? 'limit' : 'upstream-failed');
        } finally {
          try { controller.close(); } catch { /* already closed */ }
          if (!keepForPark) { release(); deps.onParkChange?.(); }
        }
      },
      cancel() { upstream.abort(); end('aborted', 'capsule-gone'); },
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
  }
  return {
    handle,
    idleTimers,
    parkedKeys: () => [...parkedLeases.keys()],
    endAllParked: (reason: string) => {
      let n = 0;
      for (const [k, p] of [...parkedLeases.entries()]) {
        clearIdle(k);
        lastBackend.delete(k);
        parkedLeases.delete(k);
        if (p.lendTimer) clearTimeout(p.lendTimer);
        p.release?.();
        n += deps.endSession(k, reason);
      }
      if (n > 0) deps.onParkChange?.();
      return n;
    },
  };
}

/** Tailnet peer address check (100.64.0.0/10 · fd7a:115c:a1e0::/48 · loopback only when `allowLoopback` — tests and the sim). */
export function tailnetAddress(address: string | null | undefined, allowLoopback = false): string | null {
  if (!address) return null;
  const a = address.replace(/^::ffff:/, '');
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(a) || /^fd7a:115c:a1e0:/i.test(a)) return a;
  if (allowLoopback && (a === '127.0.0.1' || a === '::1')) return a;
  return null;
}
