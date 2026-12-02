// ENT-K-PROVISION (0.4.18 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §7):
// Verifies idempotent Customer K enterprise space provisioning: org creation, signup code batch,
// 3 static-safe internal market seed plugins, 1-page Korean workshop guide (zero prices/secrets),
// and fail-closed rejection of unsafe seed plugins or cross-org code collisions.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  provisionEnterpriseWorkshopSpace,
  type EnterpriseSeedPluginSpec,
  type EnterpriseWorkshopProvisionInput,
} from './enterprise-k-provision.js';

const SEED_PLUGINS: readonly EnterpriseSeedPluginSpec[] = [
  {
    id: 'booth-edit-sample-app',
    title: '전시 부스 이미지 부분 수정',
    version: '1.0.0',
    license: 'MIT',
    securityScan: 'safe',
    summary: '부스 사진 마스크 편집 · 3D GLB 미리보기 · 프로젝트 폴더 및 기업 버킷 저장',
  },
  {
    id: 'design-brief-summarizer',
    title: '디자인 브리프 요약기',
    version: '1.0.0',
    license: 'MIT',
    securityScan: 'safe',
    summary: '행사 요구사항 문서를 체크리스트와 일정표로 정리',
  },
  {
    id: 'asset-spec-checker',
    title: '출력 시안 규격 점검기',
    version: '1.0.0',
    license: 'Apache-2.0',
    securityScan: 'safe',
    summary: '해상도·여백·색상 프로파일 기준 사전 점검',
  },
];

function makeInput(overrides: Partial<EnterpriseWorkshopProvisionInput> = {}): EnterpriseWorkshopProvisionInput {
  const nowIso = '2026-12-01T09:00:00Z';
  const trialEndsAtIso = new Date(Date.parse(nowIso) + 90 * 86_400_000).toISOString();
  return {
    orgId: 'org-k-workshop',
    orgSlug: 'customer-k',
    orgDisplayName: 'Customer K 디자인 트랙',
    planKey: 'enterprise-trial',
    trialEndsAtIso,
    quotaBytes: 100_000_000, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (synthetic workshop bucket quota)
    signupCode: 'K-DESIGN-2026',
    signupMaxUses: 40, // Source: 내부 문서 `ENTERPRISE-SPACE` §7 (workshop seat count)
    seedPlugins: SEED_PLUGINS,
    workspaceUrl: 'https://space.elanous.app',
    nowIso,
    ...overrides,
  };
}

describe('ENT-K-PROVISION (0.4.18 P0): enterprise workshop space provisioning & 1-page guide', () => {
  test('provisions org, signup code, 3 internal seed plugins, and 1-page Korean guide idempotently with zero prices or secrets', () => {
    const db = new Database(':memory:');
    try {
      const first = provisionEnterpriseWorkshopSpace(db, makeInput());
      expect(first.orgCreated).toBe(true);
      expect(first.signupCodeCreated).toBe(true);
      expect(first.seededPluginIds).toEqual([
        'booth-edit-sample-app',
        'design-brief-summarizer',
        'asset-spec-checker',
      ]);
      expect(first.totalListedPlugins).toBe(3);
      expect(first.guideMarkdown).toContain('K-DESIGN-2026');
      expect(first.guideMarkdown).toContain('BYOK');
      expect(first.guideMarkdown).toContain('전시 부스 이미지 부분 수정');
      expect(first.guideMarkdown).not.toMatch(/₩|\$|USD|KRW/);

      // Re-running provisioning is strictly idempotent with identical digest
      const second = provisionEnterpriseWorkshopSpace(db, makeInput());
      expect(second.orgCreated).toBe(false);
      expect(second.signupCodeCreated).toBe(false);
      expect(second.seededPluginIds).toEqual([]);
      expect(second.totalListedPlugins).toBe(3);
      expect(second.digestSha256).toBe(first.digestSha256);
    } finally {
      db.close();
    }
  });

  test('rejects unsafe seed plugins and cross-org signup code collisions fail-closed', () => {
    const db = new Database(':memory:');
    try {
      expect(() =>
        provisionEnterpriseWorkshopSpace(
          db,
          makeInput({
            seedPlugins: [
              SEED_PLUGINS[0]!,
              { ...SEED_PLUGINS[1]!, securityScan: 'blocked' },
            ],
          }),
        ),
      ).toThrow('failed static security scan');

      provisionEnterpriseWorkshopSpace(db, makeInput());
      expect(() =>
        provisionEnterpriseWorkshopSpace(
          db,
          makeInput({
            orgId: 'org-other',
            orgSlug: 'other-org',
            signupCode: 'K-DESIGN-2026',
          }),
        ),
      ).toThrow('already bound to another org');
    } finally {
      db.close();
    }
  });
});
