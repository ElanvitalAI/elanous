/**
 * BUS-EVENT-SOURCED-MEMORY (0.4.6 · P0):
 * Bus = append-only event ledger; Memory = deterministic bi-temporal projection.
 *
 * - Projection rules live strictly in YAML (`graphs/policies/bus-memory-projection.yaml`).
 * - Replaying the same bus slice produces byte-for-byte identical canonical JSON & SHA-256.
 * - Reading/acking bus entries never removes projected memory («읽음» ≠ «사라짐»).
 * - Authorized replacement events (`supersedes:<id>`, `replaces:<id>`, or `conflictsWith` on
 *   allowed event types from authorized senders or the original card's author) shorten the prior
 *   card's `validTo` to the replacement event's timestamp and stamp `supersededBy` without
 *   deleting history. Arbitrary `bus:<id>` refs and unauthorized senders never invalidate.
 * - Seat digests surface only fresh bus events + changed projections since the seat's ack cursor.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { BUS_TYPES, type BusItem, type BusType } from './bus.js';

export const BUS_MEMORY_PROJECTION_POLICY_REL = 'graphs/policies/bus-memory-projection.yaml';

export type ProjectedCardKind = 'directive' | 'commitment' | 'seat-fact';
export type ProjectedCardScope = 'seat' | 'space' | 'global';

export interface BusProjectionRule {
  readonly eventType: BusType;
  readonly cardKind: ProjectedCardKind;
  readonly scope: ProjectedCardScope;
  readonly expiryH: number;
  readonly trackCommitment: boolean;
  readonly pinned: boolean;
}

export interface BusReplacementPolicy {
  readonly eventTypes: readonly BusType[];
  readonly refPrefixes: readonly string[];
  readonly allowConflictsWith: boolean;
  readonly authorizedSenders: readonly string[];
}

export interface BusProjectionDigestPolicy {
  readonly includeChangedProjections: boolean;
  readonly maxProjectionLines: number;
}

export interface BusMemoryProjectionPolicy {
  readonly version: 1;
  readonly rules: Readonly<Partial<Record<BusType, BusProjectionRule>>>;
  readonly replacement: BusReplacementPolicy;
  readonly digest: BusProjectionDigestPolicy;
}

export interface ProjectedCommitment {
  readonly owner: string;
  readonly due: string | null;
  readonly doneWhen: string | null;
  readonly status: 'active' | 'superseded' | 'expired';
}

export interface ProjectedMemoryCard {
  readonly cardId: string;
  readonly eventId: string;
  readonly eventType: BusType;
  readonly cardKind: ProjectedCardKind;
  readonly scope: ProjectedCardScope;
  readonly seat: string;
  readonly from: string;
  readonly body: string;
  readonly refs: readonly string[];
  readonly pinned: boolean;
  /** Transaction time axis: when the bus recorded the event. */
  readonly recordedAt: string;
  /** Valid time axis start: when the projected fact became valid. */
  readonly validFrom: string;
  /** Valid time axis end: expiry or replacement timestamp (shortened on supersede). */
  readonly validTo: string;
  readonly supersededBy: string | null;
  readonly invalidatedAt: string | null;
  readonly commitment: ProjectedCommitment | null;
}

export interface BusMemoryProjection {
  readonly asOf: string;
  readonly cards: readonly ProjectedMemoryCard[];
  readonly activeCards: readonly ProjectedMemoryCard[];
  readonly directiveCards: readonly ProjectedMemoryCard[];
  readonly invalidatedCards: readonly ProjectedMemoryCard[];
  readonly commitments: readonly ProjectedMemoryCard[];
  readonly rejectedInvalidations: readonly { readonly byEventId: string; readonly targetId: string; readonly reason: string }[];
  readonly canonicalJson: string;
  readonly sha256: string;
}

export interface ProjectionDelta {
  readonly added: readonly ProjectedMemoryCard[];
  readonly invalidated: readonly ProjectedMemoryCard[];
}

export const busMemoryProjectionPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, BUS_MEMORY_PROJECTION_POLICY_REL);

const VALID_BUS_TYPES = new Set<string>(BUS_TYPES);
const VALID_CARD_KINDS = new Set<string>(['directive', 'commitment', 'seat-fact']);
const VALID_SCOPES = new Set<string>(['seat', 'space', 'global']);

