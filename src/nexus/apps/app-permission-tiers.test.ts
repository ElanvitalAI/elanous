import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAppManifest, type AppManifest } from './app-contract.js';
import {
  AppPermissionError,
  createAppPermissionConsentStore,
  evaluateAppPermissionAccess,
  resolveAppPermissions,
} from './app-permission-tiers.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function manifestYaml(extra = ''): string {
  return [
    'apiVersion: elanous.app/v0',
    'slug: studio-notes',
    'title: Studio Notes',
    'frontend:',
    '  kind: static-export',
    extra,
  ].filter(Boolean).join('\n') + '\n';
}

function mustParse(yaml: string): AppManifest {
  const res = parseAppManifest(yaml);
  if (!res.ok) throw new Error(`unexpected parse failure: ${JSON.stringify(res.errors)}`);
  expect(res.warnings).toEqual([]);
  return res.manifest;
}

describe('APP-PERMISSION-TIERS', () => {
  test('app.yaml parses omitted/basic, app-scoped, and full-access permission declarations cleanly', () => {
    const omitted = mustParse(manifestYaml());
    expect(resolveAppPermissions(omitted).tier).toBe('basic');
    expect(resolveAppPermissions(omitted).scopes).toEqual([]);

    const basic = mustParse(manifestYaml('version: 1.0.0\npermissions:\n  tier: basic'));
    expect(resolveAppPermissions(basic).tier).toBe('basic');

    const scoped = mustParse(manifestYaml('version: 1.0.0\npermissions:\n  tier: app-scoped\n  scopes: [notifications, files:app]'));
    expect(resolveAppPermissions(scoped)).toMatchObject({
      tier: 'app-scoped',
      scopes: ['files:app', 'notifications'],
    });

    const full = mustParse(manifestYaml('version: 2.0.0\npermissions:\n  tier: full-access\n  reason: Local project workspace indexing'));
    expect(resolveAppPermissions(full)).toMatchObject({
      tier: 'full-access',
      reason: 'Local project workspace indexing',
    });
  });

  test('app.yaml rejects invalid permission tiers, unknown keys, missing scopes/reason, and malformed versions fail-closed', () => {
    const cases: Array<[string, string]> = [
      ['permissions:\n  tier: admin', '/permissions/tier'],
      ['permissions:\n  tier: basic\n  scopes: [notifications]', '/permissions/scopes'],
      ['permissions:\n  tier: app-scoped', '/permissions/scopes'],
      ['permissions:\n  tier: app-scoped\n  scopes: [shell:exec]', '/permissions/scopes/0'],
      ['permissions:\n  tier: app-scoped\n  scopes: [notifications, notifications]', '/permissions/scopes/1'],
      ['permissions:\n  tier: full-access', '/permissions/reason'],
      ['permissions:\n  tier: basic\n  extraKey: true', '/permissions/@unknown:0'],
      ['version: "bad version with spaces"', '/version'],
    ];
    for (const [extra, expectedPath] of cases) {
      const parsed = parseAppManifest(manifestYaml(extra));
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.errors.some((e) => e.path === expectedPath)).toBe(true);
      }
    }
  });

  test('full-access is allowed ONLY with a verified market badge and blocks immediately on revocation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-perm-badge-'));
    tempDirs.push(dir);
    const store = createAppPermissionConsentStore(join(dir, 'consents.sqlite'), () => Date.UTC(2026, 11, 2, 0, 0));
    try {
      const fullManifest = mustParse(manifestYaml('version: 1.0.0\npermissions:\n  tier: full-access\n  reason: Workspace sync'));

      for (const badBadge of [undefined, null, 'none', 'unverified', 'revoked'] as const) {
        const decision = store.check({ memberId: 'member-1', manifest: fullManifest, marketBadge: badBadge });
        expect(decision.allowed).toBe(false);
        if (!decision.allowed) {
          expect(decision.code).toBe('market-badge-required');
          expect(decision.blockedByBadge).toBe(true);
          expect(decision.consentRequired).toBe(false);
        }
        expect(() => store.grant({ memberId: 'member-1', manifest: fullManifest, marketBadge: badBadge })).toThrow(AppPermissionError);
      }

      const preConsent = store.check({ memberId: 'member-1', manifest: fullManifest, marketBadge: 'verified' });
      expect(preConsent.allowed).toBe(false);
      if (!preConsent.allowed) expect(preConsent.code).toBe('consent-required');

      const record = store.grant({ memberId: 'member-1', manifest: fullManifest, marketBadge: 'verified' });
      expect(record.tier).toBe('full-access');
      expect(record.marketBadge).toBe('verified');

      const allowed = store.check({ memberId: 'member-1', manifest: fullManifest, marketBadge: 'verified' });
      expect(allowed).toMatchObject({ allowed: true, tier: 'full-access', reason: 'consent-valid' });

      // Revoking the market badge immediately blocks access even with a persisted consent record
      const afterBadgeRevoked = store.check({ memberId: 'member-1', manifest: fullManifest, marketBadge: 'revoked' });
      expect(afterBadgeRevoked.allowed).toBe(false);
      if (!afterBadgeRevoked.allowed) {
        expect(afterBadgeRevoked.code).toBe('market-badge-required');
        expect(afterBadgeRevoked.blockedByBadge).toBe(true);
      }
    } finally {
      store.close();
    }
  });

  test('app-scoped consent persists across reopen, requires re-consent on version/scope/tier change, and isolates members', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-perm-reconsent-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'consents.sqlite');
    let clock = Date.UTC(2026, 11, 2, 1, 0);

    const v1 = mustParse(manifestYaml('version: 1.0.0\npermissions:\n  tier: app-scoped\n  scopes: [notifications]'));
    const v2 = mustParse(manifestYaml('version: 1.1.0\npermissions:\n  tier: app-scoped\n  scopes: [notifications]'));
    const v2Expanded = mustParse(manifestYaml('version: 1.1.0\npermissions:\n  tier: app-scoped\n  scopes: [notifications, clipboard]'));
    const v2Full = mustParse(manifestYaml('version: 1.1.0\npermissions:\n  tier: full-access\n  reason: Upgrade to full workspace'));

    const first = createAppPermissionConsentStore(dbPath, () => clock);
    try {
      const initial = first.check({ memberId: 'member-a', manifest: v1 });
      expect(initial.allowed).toBe(false);
      if (!initial.allowed) expect(initial.code).toBe('consent-required');

      first.grant({ memberId: 'member-a', manifest: v1 });
      expect(first.check({ memberId: 'member-a', manifest: v1 }).allowed).toBe(true);

      // Member isolation: member-b is not authorized by member-a's consent
      const otherMember = first.check({ memberId: 'member-b', manifest: v1 });
      expect(otherMember.allowed).toBe(false);
      if (!otherMember.allowed) expect(otherMember.code).toBe('consent-required');
    } finally {
      first.close();
    }

    // Reopen SQLite store to verify durability and re-consent triggers
    clock += 60_000;
    const reopened = createAppPermissionConsentStore(dbPath, () => clock);
    try {
      expect(reopened.check({ memberId: 'member-a', manifest: v1 }).allowed).toBe(true);

      // Version bump forces re-consent even when tier & scopes are unchanged
      const versionChanged = reopened.check({ memberId: 'member-a', manifest: v2 });
      expect(versionChanged.allowed).toBe(false);
      if (!versionChanged.allowed) {
        expect(versionChanged.code).toBe('version-changed');
        expect(versionChanged.consentRequired).toBe(true);
      }

      reopened.grant({ memberId: 'member-a', manifest: v2 });
      expect(reopened.check({ memberId: 'member-a', manifest: v2 }).allowed).toBe(true);

      // Scope expansion on same version forces re-consent
      const scopesChanged = reopened.check({ memberId: 'member-a', manifest: v2Expanded });
      expect(scopesChanged.allowed).toBe(false);
      if (!scopesChanged.allowed) expect(scopesChanged.code).toBe('scopes-changed');

      // Tier escalation on same version forces re-consent (with verified badge)
      const tierChanged = reopened.check({ memberId: 'member-a', manifest: v2Full, marketBadge: 'verified' });
      expect(tierChanged.allowed).toBe(false);
      if (!tierChanged.allowed) expect(tierChanged.code).toBe('tier-changed');

      // Revocation immediately blocks access
      clock += 60_000;
      expect(reopened.revoke({ memberId: 'member-a', appSlug: 'studio-notes', reason: 'user revoked' })).toBe(true);
      const revoked = reopened.check({ memberId: 'member-a', manifest: v2 });
      expect(revoked.allowed).toBe(false);
      if (!revoked.allowed) expect(revoked.code).toBe('consent-revoked');

      const audit = reopened.history('member-a', 'studio-notes');
      expect(audit.map((r) => `${r.action}:${r.appVersion}`)).toEqual(['grant:1.0.0', 'reconsent:1.1.0', 'revoke:1.1.0']);
    } finally {
      reopened.close();
    }
  });

  test('basic tier runs without consent or market badge and pure evaluator rejects cross-app consent reuse', () => {
    const basic = mustParse(manifestYaml('version: 1.0.0'));
    expect(evaluateAppPermissionAccess({ manifest: basic })).toEqual({
      allowed: true,
      tier: 'basic',
      scopes: [],
      reason: 'basic-default',
      consentRequired: false,
      blockedByBadge: false,
    });

    const scoped = mustParse(manifestYaml('version: 1.0.0\npermissions:\n  tier: app-scoped\n  scopes: [notifications]'));
    const foreignConsent = {
      memberId: 'member-a',
      appSlug: 'other-app',
      appVersion: '1.0.0',
      tier: 'app-scoped' as const,
      scopes: ['notifications'],
      scopesDigest: resolveAppPermissions(scoped).scopesDigest,
      marketBadge: 'none' as const,
      grantedAt: '2026-12-02T00:00:00.000Z',
      revokedAt: null,
    };
    const crossApp = evaluateAppPermissionAccess({ manifest: scoped, consent: foreignConsent });
    expect(crossApp.allowed).toBe(false);
    if (!crossApp.allowed) expect(crossApp.code).toBe('consent-required');
  });
});
