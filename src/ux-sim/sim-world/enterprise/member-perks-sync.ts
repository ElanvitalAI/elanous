// MEMBER-PERKS-SYNC — Member secret injection, masking, subscription-login storage, and encrypted two-machine vault sync
// Drives the real secret CLI, VaultStore, Codex lease, MemberStore, and E2E cloud backup modules against isolated
// machine-1 (16GB baseline) and machine-2 (re-login sync/restore) universes under ctx.universeRoot.
import { Database } from 'bun:sqlite';
import { Command } from 'commander';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSecretBackupCommands } from '../../../cli/secret-backup-cli.js';
import { registerSecretCommands } from '../../../cli/secret-cli.js';
import { isExportableMigrationStaticId } from '../../../cli/credentials-migration-bundle.js';
import { redactSecretText, redactSecrets } from '../../../debug/secret-redaction.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { assertTransferableStaticCredentialSlotId, credentialSlotTransferClass } from '../../../nexus/config/secrets/cred-slot-schema.js';
import { listSecretIdsAsync, resetBackendRegistry, useBackend } from '../../../nexus/config/secrets/index.js';
import { savedSecretConfirmation } from '../../../nexus/config/secrets/secret-preview.js';
import type { VaultEvent } from '../../../nexus/config/secrets/vault/events.js';
import { createVaultStore, vaultEnvelopePath } from '../../../nexus/config/secrets/vault/store.js';
import { createMemberCloudBackupRoute } from '../../../nexus/members/member-cloud-backup-route.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import { CLOUD_VAULT_TIER_POLICIES, createCloudSecretVault } from '../../../nexus/members/cloud-secret-vault.js';
import { issueCodexLease, revokeCodexLease, type CodexLeaseDeps } from '../../../secret/codex-lease.js';
import { _setCodexLeaseObserverForTesting } from '../../../secret/codex-lease-guard.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic canary secrets only (never real credentials).
const SYNTHETIC_OPENAI_KEY = 'sk-proj-SYNTHETIC-PERKS-OPENAI-A1B2C3D4';
const SYNTHETIC_EXA_KEY = 'SYNTHETIC-PERKS-EXA-E5F6G7H8';
const SYNTHETIC_CODEX_ACCESS = 'SYNTHETIC-CODEX-ACCESS-J9K0L1M2';
const SYNTHETIC_CODEX_REFRESH = 'SYNTHETIC-CODEX-REFRESH-N3O4P5Q6';
const CANARY_SECRETS = [SYNTHETIC_OPENAI_KEY, SYNTHETIC_EXA_KEY, SYNTHETIC_CODEX_ACCESS, SYNTHETIC_CODEX_REFRESH] as const;
const FIXED_NOW_ISO = '2026-12-03T08:00:00.000Z';
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);

function fail(diff: string, reason: string): { readonly ok: false; readonly diff: string; readonly reason: string } {
  return { ok: false, diff, reason };
}

function countCanaryHits(surfaces: readonly string[]): number {
  let hits = 0;
  for (const text of surfaces) {
    for (const secret of CANARY_SECRETS) {
      if (text.includes(secret)) hits += 1;
    }
  }
  return hits;
}

function countPriceHits(surfaces: readonly string[]): number {
  let hits = 0;
  for (const text of surfaces) {
    if (/(?:\$\s?\d|₩\s?\d|\d[\d,]*\s?(?:USD|KRW|원)\b)/iu.test(text)) hits += 1;
  }
  return hits;
}

async function runSecretCli(args: readonly string[], opts: { stdinValue?: string; tty?: boolean } = {}): Promise<{
  exitCode: number;
  stdout: string[];
  stderr: string[];
}> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode = 0;
  const program = new Command().name('elanous').exitOverride();
  registerSecretCommands(program, {
    isInteractive: () => false,
    isStdoutTTY: () => opts.tty ?? false,
    initializeBackend: () => { useBackend('file'); },
    storageBackend: () => 'file',
    output: { log: (line) => stdout.push(line), error: (line) => stderr.push(line) },
    setExitCode: (code) => { exitCode = code; },
    readValueFd: async () => opts.stdinValue ?? '',
    isTerminalFd: () => false,
  });
  await program.parseAsync(['node', 'elanous', 'secret', ...args]);
  return { exitCode, stdout, stderr };
}