/** Strict fail-closed parser for `graphs/policies/bus-memory-projection.yaml`. */
export function parseBusMemoryProjectionPolicy(yamlText: string): BusMemoryProjectionPolicy {
  const doc = (parseYaml(yamlText) ?? {}) as Record<string, unknown>;
  if (doc.version !== 1) throw new Error('bus-memory-projection policy: version must be 1');

  const rawRules = doc.rules;
  if (!rawRules || typeof rawRules !== 'object' || Array.isArray(rawRules)) {
    throw new Error('bus-memory-projection policy: rules must be a non-empty map');
  }
  const rules: Partial<Record<BusType, BusProjectionRule>> = {};
  for (const [key, rawRule] of Object.entries(rawRules as Record<string, unknown>)) {
    if (!VALID_BUS_TYPES.has(key)) throw new Error(`bus-memory-projection policy: unknown bus type ${key}`);
    const r = (rawRule ?? {}) as Record<string, unknown>;
    if (typeof r.card_kind !== 'string' || !VALID_CARD_KINDS.has(r.card_kind)) {
      throw new Error(`bus-memory-projection policy: invalid card_kind on ${key}`);
    }
    if (typeof r.scope !== 'string' || !VALID_SCOPES.has(r.scope)) {
      throw new Error(`bus-memory-projection policy: invalid scope on ${key}`);
    }
    if (typeof r.expiry_h !== 'number' || !Number.isFinite(r.expiry_h) || r.expiry_h <= 0) {
      throw new Error(`bus-memory-projection policy: expiry_h must be > 0 on ${key}`);
    }
    if (typeof r.track_commitment !== 'boolean' || typeof r.pinned !== 'boolean') {
      throw new Error(`bus-memory-projection policy: track_commitment and pinned must be boolean on ${key}`);
    }
    rules[key as BusType] = {
      eventType: key as BusType,
      cardKind: r.card_kind as ProjectedCardKind,
      scope: r.scope as ProjectedCardScope,
      expiryH: r.expiry_h,
      trackCommitment: r.track_commitment,
      pinned: r.pinned,
    };
  }
  if (Object.keys(rules).length === 0) throw new Error('bus-memory-projection policy: rules map is empty');

  const rep = (doc.replacement ?? {}) as Record<string, unknown>;
  const eventTypes = rep.event_types;
  const refPrefixes = rep.ref_prefixes;
  const authorizedSenders = rep.authorized_senders;
  if (!Array.isArray(eventTypes) || !eventTypes.length || !eventTypes.every((t) => typeof t === 'string' && VALID_BUS_TYPES.has(t))) {
    throw new Error('bus-memory-projection policy: replacement.event_types must be a non-empty list of bus types');
  }
  if (!Array.isArray(refPrefixes) || !refPrefixes.length || !refPrefixes.every((p) => typeof p === 'string' && p.trim().length > 0)) {
    throw new Error('bus-memory-projection policy: replacement.ref_prefixes must be a non-empty string list');
  }
  if (typeof rep.allow_conflicts_with !== 'boolean') {
    throw new Error('bus-memory-projection policy: replacement.allow_conflicts_with must be boolean');
  }
  if (!Array.isArray(authorizedSenders) || !authorizedSenders.length || !authorizedSenders.every((s) => typeof s === 'string' && s.trim().length > 0)) {
    throw new Error('bus-memory-projection policy: replacement.authorized_senders must be a non-empty string list');
  }

  const dig = (doc.digest ?? {}) as Record<string, unknown>;
  if (typeof dig.include_changed_projections !== 'boolean') {
    throw new Error('bus-memory-projection policy: digest.include_changed_projections must be boolean');
  }
  if (typeof dig.max_projection_lines !== 'number' || !Number.isInteger(dig.max_projection_lines) || dig.max_projection_lines < 1) {
    throw new Error('bus-memory-projection policy: digest.max_projection_lines must be an integer >= 1');
  }

  return {
    version: 1,
    rules,
    replacement: {
      eventTypes: eventTypes as BusType[],
      refPrefixes: refPrefixes.map((p) => p.trim().toLowerCase()),
      allowConflictsWith: rep.allow_conflicts_with,
      authorizedSenders: authorizedSenders.map((s) => s.trim().toUpperCase()),
    },
    digest: {
      includeChangedProjections: dig.include_changed_projections,
      maxProjectionLines: dig.max_projection_lines,
    },
  };
}

