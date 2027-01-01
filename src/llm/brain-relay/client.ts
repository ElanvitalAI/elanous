import { brainTokenPath } from '../../kit/compute-grant/worker-local.js';
// HQ-ACP-RELAY — the capsule side: `hq:<backend>` as one LLM provider (`acp:hq`). 🔗 내부 문서 `WORKER-UNIFY` §20.
//
//   ELANOUS_LLM_MODEL=hq:claude   → this capsule's brain is HQ's Claude Code session; its tools run HERE (the tool loop of this
//                                   process executes every `tool_call` in this checkout and sends the result in the next call)
//   ELANOUS_BRAIN_RELAY_URL       → http://<HQ tailnet address>:<hq_relay.listen_port>
//   ELANOUS_BRAIN_RELAY_TOKEN     → the bearer (`eln secret lease brain-relay --to <host>` — a relay token, never a vendor login)
//   ELANOUS_BRAIN_RELAY_FALLBACK_MODEL → the existing spot brain (OpenRouter GLM/gemini · its key by `eln secret lease`)
//
// A turn is buffered and handed over whole: a relay that dies mid-turn is retried once, then the turn goes to the fallback brain —
// the caller never sees half a turn twice. A refusal (saturated · payer at cap · cooling down · off) falls back at once (no retry:
// the relay already said why). Every call writes one `brain.relay` row (backend · outcome · ms · retried · fallback).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../types.js';
import { debug } from '../../debug/log.js';
import { refusedByHeadquarters } from '../../oauth/headquarters-refusal.js';
import { BRAIN_RELAY_PATH } from './server.js';
import { relayUrlHere } from './serve-facts.js';
import { parseHqRelayRef, REVIEW_RELAY_CAPSULE_PREFIX } from './policy.js';

function gateway(url?: string): boolean {
  return !!url && /^https:\/\/[^/?#]+\/v1\/spot\/brain$/.test(url);
}

export const HQ_RELAY_PROVIDER_NAME = 'acp:hq';

export interface RelayClientDeps {
  url?: () => string | undefined;
  token?: () => string | undefined;
  capsuleBase?: () => string;
  fetch?: typeof fetch;
  /** the brain a refused / failed turn goes to (default: the provider of ELANOUS_BRAIN_RELAY_FALLBACK_MODEL) */
  fallback?: () => Promise<{ provider: LLMProvider; model: string } | null>;
  /** may a turn move to a brain that is paid per use? (default: its use, llm/uses.yaml, under llm/accounts.yaml `fallback_credits`) */
  mayPay?: () => boolean;
  /** A paid batch has one named brain and may neither retry a turn nor fall back. */
  paidOnly?: boolean;
  log?: (event: string, data: Record<string, unknown>, level: 'info' | 'warn') => void;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** how long a relay that could not be reached is skipped (ms) */
  downForMs?: number;
  /** how long a turn waits for a relay that is being replaced (ms · default swapWaitMs), and between its tries */
  restartWaitMs?: number; restartPollMs?: number;
  /** one relayed turn's client-side bound (ms): past it the turn is abandoned and falls back · default = hq_relay queue_wait_sec +
   *  turn_timeout_sec + a margin, read from the checkout's mix.yaml (the relay answers a timeout itself before this fires) */
  turnTimeoutMs?: () => number;
}

export class RelayFailure extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly status: number, detail?: string,
    /** every brain was full, or this body's own seat was taken: ask again after `afterMs`, for `forMs` in all */ readonly again?: { afterMs: number; forMs: number }) { super(`brain relay ${code}${detail ? `: ${detail}` : ''}`); }
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const stop = () => { clearTimeout(t); reject(signal!.reason); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 10);
/** relay URL → until when it is skipped after an unreachable try (per relay, not process-wide) */
const relayDownUntil = new Map<string, number>();
/** RELAY-RESTART-WAIT: relays this body waited for in vain, and until when it does not wait again. */
const waitedOutUntil = new Map<string, { url: string; until: number }>();
function clearWaitedOut(url: string, now: number): void {
  for (const [key, entry] of waitedOutUntil) if (entry.url === url || entry.until <= now) waitedOutUntil.delete(key);
}
function rememberWait(key: string, url: string, now: number): void {
  for (const [k, entry] of waitedOutUntil) if (entry.until <= now) waitedOutUntil.delete(k);
  if (waitedOutUntil.size >= 1024) waitedOutUntil.delete(waitedOutUntil.keys().next().value!);
  waitedOutUntil.set(key, { url, until: now + 600_000 });
}
/** @internal tests */
export function _resetRelayClientForTest(): void { relayDownUntil.clear(); waitedOutUntil.clear(); }

