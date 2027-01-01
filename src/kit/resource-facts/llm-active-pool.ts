import { catalogRoute } from './llm-catalog.js';
import { isObj, type LlmPackRaw } from './llm-pack-reader.js';

/** HANDS-ACTIVE-POOL-WIRE (0.4.3 P1): `hands.yaml active_pool` parsed for DSP hand assignment. */
export interface ActivePoolPolicy {
  readonly ttlMs?: number;
  readonly paced?: boolean;
  readonly size: number;
  readonly models: Readonly<Record<string, number>>;
  readonly spread: 'per-host' | 'any';
  readonly others: 'no-new-cell' | 'allow';
  /** HANDS-POOL-DYNAMIC: may a credits-billed brain hold live seats (`paid: allow`)? default off */
  readonly paid?: 'off' | 'allow';
  readonly modelSpecs: Readonly<Record<string, { readonly provider: string; readonly model: string }>>;
}

/** Parse `hands.yaml active_pool` + `models` table · null when `active_pool` is absent. */
export function activePoolOf(p: LlmPackRaw): ActivePoolPolicy | null {
  if (p.hands.active_pool === undefined) return null;
  const ap = isObj(p.hands.active_pool) ? p.hands.active_pool : null;
  if (!ap) throw new Error('llm pack hands.yaml: invalid active_pool');
  if (ap.paced !== undefined && typeof ap.paced !== 'boolean') throw new Error('Invalid hand pacing mode');
  const size = ap.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    throw new Error('llm pack hands.yaml: invalid active_pool.size');
  }
  const rawModels = isObj(ap.models) ? ap.models : null;
  if (!rawModels) throw new Error('llm pack hands.yaml: invalid active_pool.models');
  const models: Record<string, number> = {};
  let sum = 0;
  for (const [alias, count] of Object.entries(rawModels)) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new Error(`llm pack hands.yaml: invalid active_pool.models.${alias}`);
    }
    models[alias.trim().toLowerCase()] = count;
    sum += count;
  }
  // HANDS-POOL-DYNAMIC: models are per-brain caps — Σ ≥ size (an exhausted brain's seats shift to the others).
  if (ap.paced !== true && sum < size) {
    throw new Error(`llm pack hands.yaml: active_pool.models caps (${sum}) < size (${size})`);
  }
  const spread = ap.spread === 'per-host' ? 'per-host' : 'any';
  const others = ap.others === 'allow' ? 'allow' : 'no-new-cell';
  const paid = ap.paid === 'allow' ? 'allow' : 'off';
  const modelSpecs: Record<string, { readonly provider: string; readonly model: string }> = {};
  if (isObj(p.hands.models)) {
    for (const [alias, spec] of Object.entries(p.hands.models)) {
      if (isObj(spec) && typeof spec.provider === 'string' && typeof spec.model === 'string') {
        modelSpecs[alias.trim().toLowerCase()] = {
          provider: spec.provider.trim().toLowerCase(),
          model: spec.model.trim().toLowerCase(),
        };
      }
    }
  }
  for (const name of Array.isArray(ap.acp) ? ap.acp : []) {
    const route = catalogRoute(name);
    if (route.channel !== 'acp' || route.billing !== 'subscription') throw new Error(`Invalid ACP subscription ${name}`);
    modelSpecs[name] = { provider: route.provider, model: route.modelId };
  }
  const declared = isObj(p.hands.models) ? p.hands.models : {};
  if (ap.paced === true && Object.keys(models).some(id => !Object.hasOwn(modelSpecs, id) && !Object.hasOwn(declared, id))) {
    throw new Error('Unknown hand supply route');
  }
  if (ap.paced === true && !Object.keys(models).length) {
    for (const id of Object.keys(modelSpecs)) models[id] = size;
  }
  const ttl = ap.ttl_minutes;
  if (ap.paced === true && (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl <= 0)) {
    throw new Error('Invalid hand supply TTL');
  }
  return { ...(ap.paced === true ? { paced: true, ttlMs: Math.min(24 * 60, Number(ttl)) * 60_000 } : {}), size, models, spread, others, paid, modelSpecs };
}

