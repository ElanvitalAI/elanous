// SECRET-STAGED-MIGRATION (0.4.16 P1 · 내부 문서 `MARKET-EVENT-GRAPH` §4):
//   1. 4-stage secret migration:
//      - stage 0 (`env-only`): read declared env vars
//      - stage 1 (`bridge`): read both `secret` and `env` (`secret` preferred), `secretDoctor` (0 values),
//        `importFromEnv` (copies one selected env var into secret store without modifying env)
//      - stage 2 (`secret-preferred`): warn once per UTC day when falling back to env (never blocks)
//      - stage 3 (`money-secret-required`): money-tier providers MUST come from secret store (fail-closed)
//   2. Member BYOK vault (`MemberByokVault`): encrypted per-member key storage & injection with strict
//      cross-member isolation and zero raw key text in audit logs
//   3. App-scoped secret manager (`AppScopedSecretManager`): `set`, `getStatus` (metadata only),
//      `injectForRuntime` (strictly app-scoped), and `revoke`

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

export type SecretMigrationStage = 0 | 1 | 2 | 3;

export interface ProviderSecretSpec {
  readonly providerId: string;
  readonly secretId: string;
  readonly envVars: readonly string[];
  readonly riskTier: 'read-only' | 'money';
}

export interface SecretDoctorRow {
  readonly providerId: string;
  readonly secretId: string;
  readonly source: 'secret' | 'env' | 'missing';
  readonly envVar: string | null;
  readonly riskTier: 'read-only' | 'money';
}

export interface SecretResolveOutcome {
  readonly ok: boolean;
  readonly providerId: string;
  readonly secretId: string;
  readonly source: 'secret' | 'env' | 'missing';
  readonly value: string | null;
  readonly warning: string | null;
  readonly error: string | null;
}

export interface SecretAuditEntry {
  readonly at: string;
  readonly scope: 'migration' | 'byok' | 'app';
  readonly event: string;
  readonly subject: string;
  readonly detail: string;
}

/** 4-stage `env -> eln secret` migrator with doctor, selective import, daily env warning, and money-tier enforcement. */
export class StagedSecretMigrator {
  private readonly store = new Map<string, string>();
  private readonly warnedDayBySecret = new Map<string, string>();
  readonly auditLog: SecretAuditEntry[] = [];

  setSecret(secretId: string, value: string, now = new Date()): void {
    const trimmed = value.trim();
    if (!trimmed) throw new Error('secret value must be non-empty');
    this.store.set(secretId, trimmed);
    this.auditLog.push({
      at: now.toISOString(),
      scope: 'migration',
      event: 'secret.set',
      subject: secretId,
      detail: 'stored in secret backend (value hidden)',
    });
  }

  hasSecret(secretId: string): boolean {
    return this.store.has(secretId);
  }

  /** `eln secret doctor` — reports per-provider credential source (`secret | env | missing`) with ZERO secret values. */
  doctor(
    providers: readonly ProviderSecretSpec[],
    env: Readonly<Record<string, string | undefined>>,
  ): SecretDoctorRow[] {
    return providers.map((spec) => {
      if (this.store.has(spec.secretId)) {
        return { providerId: spec.providerId, secretId: spec.secretId, source: 'secret', envVar: null, riskTier: spec.riskTier };
      }
      for (const envName of spec.envVars) {
        const val = env[envName];
        if (typeof val === 'string' && val.trim().length > 0) {
          return { providerId: spec.providerId, secretId: spec.secretId, source: 'env', envVar: envName, riskTier: spec.riskTier };
        }
      }
      return { providerId: spec.providerId, secretId: spec.secretId, source: 'missing', envVar: spec.envVars[0] ?? null, riskTier: spec.riskTier };
    });
  }

  /**
   * `eln secret import --from-env <VAR> --id <id>` — copies a single user-selected env var into the
   * secret store without deleting or mutating the environment object.
   */
  importFromEnv(input: {
    readonly envVar: string;
    readonly secretId: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly now?: Date;
  }): { readonly imported: boolean; readonly secretId: string; readonly fromEnv: string; readonly reason?: string } {
    const raw = input.env[input.envVar];
    if (typeof raw !== 'string' || !raw.trim()) {
      return { imported: false, secretId: input.secretId, fromEnv: input.envVar, reason: `env var ${input.envVar} is unset` };
    }
    this.setSecret(input.secretId, raw, input.now ?? new Date());
    this.auditLog.push({
      at: (input.now ?? new Date()).toISOString(),
      scope: 'migration',
      event: 'secret.import-from-env',
      subject: input.secretId,
      detail: `copied from ${input.envVar} (env left intact, value hidden)`,
    });
    return { imported: true, secretId: input.secretId, fromEnv: input.envVar };
  }

