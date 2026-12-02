/**
 * FU-WEBCHAT-LEGACY-SESSION-OWNER — Fail-closed retroactive `ownerMemberId` backfill
 * for pre-#39431 webchat sessions in Nexus `index.json`.
 *
 * Only legacy webchat/pwa sessions with unambiguous, verifiable ownership proof
 * (`webchat-turn-ledger` or `relay-audit-record`) receive `ownerMemberId`.
 * Unprovable, conflicting, non-webchat (CLI/telegram/harness), or already-owned
 * sessions are never mutated and remain fail-closed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { listSessions, sessionRoot, updateSessionMeta, type SessionMeta } from '../../session/index.js';
import { isMemberSessionId } from './webchat-session-owner.js';

export type LegacyOwnershipProofKind = 'webchat-turn-ledger' | 'relay-audit-record';

export interface WebchatLegacySessionOwnerPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly requireUnownedSession: boolean;
  readonly requireValidMemberSessionId: boolean;
  readonly allowedLegacySources: readonly string[];
  readonly requireUnambiguousSingleMemberProof: boolean;
  readonly allowedProofKinds: readonly LegacyOwnershipProofKind[];
  readonly neverOverwriteExistingOwner: boolean;
  readonly preserveFailClosedOnMissingOrConflictingProof: boolean;
}

export const WEBCHAT_LEGACY_SESSION_OWNER_POLICY_PATH = resolve(
  import.meta.dir,
  '../../..',
  'graphs/policies/webchat-legacy-session-owner.yaml',
);

export function loadWebchatLegacySessionOwnerPolicy(
  policyPath = WEBCHAT_LEGACY_SESSION_OWNER_POLICY_PATH,
): WebchatLegacySessionOwnerPolicy {
  if (!existsSync(policyPath)) {
    throw new Error(`webchat-legacy-session-owner policy missing: ${policyPath}`);
  }
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    schema?: unknown;
    policy_id?: unknown;
    rules?: Record<string, unknown>;
  } | null;
  if (!raw || typeof raw !== 'object' || !raw.rules || typeof raw.rules !== 'object') {
    throw new Error(`webchat-legacy-session-owner policy invalid: ${policyPath}`);
  }
  const rules = raw.rules;
  const bool = (key: string): boolean => rules[key] === true;
  const strList = (key: string): string[] =>
    Array.isArray(rules[key])
      ? (rules[key] as unknown[]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policy_id === 'string' ? raw.policy_id : 'webchat-legacy-session-owner',
    requireUnownedSession: bool('require_unowned_session'),
    requireValidMemberSessionId: bool('require_valid_member_session_id'),
    allowedLegacySources: strList('allowed_legacy_sources'),
    requireUnambiguousSingleMemberProof: bool('require_unambiguous_single_member_proof'),
    allowedProofKinds: strList('allowed_proof_kinds') as LegacyOwnershipProofKind[],
    neverOverwriteExistingOwner: bool('never_overwrite_existing_owner'),
    preserveFailClosedOnMissingOrConflictingProof: bool('preserve_fail_closed_on_missing_or_conflicting_proof'),
  };
}

export interface LegacySessionOwnershipProof {
  readonly sessionId: string;
  readonly memberId: string;
  readonly proofKind: LegacyOwnershipProofKind;
  readonly evidenceRef: string;
  readonly recordedAt?: string;
}

export interface BackfilledLegacySession {
  readonly sessionId: string;
  readonly ownerMemberId: string;
  readonly proofKinds: readonly LegacyOwnershipProofKind[];
  readonly evidenceRefs: readonly string[];
}

export interface SkippedLegacySession {
  readonly sessionId: string;
  readonly reason: 'already-owned' | 'invalid-session-id' | 'non-webchat-source';
}

export interface UnprovableLegacySession {
  readonly sessionId: string;
  readonly reason: 'no-ownership-proof' | 'conflicting-member-proofs';
  readonly candidateMemberCount: number;
}

export interface LegacySessionBackfillReport {
  readonly policyId: string;
  readonly dryRun: boolean;
  readonly backfilled: readonly BackfilledLegacySession[];
  readonly skipped: readonly SkippedLegacySession[];
  readonly unprovable: readonly UnprovableLegacySession[];
}

function isAllowedLegacyWebchatSession(meta: SessionMeta, allowedSources: ReadonlySet<string>): boolean {
  const src = (meta.source ?? '').toLowerCase();
  const origin = (meta.origin ?? '').toLowerCase();
  return (src !== '' && allowedSources.has(src)) || (origin !== '' && allowedSources.has(origin));
}

/**
 * Retroactively record `ownerMemberId` in `index.json` ONLY for legacy webchat sessions
 * backed by an unambiguous ownership proof (turn ledger or relay audit record).
 */