/** How long one relayed turn may take, seat wait included. The relay sends nothing until a turn ends, so this is also how long it may be silent. */
export function relayTurnTimeoutMs(): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { liveRelayPolicy } = require('./policy.js') as typeof import('./policy.js');
    const p = liveRelayPolicy().policy;
    return (p.queueWaitSec + p.turnTimeoutSec + 30) * 1000;
  } catch { return 1_000 * (60 + 900 + 30); } // not-policy: the RELAY_OFF defaults (policy.ts) when no mix.yaml is readable
}

function defaultCapsuleBase(): string {
  const raw = process.env.ELANOUS_BRAIN_RELAY_CAPSULE?.trim() || `${hostname().split('.')[0]}-${process.pid}`;
  return raw.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 64) || 'capsule';
}

async function defaultFallback(): Promise<{ provider: LLMProvider; model: string } | null> {
  const model = process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL?.trim();
  if (!model || parseHqRelayRef(model)) return null;
  const { resolveDefaultProvider } = await import('../../llm.js');
  return { provider: resolveDefaultProvider(model), model };
}

/** This body's other turn holds its seat on HQ. It is waited for as long as a full relay is, by the same policy numbers. */
function busyWait(): { afterMs: number; forMs: number } | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { policy } = (require('./policy.js') as typeof import('./policy.js')).liveRelayPolicy();
    return { afterMs: policy.fullRetrySec * 1000, forMs: policy.queueWaitSec * 1000 };
  } catch { return undefined; }
}

/** How long a turn waits for a relay that is being replaced. A body with no other brain has only its work to lose: it waits as long as for a full relay. */
function swapWaitMs(alone: boolean): number {
  if (!alone) return 150_000;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return Math.max(150_000, (require('./policy.js') as typeof import('./policy.js')).liveRelayPolicy().policy.bodyFullWaitSec * 1000);
  } catch { return 150_000; }
}

/** Reads the leased copy of the relay key again (it is kept for the life of the process). */
function refreshRelayKey(): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  try { (require('../../config.js') as typeof import('../../config.js')).refreshKeyFromCache('ELANOUS_BRAIN_RELAY_TOKEN'); } catch { /* an ended lease: the old key stays refused */ }
}

