// ENT-K-PROVISION (0.4.18 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §7):
// Verifies idempotent Customer K enterprise space provisioning: org creation, signup code batch,
// 3 static-safe internal market seed plugins, 1-page Korean workshop guide (zero prices/secrets),
// and fail-closed rejection of unsafe seed plugins or cross-org code collisions.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync as mkRecordDir, writeFileSync as writeRecord } from 'node:fs';
import { tmpdir as recordTmp } from 'node:os';
import { join as joinRecord } from 'node:path';
import {
  provisionEnterpriseWorkshopSpace,
  renderEnterpriseSpaceRecord,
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

/** The operator leaves a verified record before provisioning — one fresh path per universe (the OS cleans its tmp dir). */
const recordPathOf = (input: EnterpriseWorkshopProvisionInput = makeInput()): string => {
  const path = joinRecord(mkRecordDir(joinRecord(recordTmp(), 'ent-k-rec-')), 'ENTERPRISE-SPACE.md');
  writeRecord(path, renderEnterpriseSpaceRecord(input));
  return path;
};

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
    const record = recordPathOf();
    try {
      const first = provisionEnterpriseWorkshopSpace(db, makeInput(), record);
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
      const second = provisionEnterpriseWorkshopSpace(db, makeInput(), record);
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
          recordPathOf(),
        ),
      ).toThrow('failed static security scan');

      provisionEnterpriseWorkshopSpace(db, makeInput(), recordPathOf());
      expect(() =>
        provisionEnterpriseWorkshopSpace(
          db,
          makeInput({
            orgId: 'org-other',
            orgSlug: 'other-org',
            signupCode: 'K-DESIGN-2026',
          }),
          recordPathOf(),
        ),
      ).toThrow('already bound to another org');
    } finally {
      db.close();
    }
  });
});