async function runBackupCli(
  args: readonly string[],
  fetchImpl: typeof fetch,
): Promise<{ exitCode: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode = 0;
  const program = new Command().name('elanous').exitOverride();
  const secret = program.command('secret');
  registerSecretBackupCommands(secret, {
    initializeBackend: () => { useBackend('file'); },
    output: { log: (line) => stdout.push(line), error: (line) => stderr.push(line) },
    setExitCode: (code) => { exitCode = code; },
    fetch: fetchImpl,
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'backup', ...args]);
  return { exitCode, stdout, stderr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MEMBER-PERKS-SYNC',
    title: 'Member secret injection, masking, subscription-login storage, and encrypted two-machine vault sync',
    async run(ctx) {
      const priorConfigOverride = getElanousConfigDirOverride();
      const nexusDir = join(ctx.universeRoot, 'nexus');
      const machine1Dir = join(ctx.universeRoot, 'machine-1');
      const machine2Dir = join(ctx.universeRoot, 'machine-2');
      mkdirSync(nexusDir, { recursive: true });
      mkdirSync(machine1Dir, { recursive: true });
      mkdirSync(machine2Dir, { recursive: true });

      const store = createMemberStore({ path: join(nexusDir, 'members.sqlite'), now: () => FIXED_NOW_MS });
      const backupDbPath = join(nexusDir, 'cloud-backups.sqlite');
      const route = createMemberCloudBackupRoute({ memberStore: store, dbPath: backupDbPath });
      const api = createMembersApi({
        store,
        cloudBackupRoute: route,
        google: { redirectUri: 'https://api.example.test/v1/members/oauth/google/callback' } as never,
        successRedirectUri: 'https://app.example.test/member',
        webOrigin: 'https://app.example.test',
      });
      const httpOptions = { membersApi: api } as NexusHttpServerOpts;
      const throughNexus = (request: Request) =>
        routeRequest(request, httpOptions, {} as never, null, createDevProxyRuntimeRef());
      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await throughNexus(new Request(input, init));
        return res ?? new Response(JSON.stringify({ error: 'not-found' }), { status: 404 });
      }) as typeof fetch;

      const observedOutputs: string[] = [];
      const vaultEvents: VaultEvent[] = [];
      const leaseEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      _setCodexLeaseObserverForTesting((event, data) => { leaseEvents.push({ event, data }); });

      const vaultSecretFile = join(nexusDir, 'cloud-vault-secrets.json');
      const cloudVaultMem: Record<string, string> = {};
      const cloudVault = createCloudSecretVault({
        dbPath: join(nexusDir, 'cloud-vault.sqlite'),
        memberStore: store,
        now: () => new Date(FIXED_NOW_MS),
        isPrincipalActive: (p) => !p.sessionRevoked && Date.parse(p.sessionExpiresAt) > FIXED_NOW_MS,
        backend: {
          id: 'aws',
          isAvailable: async () => ({ ok: true }),
          get: async (id) => cloudVaultMem[id],
          set: async (id, value) => {
            cloudVaultMem[id] = value;
            writeFileSync(vaultSecretFile, JSON.stringify(Object.keys(cloudVaultMem)));
          },
          delete: async (id) => { delete cloudVaultMem[id]; return true; },
          list: async () => Object.keys(cloudVaultMem),
        },
      });

      try {
        // 1) Baseline 16GB single-machine path (machine-1): save, mask, subscription-login protection, inject, fail-closed.
        ctx.recorder.step('baseline-16gb-machine-1');
        setElanousConfigDir(machine1Dir);
        useBackend('file');

        const setOpenAi = await runSecretCli(['set', 'OPENAI_API_KEY', '--stdin'], { stdinValue: `${SYNTHETIC_OPENAI_KEY}\n` });
        const setExa = await runSecretCli(['set', 'EXA_API_KEY', '--stdin'], { stdinValue: `${SYNTHETIC_EXA_KEY}\n` });
        if (setOpenAi.exitCode !== 0 || setExa.exitCode !== 0) {
          return fail(`machine-1 secret set failed: ${setOpenAi.exitCode}/${setExa.exitCode}`, 'secret-set-failed');
        }
        observedOutputs.push(...setOpenAi.stdout, ...setOpenAi.stderr, ...setExa.stdout, ...setExa.stderr);

        const maskedPreview = savedSecretConfirmation('OPENAI_API_KEY', SYNTHETIC_OPENAI_KEY);
        observedOutputs.push(maskedPreview);
        if (maskedPreview !== 'Saved OPENAI_API_KEY: sk-…D4 (39 chars)' || maskedPreview.includes(SYNTHETIC_OPENAI_KEY)) {
          return fail(`secret preview did not mask value: ${maskedPreview}`, 'masking-failed');
        }

        const listRes = await runSecretCli(['list']);
        observedOutputs.push(...listRes.stdout, ...listRes.stderr);
        if (listRes.exitCode !== 0 || !listRes.stdout.join('\n').includes('OPENAI_API_KEY\tfile')) {
          return fail('machine-1 secret list did not list saved secret IDs', 'secret-list-failed');
        }

        const redactedObj = redactSecrets({
          authorization: `Bearer ${SYNTHETIC_OPENAI_KEY}`,
          note: `OPENAI_API_KEY=${SYNTHETIC_OPENAI_KEY}`,
        });
        const redactedText = redactSecretText(`EXA_API_KEY=${SYNTHETIC_EXA_KEY}`);
        observedOutputs.push(JSON.stringify(redactedObj), redactedText);
        if (JSON.stringify(redactedObj).includes(SYNTHETIC_OPENAI_KEY) || redactedText.includes(SYNTHETIC_EXA_KEY)) {
          return fail('redactSecrets leaked synthetic secret value', 'redaction-failed');
        }

        // Subscription-login protection: rotating-login slot cannot be transferred/migrated; VaultStore enforces reference-only; Codex lease omits refresh token.
        if (credentialSlotTransferClass('cred:codex.oauth') !== 'rotating-login' || isExportableMigrationStaticId('cred:codex.oauth')) {
          return fail('rotating subscription login slot was classified as exportable', 'subscription-slot-exportable');
        }
        let rotatingRejected = false;
        try { assertTransferableStaticCredentialSlotId('cred:codex.oauth'); } catch { rotatingRejected = true; }
        if (!rotatingRejected) return fail('rotating subscription slot transfer was not blocked', 'subscription-transfer-not-blocked');

        const machine1VaultDir = join(machine1Dir, 'vault');
        const fixedKek = Buffer.alloc(32, 0x42);
        const vaultStore = createVaultStore({
          vaultDir: machine1VaultDir,
          now: () => new Date(FIXED_NOW_MS),
          emit: (ev) => vaultEvents.push(ev),
          writeAllowed: () => true,
          kek: {
            get: async () => Buffer.from(fixedKek),
            getOrCreate: async () => ({ kek: Buffer.from(fixedKek), created: false }),
          },
        });
        await vaultStore.upsertMeta({ id: 'codex-sub', kind: 'oauth', provider: 'openai', ownerHost: 'machine-1' });
        let oauthRawRefused = false;
        try { await vaultStore.putValue('codex-sub', SYNTHETIC_CODEX_REFRESH); }
        catch (err) { oauthRawRefused = err instanceof Error && err.message === 'VAULT_OAUTH_IS_REFERENCE_ONLY'; }
        if (!oauthRawRefused) return fail('VaultStore allowed raw value write on oauth subscription item', 'oauth-vault-not-refused');

        await vaultStore.upsertMeta({ id: 'openai-key', kind: 'static', provider: 'openai', ownerHost: 'machine-1' });
        await vaultStore.putValue('openai-key', SYNTHETIC_OPENAI_KEY);
        const sealedEnvelopeText = readFileSync(vaultEnvelopePath(machine1VaultDir, 'openai-key'), 'utf8');
        if (sealedEnvelopeText.includes(SYNTHETIC_OPENAI_KEY)) {
          return fail('VaultStore envelope on disk contained plaintext secret', 'vault-envelope-plaintext');
        }
        if ((await vaultStore.getValue('openai-key')) !== SYNTHETIC_OPENAI_KEY) {
          return fail('VaultStore getValue did not round-trip sealed secret', 'vault-decrypt-mismatch');
        }

        const ownerDir = join(machine1Dir, 'owner');
        const ownerStorePath = join(ownerDir, 'auth.json');
        const leaseStateRoot = join(machine1Dir, 'lease-state');
        const leaseRoot = join(machine1Dir, 'leases');
        const leaseTargetDir = join(leaseRoot, 'slot-1');
        mkdirSync(ownerDir, { recursive: true });
        mkdirSync(leaseStateRoot, { recursive: true });
        mkdirSync(leaseTargetDir, { recursive: true });
        writeFileSync(ownerStorePath, JSON.stringify({
          version: 1,
          providers: {
            'openai-codex': {
              authMode: 'chatgpt',
              lastRefresh: FIXED_NOW_ISO,
              tokens: {
                accessToken: SYNTHETIC_CODEX_ACCESS,
                refreshToken: SYNTHETIC_CODEX_REFRESH,
                expiresAt: FIXED_NOW_MS + 6 * 3_600_000,
              },
            },
          },
        }), { mode: 0o600 });
        const leaseDeps: CodexLeaseDeps = {
          now: () => FIXED_NOW_MS,
          ownerHost: () => 'machine-1',
          isOwnerHost: () => true,
          ownerStorePath: () => ownerStorePath,
          stateRoot: () => leaseStateRoot,
          allowedRoots: () => [leaseRoot],
          allowedHosts: () => ['machine-2'],
          refreshOwnerAccount: async () => {},
          ssh: () => ({ status: 1, stdout: '', stderr: 'unused' }),
          newLeaseId: () => '00000000-0000-4000-8000-000000000001',
        };
        const issuedLease = await issueCodexLease({ to: leaseTargetDir, ttlMs: 3_600_000 }, leaseDeps);
        observedOutputs.push(JSON.stringify(issuedLease));
        const leasedStore = JSON.parse(readFileSync(join(leaseTargetDir, 'auth.json'), 'utf8')) as {
          providers?: { 'openai-codex'?: { tokens?: { accessToken?: string; refreshToken?: string; refresh_token?: string } } };
        };
        const leasedTokens = leasedStore.providers?.['openai-codex']?.tokens;
        if (!leasedTokens || leasedTokens.accessToken !== SYNTHETIC_CODEX_ACCESS
          || leasedTokens.refreshToken !== '' || leasedTokens.refresh_token !== '') {
          return fail('Codex lease leaked refresh token or missed access token', 'lease-refresh-leak');
        }
        const revoked = revokeCodexLease({ leaseId: issuedLease.leaseId }, leaseDeps);
        observedOutputs.push(JSON.stringify(revoked));
        const revokedRaw = readFileSync(join(leaseTargetDir, 'auth.json'), 'utf8');
        if (revokedRaw.includes(SYNTHETIC_CODEX_ACCESS) || revokedRaw.includes(SYNTHETIC_CODEX_REFRESH)) {
          return fail('Codex lease revoke did not clear access token', 'lease-revoke-failed');
        }

        // Injection checks on machine-1: TTY refusal, missing secret refusal, and piped injection.
        const ttyRefused = await runSecretCli(['env', '--names', 'OPENAI_API_KEY'], { tty: true });
        observedOutputs.push(...ttyRefused.stdout, ...ttyRefused.stderr);
        if (ttyRefused.exitCode !== 1 || !ttyRefused.stderr.join('\n').includes('refuses terminal output')) {
          return fail('secret env did not refuse TTY output', 'tty-not-refused');
        }

        const missingRefused = await runSecretCli(['env', '--names', 'MISSING_PERKS_KEY'], { tty: false });
        observedOutputs.push(...missingRefused.stdout, ...missingRefused.stderr);
        if (missingRefused.exitCode !== 1 || !missingRefused.stderr.join('\n').includes('MISSING_PERKS_KEY')) {
          return fail('secret env did not fail on missing secret', 'missing-secret-not-failed');
        }

        const machine1Inject = await runSecretCli(['env', '--names', 'OPENAI_API_KEY,EXA_API_KEY'], { tty: false });
        const expectedEnvExports = `export OPENAI_API_KEY='${SYNTHETIC_OPENAI_KEY}'\nexport EXA_API_KEY='${SYNTHETIC_EXA_KEY}'`;
        if (machine1Inject.exitCode !== 0 || machine1Inject.stdout.join('\n') !== expectedEnvExports) {
          return fail(`machine-1 secret env injection mismatch (exit=${machine1Inject.exitCode})`, 'machine-1-inject-failed');
        }

        // 2) Two members (memberA, memberB) + non-member + failure evidence + approved policy check.
        ctx.recorder.step('member-perks-policy-and-denials');
        const memberA = store.register(
          { sub: 'synthetic-member-a', email: 'member-a@example.test', emailVerified: true, name: 'Member A' },
          { consents: { privacy: 'v1', terms: 'v1' } },
        );
        const memberB = store.register(
          { sub: 'synthetic-member-b', email: 'member-b@example.test', emailVerified: true, name: 'Member B' },
          { consents: { privacy: 'v1', terms: 'v1' } },
        );

        // Policy invariant: free defaults must stay ['sessions', 'memory', 'settings'] without 'secrets'.
        const freePlan = store.memberPlanForMember(memberA.id);
        if (!freePlan) {
          return fail('free default plan missing for newly registered member', 'free-plan-missing');
        }
        const freeDataKinds = freePlan.entitlements['backup.dataKinds'];
        if (!Array.isArray(freeDataKinds) || freeDataKinds.includes('secrets')) {
          return fail('free default plan unexpectedly includes secrets or lacks backup.dataKinds', 'free-privilege-escalation');
        }

        const sessionA1 = store.createSession(memberA.id, FIXED_NOW_ISO);
        const sessionB = store.createSession(memberB.id, FIXED_NOW_ISO);
        const sessionA1File = join(machine1Dir, 'member-a.session');
        const identityA1File = join(machine1Dir, 'member-a.identity');
        const sessionBFile = join(machine2Dir, 'member-b.session');
        writeFileSync(sessionA1File, sessionA1.token, { mode: 0o600 });
        writeFileSync(sessionBFile, sessionB.token, { mode: 0o600 });

        // Failure case 1: Member A on free plan fails sync, does NOT appear successful, retains identity for retry.
        const freePushFail = await runBackupCli([
          'push', '--url', 'https://api.example.test',
          '--session-file', sessionA1File, '--identity-file', identityA1File,
        ], fakeFetch);
        observedOutputs.push(...freePushFail.stdout, ...freePushFail.stderr);
        if (freePushFail.exitCode !== 1
          || !freePushFail.stderr.join('\n').includes('reason=BACKUP_UPLOAD_FAILED:403:backup-quota-exceeded:kind')
          || !freePushFail.stderr.join('\n').includes('retry=upgrade-or-provision-plan-then-retry')) {
          return fail(`unprovisioned sync failure lacked retry evidence: ${freePushFail.stderr.join(' | ')}`, 'sync-failure-evidence-missing');
        }
        const retainedIdentity = JSON.parse(readFileSync(identityA1File, 'utf8')) as { id: string; generation: number };
        if (retainedIdentity.generation !== 0) {
          return fail(`failed push mutated generation to ${retainedIdentity.generation}`, 'failed-push-bumped-generation');
        }

        // Provision approved 'advanced' perks plan (within policy, no unconfirmed pricing).
        store.provisionPlan({
          plan: 'advanced',
          entitlements: {
            'relay.connect': true,
            'backup.sync': true,
            'backup.maxSyncBytes': 268435456,
            'backup.maxGenerations': 64,
            'backup.dataKinds': ['sessions', 'memory', 'settings', 'secrets'],
            'cloud.secret.store': true,
            'cloud.secret.use': true,
          },
        });
        store.assignPlan(memberA.id, 'advanced');
        if (CLOUD_VAULT_TIER_POLICIES.free.slots >= CLOUD_VAULT_TIER_POLICIES.advanced.slots) {
          return fail('cloud vault tier policy ceiling invariant broken', 'tier-policy-invalid');
        }

        // Retry push on machine-1 with the SAME retained identity -> succeeds at generation 1.
        const perksPushOk = await runBackupCli([
          'push', '--url', 'https://api.example.test',
          '--session-file', sessionA1File, '--identity-file', identityA1File,
        ], fakeFetch);
        observedOutputs.push(...perksPushOk.stdout, ...perksPushOk.stderr);
        if (perksPushOk.exitCode !== 0 || !perksPushOk.stdout.join('\n').includes(`backup\t${retainedIdentity.id}\tgeneration=1`)) {
          return fail(`member A perks backup push failed: ${perksPushOk.stderr.join(' | ')}`, 'member-a-push-failed');
        }

        // Server DB must store ciphertext only, owned by memberA, with deleted=0 and generation=1.
        const db = new Database(backupDbPath, { readonly: true });
        try {
          const row = db.query('SELECT owner, deleted, generation, envelope FROM member_backup WHERE id = ?').get(retainedIdentity.id) as {
            owner: string; deleted: number; generation: number; envelope: string;
          } | null;
          if (!row || row.owner !== memberA.id || row.deleted !== 0 || row.generation !== 1) {
            return fail('server member_backup row metadata mismatch', 'server-backup-row-invalid');
          }
          if (row.envelope.includes('recoverySecretKey') || countCanaryHits([row.envelope]) > 0) {
            return fail('server member_backup envelope leaked plaintext or recovery key', 'server-envelope-leak');
          }
        } finally { db.close(); }

        // Non-member denial (HTTP 401).
        const nonMemberRes = await throughNexus(new Request('https://api.example.test/v1/members/secret-backups'));
        if (nonMemberRes?.status !== 401) {
          return fail(`non-member access returned status ${nonMemberRes?.status}`, 'nonmember-not-denied');
        }

        // Member B denial (HTTP 404 on Member A backup, empty list, CLI restore denied, CloudSecretVault denied).
        const memberBGet = await throughNexus(new Request(`https://api.example.test/v1/members/secret-backups/${retainedIdentity.id}`, {
          headers: { cookie: `__Host-elanous_member_session=${sessionB.token}` },
        }));
        const memberBList = await throughNexus(new Request('https://api.example.test/v1/members/secret-backups', {
          headers: { cookie: `__Host-elanous_member_session=${sessionB.token}` },
        }));
        const memberBListJson = memberBList ? await memberBList.json() as { backups: unknown[] } : null;
        if (memberBGet?.status !== 404 || !memberBListJson || memberBListJson.backups.length !== 0) {
          return fail('member B was not isolated from member A backup', 'member-b-backup-not-denied');
        }

        const memberBRestoreFail = await runBackupCli([
          'restore', '--url', 'https://api.example.test',
          '--session-file', sessionBFile, '--identity-file', identityA1File,
        ], fakeFetch);
        observedOutputs.push(...memberBRestoreFail.stdout, ...memberBRestoreFail.stderr);
        if (memberBRestoreFail.exitCode !== 1 || !memberBRestoreFail.stderr.join('\n').includes('BACKUP_RECOVERY_DENIED')) {
          return fail('member B restore did not fail with BACKUP_RECOVERY_DENIED', 'member-b-restore-not-denied');
        }

        // CloudSecretVault owner isolation: Member A stores slot, Member B is denied.
        const sessionExpiryIso = new Date(FIXED_NOW_MS + 86_400_000).toISOString();
        const principalA = { memberId: memberA.id, sessionExpiresAt: sessionExpiryIso };
        const principalB = { memberId: memberB.id, sessionExpiresAt: sessionExpiryIso };
        const cloudSecret = await cloudVault.register(principalA, {
          provider: 'aws',
          purposes: ['deploy'],
          value: SYNTHETIC_OPENAI_KEY,
        });
        let cloudBRejected = false;
        try { await cloudVault.use(principalB, cloudSecret.id, 'deploy', async () => 'denied'); }
        catch { cloudBRejected = true; }
        if (!cloudBRejected) return fail('cloudVault allowed member B to use member A secret', 'cloud-vault-member-b-not-denied');

        // 3) Machine 2: session rotation / re-login -> encrypted restore -> eln secret injection.
        ctx.recorder.step('two-machine-relogin-restore-inject');
        if (!store.revokeSession?.(sessionA1.token, FIXED_NOW_ISO)) {
          return fail('failed to revoke member A initial session', 'session-revoke-failed');
        }
        const expiredStatus = await runBackupCli([
          'status', '--url', 'https://api.example.test',
          '--session-file', sessionA1File, '--identity-file', identityA1File,
        ], fakeFetch);
        observedOutputs.push(...expiredStatus.stdout, ...expiredStatus.stderr);
        if (expiredStatus.exitCode !== 1 || !expiredStatus.stderr.join('\n').includes('retry=relogin-and-retry')) {
          return fail(`revoked session did not emit relogin-and-retry: ${expiredStatus.stderr.join(' | ')}`, 'relogin-retry-hint-missing');
        }

        const sessionA2 = store.createSession(memberA.id, FIXED_NOW_ISO);
        const sessionA2File = join(machine2Dir, 'member-a-relogin.session');
        const identityA2File = join(machine2Dir, 'member-a.identity');
        writeFileSync(sessionA2File, sessionA2.token, { mode: 0o600 });
        writeFileSync(identityA2File, readFileSync(identityA1File, 'utf8'), { mode: 0o600 });

        setElanousConfigDir(machine2Dir);
        useBackend('file');
        if ((await listSecretIdsAsync()).length !== 0) {
          return fail('machine-2 did not start with empty secret store', 'machine-2-not-empty');
        }

        const statusM2 = await runBackupCli([
          'status', '--url', 'https://api.example.test',
          '--session-file', sessionA2File, '--identity-file', identityA2File,
        ], fakeFetch);
        observedOutputs.push(...statusM2.stdout, ...statusM2.stderr);
        if (statusM2.exitCode !== 0 || !statusM2.stdout.join('\n').includes('backup\tpresent\tremote=1\tlocal=1')) {
          return fail('machine-2 backup status mismatch after re-login', 'machine-2-status-failed');
        }

        const restoreM2 = await runBackupCli([
          'restore', '--url', 'https://api.example.test',
          '--session-file', sessionA2File, '--identity-file', identityA2File,
        ], fakeFetch);
        observedOutputs.push(...restoreM2.stdout, ...restoreM2.stderr);
        if (restoreM2.exitCode !== 0 || !restoreM2.stdout.join('\n').includes('restored\t2\tgeneration=1')) {
          return fail(`machine-2 restore failed: ${restoreM2.stderr.join(' | ')}`, 'machine-2-restore-failed');
        }

        const restoredIds = await listSecretIdsAsync();
        if (restoredIds.join(',') !== 'EXA_API_KEY,OPENAI_API_KEY') {
          return fail(`machine-2 restored unexpected secret IDs: ${restoredIds.join(',')}`, 'machine-2-restored-ids-mismatch');
        }

        const machine2Inject = await runSecretCli(['env', '--names', 'OPENAI_API_KEY,EXA_API_KEY'], { tty: false });
        if (machine2Inject.exitCode !== 0 || machine2Inject.stdout.join('\n') !== expectedEnvExports) {
          return fail('machine-2 eln secret injection failed after re-login restore', 'machine-2-inject-failed');
        }

        // Check file permissions (0600) on identity and session files.
        if ((statSync(identityA2File).mode & 0o077) !== 0 || (statSync(sessionA2File).mode & 0o077) !== 0) {
          return fail('machine-2 private identity/session file permissions too permissive', 'file-permissions-insecure');
        }

        // 4) Plaintext secret & unpublished price leak scan across all terminals, logs, recordings, and receipts.
        ctx.recorder.step('leak-and-policy-audit');
        const auditSurfaces = [
          ...observedOutputs,
          JSON.stringify(vaultEvents),
          JSON.stringify(leaseEvents),
          readFileSync(identityA1File, 'utf8'),
          readFileSync(identityA2File, 'utf8'),
          sealedEnvelopeText,
        ];
        const plaintextLeaks = countCanaryHits(auditSurfaces);
        const unpublishedPriceLeaks = countPriceHits(auditSurfaces);
        if (plaintextLeaks !== 0) {
          return fail(`detected ${plaintextLeaks} plaintext secret exposure(s) across logs/terminals/receipts`, 'plaintext-leak-detected');
        }
        if (unpublishedPriceLeaks !== 0) {
          return fail(`detected ${unpublishedPriceLeaks} unpublished price string(s)`, 'unpublished-price-detected');
        }

        ctx.recorder.event('member-perks-sync.receipt', {
          baseline16gbMachine: 'machine-1',
          twoMachineSyncPath: 'machine-1->nexus->machine-2',
          memberACount: 1,
          memberBDenied: true,
          nonMemberDenied: true,
          reloginRestoredCount: 2,
          backupGeneration: 1,
          failureRetryEvidenceVerified: true,
          plaintextLeaks,
          unpublishedPriceLeaks,
        });
        ctx.recorder.event('simkit.metric', {
          baseline_16gb_pass: 1,
          two_machine_sync_pass: 1,
          nonmember_denied: 1,
          member_b_denied: 1,
          failure_retry_evidence_ok: 1,
          restored_secret_count: 2,
          plaintext_leaks: plaintextLeaks,
          unpublished_price_leaks: unpublishedPriceLeaks,
        });
        return { ok: true };
      } finally {
        _setCodexLeaseObserverForTesting(null);
        resetBackendRegistry();
        if (priorConfigOverride !== undefined) setElanousConfigDir(priorConfigOverride);
        else resetElanousConfigDir();
        cloudVault.close();
        route.close();
        store.close();
      }
    },
  },
];
