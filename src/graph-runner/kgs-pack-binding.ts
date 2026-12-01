/**
 * GRAPH-KGS-PACK-RUNNER-BINDING-FU (0.4.2 P1 · R-ARCH RFC §19b):
 * Binds allowed, fresh KGS packs and cards to graph decision/judge nodes and
 * records exact selection/exclusion provenance in BOTH the node execution
 * context and the durable run receipt (`state.packBindings` & `node.packBinding`).
 *
 * Invariants:
 *  - Stale, superseded, expired, or disallowed packs are NEVER injected into
 *    `selected` or `cards`; they are recorded under `excluded` with explicit
 *    `packId`, `version`, `cardId`, and `reason`.
 *  - Pack read failures fail closed: NO packs are injected, the decision node
 *    is NOT executed, and `status: 'read-failed'` + `error` is recorded in the
 *    run receipt and node failure.
 *  - Empty candidate lists produce an explicit, consistent `status: 'empty'`
 *    record (`selected: []`, `excluded: []`) in both node context and receipt,
 *    with zero stale pack injection.
 */
import { PACK_KINDS, packIdString, parsePackIdString, type Pack } from '../knowledge/kgs/pack.js';
import type { KgsSqliteStore } from '../knowledge/kgs/sqlite-store.js';

export interface KgsPackCandidateCard {
  readonly cardId: string;
  readonly title?: string;
  readonly body?: string;
  readonly updatedAt?: string;
  readonly selectReason?: string;
  readonly excludeReason?: string;
}

export interface KgsPackCandidate {
  /** Pack identifier (`pack:<slug>@<version>` or `<slug>@<version>`). */
  readonly packId: string;
  readonly version?: string;
  readonly stale?: boolean;
  readonly supersededBy?: string;
  readonly supersedes?: string;
  readonly expiresAt?: string;
  readonly selectReason?: string;
  readonly excludeReason?: string;
  readonly cards: readonly KgsPackCandidateCard[];
}

export interface KgsPackSelectedEntry {
  readonly packId: string;
  readonly version: string;
  readonly cardId: string;
  readonly reason: string;
}

export interface KgsPackExcludedEntry {
  readonly packId: string;
  readonly version: string;
  readonly cardId?: string;
  readonly reason: string;
}

export interface KgsPackInjectedCard {
  readonly packId: string;
  readonly version: string;
  readonly cardId: string;
  readonly reason: string;
  readonly title?: string;
  readonly body?: string;
  readonly updatedAt?: string;
}

export type KgsPackBindingStatus = 'bound' | 'empty' | 'read-failed';

export interface KgsPackBindingReceipt {
  readonly nodeId: string;
  readonly visit: number;
  readonly at: string;
  readonly allowedPacks: readonly string[];
  readonly selected: readonly KgsPackSelectedEntry[];
  readonly excluded: readonly KgsPackExcludedEntry[];
  readonly status: KgsPackBindingStatus;
  readonly error?: string;
}

export interface KgsPackNodeContext extends KgsPackBindingReceipt {
  /** Only cards from allowed, non-stale packs that passed selection. */
  readonly cards: readonly KgsPackInjectedCard[];
}

export interface KgsPackReadRequest {
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly visit: number;
  readonly allowedPacks: readonly string[];
  readonly declaredNodePacks: readonly string[];
}

export type KgsPackCardDecision =
  | { readonly allow: true; readonly reason: string }
  | { readonly allow: false; readonly reason: string };

export interface KgsPackBindingDeps {
  /** Allowed pack versions for this run (e.g. `['pack:flight-rules@2.0.0']`). */
  readonly allowedPacks?: readonly string[];
  /** Optional explicit allowlist of nodeIds to bind (in addition to judge/llm-judge/classify/prompt/packs-declaring nodes). */
  readonly nodeIds?: readonly string[];
  /** Read candidate packs from the KGS store or isolated test universe. Throwing fails closed. */
  readonly readPacks: (req: KgsPackReadRequest) => readonly KgsPackCandidate[] | Promise<readonly KgsPackCandidate[]>;
  /** Optional card-level predicate returning explicit select/exclude reason. */
  readonly evaluateCard?: (candidate: KgsPackCandidate, card: KgsPackCandidateCard, req: KgsPackReadRequest) => KgsPackCardDecision;
  /** Optional deterministic clock for freshness checks and timestamps. */
  readonly nowMs?: () => number;
}