describe('ENT-K-PROVISION r3: operator record verification and the completion door', () => {
  const { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { verifyEnterpriseSpaceDocument } = require('./enterprise-k-provision.js') as typeof import('./enterprise-k-provision.js');
  const facts = '- 가입 코드: K-DESIGN-2026\n- 시드 플러그인: booth-edit-sample-app\n## 실습 안내\n가입 후 마켓 앱을 설치하고 BYOK를 설정합니다.\n';
  const withSpace = (...spaceLines: string[]) => `# 운영 기록\n${spaceLines.join('\n')}\n${facts}`;

  test('the expected org name is required and the whole record must point at that one org', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ent-k-record-'));
    const path = join(dir, 'ENTERPRISE-SPACE.md');
    try {
      expect(verifyEnterpriseSpaceDocument(path, '예시기획')).toEqual({ pass: false, missing: ['space', 'code', 'seeds', 'guide'] });
      writeFileSync(path, withSpace('- 기업 공간: 예시기획'));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획')).toEqual({ pass: true, missing: [] });
      // a missing or blank expected name never passes
      expect(verifyEnterpriseSpaceDocument(path, '')).toEqual({ pass: false, missing: ['space'] });
      expect(verifyEnterpriseSpaceDocument(path, '   ')).toEqual({ pass: false, missing: ['space'] });
      expect(verifyEnterpriseSpaceDocument(path, undefined as unknown as string)).toEqual({ pass: false, missing: ['space'] });
      // another org, a regex-shaped name
      expect(verifyEnterpriseSpaceDocument(path, '다른기획').missing).toEqual(['space']);
      expect(verifyEnterpriseSpaceDocument(path, '예시.*').missing).toEqual(['space']);
      // the matching row plus another org's row (even in a variant spelling) fails
      writeFileSync(path, withSpace('- 기업 공간: 예시기획', '- 기업 공간: 다른기획'));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획').missing).toEqual(['space']);
      writeFileSync(path, withSpace('- 기업 공간: 예시기획', '* 기업공간 : 다른기획'));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획').missing).toEqual(['space']);
      // the matching row plus a blank row fails · a duplicate of the same org fails
      writeFileSync(path, withSpace('- 기업 공간: 예시기획', '- 기업 공간:   '));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획').missing).toEqual(['space']);
      writeFileSync(path, withSpace('- 기업 공간: 예시기획', '- 기업 공간: 예시기획'));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획').missing).toEqual(['space']);
      // a blank-only record fails
      writeFileSync(path, withSpace('- 기업 공간:   '));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획').missing).toEqual(['space']);
      // case and Unicode normalization: the same org in another case / decomposed form / spacing still passes
      writeFileSync(path, withSpace('- 기업 공간:  Example   Studio '));
      expect(verifyEnterpriseSpaceDocument(path, 'EXAMPLE studio').pass).toBe(true);
      writeFileSync(path, withSpace(`- 기업 공간: ${'예시기획'.normalize('NFD')}`));
      expect(verifyEnterpriseSpaceDocument(path, '예시기획'.normalize('NFC')).pass).toBe(true);
      writeFileSync(path, withSpace('- 기업 공간: Ｅｘａｍｐｌｅ'));
      expect(verifyEnterpriseSpaceDocument(path, 'example').pass).toBe(true);
      // incomplete facts still fail
      writeFileSync(path, '# 운영 기록\n- 기업 공간: 예시기획\n- 가입 코드: 미발급\n- 시드 플러그인: 없음\n## 실습 안내\n');
      expect(verifyEnterpriseSpaceDocument(path, '예시기획').pass).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('the real provisioning entry completes only on a verified operator record and never leaves a half-provisioned space', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ent-k-complete-'));
    const path = join(dir, 'ENTERPRISE-SPACE.md');
    const ledgerRows = (db: InstanceType<typeof Database>) => {
      const has = (t: string) => db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', t) !== null;
      const n = (t: string) => (has(t) ? (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c : 0);
      return { orgs: n('orgs'), codes: n('org_signup_codes'), quotas: n('org_bucket_quotas'), seeds: n('org_workshop_seed_plugins') };
    };
    const clean = { orgs: 0, codes: 0, quotas: 0, seeds: 0 };
    const db = new Database(':memory:');
    try {
      const input = makeInput({ orgDisplayName: '예시기획' });
      // no record → refused, the door does not create one, and the ledger is untouched
      expect(() => provisionEnterpriseWorkshopSpace(db, input, path)).toThrow('record does not verify (space, code, seeds, guide)');
      expect(existsSync(path)).toBe(false);
      expect(ledgerRows(db)).toEqual(clean);
      // a record left without facts → the real entry fails
      writeFileSync(path, '# 운영 기록\n- 기업 공간: 예시기획\n');
      expect(() => provisionEnterpriseWorkshopSpace(db, input, path)).toThrow('record does not verify (code, seeds, guide)');
      // another org · this org mixed with another org's row → refused
      writeFileSync(path, withSpace('- 기업 공간: 다른기획'));
      expect(() => provisionEnterpriseWorkshopSpace(db, input, path)).toThrow('record does not verify (space)');
      writeFileSync(path, withSpace('- 기업 공간: 예시기획', '- 기업 공간: 다른기획'));
      expect(() => provisionEnterpriseWorkshopSpace(db, input, path)).toThrow('record does not verify (space)');
      expect(ledgerRows(db)).toEqual(clean);
      // a blank org name · no record path → refused
      expect(() => provisionEnterpriseWorkshopSpace(db, makeInput({ orgDisplayName: '  ' }), path)).toThrow('orgDisplayName is required');
      expect(() => provisionEnterpriseWorkshopSpace(db, input, '')).toThrow('recordPath is required');

      // the record stops verifying while the ledger is being written → the transaction rolls back
      writeFileSync(path, renderEnterpriseSpaceRecord(input));
      let reads = 0;
      const flips = (p: string) => (++reads === 1 ? readFileSync(p, 'utf8') : '# 운영 기록\n- 기업 공간: 다른기획\n');
      expect(() => provisionEnterpriseWorkshopSpace(db, input, path, flips)).toThrow('record stopped verifying during provisioning (space, code, seeds, guide)');
      expect(reads).toBe(2);
      expect(ledgerRows(db)).toEqual(clean);
      // a ledger write that fails midway (signup code already bound to another org) → nothing of this org is left
      const other = new Database(':memory:');
      try {
        provisionEnterpriseWorkshopSpace(other, makeInput({ orgId: 'org-held', orgSlug: 'held-org', orgDisplayName: '예시기획' }), path);
        const before = ledgerRows(other);
        expect(() => provisionEnterpriseWorkshopSpace(other, input, path)).toThrow('already bound to another org');
        expect(ledgerRows(other)).toEqual(before);
        expect(other.prepare('SELECT COUNT(*) AS c FROM orgs WHERE id = ?').get(input.orgId)).toEqual({ c: 0 });
      } finally { other.close(); }

      // retry after the failures is clean: completion = the verified record, and a re-run is idempotent
      const done = provisionEnterpriseWorkshopSpace(db, input, path);
      expect(done).toMatchObject({ orgCreated: true, signupCodeCreated: true, totalListedPlugins: 3, recordPath: path });
      expect(provisionEnterpriseWorkshopSpace(db, input, path)).toMatchObject({ orgCreated: false, signupCodeCreated: false, seededPluginIds: [] });
      expect(ledgerRows(db)).toEqual({ orgs: 1, codes: 1, quotas: 1, seeds: 3 });
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