export interface ActivePoolHandLike {
  readonly seat: string;
  readonly state: 'idle' | 'working' | 'no-pane';
  readonly since?: number;
  readonly judge?: boolean;
  readonly cell?: string;
  readonly runtime?: string;
  readonly model?: string;
  readonly host?: string;
  /** WORKER-UNIFY-V2 profile (§19 · graphs/policies/worker-fleet.yaml profile.brains): how the OBSERVED brain is paced —
   *  own-window = its own subscription window (ACP claude:/agy: hands on any host · any seat name) · active-pool = the eln tab cap. */
  readonly pacedBy?: 'own-window' | 'active-pool';
}

/** Resolve a hand's model string to an alias declared in `hands.yaml models:` (or lowercase token). */
export function resolveHandModelAlias(hand: Pick<ActivePoolHandLike, 'model' | 'runtime'>, pool: ActivePoolPolicy): string | null {
  const raw = (hand.model ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (Object.hasOwn(pool.models, raw) || Object.hasOwn(pool.modelSpecs, raw)) return raw;
  // Pass 1: exact match on model or provider/model (prevents `z-ai/glm-5.4` matching suffix `/glm-5.4` of `glm` before `or-glm`).
  for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    if (raw === `${spec.provider}:${spec.model}` || raw === spec.model || raw === `${spec.provider}/${spec.model}`) return alias;
  }
  // Pass 2: suffix match, preferring aliases declared in active_pool.models.
  for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    if (Object.hasOwn(pool.models, alias) && raw.endsWith(`/${spec.model}`)) return alias;
  }
  for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    if (raw.endsWith(`/${spec.model}`)) return alias;
  }
  // Pass 3: a hand still on the version before (glm-5.3 when the route moved to glm-5.4) is the same brain until its next start.
  const line = (id: string): string | null => /^(.*glm)-\d+(?:\.\d+)?$/u.exec(id)?.[1] ?? null;
  const own = line(raw);
  if (own) for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    const theirs = line(spec.model);
    if (theirs && [theirs, `${spec.provider}:${theirs}`, `${spec.provider}/${theirs}`].includes(own)) return alias;
  }
  return raw;
}

/** May a hand on this model take a new cell itself? The same names and limits the filter below reads; an unknown model may. */
export function activePoolModelAllowed(hand: Pick<ActivePoolHandLike, 'model' | 'runtime'>, pool: ActivePoolPolicy): boolean {
  const alias = resolveHandModelAlias(hand, pool);
  if (!alias) return true;
  return Object.hasOwn(pool.models, alias) ? (pool.models[alias] ?? 0) > 0 : pool.others === 'allow';
}

const isMainSubscriptionHand = (h: Pick<ActivePoolHandLike, 'seat' | 'runtime' | 'pacedBy'>): boolean => {
  const rt = (h.runtime ?? '').trim().toLowerCase();
  if (rt === 'claude-code' || rt === 'claude-hand' || rt === 'agy' || rt === 'agy-hand') return true;
  // the observed brain decides before the seat name (12-03: ACP hands HAND-17/24 on gcp3 read as grok tabs and were capped).
  if (h.pacedBy) return h.pacedBy === 'own-window';
  if (!rt && /^HAND-(?:CC|AGY)(?:$|-)/u.test(h.seat.trim().toUpperCase())) return true;
  return false;
};

const isTerraOrCodexHand = (h: Pick<ActivePoolHandLike, 'runtime' | 'model'>, alias: string | null): boolean => {
  const rt = (h.runtime ?? '').trim().toLowerCase();
  if (rt === 'codex' || rt === 'codex-hand') return true;
  const raw = (h.model ?? '').trim().toLowerCase();
  return alias === 'terra' || raw.includes('terra');
};

/**
 * HANDS-ACTIVE-POOL-WIRE (0.4.3 P1 · DSP):
 * Filters IDLE hands against `hands.yaml active_pool`:
 *   - Paced pools count every runtime. Legacy fixed pools leave own-window hands outside the cap.
 *   - Legacy pools exclude native codex CLI hands.
 *   - eln hand tabs are bounded to `active_pool.size` total and `active_pool.models[alias]` per model
 *     (e.g. grok: 2 + or-glm: 2 = 4), preferring `per-host` spread when configured.
 */