export interface NormalizedPackRef {
  readonly canonical: string;
  readonly slug: string;
  readonly version: string;
}

/** Normalize `pack:slug@ver` or `slug@ver` (plus optional explicit version) into canonical `pack:<slug>@<version>`. */
export function normalizeKgsPackRef(rawPackId: string, explicitVersion?: string): NormalizedPackRef {
  const trimmed = rawPackId.trim();
  const parsed = parsePackIdString(trimmed);
  if (parsed) {
    return { canonical: packIdString(parsed), slug: parsed.slug, version: parsed.version };
  }
  const withoutPrefix = trimmed.startsWith('pack:') ? trimmed.slice('pack:'.length) : trimmed;
  const atIndex = withoutPrefix.lastIndexOf('@');
  if (atIndex > 0 && atIndex < withoutPrefix.length - 1) {
    const slug = withoutPrefix.slice(0, atIndex);
    const version = withoutPrefix.slice(atIndex + 1);
    return { canonical: `pack:${slug}@${version}`, slug, version };
  }
  const version = (explicitVersion ?? '').trim();
  if (version) {
    return { canonical: `pack:${withoutPrefix}@${version}`, slug: withoutPrefix, version };
  }
  return { canonical: trimmed.startsWith('pack:') ? trimmed : `pack:${trimmed}`, slug: withoutPrefix, version: '' };
}

export function extractDeclaredPacks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim());
}

/** Compute effective allowed pack list: node packs cannot widen graph/deps allowlists. */
export function computeEffectiveAllowedPacks(
  depsAllowed: readonly string[] | undefined,
  graphPacks: readonly string[] | undefined,
  nodePacks: readonly string[] | undefined,
): string[] {
  const baseSource = depsAllowed !== undefined
    ? depsAllowed
    : graphPacks !== undefined
      ? graphPacks
      : undefined;
  const base = baseSource ? [...new Set(baseSource.map(ref => normalizeKgsPackRef(ref).canonical))] : undefined;
  const nodeNormalized = nodePacks && nodePacks.length > 0
    ? [...new Set(nodePacks.map(ref => normalizeKgsPackRef(ref).canonical))]
    : undefined;

  if (base && nodeNormalized) {
    const baseSet = new Set(base);
    return nodeNormalized.filter(ref => baseSet.has(ref));
  }
  if (base) return base;
  if (nodeNormalized) return nodeNormalized;
  return [];
}

export function isKgsPackBindingTargetNode(input: {
  readonly nodeId: string;
  readonly kind: string;
  readonly capabilityName?: string;
  readonly hasPrompt: boolean;
  readonly declaredNodePacks: readonly string[];
  readonly explicitNodeIds?: readonly string[];
}): boolean {
  if (input.explicitNodeIds?.includes(input.nodeId)) return true;
  if (input.declaredNodePacks.length > 0) return true;
  if (input.kind === 'judge' || input.kind === 'classify') return true;
  if (input.capabilityName === 'llm-judge') return true;
  if (input.hasPrompt) return true;
  return false;
}

export interface ResolveKgsPackBindingResult {
  readonly ok: boolean;
  readonly receipt: KgsPackBindingReceipt;
  readonly nodeContext?: KgsPackNodeContext;
  readonly error?: string;
}

/**
 * Evaluate KGS pack candidates for a single node dispatch.
 * Fail-closed on read errors; stale/disallowed packs are excluded with explicit reasons and never injected.
 */