export function loadBusMemoryProjectionPolicy(root = resolve(import.meta.dir, '../..')): BusMemoryProjectionPolicy {
  return parseBusMemoryProjectionPolicy(readFileSync(busMemoryProjectionPolicyPath(root), 'utf8'));
}

const up = (s: string): string => s.trim().toUpperCase();

function resolveTargetSeat(item: BusItem): string {
  if (item.owner?.trim()) return up(item.owner);
  for (const ref of item.refs) {
    if (ref.toLowerCase().startsWith('seat:')) {
      const target = ref.slice(5).trim();
      if (target) return up(target);
    }
  }
  return up(item.from);
}

function extractReplacementTargets(item: BusItem, policy: BusMemoryProjectionPolicy): string[] {
  const targets = new Set<string>();
  for (const ref of item.refs) {
    const lower = ref.toLowerCase();
    for (const prefix of policy.replacement.refPrefixes) {
      if (lower.startsWith(prefix)) {
        const target = ref.slice(prefix.length).trim();
        if (target) targets.add(target);
      }
    }
  }
  if (policy.replacement.allowConflictsWith && item.conflictsWith?.trim()) {
    targets.add(item.conflictsWith.trim());
  }
  return [...targets].sort();
}

/** Bi-temporal validity check: valid at `atIso` on both transaction (`recordedAt`) and valid (`[validFrom, validTo)`) axes. */
export function isCardValidAt(card: ProjectedMemoryCard, atIso: string): boolean {
  const atMs = Date.parse(atIso);
  const recMs = Date.parse(card.recordedAt);
  const fromMs = Date.parse(card.validFrom);
  const toMs = Date.parse(card.validTo);
  if (!Number.isFinite(atMs) || !Number.isFinite(recMs) || !Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return false;
  }
  return recMs <= atMs && fromMs <= atMs && atMs < toMs;
}

/**
 * Pure deterministic bi-temporal projection of bus events into memory cards.
 * Replaying the same bus slice always produces byte-for-byte identical `canonicalJson` and `sha256`.
 */
