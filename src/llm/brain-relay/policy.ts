// HQ-ACP-RELAY (대표 12-06 13:1x «HQ 경유 ACP 가 스팟을 넓히는 핵심») — the relay's policy: `hq_relay` in graphs/policies/llm/mix.yaml.
// 🔗 내부 문서 `WORKER-UNIFY` §20.
//
// One shape for every backend (대표 13:0x «claude · codex · agy · grok 모두 ACP 채널로»): a backend = a catalog route name (the model
// ref is derived — no model id literal here) ⊕ the payer whose window it burns ⊕ how many relayed turns may run at once. No backend
// has code of its own: the HQ side resolves the ref through the same `getProvider` every eln turn uses, so claude (claude-agent-acp
// v2) · agy (agy acp v1 + shim) · codex (HQ's codex subscription · the HQ account rotation) · grok (native subscription) are all
// «a provider HQ already runs», and the relay is the session layer above them.
//
// Never throws: a missing block = relay off (`enabled: false`), a bad key = an error line naming the file and key.
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { catalogRoute, loadLlmCatalog, routePayerKey, type LlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import { dirname } from 'node:path';
import { packCatalogFile } from '../../kit/resource-facts/llm-pack-reader.js';

export interface RelayBackend {
  readonly id: string;
  /** false = the guardian never changes these seats by itself */
  readonly autoscale?: boolean;
  /** catalog route name (graphs/policies/llm/catalog.yaml) — the model ref is derived from it */
  readonly route: string;
  /** Catalog billing is carried to admission so an automatic move cannot select credits. */
  readonly billing?: 'subscription' | 'credit';
  /** mix.yaml payer whose window this backend burns (pace factor 0 = at cap → refused, the capsule moves on) */
  readonly payer: string;
  /** relayed turns at once on this backend (HQ's own seats never pass through the relay — this cap is the spot share) */
  readonly maxSessions: number;
  /** optional cap per host group (e.g. { spot: 3 }) on concurrent sessions for this backend */
  readonly maxSessionsByHostGroup?: Readonly<Record<string, number>>;
  readonly enabled: boolean;
}

export interface RelayPolicy {
  readonly capacity?: { windowMin: number; step: number; minFactor: number };
  readonly paidBatchMaxUsd?: number;
  /** Paid batches one server may have open together · absent = 1 */
  readonly paidBatchesPerServer?: number;
  readonly enabled: boolean;
  /** the order a spot capsule asks backends in (the first enabled one is its brain; the next one is tried when that is refused) */
  readonly order: readonly string[];
  readonly backends: Readonly<Record<string, RelayBackend>>;
  /** how long a turn waits for a slot before the relay answers «saturated» (the capsule then falls back) */
  readonly queueWaitSec: number;
  /** every brain is full: the capsule is told at once to ask again after this long (until queue_wait_sec is over) */
  readonly fullRetrySec: number;
  /** how long a body goes on asking a full relay before it ends · 0 = as long as queue_wait_sec; a review never waits (its placement asks again) */
  readonly bodyFullWaitSec: number;
  /** Whole-answer retries after a relay cuts a subscription answer. */
  readonly bodyCutRetries: number;
  /** one relayed turn's upper bound — past it the HQ session is cancelled and the capsule falls back */
  readonly turnTimeoutSec: number;
  /** how long a turn parked on a tool call waits for the capsule's result — a preempted capsule never leaves a session on HQ longer */
  readonly toolResultWaitSec: number;
  /** how long a brain's own process on HQ may take to start: right after the relay is replaced twenty of them start at once */
  readonly brainStartSec: number;
  /** Delay before an inactive, process-free parked conversation can lend its seat. */
  readonly toolSeatKeepSec: number;
  /** Maximum conversations that may have lent a seat at once. */
  readonly toolSeatLentMax: number;
  /** a backend that answered 429 / quota is not offered for this long */
  readonly cooldownSec: number;
  /** relayed turns one capsule may hold at once (fairness between capsules) */
  readonly perCapsuleMax: number;
  /** RELAY-CODEX-PER-MEMBER: a conversation keeps its codex account past the account's line up to this percent, then it waits */
  readonly codexHoldPercent: number;
  /** RELAY-CODEX-PER-MEMBER: how long a silent conversation's codex account pin is kept */
  readonly accountBanCacheMs: number;
  readonly codexPinKeepMs: number;
  /** SLOW-ACCOUNT-GETS-FEWER: how far back an account's answers count for its speed · 0 = speed is not looked at */
  readonly codexSpeedWindowMs: number;
  readonly listenPort: number;
  /** one relayed request body's upper bound (the whole conversation travels each turn) */
  readonly maxRequestBytes: number;
  /** The conversation a relayed body may keep: at or below the smallest window of the backends, since any of them may serve the next turn. */
  readonly contextTokens: number;
  /** a paid answer is held at no fewer tokens than this, however short the ask */ readonly paidAnswerHoldTokens: number;
  /** the provider the capsule falls back to (the existing spot brain · its key arrives by `eln secret lease`) */
  readonly fallbackProvider: string;
  /** BRAIN-DOOR (대표 12-06 15:1x «모든 몸의 단일 두뇌 문»): per body kind, where its brain is the relay — `off` · `remote` (a body on a
   *  host that is not HQ) · `all` (on HQ too: an HQ process reaches the relay at its own tailnet address — no loopback door) */
  readonly bodies: Readonly<Record<string, RelayBodyMode>>;
  /** Review can disable spill. Other bodies use the relay's spill order. */
  readonly bodySpill?: Readonly<{ review?: 'none' }>;
  /** SPOT-AGY-RELAY: a rented spot thinks with its own key, on these backends only · absent = spots get no key */
  readonly spotKey?: Readonly<{ backends: readonly string[]; ttlMs: number; notice: Readonly<{ maxBytes: number; perMin: number; askMs: number; adviceMs: number }> }>;
}

/** SPOT-KEY-BACKENDS: what a spot's key may ever open (crown: agy 12-22, codex 12-23). Another subscription needs that approval first.
 *  A route paid by use is open too (CEO 12-26): it serves only a batch that names it, inside that batch's money limit. */
export const SPOT_KEY_BACKENDS: readonly string[] = ['agy', 'codex', 'claude', 'paid'];

/** What a spot's key opens now: on the key AND in the policy. HQ's door, the brain choice and the room count all ask this one. */
export function spotKeyOpens(key: { readonly backends?: readonly string[] }, policy: Pick<RelayPolicy, 'spotKey'>): string[] {
  return (key.backends ?? []).filter(id => policy.spotKey?.backends.includes(id));
}

export const REVIEW_RELAY_CAPSULE_PREFIX = 'review:';

/** Where a body kind thinks through the relay. */
export type RelayBodyMode = 'off' | 'remote' | 'all';
export const RELAY_BODY_MODES: readonly RelayBodyMode[] = ['off', 'remote', 'all'];

export const RELAY_OFF: RelayPolicy = Object.freeze({
  enabled: false, order: [], backends: {}, queueWaitSec: 60, fullRetrySec: 10, bodyFullWaitSec: 0, bodyCutRetries: 3, turnTimeoutSec: 900, toolResultWaitSec: 300, brainStartSec: 45, toolSeatKeepSec: 60, toolSeatLentMax: 16, cooldownSec: 300,
  accountBanCacheMs: 0,
  perCapsuleMax: 1, codexHoldPercent: 97, codexPinKeepMs: 24 * 3_600_000, codexSpeedWindowMs: 0, listenPort: 7841, maxRequestBytes: 8 * 1024 * 1024, contextTokens: 200_000, paidAnswerHoldTokens: 0, fallbackProvider: 'openrouter', bodies: {}, bodySpill: {},
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ID = /^[a-z][a-z0-9-]{0,31}$/;

/** Parse the `hq_relay` block of mix.yaml (the whole document is passed). */
export function parseRelayPolicy(doc: unknown, file = 'mix.yaml', catalog?: LlmCatalog): { policy: RelayPolicy; errors: string[] } {
  const errors: string[] = [];
  const raw = isObj(doc) ? doc.hq_relay : undefined;
  if (raw === undefined) return { policy: RELAY_OFF, errors };
  if (!isObj(raw)) return { policy: RELAY_OFF, errors: [`${file} hq_relay: a mapping`] };
  const n = (k: string, d: number, min: number): number => {
    const v = raw[k];
    if (v === undefined) return d;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) { errors.push(`${file} hq_relay.${k}: a number ≥ ${min}`); return d; }
    return v;
  };
  const backends: Record<string, RelayBackend> = {};
  if (!isObj(raw.backends)) errors.push(`${file} hq_relay.backends: a mapping of backend id → { route, payer, max_sessions }`);
  else for (const [id, b] of Object.entries(raw.backends)) {
    if (!ID.test(id) || !isObj(b)) { errors.push(`${file} hq_relay.backends.${id}: an id [a-z0-9-] with a mapping`); continue; }
    const route = typeof b.route === 'string' && b.route.trim() ? b.route.trim() : null;
    let payer = typeof b.payer === 'string' && b.payer.trim() ? b.payer.trim() : null;
    const max = typeof b.max_sessions === 'number' && Number.isInteger(b.max_sessions) && b.max_sessions >= 0 ? b.max_sessions : null;
    if (!route) errors.push(`${file} hq_relay.backends.${id}.route: a catalog route name`);
    if (!payer) errors.push(`${file} hq_relay.backends.${id}.payer: a mix.yaml payer`);
    if (max === null) errors.push(`${file} hq_relay.backends.${id}.max_sessions: an integer ≥ 0`);
    if (b.autoscale !== undefined && typeof b.autoscale !== 'boolean') errors.push(`${file} hq_relay.backends.${id}.autoscale: true | false`);
    let maxSessionsByHostGroup: Record<string, number> | undefined;
    if (b.max_sessions_by_host_group !== undefined) {
      if (!isObj(b.max_sessions_by_host_group)) errors.push(`${file} hq_relay.backends.${id}.max_sessions_by_host_group: expected mapping`);
      else {
        maxSessionsByHostGroup = {};
        for (const [group, cap] of Object.entries(b.max_sessions_by_host_group)) {
          if (!ID.test(group) || typeof cap !== 'number' || !Number.isInteger(cap) || cap < 0) errors.push(`${file} hq_relay.backends.${id}.max_sessions_by_host_group.${group}: an integer ≥ 0`);
          else maxSessionsByHostGroup[group] = cap;
        }
      }
    }
    let billing: RelayBackend['billing'];
    if (route && catalog) {
      try { const r = catalogRoute(route, catalog); billing = r.billing; if (r.pool) payer = routePayerKey(r); }
      catch (e) { errors.push(`${file} hq_relay.backends.${id}.pool: ${String(e)}`); continue; }
    }
    if (route && payer && max !== null) backends[id] = { id, route, payer, maxSessions: max, enabled: b.enabled !== false && max > 0, ...(billing ? { billing } : {}), ...(maxSessionsByHostGroup ? { maxSessionsByHostGroup } : {}), ...(b.autoscale === false ? { autoscale: false } : {}) };
  }
  const order = Array.isArray(raw.order) ? raw.order.filter((x): x is string => typeof x === 'string') : Object.keys(backends);
  for (const id of order) {
    if (!backends[id]) errors.push(`${file} hq_relay.order: «${id}» is not a declared backend`);
    else if (backends[id]!.billing === 'credit') errors.push(`${file} hq_relay.order: paid backend «${id}» cannot be automatic`);
  }
  const bodies: Record<string, RelayBodyMode> = {};
  const bodySpill: { review?: 'none' } = {};
  if (raw.bodies !== undefined) {
    if (!isObj(raw.bodies)) errors.push(`${file} hq_relay.bodies: a mapping of body kind → ${RELAY_BODY_MODES.join(' | ')}`);
    else for (const [kind, entry] of Object.entries(raw.bodies)) {
      const mode = isObj(entry) ? entry.mode : entry;
      if (isObj(entry) && entry.spill !== undefined) {
        if (kind !== 'review') errors.push(`${file} hq_relay.bodies.${kind}.spill: only supported for review`);
        else if (entry.spill !== 'none') errors.push(`${file} hq_relay.bodies.review.spill: none`);
      }
      if (!ID.test(kind) || !(RELAY_BODY_MODES as readonly unknown[]).includes(mode)) errors.push(`${file} hq_relay.bodies.${kind}: one of ${RELAY_BODY_MODES.join(' | ')}`);
      else {
        bodies[kind] = mode as RelayBodyMode;
        if (kind === 'review' && isObj(entry) && entry.spill === 'none') bodySpill.review = entry.spill;
      }
    }
  }
  const fallbackProvider = typeof raw.fallback_provider === 'string' && raw.fallback_provider.trim() ? raw.fallback_provider.trim() : RELAY_OFF.fallbackProvider;
  const c = raw.capacity;
  let capacity: RelayPolicy['capacity'];
  if (isObj(c) && typeof c.window_min === 'number' && Number.isInteger(c.window_min) && c.window_min > 0
    && typeof c.step === 'number' && Number.isInteger(c.step) && c.step > 0
    && typeof c.min_factor === 'number' && Number.isFinite(c.min_factor) && c.min_factor > 0) {
    capacity = { windowMin: c.window_min, step: c.step, minFactor: c.min_factor };
  } else if (c !== undefined) errors.push(`${file} hq_relay.capacity: positive integer window_min and step, positive min_factor required`);
  const k = raw.spot_key;
  let spotKey: RelayPolicy['spotKey'];
  if (k !== undefined) {
    // the operating-value ledger holds a list as «agy,codex»
    const listed = isObj(k) ? k.backends : undefined, list = typeof listed === 'string' ? listed.split(',').map(x => x.trim()).filter(Boolean) : listed;
    const ok = isObj(k) && typeof k.enabled === 'boolean' && Array.isArray(list) && list.length > 0
      && list.every(id => typeof id === 'string' && !!backends[id] && (SPOT_KEY_BACKENDS.includes(id) || backends[id]!.billing === 'credit'))
      && typeof k.ttl_min === 'number' && Number.isInteger(k.ttl_min) && k.ttl_min >= 1
      && isObj(k.notice) && [k.notice.max_bytes, k.notice.per_min, k.notice.ask_min, k.notice.advice_min].every(v => typeof v === 'number' && Number.isInteger(v) && v >= 1);
    if (!ok) errors.push(`${file} hq_relay.spot_key: { enabled, backends, ttl_min, notice: { max_bytes, per_min, ask_min, advice_min } } with declared backends out of ${SPOT_KEY_BACKENDS.join(', ')} or a paid route`);
    else if (k.enabled) spotKey = { backends: [...new Set(list as string[])], ttlMs: (k.ttl_min as number) * 60_000,
      notice: (n => ({ maxBytes: n.max_bytes!, perMin: n.per_min!, askMs: n.ask_min! * 60_000, adviceMs: n.advice_min! * 60_000 }))(k.notice as Record<string, number>) };
  }
  const policy: RelayPolicy = {
    capacity,
    ...(typeof raw.paid_batch_max_usd === 'number' && Number.isFinite(raw.paid_batch_max_usd) && raw.paid_batch_max_usd >= 0 ? { paidBatchMaxUsd: raw.paid_batch_max_usd } : {}),
    ...(Number.isSafeInteger(raw.paid_batches_per_server) && Number(raw.paid_batches_per_server) >= 1 ? { paidBatchesPerServer: Number(raw.paid_batches_per_server) } : {}),
    ...(spotKey ? { spotKey } : {}),
    enabled: raw.enabled !== false,
    order: order.filter(id => backends[id] && backends[id]!.billing !== 'credit'),
    backends,
    queueWaitSec: n('queue_wait_sec', RELAY_OFF.queueWaitSec, 0),
    fullRetrySec: n('full_retry_sec', RELAY_OFF.fullRetrySec, 1),
    bodyFullWaitSec: n('body_full_wait_sec', RELAY_OFF.bodyFullWaitSec, 0),
    bodyCutRetries: Math.floor(n('body_cut_retries', RELAY_OFF.bodyCutRetries, 0)),
    turnTimeoutSec: n('turn_timeout_sec', RELAY_OFF.turnTimeoutSec, 10),
    toolResultWaitSec: n('tool_result_wait_sec', RELAY_OFF.toolResultWaitSec, 10),
    brainStartSec: n('brain_start_sec', RELAY_OFF.brainStartSec, 1),
    toolSeatKeepSec: n('tool_seat_keep_sec', RELAY_OFF.toolSeatKeepSec, 1),
    toolSeatLentMax: n('tool_seat_lent_max', RELAY_OFF.toolSeatLentMax, 0),
    cooldownSec: n('cooldown_sec', RELAY_OFF.cooldownSec, 0),
    perCapsuleMax: n('per_capsule_max', RELAY_OFF.perCapsuleMax, 1),
    codexHoldPercent: Math.min(100, n('codex_hold_percent', RELAY_OFF.codexHoldPercent, 1)),
    accountBanCacheMs: Math.min(30, n('account_ban_cache_sec', 0, 0)) * 1000,
    codexPinKeepMs: n('codex_pin_keep_hours', RELAY_OFF.codexPinKeepMs / 3_600_000, 1) * 3_600_000,
    codexSpeedWindowMs: n('codex_speed_window_min', RELAY_OFF.codexSpeedWindowMs / 60_000, 0) * 60_000,
    listenPort: n('listen_port', RELAY_OFF.listenPort, 1),
    maxRequestBytes: Math.round(n('max_request_mb', RELAY_OFF.maxRequestBytes / (1024 * 1024), 0.1) * 1024 * 1024),
    contextTokens: Math.floor(n('context_tokens', RELAY_OFF.contextTokens, 1)),
    paidAnswerHoldTokens: Math.floor(n('paid_answer_hold_tokens', RELAY_OFF.paidAnswerHoldTokens, 0)),
    fallbackProvider,
    bodies,
    bodySpill,
  };
  return { policy, errors };
}

/** The relay policy from a mix.yaml path (never throws · unreadable = off with the reason). */
export function loadRelayPolicy(path: string, overlay?: { stateRoot?: string; now?: Date }): { policy: RelayPolicy; errors: string[] } {
  try {
    const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
    if (doc.errors.length) return { policy: RELAY_OFF, errors: [`${path}: ${doc.errors.map(e => e.message).join('; ').slice(0, 200)}`] };
    const raw = doc.toJS();
    const catalog = loadLlmCatalog(packCatalogFile(dirname(path)));
    if (!overlay) return parseRelayPolicy(raw, path, catalog);
    const { withOpsValues } = require('../../kit/ops-values/reader.js') as typeof import('../../kit/ops-values/reader.js');
    return parseRelayPolicy(withOpsValues('llm/mix.yaml', raw, overlay), path, catalog);
  } catch (e) { return { policy: RELAY_OFF, errors: [`${path}: ${String(e).slice(0, 160)}`] }; }
}

/** The relay policy of the live LLM pack (graphs/policies/llm/mix.yaml or the installed pack). */
export function liveRelayPolicy(stateRoot?: string, now?: Date): { policy: RelayPolicy; errors: string[] } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { llmMixPath } = require('../../kit/resource-facts/llm-mix.js') as typeof import('../../kit/resource-facts/llm-mix.js');
  return loadRelayPolicy(llmMixPath(), { stateRoot, now });
}

let relayWindow: { path: string; at: number; read: ReturnType<typeof loadRelayPolicy> } | undefined;
/** The conversation size of `hq:<backend>` from the live policy · null for any other ref. `tokens` null = an unknown brain, and `why`: the policy
 *  does not declare the name, or nobody can read it (which file, what is wrong). The tool loop asks each turn, so one read serves a minute. */
export function relayWindowOf(model: string | undefined): { readonly tokens: number } | { readonly tokens: null; readonly why: string } | null {
  const asked = parseHqRelayRef(model);
  if (!asked) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { llmMixPath } = require('../../kit/resource-facts/llm-mix.js') as typeof import('../../kit/resource-facts/llm-mix.js');
  const path = llmMixPath(), at = Date.now();
  if (!relayWindow || relayWindow.path !== path || at - relayWindow.at > 60_000) relayWindow = { path, at, read: loadRelayPolicy(path) };
  const { policy: { backends, contextTokens }, errors } = relayWindow.read;
  if (Object.hasOwn(backends, asked.backend)) return { tokens: contextTokens };
  return { tokens: null, why: !Object.keys(backends).length && errors.length ? errors.join(' · ') : `${path} declares no relay backend ${asked.backend}` };
}

/** Route → the model ref the HQ turn runs (an ACP route = `<cli>:<model id>` · any other = the model id). Pure over a route row. */
export function relayRefOf(route: { provider: string; channel: string; modelId: string }): string {
  return route.channel === 'acp' ? `${route.provider}:${route.modelId}` : route.modelId;
}

/** The relayed model ref of a backend through the live catalog · null when the route is unknown (named, never invented). */
export function liveRelayRef(backend: RelayBackend): { ref: string | null; provider: string | null; why: string } {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { catalogRoute } = require('../../kit/resource-facts/llm-catalog.js') as typeof import('../../kit/resource-facts/llm-catalog.js');
    const route = catalogRoute(backend.route);
    return { ref: relayRefOf(route), provider: route.provider, why: `route ${backend.route}` };
  } catch (e) { return { ref: null, provider: null, why: `route ${backend.route}: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
}

/** BRAIN-DOOR (pure): the brain a body of `kind` gets — `hq:<first enabled backend>` when the policy routes that body kind through
 *  the relay on this host (`onHq` = the body runs on the HQ host), else null with why (the body keeps its own brain resolution:
 *  local credentials · OpenRouter · the fleet payer draw). Callers also check whether the relay is serving. */
export function relayBrainFor(policy: RelayPolicy, kind: string, onHq: boolean, paceFactor: (payer: string) => number | null = () => null): { model: string | null; why: string } {
  if (!policy.enabled) return { model: null, why: 'hq_relay is off' };
  const mode = policy.bodies[kind] ?? 'off';
  if (mode === 'off') return { model: null, why: `hq_relay.bodies.${kind} is off` };
  if (mode === 'remote' && onHq) return { model: null, why: `hq_relay.bodies.${kind} = remote and this body runs on HQ` };
  const capped: string[] = [];
  const backend = policy.order.find(id => {
    const backend = policy.backends[id];
    if (!backend?.enabled) return false;
    if (relayPayerFactor(backend.payer, paceFactor) !== 0) return true;
    capped.push(backend.payer);
    return false;
  });
  return backend ? { model: `${HQ_RELAY_REF_PREFIX}${backend}`, why: `hq_relay.bodies.${kind} = ${mode} → ${backend}` } : { model: null, why: capped.length ? `no available hq_relay backend · payer at cap: ${[...new Set(capped)].join(', ')}` : 'no enabled hq_relay backend' };
}

/** The capsule-side model ref for «brain = <backend> via HQ»: `hq:<backend id>`. The capsule never names a model — HQ's policy does. */
export const HQ_RELAY_REF_PREFIX = 'hq:';
export function parseHqRelayRef(model: string | undefined): { backend: string } | null {
  if (typeof model !== 'string' || !model.startsWith(HQ_RELAY_REF_PREFIX)) return null;
  const backend = model.slice(HQ_RELAY_REF_PREFIX.length).trim();
  return ID.test(backend) ? { backend } : null;
}

/** Exact model pool wins; parent-only readers can still report a provider-wide refusal. */
export function relayPayerFactor(payer: string, read?: (payer: string) => number | null): number | null {
  return read?.(payer) ?? (payer.includes(':') ? read?.(payer.split(':')[0]!) : null) ?? null;
}

/** Free relay sessions over every backend in use. A spot is given its backend by the brain door, so all of them can take work.
 *  Left out: off, cooling down, or a payer at its cap (factor 0 — for Claude that is the 20% the subscription keeps back). */
export function relayFreeSlots(policy: RelayPolicy, rows: readonly { backend: string; running: number; max: number; queued: number; behindOwn?: number; coolingDownSec: number }[], paceFactor?: (payer: string) => number | null): number {
  if (!policy.enabled) return 0;
  return rows.reduce((sum, r) => {
    const b = policy.order.includes(r.backend) ? policy.backends[r.backend] : undefined;
    return b?.enabled && r.coolingDownSec === 0 && relayPayerFactor(b.payer, paceFactor) !== 0 ? sum + Math.max(0, r.max - r.running - (r.queued - (r.behindOwn ?? 0))) : sum;
  }, 0);
}

/** How the relay served lately, from its audit lines: turns, failures and response time. Capsule names never leave this function. */
export function relayHealth(lines: readonly string[], sinceMs: number): { turns: number; failed: number; refused: number; p50Ms: number | null; p90Ms: number | null } {
  const ms: number[] = [];
  let failed = 0, refused = 0;
  for (const line of lines) {
    let r: { at?: string; backend?: string; outcome?: string; ms?: number };
    try { r = JSON.parse(line); } catch { continue; }
    if (!r?.backend || !(Date.parse(r.at ?? '') >= sinceMs)) continue;
    if (r.outcome === 'refused') refused++;
    else if (r.outcome === 'error') failed++;
    else if (r.outcome === 'ok' && typeof r.ms === 'number') ms.push(r.ms);
  }
  ms.sort((a, b) => a - b);
  const at = (q: number) => ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]! : null;
  return { turns: ms.length + failed + refused, failed, refused, p50Ms: at(0.5), p90Ms: at(0.9) };
}