export async function resolveKgsPackBinding(
  deps: KgsPackBindingDeps,
  req: KgsPackReadRequest,
): Promise<ResolveKgsPackBindingResult> {
  const now = deps.nowMs ? deps.nowMs() : Date.now();
  const at = new Date(now).toISOString();
  const allowedNormalized = req.allowedPacks.map(ref => normalizeKgsPackRef(ref));
  const allowedCanonicals = allowedNormalized.map(ref => ref.canonical);
  const allowedCanonicalSet = new Set(allowedCanonicals);
  const allowedSlugs = new Set(allowedNormalized.map(ref => ref.slug));

  let rawCandidates: readonly KgsPackCandidate[];
  try {
    rawCandidates = await deps.readPacks({ ...req, allowedPacks: allowedCanonicals });
    if (!Array.isArray(rawCandidates)) {
      throw new Error('kgs pack reader returned non-array candidates');
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const receipt: KgsPackBindingReceipt = Object.freeze({
      nodeId: req.nodeId,
      visit: req.visit,
      at,
      allowedPacks: Object.freeze([...allowedCanonicals]),
      selected: Object.freeze([]),
      excluded: Object.freeze([]),
      status: 'read-failed',
      error: message,
    });
    return { ok: false, receipt, error: message };
  }

  if (rawCandidates.length === 0) {
    const receipt: KgsPackBindingReceipt = Object.freeze({
      nodeId: req.nodeId,
      visit: req.visit,
      at,
      allowedPacks: Object.freeze([...allowedCanonicals]),
      selected: Object.freeze([]),
      excluded: Object.freeze([]),
      status: 'empty',
    });
    const nodeContext: KgsPackNodeContext = Object.freeze({
      ...receipt,
      cards: Object.freeze([]),
    });
    return { ok: true, receipt, nodeContext };
  }

  // Collect any pack explicitly superseded by another non-stale candidate in the batch.
  const supersededByMap = new Map<string, string>();
  for (const candidate of rawCandidates) {
    if (candidate.stale || !candidate.supersedes) continue;
    const target = normalizeKgsPackRef(candidate.supersedes).canonical;
    const replacement = normalizeKgsPackRef(candidate.packId, candidate.version).canonical;
    supersededByMap.set(target, replacement);
  }

  const selected: KgsPackSelectedEntry[] = [];
  const excluded: KgsPackExcludedEntry[] = [];
  const cards: KgsPackInjectedCard[] = [];

  for (const candidate of rawCandidates) {
    const ref = normalizeKgsPackRef(candidate.packId, candidate.version);
    const packId = ref.canonical;
    const version = ref.version || (candidate.version ?? '');

    // 1. Staleness / expiry / supersession checks run FIRST (stale packs are never injected).
    let packExclusionReason: string | undefined;
    if (candidate.stale === true) {
      packExclusionReason = candidate.excludeReason ?? 'stale-pack';
    } else if (candidate.supersededBy) {
      packExclusionReason = candidate.excludeReason ?? `superseded-by:${normalizeKgsPackRef(candidate.supersededBy).canonical}`;
    } else if (supersededByMap.has(packId)) {
      packExclusionReason = candidate.excludeReason ?? `superseded-by:${supersededByMap.get(packId)}`;
    } else if (candidate.expiresAt) {
      const expiresMs = Date.parse(candidate.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= now) {
        packExclusionReason = candidate.excludeReason ?? 'expired-pack';
      }
    }

    // 2. Allowlist enforcement when allowedPacks is specified.
    if (!packExclusionReason && allowedCanonicalSet.size > 0 && !allowedCanonicalSet.has(packId)) {
      packExclusionReason = candidate.excludeReason
        ?? (allowedSlugs.has(ref.slug) ? 'version-not-allowed' : 'pack-not-allowed');
    }

    // 3. Explicit candidate-level exclusion reason.
    if (!packExclusionReason && candidate.excludeReason) {
      packExclusionReason = candidate.excludeReason;
    }

    if (packExclusionReason) {
      if (candidate.cards.length > 0) {
        for (const card of candidate.cards) {
          excluded.push(Object.freeze({
            packId,
            version,
            cardId: card.cardId,
            reason: card.excludeReason ?? packExclusionReason,
          }));
        }
      } else {
        excluded.push(Object.freeze({ packId, version, reason: packExclusionReason }));
      }
      continue;
    }

    if (candidate.cards.length === 0) {
      excluded.push(Object.freeze({ packId, version, reason: 'no-cards' }));
      continue;
    }

    for (const card of candidate.cards) {
      if (card.excludeReason) {
        excluded.push(Object.freeze({ packId, version, cardId: card.cardId, reason: card.excludeReason }));
        continue;
      }
      const decision: KgsPackCardDecision = deps.evaluateCard
        ? deps.evaluateCard(candidate, card, { ...req, allowedPacks: allowedCanonicals })
        : { allow: true, reason: card.selectReason ?? candidate.selectReason ?? 'allowed-pack-version' };

      if (!decision.allow) {
        excluded.push(Object.freeze({ packId, version, cardId: card.cardId, reason: decision.reason }));
        continue;
      }

      selected.push(Object.freeze({
        packId,
        version,
        cardId: card.cardId,
        reason: decision.reason,
      }));
      cards.push(Object.freeze({
        packId,
        version,
        cardId: card.cardId,
        reason: decision.reason,
        ...(card.title !== undefined ? { title: card.title } : {}),
        ...(card.body !== undefined ? { body: card.body } : {}),
        ...(card.updatedAt !== undefined ? { updatedAt: card.updatedAt } : {}),
      }));
    }
  }

  const receipt: KgsPackBindingReceipt = Object.freeze({
    nodeId: req.nodeId,
    visit: req.visit,
    at,
    allowedPacks: Object.freeze([...allowedCanonicals]),
    selected: Object.freeze(selected),
    excluded: Object.freeze(excluded),
    status: selected.length > 0 ? 'bound' : 'empty',
  });
  const nodeContext: KgsPackNodeContext = Object.freeze({
    ...receipt,
    cards: Object.freeze(cards),
  });
  return { ok: true, receipt, nodeContext };
}

/** Format selected (and ONLY selected) KGS cards for prompt-node context injection. */
export function formatKgsPacksForPrompt(context: KgsPackNodeContext): string {
  if (context.cards.length === 0) return '';
  const lines = context.cards.map(card =>
    `[${card.packId}#${card.cardId} reason=${card.reason}]${card.title ? ` ${card.title}:` : ''} ${card.body ?? ''}`.trim(),
  );
  return `\n\nAllowed KGS knowledge packs:\n${lines.join('\n')}`;
}

/** Convert an installed KGS `Pack` from `src/knowledge/kgs` into a `KgsPackCandidate`. */
export function kgsPackToCandidate(pack: Pack): KgsPackCandidate {
  return {
    packId: packIdString(pack.metadata.id),
    version: pack.metadata.id.version,
    ...(pack.metadata.supersedes ? { supersedes: packIdString(pack.metadata.supersedes) } : {}),
    cards: pack.cards.map(card => ({
      cardId: card.id,
      title: card.title,
      body: card.body,
      updatedAt: card.updatedAt,
    })),
  };
}

/** Production adapter: bind installed packs directly from a `KgsSqliteStore`. */
export function createKgsStorePackBinding(
  store: Pick<KgsSqliteStore, 'listPacksByKind'>,
  opts: {
    readonly allowedPacks?: readonly string[];
    readonly nodeIds?: readonly string[];
    readonly evaluateCard?: KgsPackBindingDeps['evaluateCard'];
    readonly nowMs?: () => number;
  } = {},
): KgsPackBindingDeps {
  return {
    ...(opts.allowedPacks !== undefined ? { allowedPacks: opts.allowedPacks } : {}),
    ...(opts.nodeIds !== undefined ? { nodeIds: opts.nodeIds } : {}),
    ...(opts.evaluateCard ? { evaluateCard: opts.evaluateCard } : {}),
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    readPacks: () => PACK_KINDS.flatMap(kind => store.listPacksByKind(kind).map(kgsPackToCandidate)),
  };
}
