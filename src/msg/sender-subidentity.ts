import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type OpInboxSubidentityMode = 'primary_only' | 'subidentity_only' | 'all';

export interface MsgSenderSubidentityPolicy {
  schema: number;
  separator: string;
  maxParentSeatLength: number;
  maxSubidentityLength: number;
  allowedSubidentityKinds: string[];
  defaultOpInboxView: OpInboxSubidentityMode;
  neverSuppressKinds: string[];
  neverSuppressPriorities: string[];
}

export interface ParsedSenderIdentity {
  raw: string;
  canonical: string;
  parentSeat: string;
  subidentity: string | null;
  subidentityKind: string | null;
  isPrimaryTab: boolean;
}

export interface InboxMessageLike {
  id?: string | number;
  from: string;
  kind?: string | null;
  priority?: string | null;
}

export interface InboxSubidentityFilter {
  mode?: OpInboxSubidentityMode;
  parentSeat?: string;
  subidentity?: string;
  subidentityKind?: string;
}

export interface AnnotatedInboxMessage<T extends InboxMessageLike> {
  message: T;
  sender: ParsedSenderIdentity;
  safetyBypass: boolean;
}

export interface InboxSubidentityFilterSummary {
  total: number;
  visibleCount: number;
  filteredOutCount: number;
  primaryTabCount: number;
  subidentityCount: number;
  safetyBypassCount: number;
  byParentSeat: Record<string, { primary: number; subidentity: number }>;
}

export interface InboxSubidentityFilterResult<T extends InboxMessageLike> {
  mode: OpInboxSubidentityMode;
  visible: AnnotatedInboxMessage<T>[];
  filteredOut: AnnotatedInboxMessage<T>[];
  summary: InboxSubidentityFilterSummary;
  canonicalDigest: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/msg-sender-subidentity.yaml',
);

const PARENT_SEAT_RE = /^[A-Z][A-Z0-9_-]*$/;
const SUBIDENTITY_RE = /^[a-z0-9][a-z0-9._-]*$/;
const VALID_VIEWS = new Set<OpInboxSubidentityMode>(['primary_only', 'subidentity_only', 'all']);

export function loadMsgSenderSubidentityPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): MsgSenderSubidentityPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<MsgSenderSubidentityPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid msg-sender-subidentity policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    typeof parsed.separator !== 'string' ||
    !parsed.separator ||
    typeof parsed.maxParentSeatLength !== 'number' ||
    typeof parsed.maxSubidentityLength !== 'number' ||
    !Array.isArray(parsed.allowedSubidentityKinds) ||
    !VALID_VIEWS.has(parsed.defaultOpInboxView as OpInboxSubidentityMode) ||
    !Array.isArray(parsed.neverSuppressKinds) ||
    !Array.isArray(parsed.neverSuppressPriorities)
  ) {
    throw new Error(`Malformed msg-sender-subidentity policy at ${policyPath}`);
  }
  return {
    schema: parsed.schema,
    separator: parsed.separator,
    maxParentSeatLength: parsed.maxParentSeatLength,
    maxSubidentityLength: parsed.maxSubidentityLength,
    allowedSubidentityKinds: parsed.allowedSubidentityKinds.map((v) => String(v).toLowerCase()),
    defaultOpInboxView: parsed.defaultOpInboxView as OpInboxSubidentityMode,
    neverSuppressKinds: parsed.neverSuppressKinds.map((v) => String(v).toLowerCase()),
    neverSuppressPriorities: parsed.neverSuppressPriorities.map((v) => String(v).toUpperCase()),
  };
}

export function parseSenderSubidentity(
  rawSender: string,
  options?: { policy?: MsgSenderSubidentityPolicy },
): ParsedSenderIdentity {
  const policy = options?.policy ?? loadMsgSenderSubidentityPolicy();
  const trimmed = rawSender.trim();
  if (!trimmed) {
    throw new Error('Sender identity must be non-empty');
  }

  const parts = trimmed.split(policy.separator);
  const [rawParent, rawSub, extra] = parts;
  if (!rawParent || extra !== undefined) {
    throw new Error(`Invalid sender identity format "${rawSender}"`);
  }

  const parentSeat = rawParent.trim().toUpperCase();
  if (!PARENT_SEAT_RE.test(parentSeat) || parentSeat.length > policy.maxParentSeatLength) {
    throw new Error(`Invalid parent seat "${rawParent}" in sender "${rawSender}"`);
  }

  if (rawSub === undefined) {
    return {
      raw: rawSender,
      canonical: parentSeat,
      parentSeat,
      subidentity: null,
      subidentityKind: null,
      isPrimaryTab: true,
    };
  }

  const subidentity = rawSub.trim().toLowerCase();
  if (
    !subidentity ||
    !SUBIDENTITY_RE.test(subidentity) ||
    subidentity.length > policy.maxSubidentityLength
  ) {
    throw new Error(`Invalid sub-identity "${rawSub}" in sender "${rawSender}"`);
  }

  const kindPrefix = subidentity.split(/[-_.]/)[0] ?? '';
  const subidentityKind = policy.allowedSubidentityKinds.includes(kindPrefix)
    ? kindPrefix
    : 'custom';

  return {
    raw: rawSender,
    canonical: `${parentSeat}${policy.separator}${subidentity}`,
    parentSeat,
    subidentity,
    subidentityKind,
    isPrimaryTab: false,
  };
}

