// MKT-MEMBER-DISTRIBUTION-GUARD (0.4.13 P2) — YAML-driven compliance guard for member stock
// and trading-signal distribution. Fail-closed when no compliance decision ID is recorded, and
// requires the «투자 권유 아님» card header on every approved member signal card.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface MemberDistributionGuardPolicy {
  readonly version: 1;
  readonly complianceDecisionId: string | null;
  readonly decisionIdPattern: string;
  readonly requiredCardHeader: string;
  readonly failClosed: boolean;
  readonly guardedChannels: readonly string[];
  readonly guardedPayloadKinds: readonly string[];
}

export interface MemberSignalCard {
  readonly id: string;
  readonly channel: string;
  readonly payloadKind: string;
  readonly memberId: string;
  readonly header: string;
  readonly body: string;
}

export type MemberDistributionVerdict =
  | {
      readonly allowed: true;
      readonly code: 'approved' | 'not-guarded';
      readonly decisionId: string | null;
      readonly header: string;
      readonly reason: string;
    }
  | {
      readonly allowed: false;
      readonly code: 'missing-compliance-decision-id' | 'invalid-compliance-decision-id' | 'missing-disclaimer-header' | 'invalid-policy';
      readonly decisionId: string | null;
      readonly reason: string;
    };

export const DEFAULT_MKT_DISTRIBUTION_GUARD_POLICY_PATH = join(
  resolve(import.meta.dir, '../..'),
  'graphs/policies/mkt-member-distribution-guard.yaml',
);

function strList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== 'string' || !v.trim())) {
    throw new Error(`mkt-member-distribution-guard policy: ${label} must be a non-empty string list`);
  }
  return value.map((v) => v.trim());
}

/** Parse and validate graphs/policies/mkt-member-distribution-guard.yaml (fail-closed). */
export function parseMemberDistributionGuardPolicy(yamlText: string): MemberDistributionGuardPolicy {
  const raw = parseYaml(yamlText) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new Error('mkt-member-distribution-guard policy: version must be 1');
  }
  const decisionRaw = raw.compliance_decision_id;
  if (decisionRaw !== null && decisionRaw !== undefined && typeof decisionRaw !== 'string') {
    throw new Error('mkt-member-distribution-guard policy: compliance_decision_id must be string or null');
  }
  const complianceDecisionId = typeof decisionRaw === 'string' && decisionRaw.trim().length > 0
    ? decisionRaw.trim()
    : null;
  const decisionIdPattern = typeof raw.decision_id_pattern === 'string' && raw.decision_id_pattern.trim().length > 0
    ? raw.decision_id_pattern.trim()
    : '^DEC-[A-Z0-9_-]{3,40}$';
  const requiredCardHeader = typeof raw.required_card_header === 'string' && raw.required_card_header.trim().length > 0
    ? raw.required_card_header.trim()
    : '';
  if (!requiredCardHeader) {
    throw new Error('mkt-member-distribution-guard policy: required_card_header must be non-empty');
  }

  return {
    version: 1,
    complianceDecisionId,
    decisionIdPattern,
    requiredCardHeader,
    failClosed: raw.fail_closed !== false,
    guardedChannels: strList(raw.guarded_channels, 'guarded_channels'),
    guardedPayloadKinds: strList(raw.guarded_payload_kinds, 'guarded_payload_kinds'),
  };
}

export function loadMemberDistributionGuardPolicy(
  path = DEFAULT_MKT_DISTRIBUTION_GUARD_POLICY_PATH,
): MemberDistributionGuardPolicy {
  if (!existsSync(path)) {
    throw new Error(`mkt-member-distribution-guard policy missing: ${path}`);
  }
  return parseMemberDistributionGuardPolicy(readFileSync(path, 'utf8'));
}

/** Idempotently prepend the policy-required disclaimer header («투자 권유 아님») to a card. */
export function stampMemberSignalCardHeader(
  card: MemberSignalCard,
  policy: MemberDistributionGuardPolicy,
): MemberSignalCard {
  const trimmed = card.header.trim();
  if (trimmed.includes(policy.requiredCardHeader)) return card;
  const nextHeader = trimmed ? `[${policy.requiredCardHeader}] ${trimmed}` : `[${policy.requiredCardHeader}]`;
  return { ...card, header: nextHeader };
}

/** Evaluate whether a member stock/signal distribution card may pass the compliance guard. */
export function evaluateMemberDistributionGuard(
  card: MemberSignalCard,
  policy: MemberDistributionGuardPolicy | null,
): MemberDistributionVerdict {
  if (!policy) {
    return {
      allowed: false,
      code: 'invalid-policy',
      decisionId: null,
      reason: 'compliance guard policy unavailable (fail-closed)',
    };
  }

  const channelGuarded = policy.guardedChannels.includes(card.channel);
  const payloadGuarded = policy.guardedPayloadKinds.includes(card.payloadKind);
  if (!channelGuarded || !payloadGuarded) {
    return {
      allowed: true,
      code: 'not-guarded',
      decisionId: policy.complianceDecisionId,
      header: card.header,
      reason: `channel=${card.channel} payload=${card.payloadKind} outside guarded stock/signal scope`,
    };
  }

  if (!policy.complianceDecisionId) {
    return {
      allowed: false,
      code: 'missing-compliance-decision-id',
      decisionId: null,
      reason: `member distribution refused for ${card.payloadKind} on ${card.channel}: compliance_decision_id is not set in policy`,
    };
  }

  let pattern: RegExp;
  try {
    pattern = new RegExp(policy.decisionIdPattern, 'u');
  } catch {
    return {
      allowed: false,
      code: 'invalid-policy',
      decisionId: policy.complianceDecisionId,
      reason: 'invalid decision_id_pattern in compliance guard policy (fail-closed)',
    };
  }

  if (!pattern.test(policy.complianceDecisionId)) {
    return {
      allowed: false,
      code: 'invalid-compliance-decision-id',
      decisionId: policy.complianceDecisionId,
      reason: `compliance_decision_id '${policy.complianceDecisionId}' does not match ${policy.decisionIdPattern}`,
    };
  }

  if (!card.header.includes(policy.requiredCardHeader)) {
    return {
      allowed: false,
      code: 'missing-disclaimer-header',
      decisionId: policy.complianceDecisionId,
      reason: `member signal card header must include '${policy.requiredCardHeader}'`,
    };
  }

  return {
    allowed: true,
    code: 'approved',
    decisionId: policy.complianceDecisionId,
    header: card.header,
    reason: `approved under compliance decision ${policy.complianceDecisionId} with header '${policy.requiredCardHeader}'`,
  };
}
