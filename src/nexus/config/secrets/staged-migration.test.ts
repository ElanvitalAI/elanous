// SECRET-STAGED-MIGRATION (0.4.16 P1):
// Done-when verification across 3 test-universe scenes × 5 deterministic seeds (1..5):
//   Scene 1: 4-stage `env -> secret` migration (`doctor` -> `importFromEnv` without deleting env ->
//            stage-2 daily env warning dedup -> stage-3 money-tier secret-store requirement).
//   Scene 2: Member BYOK vault isolation (Member A vs Member B — zero cross-member access, zero raw key logs).
//   Scene 3: App-scoped secret lifecycle (`set` -> `getStatus` -> `injectForRuntime` -> cross-app isolation -> `revoke`).

import { describe, expect, test } from 'bun:test';
import {
  AppScopedSecretManager,
  MemberByokVault,
  StagedSecretMigrator,
  type ProviderSecretSpec,
} from './staged-migration.js';

const PROVIDERS: readonly ProviderSecretSpec[] = [
  { providerId: 'provider-eodhd', secretId: 'cred:eodhd.api_key', envVars: ['EODHD_API_KEY'], riskTier: 'read-only' },
  { providerId: 'provider-kis-real', secretId: 'cred:kis.app_secret', envVars: ['KIS_APP_SECRET'], riskTier: 'money' },
  { providerId: 'provider-tavily', secretId: 'secret:tavily', envVars: ['TAVILY_KEY', 'TAVILY_API_KEY'], riskTier: 'read-only' },
];