  /** Resolves one provider secret according to stage 0..3 policy. */
  resolve(
    spec: ProviderSecretSpec,
    env: Readonly<Record<string, string | undefined>>,
    opts: { readonly stage: SecretMigrationStage; readonly now?: Date },
  ): SecretResolveOutcome {
    const now = opts.now ?? new Date();
    const utcDay = now.toISOString().slice(0, 10);

    // Stage 0: env-only
    if (opts.stage === 0) {
      for (const envName of spec.envVars) {
        const val = env[envName];
        if (typeof val === 'string' && val.trim()) {
          return { ok: true, providerId: spec.providerId, secretId: spec.secretId, source: 'env', value: val.trim(), warning: null, error: null };
        }
      }
      return { ok: false, providerId: spec.providerId, secretId: spec.secretId, source: 'missing', value: null, warning: null, error: 'credential-missing' };
    }

    // Stages 1..3: secret store checked first
    const fromSecret = this.store.get(spec.secretId);
    if (fromSecret !== undefined) {
      return { ok: true, providerId: spec.providerId, secretId: spec.secretId, source: 'secret', value: fromSecret, warning: null, error: null };
    }

    // Check declared env vars
    let envFound: { name: string; value: string } | null = null;
    for (const envName of spec.envVars) {
      const val = env[envName];
      if (typeof val === 'string' && val.trim()) {
        envFound = { name: envName, value: val.trim() };
        break;
      }
    }
    if (!envFound) {
      return { ok: false, providerId: spec.providerId, secretId: spec.secretId, source: 'missing', value: null, warning: null, error: 'credential-missing' };
    }

    // Stage 3: money-tier secrets MUST come from the secret store (fail-closed)
    if (opts.stage === 3 && spec.riskTier === 'money') {
      return {
        ok: false,
        providerId: spec.providerId,
        secretId: spec.secretId,
        source: 'env',
        value: null,
        warning: null,
        error: `money-tier-requires-secret-store: run eln secret import --from-env ${envFound.name} --id ${spec.secretId}`,
      };
    }

    // Stage 2+ non-money: allow env fallback with once-per-day migration notice
    let warning: string | null = null;
    if (opts.stage >= 2 && this.warnedDayBySecret.get(spec.secretId) !== utcDay) {
      this.warnedDayBySecret.set(spec.secretId, utcDay);
      warning = `Using env ${envFound.name} for ${spec.secretId}; migrate with: eln secret import --from-env ${envFound.name} --id ${spec.secretId}`;
    }
    return {
      ok: true,
      providerId: spec.providerId,
      secretId: spec.secretId,
      source: 'env',
      value: envFound.value,
      warning,
      error: null,
    };
  }
}

interface EncryptedByokRecord {
  readonly ivHex: string;
  readonly tagHex: string;
  readonly cipherHex: string;
  readonly updatedAt: string;
}

/** Per-member encrypted BYOK key vault with strict member A/B isolation and zero raw key logging. */
export class MemberByokVault {
  private readonly key: Buffer;
  private readonly records = new Map<string, EncryptedByokRecord>();
  readonly auditLog: SecretAuditEntry[] = [];

  constructor(masterPassphrase: string) {
    this.key = scryptSync(masterPassphrase, 'elanous-byok-vault-salt-v1', 32);
  }

  private slot(memberId: string, providerId: string): string {
    if (!memberId.trim() || !providerId.trim()) throw new Error('memberId and providerId are required');
    return `${memberId}::${providerId}`;
  }