/** One relayed turn, buffered. Throws RelayFailure. */
async function relayTurn(deps: Required<Pick<RelayClientDeps, 'fetch'>> & RelayClientDeps, url: string, token: string, capsule: string, conversation: string | null, backend: string,
  messages: LLMMessage[], opts: LLMOpts): Promise<{ events: LLMStreamEvent[]; ref: string | null; waitedMs: number; ran: string; why: string | null }> {
  let res: Response;
  // the caller's abort ⊕ this turn's own bound: a relay that keeps the connection but never answers cannot hold the capsule
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(new Error('client-timeout')), (deps.turnTimeoutMs ?? relayTurnTimeoutMs)());
  (timer as { unref?: () => void }).unref?.();
  const signal = opts.signal ? AbortSignal.any([opts.signal, bound.signal]) : bound.signal;
  const pinned = capsule.startsWith(REVIEW_RELAY_CAPSULE_PREFIX);
  const timedOut = () => bound.signal.aborted && !opts.signal?.aborted;
  try {
  try {
    res = await deps.fetch(gateway(url) ? new URL(url) : new URL(BRAIN_RELAY_PATH, url), {
      method: 'POST', signal, redirect: 'error', timeout: false, // Bun drops a silent connection on its own clock; this turn's bound is `signal`
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule, ...(conversation ? { conversation } : {}), backend, ...(pinned ? {} : { waits: true }), messages, options: { tools: opts.tools, toolChoice: opts.toolChoice, maxTokens: opts.maxTokens, temperature: opts.temperature, reasoningEffort: opts.reasoningEffort } }),
    } as RequestInit);
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    if (timedOut()) throw new RelayFailure('client-timeout', false, 0, 'no answer from the relay in time');
    throw new RelayFailure('unreachable', true, 0, String((e as Error)?.message ?? e).slice(0, 120));
  }
  if (res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('ndjson')) {
    let err: { code?: string; detail?: string; retryable?: boolean; retryAfterSec?: number; retryForSec?: number } = {};
    try { err = ((await res.json()) as { error?: typeof err }).error ?? {}; } catch { /* not json */ }
    throw new RelayFailure(err.code ?? `http-${res.status}`, pinned && err.retryable !== undefined
      ? err.retryable : res.status >= 500 && !['disabled', 'payer-at-cap', 'account-banned', 'cooling-down'].includes(err.code ?? ''), res.status, err.detail,
      err.retryAfterSec && err.retryForSec ? { afterMs: err.retryAfterSec * 1000, forMs: err.retryForSec * 1000 }
        : err.code === 'capsule-busy' && !pinned ? busyWait() : undefined);
  }
  const events: LLMStreamEvent[] = [];
  let ref: string | null = null; let waitedMs = 0; let ran = backend; let why: string | null = null; let done = false;
  const text = await res.text().catch((e: unknown) => {
    if (opts.signal?.aborted) throw e;
    if (timedOut()) throw new RelayFailure('client-timeout', false, 0, 'the relay stream stalled past the turn bound');
    throw new RelayFailure('stream-broken', true, 0, String(e).slice(0, 120));
  });
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let f: { admitted?: { backend?: string; ref?: string; waitedMs?: number; why?: string }; event?: LLMStreamEvent; done?: unknown; error?: { code?: string; retryable?: boolean; status?: number; detail?: string } };
    try { f = JSON.parse(line); } catch { throw new RelayFailure('stream-garbled', true, 0); }
    if (f.admitted) {
      if (pinned && f.admitted.backend !== backend) {
        throw new RelayFailure('backend-mismatch', true, 0, `review requested ${backend}`);
      }
      ref = f.admitted.ref ?? null;
      waitedMs = f.admitted.waitedMs ?? 0;
      ran = f.admitted.backend ?? backend;
      why = f.admitted.why ?? null;
    }
    if (f.event) events.push(f.event);
    if (f.error) throw new RelayFailure(f.error.code ?? 'upstream-failed', f.error.retryable === true, f.error.status ?? 502, f.error.detail);
    if (f.done) done = true;
  }
  // HQ went away mid-turn (session process died · relay restarted · connection cut): no done frame
  if (!done) throw new RelayFailure('session-lost', true, 0, 'the stream ended without a done frame');
  return { events, ref, waitedMs, ran, why };
  } finally { clearTimeout(timer); }
}

