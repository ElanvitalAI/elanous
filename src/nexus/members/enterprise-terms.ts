// ENT-TERMS-PRIVACY (0.4.10 P0 · accelerator · 내부 문서 `ENT-TERMS-PRIVACY-DRAFT`):
// Canonical enterprise affiliation consent copy (KO + EN), org-admin visibility boundaries (R2),
// personal-vs-enterprise data ownership boundaries (R3), and a fail-closed validator guaranteeing
// zero pricing/currency numbers and full R1/R2/R3 clause coverage in the draft terms document.

import type { OrgRecord } from './org-ledger.js';

export const ENTERPRISE_TERMS_VERSION = 'draft-v1';

/** R2: exact closed set of member profile fields visible to an org-admin. */
export const ORG_ADMIN_VISIBLE_FIELDS = ['displayName', 'email', 'joinedAt'] as const;
export type OrgAdminVisibleField = typeof ORG_ADMIN_VISIBLE_FIELDS[number];

/** R2 / R7: personal member fields that MUST NEVER be exposed to an org-admin. */
export const ORG_ADMIN_EXCLUDED_FIELDS = [
  'personalApps',
  'personalFiles',
  'byokApiKeys',
  'personalSessions',
  'otherOrgMemberships',
] as const;
export type OrgAdminExcludedField = typeof ORG_ADMIN_EXCLUDED_FIELDS[number];

/** R3: explicit data ownership boundary table consumed by signup, offboarding, and legal notices. */
export const ENTERPRISE_DATA_OWNERSHIP = {
  enterpriseOwned: ['sharedBucketFiles', 'internalMarketListings', 'orgAuditLogs'] as const,
  memberOwned: ['personalAccount', 'personalApps', 'personalFiles', 'byokApiKeys'] as const,
  onOrgLeave: {
    revokeOrgBucketAccess: true,
    revokeOrgMarketAccess: true,
    retainUploadedOrgBucketFiles: true,
    preservePersonalAccount: true,
    preservePersonalAppsAndFiles: true,
    preserveByokKeys: true,
  },
} as const;

export interface EnterpriseConsentCopy {
  readonly version: string;
  readonly heading: string;
  readonly adminVisibilityNotice: string;
  readonly dataOwnershipNotice: string;
  readonly requiredCheckboxes: readonly string[];
}

export const ENTERPRISE_CONSENT_COPY: Readonly<Record<'ko' | 'en', EnterpriseConsentCopy>> = {
  ko: {
    version: ENTERPRISE_TERMS_VERSION,
    heading: '기업 공간 소속 및 정보 제공 동의',
    adminVisibilityNotice: '이 기업의 관리자에게 귀하의 이름·이메일·소속일이 표시됩니다. 개인 앱·개인 파일·BYOK 키는 공개되지 않습니다.',
    dataOwnershipNotice: '기업 공용 버킷에 업로드한 파일은 기업에 귀속되며, 소속 해제(퇴사) 시 기업 접근만 종료되고 개인 계정은 보존됩니다.',
    requiredCheckboxes: [
      '기업 관리자에게 이름·이메일·소속일이 제공되는 것에 동의합니다.',
      '기업 공용 버킷·내부 마켓 데이터 소유권 및 소속 해제(퇴사) 처리 기준에 동의합니다.',
    ],
  },
  en: {
    version: ENTERPRISE_TERMS_VERSION,
    heading: 'Enterprise Space Affiliation & Privacy Consent',
    adminVisibilityNotice: 'Administrators of this organization can view your display name, email address, and join date only. Personal apps, personal files, and BYOK keys are never visible.',
    dataOwnershipNotice: 'Files uploaded to the shared organization bucket belong to the organization; leaving the organization revokes organization access while preserving your personal account.',
    requiredCheckboxes: [
      'I consent to sharing my display name, email address, and join date with organization administrators.',
      'I agree to the Enterprise Space data ownership and offboarding terms.',
    ],
  },
};

export interface OrganizationEnterpriseTerms {
  readonly organization: OrgRecord;
  readonly consent: EnterpriseConsentCopy;
}

export interface EnterpriseTermsMethods {
  getOrgEnterpriseTerms(
    idOrSlug: string,
    locale: keyof typeof ENTERPRISE_CONSENT_COPY,
  ): OrganizationEnterpriseTerms | null;
}

export interface TermsDraftValidationResult {
  readonly ok: boolean;
  readonly priceViolations: readonly string[];
  readonly missingClauses: readonly string[];
}

// Fail-closed currency / pricing patterns forbidden in ENT-TERMS-PRIVACY draft (doneCriterion: 가격 숫자 0).
const FORBIDDEN_PRICE_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: 'usd-symbol', re: /\$\s*\d[\d,.]*/g },
  { label: 'krw-symbol', re: /₩\s*\d[\d,.]*/g },
  { label: 'currency-code', re: /\b(?:USD|KRW|EUR|JPY)\s*\d[\d,.]*|\b\d[\d,.]*\s*(?:USD|KRW|EUR|JPY)\b/gi },
  { label: 'krw-won-amount', re: /\d[\d,.]*\s*원(?![가-힣])(?:\s*\/\s*(?:월|년|인|좌석|크레딧))?/g },
  { label: 'usd-dollar-amount', re: /\d[\d,.]*\s*(?:달러|dollars?)/gi },
  { label: 'per-seat-or-month-rate', re: /\d[\d,.]*\s*(?:per\s+(?:month|year|seat|user|credit)|\/\s*(?:mo|month|yr|seat))/gi },
];

const REQUIRED_CLAUSES: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }> = [
  { id: 'draft-signoff-pending-status', pattern: /초안\(Draft|발효\s*전|pending/i },
  { id: 'r1-grace-read-only', pattern: /grace|읽기\s*전용\s*유예/i },
  { id: 'r2-admin-visible-3-fields', pattern: /이름[·,\s]+이메일[·,\s]+소속일/ },
  { id: 'r2-en-consent-3-fields', pattern: /display name,\s*email address,\s*and join date/i },
  { id: 'r3-org-bucket-ownership', pattern: /기업\s*공용\s*버킷.*기업/ },
  { id: 'r3-offboarding-preserve-personal', pattern: /개인\s*계정.*보존/ },
  { id: 'r7-byok-member-owned', pattern: /BYOK/ },
];

/**
 * Validates the Enterprise Terms & Privacy draft document:
 *   1. Zero pricing / currency numbers anywhere in the document (`가격 숫자 0`).
 *   2. All required R1/R2/R3/R7 clauses and draft-pending confirmation banner are present.
 */
export function validateEnterpriseTermsDraft(markdown: string): TermsDraftValidationResult {
  const priceViolations: string[] = [];
  for (const { label, re } of FORBIDDEN_PRICE_PATTERNS) {
    re.lastIndex = 0;
    for (const match of markdown.matchAll(re)) {
      priceViolations.push(`${label}:${match[0]}`);
    }
  }

  const missingClauses: string[] = [];
  for (const clause of REQUIRED_CLAUSES) {
    if (!clause.pattern.test(markdown)) {
      missingClauses.push(clause.id);
    }
  }

  return {
    ok: priceViolations.length === 0 && missingClauses.length === 0,
    priceViolations,
    missingClauses,
  };
}
