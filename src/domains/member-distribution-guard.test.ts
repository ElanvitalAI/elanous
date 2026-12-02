// MKT-MEMBER-DISTRIBUTION-GUARD (0.4.13 P2) — tests YAML compliance guard policy,
// fail-closed refusal without compliance decision ID, «투자 권유 아님» header enforcement,
// and approval with a valid compliance decision ID.
import { describe, expect, test } from 'bun:test';
import {
  evaluateMemberDistributionGuard,
  loadMemberDistributionGuardPolicy,
  parseMemberDistributionGuardPolicy,
  stampMemberSignalCardHeader,
  type MemberSignalCard,
} from './member-distribution-guard.js';

const BASE_CARD: MemberSignalCard = {
  id: 'card-001',
  channel: 'member-card',
  payloadKind: 'trade-signal',
  memberId: 'member-alpha',
  header: '반도체 섹터 모멘텀 업데이트',
  body: '거시 지표 및 수급 요약 리포트',
};

describe('MKT-MEMBER-DISTRIBUTION-GUARD — compliance decision ID & «투자 권유 아님» header', () => {
  test('shipped YAML policy defaults to compliance_decision_id: null and refuses member signal distribution with clear reason', () => {
    const policy = loadMemberDistributionGuardPolicy();
    expect(policy.complianceDecisionId).toBeNull();
    expect(policy.requiredCardHeader).toBe('투자 권유 아님');
    expect(policy.failClosed).toBe(true);

    const stamped = stampMemberSignalCardHeader(BASE_CARD, policy);
    const verdict = evaluateMemberDistributionGuard(stamped, policy);
    expect(verdict.allowed).toBe(false);
    expect(verdict.code).toBe('missing-compliance-decision-id');
    expect(verdict.reason).toContain('compliance_decision_id');
  });

  test('valid compliance decision ID approves when «투자 권유 아님» header is present, and refuses when header is missing', () => {
    const basePolicy = loadMemberDistributionGuardPolicy();
    const approvedPolicy = {
      ...basePolicy,
      complianceDecisionId: 'DEC-COMPLIANCE-MKT-001',
    };

    // Missing header -> refused even with decision ID.
    const missingHeader = evaluateMemberDistributionGuard(BASE_CARD, approvedPolicy);
    expect(missingHeader.allowed).toBe(false);
    expect(missingHeader.code).toBe('missing-disclaimer-header');
    expect(missingHeader.reason).toContain('투자 권유 아님');

    // Stamped header -> approved.
    const stamped = stampMemberSignalCardHeader(BASE_CARD, approvedPolicy);
    expect(stamped.header.startsWith('[투자 권유 아님]')).toBe(true);
    // Idempotent stamping does not duplicate header.
    expect(stampMemberSignalCardHeader(stamped, approvedPolicy).header).toBe(stamped.header);

    const ok = evaluateMemberDistributionGuard(stamped, approvedPolicy);
    expect(ok.allowed).toBe(true);
    expect(ok.code).toBe('approved');
    expect(ok.decisionId).toBe('DEC-COMPLIANCE-MKT-001');
  });

  test('malformed decision ID and missing policy both fail closed', () => {
    const badPolicy = parseMemberDistributionGuardPolicy([
      'version: 1',
      'compliance_decision_id: "invalid-id"',
      "decision_id_pattern: '^DEC-[A-Z0-9_-]{3,40}$'",
      "required_card_header: '투자 권유 아님'",
      'guarded_channels: [member-card]',
      'guarded_payload_kinds: [trade-signal]',
    ].join('\n'));

    const stamped = stampMemberSignalCardHeader(BASE_CARD, badPolicy);
    const badVerdict = evaluateMemberDistributionGuard(stamped, badPolicy);
    expect(badVerdict.allowed).toBe(false);
    expect(badVerdict.code).toBe('invalid-compliance-decision-id');

    const nullPolicyVerdict = evaluateMemberDistributionGuard(stamped, null);
    expect(nullPolicyVerdict.allowed).toBe(false);
    expect(nullPolicyVerdict.code).toBe('invalid-policy');
  });

  test('non-guarded non-signal cards are not blocked by the investment distribution guard', () => {
    const policy = loadMemberDistributionGuardPolicy();
    const verdict = evaluateMemberDistributionGuard(
      { ...BASE_CARD, payloadKind: 'system-status' },
      policy,
    );
    expect(verdict.allowed).toBe(true);
    expect(verdict.code).toBe('not-guarded');
  });
});