export function projectBusMemory(
  items: readonly BusItem[],
  policy: BusMemoryProjectionPolicy,
  opts: { readonly asOf?: string } = {},
): BusMemoryProjection {
  const ordered = items
    .filter((i) => i.type !== 'rollup')
    .slice()
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const latestIso = ordered.length > 0 ? ordered[ordered.length - 1]!.at : new Date(0).toISOString();
  const asOf = opts.asOf ?? latestIso;
  const asOfMs = Date.parse(asOf);

  const byEventId = new Map<string, ProjectedMemoryCard>();
  const byCardId = new Map<string, ProjectedMemoryCard>();
  const rejectedInvalidations: Array<{ readonly byEventId: string; readonly targetId: string; readonly reason: string }> = [];
  const authSenders = new Set(policy.replacement.authorizedSenders);
  const repEventTypes = new Set<string>(policy.replacement.eventTypes);

  for (const item of ordered) {
    const eventType = item.type as BusType;
    const rule = policy.rules[eventType];

    // 1. Authorized replacement events invalidate explicitly named prior cards (valid_to = replacement.at).
    if (repEventTypes.has(eventType)) {
      const targets = extractReplacementTargets(item, policy);
      for (const targetRef of targets) {
        const prior = byEventId.get(targetRef) ?? byCardId.get(targetRef);
        if (!prior) continue;
        const sender = up(item.from);
        const authorized = authSenders.has(sender) || sender === prior.from;
        if (!authorized) {
          rejectedInvalidations.push({ byEventId: item.id, targetId: prior.eventId, reason: `unauthorized-sender:${sender}` });
          continue;
        }
        if (prior.supersededBy !== null) continue;
        const nextValidTo = Date.parse(item.at) < Date.parse(prior.validTo) ? item.at : prior.validTo;
        const invalidated: ProjectedMemoryCard = {
          ...prior,
          pinned: false,
          validTo: nextValidTo,
          supersededBy: item.id,
          invalidatedAt: item.at,
          commitment: prior.commitment ? { ...prior.commitment, status: 'superseded' } : null,
        };
        byEventId.set(prior.eventId, invalidated);
        byCardId.set(prior.cardId, invalidated);
      }
    }

    // 2. Project new card if rule applies to this event type.
    if (!rule) continue;
    const recordedMs = Date.parse(item.at);
    const validToIso = new Date((Number.isFinite(recordedMs) ? recordedMs : 0) + rule.expiryH * 3_600_000).toISOString();
    const seat = resolveTargetSeat(item);
    const cardId = `proj-${item.id}`;
    const card: ProjectedMemoryCard = {
      cardId,
      eventId: item.id,
      eventType,
      cardKind: rule.cardKind,
      scope: rule.scope,
      seat,
      from: up(item.from),
      body: item.body,
      refs: [...item.refs],
      pinned: rule.pinned,
      recordedAt: item.at,
      validFrom: item.at,
      validTo: validToIso,
      supersededBy: null,
      invalidatedAt: null,
      commitment: rule.trackCommitment
        ? {
          owner: item.owner ? up(item.owner) : seat,
          due: item.due ?? null,
          doneWhen: item.doneWhen ?? null,
          status: 'active',
        }
        : null,
    };
    byEventId.set(item.id, card);
    byCardId.set(cardId, card);
  }

  // Finalize commitment expiry status relative to asOf without mutating validTo.
  const cards: ProjectedMemoryCard[] = [...byEventId.values()]
    .map((c) => {
      if (c.commitment && c.commitment.status === 'active' && Date.parse(c.validTo) <= asOfMs) {
        return { ...c, commitment: { ...c.commitment, status: 'expired' as const } };
      }
      return c;
    })
    .sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0));

  const activeCards = cards.filter((c) => c.supersededBy === null && isCardValidAt(c, asOf));
  const directiveCards = cards.filter((c) => c.cardKind === 'directive');
  const invalidatedCards = cards.filter((c) => c.supersededBy !== null);
  const commitments = cards.filter((c) => c.commitment !== null && c.commitment.status === 'active');

  const canonicalPayload = {
    version: policy.version,
    asOf,
    cards,
    rejectedInvalidations,
  };
  const canonicalJson = `${JSON.stringify(canonicalPayload, null, 2)}\n`;
  const sha256 = createHash('sha256').update(canonicalJson, 'utf8').digest('hex');

  return {
    asOf,
    cards,
    activeCards,
    directiveCards,
    invalidatedCards,
    commitments,
    rejectedInvalidations,
    canonicalJson,
    sha256,
  };
}

/**
 * Compute ONLY the projection changes (added / invalidated cards) introduced after `cursor`
 * for a given seat, so seat digests carry fresh events + changed projections without re-sending
 * unchanged memory cards.
 */
export function diffProjectionSince(
  items: readonly BusItem[],
  cursor: string | null,
  policy: BusMemoryProjectionPolicy,
  seat: string,
  opts: { readonly coordinator?: boolean; readonly asOf?: string } = {},
): ProjectionDelta {
  const beforeItems = cursor === null ? [] : items.filter((i) => i.id <= cursor);
  const before = projectBusMemory(beforeItems, policy, { asOf: opts.asOf });
  const after = projectBusMemory(items, policy, { asOf: opts.asOf });

  const targetSeat = up(seat);
  const visible = (card: ProjectedMemoryCard): boolean =>
    Boolean(opts.coordinator) || card.seat === targetSeat || card.scope === 'global';

  const beforeMap = new Map(before.cards.map((c) => [c.cardId, c]));
  const added: ProjectedMemoryCard[] = [];
  const invalidated: ProjectedMemoryCard[] = [];

  for (const card of after.cards) {
    if (!visible(card)) continue;
    const prev = beforeMap.get(card.cardId);
    if (!prev) {
      if (card.supersededBy === null) added.push(card);
      else invalidated.push(card);
      continue;
    }
    if (prev.supersededBy === null && card.supersededBy !== null) {
      invalidated.push(card);
    }
  }

  return { added, invalidated };
}