export function backfillLegacyWebchatSessionOwners(
  proofs: readonly LegacySessionOwnershipProof[],
  opts: {
    readonly root?: string;
    readonly dryRun?: boolean;
    readonly policy?: WebchatLegacySessionOwnerPolicy;
  } = {},
): LegacySessionBackfillReport {
  const policy = opts.policy ?? loadWebchatLegacySessionOwnerPolicy();
  const root = opts.root ?? sessionRoot();
  const dryRun = opts.dryRun === true;
  const allowedSources = new Set(policy.allowedLegacySources.map((s) => s.toLowerCase()));
  const allowedKinds = new Set<string>(policy.allowedProofKinds);

  const proofsBySession = new Map<string, LegacySessionOwnershipProof[]>();
  for (const proof of proofs) {
    if (!proof || typeof proof.sessionId !== 'string' || typeof proof.memberId !== 'string') continue;
    const sessionId = proof.sessionId.trim();
    const memberId = proof.memberId.trim();
    const evidenceRef = typeof proof.evidenceRef === 'string' ? proof.evidenceRef.trim() : '';
    if (!sessionId || !memberId || !evidenceRef) continue;
    if (!allowedKinds.has(proof.proofKind)) continue;
    if (policy.requireValidMemberSessionId && !isMemberSessionId(sessionId)) continue;
    const bucket = proofsBySession.get(sessionId);
    if (bucket) bucket.push({ ...proof, sessionId, memberId, evidenceRef });
    else proofsBySession.set(sessionId, [{ ...proof, sessionId, memberId, evidenceRef }]);
  }

  const backfilled: BackfilledLegacySession[] = [];
  const skipped: SkippedLegacySession[] = [];
  const unprovable: UnprovableLegacySession[] = [];

  for (const meta of listSessions({}, root)) {
    if (meta.ownerMemberId && (policy.requireUnownedSession || policy.neverOverwriteExistingOwner)) {
      skipped.push({ sessionId: meta.id, reason: 'already-owned' });
      continue;
    }
    if (policy.requireValidMemberSessionId && !isMemberSessionId(meta.id)) {
      skipped.push({ sessionId: meta.id, reason: 'invalid-session-id' });
      continue;
    }
    if (!isAllowedLegacyWebchatSession(meta, allowedSources)) {
      skipped.push({ sessionId: meta.id, reason: 'non-webchat-source' });
      continue;
    }

    const matched = proofsBySession.get(meta.id) ?? [];
    const distinctMembers = [...new Set(matched.map((p) => p.memberId))];
    if (distinctMembers.length === 0) {
      unprovable.push({ sessionId: meta.id, reason: 'no-ownership-proof', candidateMemberCount: 0 });
      continue;
    }
    if (policy.requireUnambiguousSingleMemberProof && distinctMembers.length > 1) {
      unprovable.push({
        sessionId: meta.id,
        reason: 'conflicting-member-proofs',
        candidateMemberCount: distinctMembers.length,
      });
      continue;
    }

    const ownerMemberId = distinctMembers[0]!;
    let applied = dryRun;
    if (!dryRun) {
      const updated = updateSessionMeta(meta.id, (current) => {
        if (current.ownerMemberId && policy.neverOverwriteExistingOwner) return;
        current.ownerMemberId = ownerMemberId;
      }, root);
      applied = !!updated && updated.ownerMemberId === ownerMemberId;
    }
    if (applied) {
      backfilled.push({
        sessionId: meta.id,
        ownerMemberId,
        proofKinds: [...new Set(matched.map((p) => p.proofKind))],
        evidenceRefs: [...new Set(matched.map((p) => p.evidenceRef))],
      });
    } else {
      skipped.push({ sessionId: meta.id, reason: 'already-owned' });
    }
  }

  return {
    policyId: policy.policyId,
    dryRun,
    backfilled,
    skipped,
    unprovable,
  };
}