export function filterByActivePool<T extends ActivePoolHandLike>(
  hands: readonly T[],
  hints: Readonly<Record<string, { readonly seat: string }>>,
  pool: ActivePoolPolicy | null,
): { eligible: T[]; excluded: Array<{ seat: string; reason: string }> } {
  if (!pool) return { eligible: [...hands], excluded: [] };
  const hintedSeats = new Set(Object.values(hints).map((h) => h.seat.toUpperCase()));
  const usedByModel: Record<string, number> = {};
  const hostsByModel: Record<string, Set<string>> = {};
  let usedTotal = 0;

  for (const h of hands) {
    if (h.judge || h.state === 'no-pane' || (!pool.paced && isMainSubscriptionHand(h))) continue;
    const active = h.state === 'working' || Boolean(h.cell) || hintedSeats.has(h.seat.toUpperCase());
    if (!active) continue;
    const alias = resolveHandModelAlias(h, pool);
    if (alias && Object.hasOwn(pool.models, alias)) {
      usedByModel[alias] = (usedByModel[alias] ?? 0) + 1;
      usedTotal += 1;
      if (h.host) (hostsByModel[alias] ??= new Set()).add(h.host.toLowerCase());
    }
  }

  const eligible: T[] = [];
  const excluded: Array<{ seat: string; reason: string }> = [];
  const idleElnCandidates: Array<{ hand: T; alias: string }> = [];

  for (const h of hands) {
    if (h.judge || h.state !== 'idle' || h.cell || hintedSeats.has(h.seat.toUpperCase())) {
      eligible.push(h);
      continue;
    }
    if (!pool.paced && isMainSubscriptionHand(h)) {
      eligible.push(h);
      continue;
    }
    const alias = resolveHandModelAlias(h, pool);
    // 대표 12-02 17:1x «codex 테라 모델로 손탭들 세트»: an eln tab on terra takes cells when the pool names terra (uses.yaml
    // terra.hands_when: subscription — lint) · a codex CLI hand stays out (hands.yaml runtimes.pause codex-hand).
    const rtCodex = ['codex', 'codex-hand'].includes((h.runtime ?? '').trim().toLowerCase());
    if (!pool.paced && isTerraOrCodexHand(h, alias) && (rtCodex || !(alias && Object.hasOwn(pool.models, alias)))) {
      excluded.push({ seat: h.seat, reason: `active_pool: ${alias ?? h.runtime ?? 'terra'} excluded (no-new-cell)` });
      continue;
    }
    if (!alias || !Object.hasOwn(pool.models, alias) || (pool.models[alias] ?? 0) <= 0) {
      if (pool.paced || pool.others === 'no-new-cell') {
        excluded.push({ seat: h.seat, reason: `active_pool: model ${alias ?? 'unknown'} not in active_pool (${Object.keys(pool.models).join('·')})` });
        continue;
      }
      eligible.push(h);
      continue;
    }
    idleElnCandidates.push({ hand: h, alias });
  }

  const remaining = [...idleElnCandidates];
  while (remaining.length > 0) {
    remaining.sort((a, b) => {
      if (pool.spread === 'per-host') {
        const aNewHost = a.hand.host && !(hostsByModel[a.alias]?.has(a.hand.host.toLowerCase())) ? 0 : 1;
        const bNewHost = b.hand.host && !(hostsByModel[b.alias]?.has(b.hand.host.toLowerCase())) ? 0 : 1;
        if (aNewHost !== bNewHost) return aNewHost - bNewHost;
      }
      return (a.hand.since ?? Number.MAX_SAFE_INTEGER) - (b.hand.since ?? Number.MAX_SAFE_INTEGER)
        || a.hand.seat.localeCompare(b.hand.seat);
    });
    const next = remaining.shift()!;
    const cap = pool.models[next.alias] ?? 0;
    const used = usedByModel[next.alias] ?? 0;
    if (usedTotal >= pool.size || used >= cap) {
      excluded.push({ seat: next.hand.seat, reason: `active_pool: ${next.alias} cap reached (${used}/${cap} · total ${usedTotal}/${pool.size})` });
      continue;
    }
    usedByModel[next.alias] = used + 1;
    usedTotal += 1;
    if (next.hand.host) (hostsByModel[next.alias] ??= new Set()).add(next.hand.host.toLowerCase());
    eligible.push(next.hand);
  }

  return { eligible, excluded };
}