export function makeHqRelayProvider(backend: string, deps: RelayClientDeps = {}): LLMProvider {
  // the fetch is looked up per turn (not when the provider is built): `hq:<backend>` providers are cached per process by the model
  // router (acp-llm/route.ts), so a fetch bound at build time would outlive whatever transport the process uses later
  const d = { ...deps, fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => (deps.fetch ?? globalThis.fetch)(input, init)) as typeof fetch };
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((event, data, level) => debug.log('brain.relay', event, data, { level }));
  const url = () => (deps.url ?? relayUrlHere)();
  const token = (endpoint: string | undefined): string | undefined => (deps.token ?? (() => {
    if (gateway(endpoint)) {
      try { return readFileSync(brainTokenPath(), 'utf8').trim(); } catch { return undefined; }
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { keyFromCacheOrEnv } = require('../../config.js') as typeof import('../../config.js');
    return keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
  }))();
  const capsuleBase = deps.capsuleBase ?? defaultCapsuleBase;
  const fallback = deps.fallback ?? defaultFallback;
  // Router instances are cached. Scope the sticky decision to the capsule that saw the notice.
  let exhausted: { capsule: string; url: string; failure: RelayFailure } | undefined;
  const downForMs = deps.downForMs ?? 60_000;

  async function* streamChat(messages: LLMMessage[], opts: LLMOpts = {}): AsyncGenerator<LLMStreamEvent, void, unknown> {
    const started = now();
    // the capsule = this process (HQ's fairness unit) · the conversation = the parked session on HQ
    const capsule = capsuleBase();
    const pinned = capsule.startsWith(REVIEW_RELAY_CAPSULE_PREFIX);
    const conversation = opts.sessionId ? short(opts.sessionId) : null;
    const u = url(); let t: string | undefined = token(u);
    let paidOnly = deps.paidOnly === true || !!t?.startsWith('ebp_');
    if (!paidOnly) {
      try { paidOnly = (require('./policy.js') as typeof import('./policy.js')).liveRelayPolicy().policy.backends[backend]?.billing === 'credit'; }
      catch { /* unknown policy leaves existing subscription behavior */ }
    }
    // A mission's explicit capsule survives backend changes; otherwise sessions distinguish bodies in one process.
    const body = deps.capsuleBase ? capsule : opts.sessionId ?? (process.env.ELANOUS_BRAIN_RELAY_CAPSULE?.trim() ? capsule : undefined);
    const waitKey = body && u ? JSON.stringify([u, body]) : undefined;
    let cuts = 0, spare = '';
    let fallbackResult: { named: Awaited<ReturnType<typeof fallback>>; fb: Awaited<ReturnType<typeof fallback>>; paid: boolean } | undefined;
    const getFallback = async () => {
      if (fallbackResult) return fallbackResult;
      const named = await fallback().catch((e: unknown) => { spare = ` · the fallback brain cannot start: ${String((e as Error)?.message ?? e).slice(0, 200)}`; return null; });
      const { paysCredits } = await import('../../kit/resource-facts/paid-provider.js'), { mayStartPaying } = await import('../paid-use.js');
      const paid = !!named && paysCredits(named.provider.name), fb = paid && !(deps.mayPay ?? (() => mayStartPaying(opts).allowed))() ? null : named;
      return fallbackResult = { named, fb, paid };
    };
    let failure: RelayFailure | null = null;
    let retried = false, rekeyed = false, awaySince: number | undefined;
    for (;;) {
    failure = null;
    if (!u || !t) failure = new RelayFailure('not-configured', false, 0, !u ? 'ELANOUS_BRAIN_RELAY_URL is not set' : 'no brain-relay token (eln secret lease brain-relay)');
    else if (exhausted?.capsule === capsule && exhausted.url === u) failure = exhausted.failure;
    else if ((relayDownUntil.get(u) ?? 0) > now()) failure = new RelayFailure('relay-down', false, 0, `skipped ${Math.ceil(((relayDownUntil.get(u) ?? 0) - now()) / 1000)} s more after an unreachable try`);
    else {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!t) { failure = new RelayFailure('not-configured', false, 0, 'no brain-relay token (eln secret lease brain-relay)'); break; }
        try {
          const r = await relayTurn(d, u, t, capsule, conversation, backend, messages, opts);
          clearWaitedOut(u, now());
          opts.onResolvedProvider?.(HQ_RELAY_PROVIDER_NAME, r.ref ?? `hq:${backend}`);
          log('turn', { backend, ran: r.ran, ...(r.why ? { why: r.why } : {}), capsule, ref: r.ref, outcome: 'ok', ms: now() - started, waitedMs: r.waitedMs, retried, events: r.events.length,
            toolCalls: r.events.filter(e => e.type === 'tool_call').length }, r.ran === backend ? 'info' : 'warn');
          for (const e of r.events) {
            if (e.type === 'usage') opts.onUsage?.(e.usage);
            if (e.type === 'finish') opts.onFinishReason?.(e.reason);
            yield e;
          }
          return;
        } catch (e) {
          if (opts.signal?.aborted) throw e;
          failure = e instanceof RelayFailure ? e : new RelayFailure('client-error', false, 0, String((e as Error)?.message ?? e).slice(0, 120));
          if (paidOnly && failure.code === 'empty-answer' && attempt === 0) { retried = true; continue; }
          if (paidOnly) throw failure;
          if (!pinned && failure.code === 'quota') {
            exhausted = { capsule, url: u, failure };
            break;
          }
          // RELAY-KEY-RENEWED: HQ renews a spot's key every hour. A body that read the old one at its start takes the new copy and goes on. When the
          // copy is still the same, HQ is just writing the new key down: one more ask after a moment. A key that was taken back stays refused.
          if (failure.code === 'unauthorized' && !rekeyed) {
            rekeyed = retried = true;
            const before: string | undefined = t;
            // A mission names its own `token`, and that one reads the same kept copy (12-23: three missions died 8 to 64 s after a renewal).
            refreshRelayKey();
            t = token(u);
            log('rekey', { backend, capsule, renewed: t !== before }, 'warn');
            if (t === before) await (deps.sleep ?? sleep)(deps.restartPollMs ?? 3_000, opts.signal);
            attempt--;
            continue;
          }
          const left = failure.again ? failure.again.forMs - (now() - started) : 0;
          if (failure.again && left > 0) {
            // Every ask carries the whole conversation: after a minute they come more and more slowly.
            const afterMs = Math.min(failure.again.afterMs * Math.min(6, 1 + Math.floor((now() - started) / 60_000)), left);   // the last ask comes when the time is up, however slow each answer was
            log('full', { backend, capsule, why: failure.message.slice(0, 200), againInSec: afterMs / 1000, waitedMs: now() - started }, 'warn');
            await (deps.sleep ?? sleep)(afterMs, opts.signal);
            attempt--;
            continue;
          }
          if (failure.code === 'unreachable') relayDownUntil.set(u, now() + downForMs);
          if (!pinned && !gateway(u) && ['session-lost', 'stream-broken'].includes(failure.code) && !(await getFallback()).fb) {
            cuts++;
            break; // never immediately re-ask a whole cut answer
          }
          // An admission refusal leaves a review waiting for placement to retry.
          if (!failure.retryable || attempt === 1 || failure.code === 'unreachable' ||
              (pinned && ['saturated', 'payer-at-cap', 'account-banned', 'cooling-down', 'disabled'].includes(failure.code))) break;
          retried = true;
          log('retry', { backend, capsule, code: failure.code, ms: now() - started }, 'warn');
        }
      }
    }
    if (failure && (paidOnly || pinned || gateway(u) || failure.code.startsWith('paid-') || ['saturated', 'payer-at-cap', 'account-banned', 'cooling-down', 'disabled'].includes(failure.code))) {
      log('retry-wait', { backend, capsule, code: failure.code, retried, ms: now() - started }, 'warn');
      throw failure;
    }
    const spareBrain = await getFallback(), { named, paid } = spareBrain;
    const hqSaidNo = refusedByHeadquarters(failure), fb = hqSaidNo && paid ? null : spareBrain.fb;
    const cut = !fb && ['session-lost', 'stream-broken'].includes(failure?.code ?? '');
    let maxCuts = 3;
    try { maxCuts = (require('./policy.js') as typeof import('./policy.js')).liveRelayPolicy().policy.bodyCutRetries; } catch { /* RELAY_OFF */ }
    if (cut && cuts > maxCuts) throw failure!;
    // RELAY-RESTART-WAIT: a swap takes the relay away for a while. The turn asks the same relay again before it goes to another brain: on 12-23
    // 26 turns turned to a spare that had no key, and their runs ended. Counted from the first refusal, not from the start of the turn: the
    // answers a swap cuts are the long ones, and their time was already up. Quota and every other refusal go on below as before.
    // A body that waited the whole time in vain does not wait again (its next turn, or a mission's next backend on the same relay) for ten minutes, or until the relay answers.
    if (u && (cut || ['draining', 'unreachable', 'relay-down'].includes(failure?.code ?? '')) && !(waitKey && (waitedOutUntil.get(waitKey)?.until ?? 0) > now())) {
      if (awaySince === undefined) log('swap-wait', { backend, capsule, code: failure?.code, ms: now() - started }, 'warn');
      if (now() - (awaySince ??= now()) < (deps.restartWaitMs ?? swapWaitMs(!fb))) {
        relayDownUntil.delete(u); retried = true;
        await (deps.sleep ?? sleep)(deps.restartPollMs ?? 3_000, opts.signal);
        if (opts.signal?.aborted) throw failure!;
        continue;
      }
      if (waitKey) rememberWait(waitKey, u, now());
    }
    if (u && !fb) relayDownUntil.delete(u);   // it has nowhere else to go: its next turn asks the relay again
    log('fallback', { backend, capsule, code: failure?.code ?? 'unknown', paid, ...(named && !fb ? { refused: `${named.provider.name} costs credits and ${hqSaidNo ? 'headquarters only could not confirm itself' : 'this use may not start to pay'}` } : {}), detail: failure?.message.slice(0, 200), retried, to: fb ? `${fb.provider.name} ${fb.model}` : null, ms: now() - started }, 'warn');
    if (!fb && failure?.code === 'quota') throw new RelayFailure('quota', false, 429, 'brain-call-failed (quota) · no fallback brain');
    // Said only after the wait above: on 12-23 a body whose spare key had ended died in a six-second relay swap.
    if (!fb && spare && failure) throw new RelayFailure(failure.code, failure.retryable, failure.status, `${failure.message}${spare}`);
    if (!fb) throw failure ?? new RelayFailure('unknown', false, 0);
    opts.onResolvedProvider?.(fb.provider.name, fb.model);
    const road = paid ? await import('../paid-use.js') : null;
    road?.sayPaidSwitch(opts, `⚠ ${HQ_RELAY_PROVIDER_NAME} 실패(${failure?.code ?? 'unknown'}) → 유료 ${fb.provider.name}(${fb.model}) 로 이어감 — 사용한 만큼 돈이 듭니다`);
    const note = (usd: number | null): void => road?.notePaidTurn({ from: HQ_RELAY_PROVIDER_NAME, provider: fb.provider.name, model: fb.model, usd, run: opts.sessionId ?? capsule });
    if (!fb.provider.streamChat) { for await (const delta of fb.provider.chat(messages, { ...opts, model: fb.model })) yield { type: 'text', delta }; note(null); return; }
    const { watchedStream } = await import('../../llm.js');
    let told = false;
    try {
      for await (const e of watchedStream(fb.provider, messages, { ...opts, model: fb.model })) {
        if (e.type === 'usage') { told = true; note(e.usage.reportedCostUsd ?? null); }
        yield e;
      }
    } catch (e) { throw hqSaidNo && !opts.signal?.aborted ? failure : e; }   // that spare's own quota must not start a paid brain in its place
    if (!told) note(null);
    return;
    }
  }

  return {
    name: HQ_RELAY_PROVIDER_NAME,
    defaultModel: `hq:${backend}`,
    available: () => !!url() && !!token(url()),
    streamChat,
    async *chat(messages, opts) { for await (const e of streamChat(messages, opts)) if (e.type === 'text') yield e.delta; },
  };
}

/** Tell HQ this capsule is done (drain · normal exit): its parked turns end now instead of at tool_result_wait_sec. Best effort.
 *  The capsule id must be the one its turns used: `capsuleBase` (ELANOUS_BRAIN_RELAY_CAPSULE, else host-pid of THAT process) and the
 *  conversation's sessionId. Returns how many parked turns HQ ended · null = not sent (no relay configured · unreachable). */
export async function closeHqRelaySession(deps: RelayClientDeps = {}, sessionId?: string): Promise<number | null> {
  const u = (deps.url ?? relayUrlHere)();
  if (gateway(u)) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const t = (deps.token ?? (() => (require('../../config.js') as typeof import('../../config.js')).keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN')))();
  if (!u || !t) return null;
  const base = (deps.capsuleBase ?? defaultCapsuleBase)();
  try {
    const r = await (deps.fetch ?? fetch)(new URL(`${BRAIN_RELAY_PATH}/close`, u), {
      method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: base, ...(sessionId ? { conversation: short(sessionId) } : {}) }), signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    return Number(((await r.json()) as { parkedEnded?: unknown }).parkedEnded ?? 0) || 0;
  } catch { return null; }
}
