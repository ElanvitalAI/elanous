// ENT-TERMS-PRIVACY (0.4.10 P0 · accelerator):
// Verifies the real draft document `내부 문서 `ENT-TERMS-PRIVACY-DRAFT`` has zero pricing numbers,
// covers all R1/R2/R3/R7 clauses (affiliation consent, 3-field admin visibility, personal-vs-org data ownership,
// offboarding preservation, BYOK privacy, and pending owner sign-off), and fails closed on price leaks or omissions.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ENTERPRISE_CONSENT_COPY,
  ENTERPRISE_DATA_OWNERSHIP,
  ORG_ADMIN_EXCLUDED_FIELDS,
  ORG_ADMIN_VISIBLE_FIELDS,
  validateEnterpriseTermsDraft,
} from './enterprise-terms.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const DRAFT_PATH = join(REPO_ROOT, 'docs/conductor/ENT-TERMS-PRIVACY-DRAFT.md');

describe('ENT-TERMS-PRIVACY (0.4.10 P0): enterprise affiliation consent, privacy & data ownership draft', () => {
  test('real ENT-TERMS-PRIVACY-DRAFT.md passes validation with 0 pricing numbers and all required R1/R2/R3/R7 clauses', () => {
    const draft = readFileSync(DRAFT_PATH, 'utf8');
    const result = validateEnterpriseTermsDraft(draft);
    expect(result.priceViolations).toEqual([]);
    expect(result.missingClauses).toEqual([]);
    expect(result.ok).toBe(true);
    // CONDUCTOR §9-5: public repo never prints customer legal name directly.
    expect(draft.includes('첫 기업 고객 K')).toBe(true);
  });

  test('consent copy and visibility/ownership contracts keep org-admin visibility strictly disjoint from personal/BYOK fields', () => {
    expect([...ORG_ADMIN_VISIBLE_FIELDS]).toEqual(['displayName', 'email', 'joinedAt']);
    for (const visible of ORG_ADMIN_VISIBLE_FIELDS) {
      expect((ORG_ADMIN_EXCLUDED_FIELDS as readonly string[]).includes(visible)).toBe(false);
    }
    expect(ENTERPRISE_DATA_OWNERSHIP.onOrgLeave).toEqual({
      revokeOrgBucketAccess: true,
      revokeOrgMarketAccess: true,
      retainUploadedOrgBucketFiles: true,
      preservePersonalAccount: true,
      preservePersonalAppsAndFiles: true,
      preserveByokKeys: true,
    });
    expect(ENTERPRISE_CONSENT_COPY.ko.requiredCheckboxes).toHaveLength(2);
    expect(ENTERPRISE_CONSENT_COPY.en.requiredCheckboxes).toHaveLength(2);
  });

  test('failure injection: rejects any pricing/currency number or missing required clause fail-closed', () => {
    const base = readFileSync(DRAFT_PATH, 'utf8');

    const withUsd = validateEnterpriseTermsDraft(`${base}\nStandard plan: $19/month.\n`);
    expect(withUsd.ok).toBe(false);
    expect(withUsd.priceViolations.some((v) => v.startsWith('usd-symbol:'))).toBe(true);

    const withKrw = validateEnterpriseTermsDraft(`${base}\n월 29,000원 요금제.\n`);
    expect(withKrw.ok).toBe(false);
    expect(withKrw.priceViolations.some((v) => v.startsWith('krw-won-amount:'))).toBe(true);

    const withCurrencyCode = validateEnterpriseTermsDraft(`${base}\nSeat price 15 USD per seat.\n`);
    expect(withCurrencyCode.ok).toBe(false);
    expect(withCurrencyCode.priceViolations.some((v) => v.startsWith('currency-code:'))).toBe(true);

    const missingClauses = validateEnterpriseTermsDraft('# Empty Draft\n\nNo legal terms yet.\n');
    expect(missingClauses.ok).toBe(false);
    expect(missingClauses.missingClauses).toContain('r2-admin-visible-3-fields');
    expect(missingClauses.missingClauses).toContain('r3-org-bucket-ownership');
  });
});