describe('SECRET-STAGED-MIGRATION (0.4.16 P1): 3 scenes × 5 deterministic seeds', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`[seed ${seed}] Scene 1: 4-stage env->secret migration (doctor, import-from-env, stage-2 daily warn, stage-3 money guard)`, () => {
      const migrator = new StagedSecretMigrator();
      const eodhdRaw = `eodhd-secret-seed-${seed}`;
      const kisRaw = `kis-money-secret-seed-${seed}`;
      const env: Record<string, string | undefined> = {
        EODHD_API_KEY: eodhdRaw,
        KIS_APP_SECRET: kisRaw,
      };

      // Stage 1: doctor reports source=env|missing with ZERO secret values in output
      const diagBefore = migrator.doctor(PROVIDERS, env);
      expect(diagBefore).toEqual([
        { providerId: 'provider-eodhd', secretId: 'cred:eodhd.api_key', source: 'env', envVar: 'EODHD_API_KEY', riskTier: 'read-only' },
        { providerId: 'provider-kis-real', secretId: 'cred:kis.app_secret', source: 'env', envVar: 'KIS_APP_SECRET', riskTier: 'money' },
        { providerId: 'provider-tavily', secretId: 'secret:tavily', source: 'missing', envVar: 'TAVILY_KEY', riskTier: 'read-only' },
      ]);
      expect(JSON.stringify(diagBefore)).not.toContain(eodhdRaw);
      expect(JSON.stringify(diagBefore)).not.toContain(kisRaw);

      // Stage 2: env fallback works and warns ONCE per UTC day
      const day1Morning = new Date('2026-12-01T08:00:00.000Z');
      const day1Noon = new Date('2026-12-01T12:00:00.000Z');
      const day2Morning = new Date('2026-12-02T08:00:00.000Z');
      const r1 = migrator.resolve(PROVIDERS[0]!, env, { stage: 2, now: day1Morning });
      expect(r1.ok).toBe(true);
      expect(r1.source).toBe('env');
      expect(r1.warning).toContain('eln secret import --from-env EODHD_API_KEY');
      const r2 = migrator.resolve(PROVIDERS[0]!, env, { stage: 2, now: day1Noon });
      expect(r2.ok).toBe(true);
      expect(r2.warning).toBeNull(); // deduplicated same UTC day
      const r3 = migrator.resolve(PROVIDERS[0]!, env, { stage: 2, now: day2Morning });
      expect(r3.warning).toContain('EODHD_API_KEY'); // warns again next day

      // Stage 3: money-tier KIS real rejects env-only fail-closed while read-only EODHD still works
      const moneyDenied = migrator.resolve(PROVIDERS[1]!, env, { stage: 3, now: day2Morning });
      expect(moneyDenied.ok).toBe(false);
      expect(moneyDenied.error).toContain('money-tier-requires-secret-store');
      expect(migrator.resolve(PROVIDERS[0]!, env, { stage: 3, now: day2Morning }).ok).toBe(true);

      // Selective `importFromEnv`: copies KIS_APP_SECRET into secret store WITHOUT mutating env
      const imported = migrator.importFromEnv({ envVar: 'KIS_APP_SECRET', secretId: 'cred:kis.app_secret', env, now: day2Morning });
      expect(imported.imported).toBe(true);
      expect(env.KIS_APP_SECRET).toBe(kisRaw); // env preserved intact for instant rollback

      // Now stage 3 money-tier resolves from secret store cleanly!
      const moneyAllowed = migrator.resolve(PROVIDERS[1]!, env, { stage: 3, now: day2Morning });
      expect(moneyAllowed).toMatchObject({ ok: true, source: 'secret', value: kisRaw, warning: null, error: null });
      expect(JSON.stringify(migrator.auditLog)).not.toContain(kisRaw);
    });

    test(`[seed ${seed}] Scene 2: Member BYOK vault enforces strict Member A vs Member B isolation with zero raw key logs`, () => {
      const vault = new MemberByokVault(`vault-master-seed-${seed}`);
      const keyA = `sk-memberA-higgsfield-seed-${seed}`;
      const keyB = `sk-memberB-higgsfield-seed-${seed}`;

      vault.setMemberKey('member-a', 'higgsfield', keyA);
      // Member B has NO key yet -> MUST NOT receive Member A's key
      expect(vault.injectMemberKey('member-b', 'higgsfield')).toBeNull();
      expect(vault.injectMemberKey('member-a', 'higgsfield')).toBe(keyA);

      // Member B registers own key -> each member strictly receives only their own key
      vault.setMemberKey('member-b', 'higgsfield', keyB);
      expect(vault.injectMemberKey('member-a', 'higgsfield')).toBe(keyA);
      expect(vault.injectMemberKey('member-b', 'higgsfield')).toBe(keyB);

      // Revoking Member A leaves Member B intact
      expect(vault.revokeMemberKey('member-a', 'higgsfield')).toBe(true);
      expect(vault.injectMemberKey('member-a', 'higgsfield')).toBeNull();
      expect(vault.injectMemberKey('member-b', 'higgsfield')).toBe(keyB);

      // Zero raw key values anywhere in audit logs
      const serializedAudit = JSON.stringify(vault.auditLog);
      expect(serializedAudit).not.toContain(keyA);
      expect(serializedAudit).not.toContain(keyB);
    });

    test(`[seed ${seed}] Scene 3: App-scoped secret set -> getStatus -> runtime inject -> cross-app isolation -> revoke`, () => {
      const apps = new AppScopedSecretManager();
      const boothToken = `app-booth-tok-seed-${seed}`;
      const otherToken = `app-other-tok-seed-${seed}`;

      apps.set('booth-editor', 'HIGGSFIELD_WEBHOOK_SECRET', boothToken);
      apps.set('other-app', 'HIGGSFIELD_WEBHOOK_SECRET', otherToken);

      expect(apps.getStatus('booth-editor', 'HIGGSFIELD_WEBHOOK_SECRET')).toMatchObject({
        slug: 'booth-editor',
        name: 'HIGGSFIELD_WEBHOOK_SECRET',
        present: true,
      });

      // Runtime injection strictly isolates by app slug and declared names
      expect(apps.injectForRuntime('booth-editor', ['HIGGSFIELD_WEBHOOK_SECRET', 'UNDECLARED'])).toEqual({
        HIGGSFIELD_WEBHOOK_SECRET: boothToken,
      });
      expect(apps.injectForRuntime('other-app', ['HIGGSFIELD_WEBHOOK_SECRET'])).toEqual({
        HIGGSFIELD_WEBHOOK_SECRET: otherToken,
      });

      // Revoke removes booth-editor secret immediately while leaving other-app untouched
      expect(apps.revoke('booth-editor', 'HIGGSFIELD_WEBHOOK_SECRET')).toEqual({ revoked: 1 });
      expect(apps.getStatus('booth-editor', 'HIGGSFIELD_WEBHOOK_SECRET').present).toBe(false);
      expect(apps.injectForRuntime('booth-editor', ['HIGGSFIELD_WEBHOOK_SECRET'])).toEqual({});
      expect(apps.injectForRuntime('other-app', ['HIGGSFIELD_WEBHOOK_SECRET'])).toEqual({
        HIGGSFIELD_WEBHOOK_SECRET: otherToken,
      });

      const auditText = JSON.stringify(apps.auditLog);
      expect(auditText).not.toContain(boothToken);
      expect(auditText).not.toContain(otherToken);
    });
  }
});