export function formatSenderSubidentity(
  parentSeat: string,
  subidentity?: string | null,
  options?: { policy?: MsgSenderSubidentityPolicy },
): string {
  const policy = options?.policy ?? loadMsgSenderSubidentityPolicy();
  const cleanSub = subidentity?.trim();
  const combined = cleanSub ? `${parentSeat.trim()}${policy.separator}${cleanSub}` : parentSeat.trim();
  return parseSenderSubidentity(combined, { policy }).canonical;
}

export function normalizePostSender(
  input: { from: string; subidentity?: string | null },
  options?: { policy?: MsgSenderSubidentityPolicy },
): ParsedSenderIdentity {
  const policy = options?.policy ?? loadMsgSenderSubidentityPolicy();
  const base = parseSenderSubidentity(input.from, { policy });
  const explicitSub = input.subidentity?.trim().toLowerCase() || null;

  if (explicitSub && base.subidentity && explicitSub !== base.subidentity) {
    throw new Error(
      `Conflicting sub-identities: from="${base.canonical}" vs subidentity="${explicitSub}"`,
    );
  }

  if (explicitSub && !base.subidentity) {
    return parseSenderSubidentity(`${base.parentSeat}${policy.separator}${explicitSub}`, { policy });
  }
  return base;
}

export function isDistinctFromPrimaryTab(
  rawSender: string,
  options?: { policy?: MsgSenderSubidentityPolicy },
): boolean {
  return !parseSenderSubidentity(rawSender, options).isPrimaryTab;
}

export function isSamePrimarySeat(
  senderA: string,
  senderB: string,
  options?: { policy?: MsgSenderSubidentityPolicy },
): boolean {
  const a = parseSenderSubidentity(senderA, options);
  const b = parseSenderSubidentity(senderB, options);
  return a.parentSeat === b.parentSeat;
}

export function filterInboxBySenderSubidentity<T extends InboxMessageLike>(
  messages: readonly T[],
  filter: InboxSubidentityFilter = {},
  options?: { policy?: MsgSenderSubidentityPolicy },
): InboxSubidentityFilterResult<T> {
  const policy = options?.policy ?? loadMsgSenderSubidentityPolicy();
  const mode = filter.mode ?? policy.defaultOpInboxView;
  const targetParent = filter.parentSeat?.trim().toUpperCase() || null;
  const targetSub = filter.subidentity?.trim().toLowerCase() || null;
  const targetKind = filter.subidentityKind?.trim().toLowerCase() || null;

  const neverKindSet = new Set(policy.neverSuppressKinds);
  const neverPrioritySet = new Set(policy.neverSuppressPriorities);

  const visible: AnnotatedInboxMessage<T>[] = [];
  const filteredOut: AnnotatedInboxMessage<T>[] = [];
  const byParentSeat: Record<string, { primary: number; subidentity: number }> = {};

  let primaryTabCount = 0;
  let subidentityCount = 0;
  let safetyBypassCount = 0;

  for (const message of messages) {
    const sender = parseSenderSubidentity(message.from, { policy });
    const bucket = byParentSeat[sender.parentSeat] ?? { primary: 0, subidentity: 0 };
    if (sender.isPrimaryTab) {
      primaryTabCount += 1;
      bucket.primary += 1;
    } else {
      subidentityCount += 1;
      bucket.subidentity += 1;
    }
    byParentSeat[sender.parentSeat] = bucket;

    const kindNorm = message.kind?.trim().toLowerCase() ?? '';
    const prioNorm = message.priority?.trim().toUpperCase() ?? '';
    const isCritical = neverKindSet.has(kindNorm) || neverPrioritySet.has(prioNorm);

    const matchesScope =
      (!targetParent || sender.parentSeat === targetParent) &&
      (!targetSub || sender.subidentity === targetSub) &&
      (!targetKind || sender.subidentityKind === targetKind);

    let keep = false;
    let safetyBypass = false;

    if (matchesScope) {
      if (mode === 'all') {
        keep = true;
      } else if (mode === 'primary_only') {
        if (sender.isPrimaryTab) {
          keep = true;
        } else if (isCritical) {
          keep = true;
          safetyBypass = true;
          safetyBypassCount += 1;
        }
      } else if (mode === 'subidentity_only') {
        keep = !sender.isPrimaryTab;
      }
    }

    const entry: AnnotatedInboxMessage<T> = { message, sender, safetyBypass };
    if (keep) visible.push(entry);
    else filteredOut.push(entry);
  }

  const sortedByParent: Record<string, { primary: number; subidentity: number }> = {};
  for (const key of Object.keys(byParentSeat).sort((a, b) => a.localeCompare(b))) {
    sortedByParent[key] = byParentSeat[key]!;
  }

  const summary: InboxSubidentityFilterSummary = {
    total: messages.length,
    visibleCount: visible.length,
    filteredOutCount: filteredOut.length,
    primaryTabCount,
    subidentityCount,
    safetyBypassCount,
    byParentSeat: sortedByParent,
  };

  const canonicalDigest = createHash('sha256')
    .update(
      JSON.stringify({
        mode,
        visibleSenders: visible.map((v) => ({ from: v.sender.canonical, safetyBypass: v.safetyBypass })),
        filteredOutSenders: filteredOut.map((f) => f.sender.canonical),
        summary,
      }),
    )
    .digest('hex');

  return {
    mode,
    visible,
    filteredOut,
    summary,
    canonicalDigest,
  };
}