  setMemberKey(memberId: string, providerId: string, rawKey: string, now = new Date()): void {
    const clean = rawKey.trim();
    if (!clean) throw new Error('BYOK key must be non-empty');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(this.slot(memberId, providerId), 'utf8'));
    const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    this.records.set(this.slot(memberId, providerId), {
      ivHex: iv.toString('hex'),
      tagHex: tag.toString('hex'),
      cipherHex: encrypted.toString('hex'),
      updatedAt: now.toISOString(),
    });
    this.auditLog.push({
      at: now.toISOString(),
      scope: 'byok',
      event: 'byok.set',
      subject: `${memberId}/${providerId}`,
      detail: 'stored encrypted (value hidden)',
    });
  }

  /** Injects the calling member's own provider key only; returns null if absent for this member. */
  injectMemberKey(requestingMemberId: string, providerId: string, now = new Date()): string | null {
    const rec = this.records.get(this.slot(requestingMemberId, providerId));
    if (!rec) return null;
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(rec.ivHex, 'hex'));
    decipher.setAAD(Buffer.from(this.slot(requestingMemberId, providerId), 'utf8'));
    decipher.setAuthTag(Buffer.from(rec.tagHex, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(rec.cipherHex, 'hex')), decipher.final()]).toString('utf8');
    this.auditLog.push({
      at: now.toISOString(),
      scope: 'byok',
      event: 'byok.inject',
      subject: `${requestingMemberId}/${providerId}`,
      detail: 'injected into member-scoped proxy call (value hidden)',
    });
    return plain;
  }

  revokeMemberKey(memberId: string, providerId: string, now = new Date()): boolean {
    const deleted = this.records.delete(this.slot(memberId, providerId));
    if (deleted) {
      this.auditLog.push({
        at: now.toISOString(),
        scope: 'byok',
        event: 'byok.revoke',
        subject: `${memberId}/${providerId}`,
        detail: 'revoked',
      });
    }
    return deleted;
  }
}

/** App-scoped secret store (`eln secret app <slug> set/get/revoke`) with isolated runtime env injection. */
export class AppScopedSecretManager {
  private readonly secrets = new Map<string, Map<string, { value: string; updatedAt: string }>>();
  readonly auditLog: SecretAuditEntry[] = [];

  set(slug: string, name: string, value: string, now = new Date()): { readonly slug: string; readonly name: string; readonly updatedAt: string } {
    const cleanSlug = slug.trim();
    const cleanName = name.trim();
    const cleanValue = value.trim();
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(cleanSlug)) throw new Error(`invalid app slug: ${slug}`);
    if (!/^[A-Z][A-Z0-9_]{0,63}$/u.test(cleanName)) throw new Error(`invalid secret name: ${name}`);
    if (!cleanValue) throw new Error('secret value must be non-empty');
    let bag = this.secrets.get(cleanSlug);
    if (!bag) {
      bag = new Map();
      this.secrets.set(cleanSlug, bag);
    }
    const updatedAt = now.toISOString();
    bag.set(cleanName, { value: cleanValue, updatedAt });
    this.auditLog.push({
      at: updatedAt,
      scope: 'app',
      event: 'app-secret.set',
      subject: `${cleanSlug}/${cleanName}`,
      detail: 'stored (value hidden)',
    });
    return { slug: cleanSlug, name: cleanName, updatedAt };
  }

  /** Metadata-only `get` status (never prints raw values). */
  getStatus(slug: string, name: string): { readonly slug: string; readonly name: string; readonly present: boolean; readonly updatedAt: string | null } {
    const row = this.secrets.get(slug)?.get(name);
    return { slug, name, present: Boolean(row), updatedAt: row?.updatedAt ?? null };
  }

  /** Builds a runtime environment map strictly scoped to `slug` and `declaredNames`. */
  injectForRuntime(slug: string, declaredNames: readonly string[], now = new Date()): Record<string, string> {
    const bag = this.secrets.get(slug);
    const env: Record<string, string> = {};
    if (!bag) return env;
    for (const name of declaredNames) {
      const row = bag.get(name);
      if (row) env[name] = row.value;
    }
    this.auditLog.push({
      at: now.toISOString(),
      scope: 'app',
      event: 'app-secret.inject',
      subject: slug,
      detail: `injected ${Object.keys(env).length} declared secret(s) (values hidden)`,
    });
    return env;
  }

  revoke(slug: string, name?: string, now = new Date()): { readonly revoked: number } {
    const bag = this.secrets.get(slug);
    if (!bag) return { revoked: 0 };
    let revoked = 0;
    if (name !== undefined) {
      if (bag.delete(name)) revoked = 1;
    } else {
      revoked = bag.size;
      this.secrets.delete(slug);
    }
    if (revoked > 0) {
      this.auditLog.push({
        at: now.toISOString(),
        scope: 'app',
        event: 'app-secret.revoke',
        subject: name ? `${slug}/${name}` : slug,
        detail: `revoked ${revoked} secret(s)`,
      });
    }
    return { revoked };
  }
}
