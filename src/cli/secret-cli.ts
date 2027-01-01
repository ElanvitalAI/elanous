import type { Command } from 'commander';
import { signUpMarkOf } from '../browser-shared/site-credentials.js';
import { existsSync, readFileSync, linkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { chmodSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { isatty } from 'node:tty';
import {
  currentBackendId,
  deleteSecretAsync,
  getSecretAsync,
  importSecretBatchAsync,
  listSecretIdsAsync,
  selectBackendFromConfig,
  setSecretAsync,
} from '../nexus/config/secrets/index.js';
import { SERVICE_KEY_CATALOG, type ServiceKeyCatalogEntry } from '../setup/service-key-catalog.js';
import { verifyServiceKey, type ServiceKeyVerification } from '../setup/service-keys.js';
import { createSecretPrompt } from '../onboarding/secret-prompt.js';
import { decryptSecretBundle, encryptSecretBundle } from '../nexus/config/secrets/transfer.js';
import { SECRETS_VERSION } from '../nexus/config/types.js';
import { parseSecretEnvFile, renderSecretEnvExports } from '../nexus/config/secrets/env-import.js';
import { registerCredCommands } from './cred-cli.js';
import { registerCredentialsMigrationCommands } from './credentials-migration-cli.js';
import { registerSealedMoveCommand } from './credentials-migration-sealed-move.js';
import { registerSecretBackupCommands } from './secret-backup-cli.js';
import { registerVaultChoiceCommands, syncAfterChange, syncMemberVault, vaultSyncOptions, type SecretSyncCliDeps, type SecretSyncCliOptions } from './secret-sync-cli.js';
import { registerSecretInventoryCommand } from './secret-inventory-cli.js';
import { registerSecretStatusCommand } from './secret-status.js';
import { registerSecretOauthLeaseCommands } from './secret-oauth-lease-cli.js';
import { registerSecretLeaseCommands } from './secret-lease-cli.js';
import { registerSecretSupplyCommand } from './secret-supply-cli.js';
import { registerSecretSiteCommand } from './secret-site-cli.js';
import { registerSecretShellKeysCommand } from './secret-shell-keys.js';
import { registerSecretSsotCommands } from './secret-ssot-cli.js';
import { markCompanyVault } from './vault-owner.js';
import { appSecretId, appSecretIdForExistingApp } from '../nexus/config/secrets/app-secret-ledger.js';
import type { SecretBackendId } from '../nexus/config/secrets/types.js';
import { revokeAppSecretValues, setAppSecretValue, type AppSecretRevokeResult } from '../nexus/config/secrets/file-backend.js';
import { credentialSlotTransferClass, deleteCredentialSlotAsync, listCredentialSlotsAsync, listDeclaredCredentialSlots, parseCredentialSlotId, setCredentialSlotAsync, setCredentialSlotBatchAsync } from '../nexus/config/secrets/cred-slots.js';
import { credentialSlotWizardPlan, runCredentialSlotWizard } from '../nexus/config/secrets/cred-slot-wizard.js';
import { savedSecretConfirmation, secretSetInputGuide } from '../nexus/config/secrets/secret-preview.js';
import desktopVaultPolicy from '../../graphs/policies/desktop-vault.yaml';
import { recognizeServiceKey } from '../setup/service-key-recognition.js';
import { readVaultMeta, type VaultItemMeta } from '../nexus/config/secrets/vault/meta.js';
import { defaultVaultDir } from '../nexus/config/secrets/vault/store.js';

function serviceForStoredName(id: string): ServiceKeyCatalogEntry | undefined {
  return SERVICE_KEY_CATALOG.find((entry) => entry.kind === 'api-key' && (
    entry.id === id || entry.envNames.some((name: string) => id === name || (id.startsWith(`${name}_`) && /^[A-Z0-9_]+$/.test(id.slice(name.length + 1)))) ||
    (entry.storeIds?.includes(id) ?? false)
  ));
}

function isInternalVaultName(name: string): boolean {
  return name.includes('/') || desktopVaultPolicy.internal_prefixes.some((prefix: string) => name.startsWith(prefix));
}

export interface SecretCliDeps {
  isInteractive?: () => boolean;
  isStdoutTTY?: () => boolean;
  promptSecret?: (message: string) => Promise<string | undefined>;
  saveSecret?: (id: string, value: string) => Promise<void>;
  saveAppSecret?: (id: string, value: string) => Promise<void>;
  revokeAppSecrets?: (app: string, name?: string) => Promise<AppSecretRevokeResult>;
  getSecret?: (id: string) => Promise<string | undefined>;
  listSecrets?: () => Promise<string[]>;
  listVaultMetadata?: () => readonly Pick<VaultItemMeta, 'id' | 'expiresAt'>[];
  removeSecret?: (id: string) => Promise<boolean>;
  verifySecret?: (serviceId: string, value: string) => Promise<{ result: ServiceKeyVerification; httpStatus?: number }>;
  storageBackend?: () => string;
  initializeBackend?: () => void;
  environment?: Readonly<Record<string, string | undefined>>;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
  readBundleFile?: (path: string) => Promise<string>;
  readEnvFile?: (path: string) => Promise<string>;
  writeBundleFile?: (path: string, contents: string) => Promise<void>;
  syncBundle?: (host: string, contents: string) => Promise<void>;
  importSecrets?: (secrets: Readonly<Record<string, string>>, overwrite: boolean, expectedConflicts?: readonly string[]) => Promise<{ imported: boolean; conflicts: string[]; changedSinceConfirmation: boolean }>;
  saveCredentialSlot?: (id: string, value: string) => Promise<void>;
  saveCredentialSlotBatch?: (values: Readonly<Record<string, string>>) => Promise<void>;
  removeCredentialSlot?: (id: string) => Promise<boolean>;
  listCredentialSlots?: typeof listCredentialSlotsAsync;
  /** Non-interactive `secret set` input: whole contents of an already-open descriptor (0 = stdin pipe). */
  readValueFd?: (fd: number) => Promise<string>;
  /** True when the descriptor is a terminal; typed input there would echo, so the hidden prompt is required. */
  isTerminalFd?: (fd: number) => boolean;
}

const SECRET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validId(id: string): boolean {
  return SECRET_ID_PATTERN.test(id);
}

function validRemovalId(id: string): boolean {
  return validId(id) || (id.startsWith('app/') && id.length <= 512 && !/[\u0000-\u001f\u007f]/.test(id));
}

function appSecretBackendSupported(backend: string): backend is SecretBackendId {
  // Only the local file backend has synchronous, process-cancelled mutations;
  // remote providers need conditional/idempotent writes before crash recovery is safe.
  return backend === 'file';
}

function redactParserErrors(command: Command): void {
  const originalError = command.error.bind(command);
  command.error = (_message, errorOptions) => originalError('secret command failed', errorOptions);
}

export function runProcess(command: string, args: string[], input?: string, stdio: 'inherit' | 'ignore' = 'ignore'): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [input === undefined ? stdio : 'pipe', stdio, stdio] });
    child.once('error', () => reject(new Error('credential transfer process failed')));
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error('credential transfer process failed')));
    if (input !== undefined) {
      if (!child.stdin) reject(new Error('credential transfer process failed'));
      else {
        child.stdin.once('error', () => reject(new Error('credential transfer process failed')));
        child.stdin.end(input);
      }
    }
  });
}

export async function syncEncryptedBundleOverSsh(
  host: string,
  contents: string,
  run: typeof runProcess = runProcess,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,253}$/.test(host)) throw new Error('invalid SSH host');
  const remotePath = `/tmp/elanous-secret-${randomUUID()}.bundle`;
  let uploadAttempted = false;
  let operationFailed = false;
  try {
    uploadAttempted = true;
    const remoteWrite = `umask 077; (set -C; : > '${remotePath}') && chmod 600 '${remotePath}' && cat > '${remotePath}' && if stat -f %Lp '${remotePath}' >/dev/null 2>&1; then mode=$(stat -f %Lp '${remotePath}'); else mode=$(stat -c %a '${remotePath}'); fi && test "$mode" = 600`;
    await run('ssh', [host, remoteWrite], contents);
    await run('ssh', ['-tt', host, 'eln', 'secret', 'import', remotePath], undefined, 'inherit');
  } catch {
    operationFailed = true;
  } finally {
    if (uploadAttempted) {
      try { await run('ssh', [host, 'rm', '--', remotePath]); }
      catch { throw new Error(`ELANOUS_SECRET_SYNC_CLEANUP: encrypted transfer file may remain at ${host}:${remotePath}`); }
    }
  }
  if (operationFailed) throw new Error('credential transfer process failed');
}

const defaultSyncBundle = syncEncryptedBundleOverSsh;

function resolveDeps(deps: SecretCliDeps) {
  const storageBackend = deps.storageBackend ?? currentBackendId;
  const getSecret = deps.getSecret ?? getSecretAsync;
  return {
    isInteractive: deps.isInteractive ?? (() => process.stdin.isTTY === true && process.stdout.isTTY === true),
    isStdoutTTY: deps.isStdoutTTY ?? (() => process.stdout.isTTY === true),
    promptSecret: deps.promptSecret ?? createSecretPrompt(),
    saveSecret: deps.saveSecret ?? setSecretAsync,
    saveCredentialSlot: deps.saveCredentialSlot ?? setCredentialSlotAsync,
    saveCredentialSlotBatch: deps.saveCredentialSlotBatch ?? setCredentialSlotBatchAsync,
    removeCredentialSlot: deps.removeCredentialSlot ?? deleteCredentialSlotAsync,
    listCredentialSlots: deps.listCredentialSlots ?? listCredentialSlotsAsync,
    saveAppSecret: deps.saveAppSecret ?? deps.saveSecret ?? setAppSecretValue,
    revokeAppSecrets: deps.revokeAppSecrets ?? revokeAppSecretValues,
    getSecret,
    listSecrets: deps.listSecrets ?? listSecretIdsAsync,
    listVaultMetadata: deps.listVaultMetadata ?? (() => readVaultMeta(defaultVaultDir()).items),
    removeSecret: deps.removeSecret ?? deleteSecretAsync,
    verifySecret: deps.verifySecret ?? (async (serviceId: string, value: string) => verifyServiceKey(serviceId, value)),
    storageBackend,
    initializeBackend: deps.initializeBackend ?? (() => { selectBackendFromConfig(); }),
    output: deps.output ?? console,
    setExitCode: deps.setExitCode ?? ((code: number) => { process.exitCode = code; }),
    readBundleFile: deps.readBundleFile ?? (async (path) => readFileSync(path, 'utf8')),
    readEnvFile: deps.readEnvFile ?? (async (path) => readFileSync(path, 'utf8')),
    writeBundleFile: deps.writeBundleFile ?? (async (path, contents) => {
      mkdirSync(dirname(path), { recursive: true });
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' });
        chmodSync(temp, 0o600);
        // Never silently replace an existing encrypted transfer artifact.
        if (existsSync(path)) throw new Error('destination exists');
        linkSync(temp, path);
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
    }),
    syncBundle: deps.syncBundle ?? defaultSyncBundle,
    importSecrets: deps.importSecrets ?? importSecretBatchAsync,
    readValueFd: deps.readValueFd ?? (async (fd: number) => readFileSync(fd, 'utf8')),
    isTerminalFd: deps.isTerminalFd ?? ((fd: number) => isatty(fd)),
  };
}

/** One value per descriptor: a single trailing newline (from echo/printf pipes) is dropped, nothing else is trimmed. */
function parsePipedSecretValue(raw: string): string | undefined {
  // Windows PowerShell puts a byte-order mark in front of piped text in a UTF-8 console. It is not part of the value.
  const value = raw.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  if (!value.trim() || value.includes('\0') || /[\r\n]/.test(value)) return undefined;
  return value;
}

export function registerSecretCommands(program: Command, deps: SecretCliDeps = {}): Command {
  const cli = resolveDeps(deps);
  registerCredentialsMigrationCommands(program);
  const cred = registerCredCommands(program, {
    listSecrets: cli.listSecrets,
    getSecret: cli.getSecret,
    verifySecret: cli.verifySecret,
    storageBackend: cli.storageBackend,
    initializeBackend: cli.initializeBackend,
    environment: deps.environment,
    output: cli.output,
    setExitCode: cli.setExitCode,
  });
  // Catalogued static API keys, including their typed `cred:` store slots (cred:firecrawl.api_key …).
  // A `cred:` ID is kept only when the slot schema classes it as a static key: rotating login slots
  // (OAuth/refresh — codex, Claude) never enter a bundle, even if a catalog row named one by mistake.
  const exportableSecretIds = new Set(SERVICE_KEY_CATALOG
    .filter((entry) => entry.kind === 'api-key')
    .flatMap((entry) => [entry.id, ...entry.envNames, ...(entry.storeIds ?? [])])
    .filter((id) => !id.startsWith('cred:') || credentialSlotTransferClass(id) === 'static'));
  const isExportableSecretId = (id: string): boolean => (
    exportableSecretIds.has(id) || (id.startsWith('cred:') && credentialSlotTransferClass(id) === 'static') ||
    (!id.startsWith('cred:') && !!serviceForStoredName(id))
  );
  const importableEnvNames = new Set(SERVICE_KEY_CATALOG
    .filter((entry) => entry.kind === 'api-key')
    .flatMap((entry) => entry.envNames));
  const isImportableEnvName = (name: string): boolean => (
    importableEnvNames.has(name) || listDeclaredCredentialSlots().some((slot) => slot.env === name)
  );
  const secret = program.command('secret').description('Store and manage API keys without displaying their values.');
  // Commander shares output configuration across parent/child commands. Override
  // error handling on this command tree instead so sibling commands keep theirs.
  redactParserErrors(secret);
  const desktopUpdateKey = secret.command('desktop-update-key')
    .description('Issue or check a desktop update signing key and print a public verification receipt.')
    .option('--existing <id>', 'Verify a previously issued key from the configured vault')
    .option('--lookup', 'Print the receipt of an already issued key (with --existing: that key); never issues (exit 3 when none exists)')
    .option('--sign', 'With --existing: sign stdin bytes inside the vault and print kid and signature only')
    .allowExcessArguments(false)
    .action(async (options: { existing?: string; lookup?: boolean; sign?: boolean }) => {
      try {
        const signing = await import('../secret/desktop-update-signing.js');
        cli.initializeBackend();
        const vault = { get: cli.getSecret, set: cli.saveSecret };
        if (options.sign) {
          if (!options.existing) throw new Error('sign needs an existing key');
          const { readFileSync } = await import('node:fs');
          cli.output.log(JSON.stringify(await signing.signDesktopUpdatePointer(vault, options.existing, readFileSync(0))));
          cli.setExitCode(0);
          return;
        }
        let existing = options.existing;
        if (options.lookup) {
          // --lookup --existing <id>: that slot only (a rotated vault holds several keys); bare --lookup: any issued slot
          const ids = await cli.listSecrets();
          existing = existing ? (ids.includes(existing) ? existing : undefined) : signing.findDesktopUpdateKeyId(ids);
          if (!existing) {
            cli.output.log(JSON.stringify({ status: 'missing' }));
            cli.setExitCode(3);
            return;
          }
        }
        cli.output.log(JSON.stringify(await signing.proveDesktopUpdateSigning(vault, existing)));
        cli.setExitCode(0);
      } catch {
        cli.output.error('Desktop update signing key issuance or verification failed. Check the vault configuration and key ID.');
        cli.setExitCode(1);
      }
    });
  redactParserErrors(desktopUpdateKey);
  registerSealedMoveCommand(secret, {
    isInteractive: deps.isInteractive,
    initializeBackend: cli.initializeBackend,
    listSecrets: cli.listSecrets,
    getSecret: cli.getSecret,
    output: cli.output,
    setExitCode: cli.setExitCode,
    confirm: deps.promptSecret && (async (prompt) => (await cli.promptSecret(prompt)) ?? ''),
  });
  registerSecretBackupCommands(secret);
  const vaultSyncDeps = (): SecretSyncCliDeps => ({ listSecrets: cli.listSecrets, getSecret: cli.getSecret,
    setSecret: (id, value) => id.startsWith('cred:') ? cli.saveCredentialSlot(id, value) : cli.saveSecret(id, value),
    removeSecret: id => id.startsWith('cred:') ? cli.removeCredentialSlot(id) : cli.removeSecret(id),
    initializeBackend: cli.initializeBackend, log: line => cli.output.log(line), setExitCode: cli.setExitCode });
  registerVaultChoiceCommands(secret, vaultSyncDeps);
  const changedHere = (names: readonly string[]) => syncAfterChange(names, vaultSyncDeps());
  registerSecretInventoryCommand(secret);
  registerSecretStatusCommand(secret);
  // HQ-VAULT V2 — Codex OAuth mirror lease. V3 (#38086) owns `secret lease <id>`; its `oauthLease` seam calls runCodexOauthLease.
  registerSecretOauthLeaseCommands(secret);
  // HQ-VAULT V3 — 정적 키 임대(`secret lease`). V2 OAuth 임대는 같은 명령의 `oauthLease` 이음매로 합류한다.
  registerSecretLeaseCommands(secret);
  // SECRET-SUPPLY-TARGETS — 대상 꼴(pod·ta·host·config-dir) 한 길. 임대는 위 두 길에 위임, 허용 목록은 기본 거부.
  registerSecretSupplyCommand(secret);
  // BROWSER-SECRET-INJECT — the desktop app reads a saved site sign-in through a pipe (agents never see it).
  registerSecretSiteCommand(secret);
  // DESKTOP-ZERO-SETUP-DAEMON — the desktop first-run imports the keys a person already exports in their login shell (names only).
  registerSecretShellKeysCommand(secret, {
    isImportable: isImportableEnvName,
    listSecrets: cli.listSecrets,
    saveSecret: cli.saveSecret,
    persistProviderKeys: (env) => {
      const { persistProviderKeysToCache } = require('../nexus/install/launchd.js') as typeof import('../nexus/install/launchd.js');
      return persistProviderKeysToCache(env as NodeJS.ProcessEnv).written;
    },
    initializeBackend: cli.initializeBackend,
    output: cli.output,
    setExitCode: cli.setExitCode,
  });

  // SECRETS-SSOT-GCP — GCP Secret Manager SSOT ⇄ this vault (mirror) ⇄ operator shell cache files (names only).
  registerSecretSsotCommands(secret, {
    markCompanyVault: () => markCompanyVault(),
    getLocal: cli.getSecret,
    // A `cred:` alias (a plugin secretRef such as cred:gemini.api_key) is a typed slot — it goes through the slot door.
    setLocal: (id, value) => (id.startsWith('cred:') ? cli.saveCredentialSlot(id, value) : cli.saveSecret(id, value)),
    initializeBackend: cli.initializeBackend,
    promptSecret: cli.promptSecret,
    readStdin: async () => (cli.isTerminalFd(0) ? undefined : cli.readValueFd(0)),
    output: cli.output,
    setExitCode: cli.setExitCode,
  });

  const slots = secret.command('slot').description('Inspect shared credential slots without displaying their values.');
  slots.command('list')
    .description('List supported shared credential slots and whether each is present.')
    .allowExcessArguments(false)
    .action(async () => {
      try {
        cli.initializeBackend();
        const inventory = await cli.listCredentialSlots();
        cli.output.log('slot\tservice\tfield\tstatus');
        for (const row of inventory) cli.output.log(`${row.id}\t${row.label}\t${row.field}\t${row.present ? 'present' : 'missing'}`);
        cli.setExitCode(0);
      } catch {
        cli.output.error('credential slot list failed');
        cli.setExitCode(1);
      }
    });

  slots.command('setup <service>')
    .description('Prompt privately for every catalogued credential field and save the service in one batch.')
    .allowExcessArguments(false)
    .action(async (service: string) => {
      const plan = credentialSlotWizardPlan(service);
      if (!plan) { cli.output.error('credential slot setup unsupported'); cli.setExitCode(2); return; }
      if (!cli.isInteractive()) { cli.output.error('credential slot setup requires an interactive terminal'); cli.setExitCode(1); return; }
      try {
        cli.initializeBackend();
        const result = await runCredentialSlotWizard(plan, {
          prompt: (slot) => cli.promptSecret(`${slot}: `),
          saveBatch: cli.saveCredentialSlotBatch,
        });
        cli.output.log(`saved ${result.slots.join(', ')} · success`);
        await changedHere(result.slots);
        cli.setExitCode(0);
      } catch {
        cli.output.error('credential slot setup failed');
        cli.setExitCode(1);
      }
    });

  const appSecret = secret.command('app').description('Manage app-scoped secrets; values remain in the secret backend.');
  appSecret.command('set <slug> <name>')
    .description('Issue one app secret using hidden input; revoke an existing name before issuing it again.')
    .allowExcessArguments(false)
    .action(async (slug: string, name: string) => {
      let id: string;
      try { id = appSecretId(slug, name); }
      catch { cli.output.error('invalid app secret name'); cli.setExitCode(1); return; }
      if (!cli.isInteractive()) { cli.output.error('secret app set requires an interactive terminal'); cli.setExitCode(1); return; }
      try {
        cli.initializeBackend();
        const backend = cli.storageBackend();
        if (!appSecretBackendSupported(backend)) {
          cli.output.error('app secret operations require the file backend');
          cli.setExitCode(1);
          return;
        }
        const value = await cli.promptSecret('Secret value: ');
        if (value === undefined || !value.trim() || value.includes('\0')) {
          cli.output.error('secret input cancelled or invalid'); cli.setExitCode(1); return;
        }
        await cli.saveAppSecret(id, value);
        cli.output.log(`issued ${slug}/${name} · ${cli.storageBackend()}`);
        cli.setExitCode(0);
      } catch { cli.output.error('app secret could not be issued'); cli.setExitCode(1); }
    });
  appSecret.command('revoke <slug> [name]')
    .description('Revoke one app secret or every secret for the app; values are never shown.')
    .allowExcessArguments(false)
    .action(async (slug: string, name?: string) => {
      try { appSecretIdForExistingApp(slug, name ?? 'PLACEHOLDER'); }
      catch { cli.output.error('invalid app secret name'); cli.setExitCode(1); return; }
      try {
        cli.initializeBackend();
        const backend = cli.storageBackend();
        if (!appSecretBackendSupported(backend)) {
          cli.output.error('app secret operations require the file backend');
          cli.setExitCode(1);
          return;
        }
        const result = await cli.revokeAppSecrets(slug, name);
        cli.output.log(result.alreadyAbsent
          ? `already absent ${name === undefined ? slug : `${slug}/${name}`}`
          : `revoked ${slug} · ${result.revoked} secret(s)`);
        cli.setExitCode(0);
      } catch { cli.output.error('app secret could not be revoked'); cli.setExitCode(1); }
    });

  const registerEncryptedExport = (parent: Command, label: 'secret' | 'credential'): void => {
    const command = parent.command('export')
      .description(`Write an encrypted bundle of static ${label} values; passphrase is entered without echo.`)
      .requiredOption('--to <file>', 'Destination file (must not already exist)')
      .option('--passphrase-stdin', 'Read a JSON passphrase and confirmation from a pipe')
      .option('--json', 'Return a structured result')
      .allowExcessArguments(false)
      .action(async (options: { to: string; passphraseStdin?: boolean; json?: boolean }) => {
        if (!options.passphraseStdin && !cli.isInteractive()) {
          cli.output.error(`${label} export requires an interactive terminal`);
          cli.setExitCode(1);
          return;
        }
        try {
          cli.initializeBackend();
          let first: string | undefined;
          let second: string | undefined;
          if (options.passphraseStdin) {
            if (cli.isTerminalFd(0)) throw new Error('terminal input refused');
            const input: unknown = JSON.parse(await cli.readValueFd(0));
            if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
            const fields = input as { passphrase?: unknown; confirmation?: unknown };
            first = typeof fields.passphrase === 'string' ? fields.passphrase : undefined;
            second = typeof fields.confirmation === 'string' ? fields.confirmation : undefined;
          } else {
            first = await cli.promptSecret('Bundle passphrase (12+ characters): ');
            second = await cli.promptSecret('Repeat bundle passphrase: ');
          }
          if (first === undefined || second === undefined || first !== second || first.length < desktopVaultPolicy.passphrase_min_length) {
            if (options.json) cli.output.log(JSON.stringify({ status: 'invalid-passphrase' }));
            else cli.output.error('bundle passphrase was not accepted');
            cli.setExitCode(1);
            return;
          }
          const secrets: Record<string, string> = {};
          const ids = await cli.listSecrets();
          let excluded = 0;
          for (const id of ids) {
            // Only catalogued static API keys (and user-declared encrypted-bundle slots) transfer.
            if (!isExportableSecretId(id)) { excluded++; continue; }
            const value = await cli.getSecret(id);
            if (value !== undefined) secrets[id] = value;
          }
          const contents = await encryptSecretBundle({ version: SECRETS_VERSION, secrets }, first);
          await cli.writeBundleFile(options.to, contents);
          cli.output.log(options.json ? JSON.stringify({ status: 'exported', count: Object.keys(secrets).length, excluded }) : label === 'credential'
            ? `exported ${Object.keys(secrets).length} static credentials · encrypted · rotating login credentials excluded; sign in on destination`
            : `exported ${Object.keys(secrets).length} secrets · encrypted · non-catalog names and rotating login credentials excluded; sign in on destination`);
          cli.setExitCode(0);
        } catch {
          if (options.json) cli.output.log(JSON.stringify({ status: 'error' }));
          else cli.output.error(`${label} export failed`);
          cli.setExitCode(1);
        }
      });
    redactParserErrors(command);
  };

  const registerEncryptedImport = (parent: Command, label: 'secret' | 'credential'): void => {
    const command = parent.command('import <file>')
      .description(`Import an encrypted static ${label} bundle; existing names require explicit confirmation.`)
      .option('--overwrite', 'Allow replacing names already in the secret store after confirmation')
      .option('--passphrase-stdin', 'Read a JSON passphrase and confirmed names from a pipe')
      .option('--preview', 'Inspect collisions without changing the vault (requires --passphrase-stdin)')
      .option('--json', 'Return a structured result')
      .option('--report-status', 'Return a successful exit when a JSON status is available')
      .allowExcessArguments(false)
      .action(async (file: string, options: { overwrite?: boolean; passphraseStdin?: boolean; preview?: boolean; json?: boolean; reportStatus?: boolean }) => {
        if (!options.passphraseStdin && !cli.isInteractive()) {
          cli.output.error(`${label} import requires an interactive terminal`);
          cli.setExitCode(1);
          return;
        }
        try {
          cli.initializeBackend();
          let passphrase: string | undefined;
          let confirmedConflicts: string[] | undefined;
          let expectedBundleHash: string | undefined;
          if (options.passphraseStdin) {
            if (cli.isTerminalFd(0)) throw new Error('terminal input refused');
            const input: unknown = JSON.parse(await cli.readValueFd(0));
            if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
            const fields = input as { passphrase?: unknown; confirmedConflicts?: unknown; expectedBundleHash?: unknown };
            passphrase = typeof fields.passphrase === 'string' ? fields.passphrase : undefined;
            expectedBundleHash = typeof fields.expectedBundleHash === 'string' ? fields.expectedBundleHash : undefined;
            if (Array.isArray(fields.confirmedConflicts) && fields.confirmedConflicts.every((name: unknown) => typeof name === 'string')) confirmedConflicts = fields.confirmedConflicts as string[];
          } else {
            if (options.preview) throw new Error('preview requires piped input');
            passphrase = await cli.promptSecret('Bundle passphrase: ');
          }
          if (passphrase === undefined) {
            if (options.json) cli.output.log(JSON.stringify({ status: 'cancelled' }));
            else cli.output.error(`${label} import cancelled`);
            cli.setExitCode(1);
            return;
          }
          const contents = await cli.readBundleFile(file);
          const bundleHash = createHash('sha256').update(contents).digest('hex');
          if (options.passphraseStdin && !options.preview && expectedBundleHash !== undefined && expectedBundleHash !== bundleHash) {
            cli.output.log(JSON.stringify({ status: 'changed' })); cli.setExitCode(options.json && options.reportStatus ? 0 : 1); return;
          }
          const bundle = await decryptSecretBundle(contents, passphrase);
          const rotatingLoginIds = Object.keys(bundle.secrets).filter((id) => credentialSlotTransferClass(id) === 'rotating-login');
          if (rotatingLoginIds.length) {
            if (options.json) cli.output.log(JSON.stringify({ status: 'unsupported' }));
            else cli.output.error(`bundle contains rotating login credentials that stay with their owner host: ${rotatingLoginIds.join(', ')}`);
            cli.setExitCode(1);
            return;
          }
          const unsupportedIds = Object.keys(bundle.secrets).filter((id) => !isExportableSecretId(id));
          if (unsupportedIds.length) {
            if (options.json) cli.output.log(JSON.stringify({ status: 'unsupported' }));
            else cli.output.error(`bundle contains unsupported secret names: ${unsupportedIds.join(', ')}`);
            cli.setExitCode(1);
            return;
          }
          if (options.passphraseStdin) {
            const existing = new Set(await cli.listSecrets());
            const conflicts = Object.keys(bundle.secrets).filter((id: string) => existing.has(id)).sort();
            if (options.preview) {
              cli.output.log(JSON.stringify({ status: 'preview', count: Object.keys(bundle.secrets).length, conflicts, bundleHash }));
              cli.setExitCode(0);
              return;
            }
            if (conflicts.length && (!options.overwrite || !confirmedConflicts || JSON.stringify([...confirmedConflicts].sort()) !== JSON.stringify(conflicts))) {
              cli.output.log(JSON.stringify({ status: 'conflicts', conflicts }));
              cli.setExitCode(options.json && options.reportStatus ? 0 : 1);
              return;
            }
            const result = await cli.importSecrets(bundle.secrets, conflicts.length > 0, conflicts);
            cli.output.log(JSON.stringify(result.imported ? { status: 'imported', count: Object.keys(bundle.secrets).length } : { status: 'changed' }));
            if (result.imported) await changedHere(Object.keys(bundle.secrets));
            cli.setExitCode(result.imported || (options.json && options.reportStatus) ? 0 : 1);
            return;
          }
          const firstImport = await cli.importSecrets(bundle.secrets, false);
          const collisions = firstImport.conflicts;
          if (collisions.length && !options.overwrite) {
            cli.output.error(`name conflicts: ${collisions.join(', ')} · rerun with --overwrite to confirm`);
            cli.setExitCode(1);
            return;
          }
          if (collisions.length) {
            cli.output.log(`replace names: ${collisions.join(', ')}`);
            const confirmation = await cli.promptSecret(`Type exactly: REPLACE ${collisions.join(',')}`);
            if (confirmation !== `REPLACE ${collisions.join(',')}`) {
              cli.output.error(`${label} import cancelled`);
              cli.setExitCode(1);
              return;
            }
          }
          const result = collisions.length
            ? await cli.importSecrets(bundle.secrets, true, collisions)
            : firstImport;
          if (!result.imported) {
            cli.output.error(result.changedSinceConfirmation ? 'secret names changed during import confirmation' : `${label} import was not applied`);
            cli.setExitCode(1);
            return;
          }
          cli.output.log(label === 'credential'
            ? `imported ${Object.keys(bundle.secrets).length} static credentials · values hidden`
            : `imported ${Object.keys(bundle.secrets).length} secrets · values hidden`);
          await changedHere(Object.keys(bundle.secrets));
          cli.setExitCode(0);
        } catch (error) {
          if (options.json) cli.output.log(JSON.stringify({ status: 'error' }));
          else cli.output.error(error instanceof Error && error.message === 'ELANOUS_IMPORT_BACKEND_UNSUPPORTED'
            ? 'atomic secret import currently requires the file backend'
            : `${label} import failed`);
          cli.setExitCode(1);
        }
      });
    redactParserErrors(command);
  };

  registerEncryptedExport(cred, 'credential');
  registerEncryptedImport(cred, 'credential');

  const setCommand = secret.command('set <id>')
    .description('Prompt for a secret without echo; the value is never accepted as an argument. Scripts pipe it with --stdin or --value-fd.')
    .option('--stdin', 'Read the value from a piped standard input (never a terminal); nothing is echoed')
    .option('--value-fd <fd>', 'Read the value from an already-open file descriptor (never a terminal); nothing is echoed')
    .allowExcessArguments(false)
    .action(async (id: string, options: { stdin?: boolean; valueFd?: string }) => {
      if (!validId(id)) {
        cli.output.error('invalid secret identifier');
        cli.setExitCode(1);
        return;
      }
      let pipedFd: number | undefined;
      if (options.stdin && options.valueFd !== undefined) {
        cli.output.error('secret set takes either --stdin or --value-fd, not both');
        cli.setExitCode(1);
        return;
      }
      if (options.stdin) pipedFd = 0;
      else if (options.valueFd !== undefined) {
        pipedFd = /^[0-9]+$/.test(options.valueFd) ? Number(options.valueFd) : Number.NaN;
        if (!Number.isSafeInteger(pipedFd)) {
          cli.output.error('secret set --value-fd needs a file descriptor number');
          cli.setExitCode(1);
          return;
        }
      }
      if (pipedFd !== undefined && cli.isTerminalFd(pipedFd)) {
        // Typing into a terminal descriptor would echo the value; that case keeps the hidden prompt.
        cli.output.error('secret set refuses terminal input on --stdin/--value-fd; omit the flag for the hidden prompt');
        cli.setExitCode(1);
        return;
      }
      if (pipedFd === undefined && !cli.isInteractive()) {
        cli.output.error('secret set requires an interactive terminal, or pipe the value with --stdin or --value-fd');
        cli.setExitCode(1);
        return;
      }
      try {
        let value: string | undefined;
        if (pipedFd === undefined) {
          cli.output.error(secretSetInputGuide(id));
          value = await cli.promptSecret('Secret value: ');
        }
        else {
          let raw: string;
          try { raw = await cli.readValueFd(pipedFd); }
          catch { cli.output.error('secret input could not be read'); cli.setExitCode(1); return; }
          value = parsePipedSecretValue(raw);
          if (value === undefined) {
            cli.output.error('secret value is empty or invalid');
            cli.setExitCode(1);
            return;
          }
        }
        if (value === undefined) {
          cli.output.error('secret input cancelled');
          cli.setExitCode(1);
          return;
        }
        if (!value.trim() || value.includes('\0')) {
          cli.output.error('secret value is empty or invalid');
          cli.setExitCode(1);
          return;
        }
        cli.initializeBackend();
        if (id.startsWith('cred:')) {
          if (!parseCredentialSlotId(id)) {
            cli.output.error(`undeclared credential slot: ${id} (미선언 슬롯 — eln cred declare ${id} --type static-key --env <ENV> 로 먼저 선언하세요)`);
            cli.setExitCode(1);
            return;
          }
          await cli.saveCredentialSlot(id, value);
        } else {
          await cli.saveSecret(id, value);
        }
        cli.output.log(`saved ${id} · ${cli.storageBackend()}`);
        // Masked echo (stderr) so a person can tell the right key went in; the full value never prints.
        cli.output.error(savedSecretConfirmation(id, value));
        await changedHere([id]);
        cli.setExitCode(0);
      } catch {
        cli.output.error('secret could not be stored');
        cli.setExitCode(1);
      }
    });

  const listCommand = secret.command('list')
    .description('List secret names and storage backend; values are never shown.')
    .option('--json', 'Print names, service, storage and a masked suffix')
    .allowExcessArguments(false)
    .action(async (options: { json?: boolean }) => {
      try {
        cli.initializeBackend();
        const ids = await cli.listSecrets();
        if (options.json) {
          const expiry = new Map(cli.listVaultMetadata().map((item: Pick<VaultItemMeta, 'id' | 'expiresAt'>) => [item.id, item.expiresAt]));
          const entries: Array<{ name: string; service: string | null; last4: string | null; storage: string; scope: 'internal' | 'personal'; expiresAt?: string; signUp?: { host: string; account: string } }> = [];
          for (const name of ids) {
            const service = serviceForStoredName(name);
            const internal = isInternalVaultName(name);
            const value = internal ? undefined : await cli.getSecret(name);
            const count = desktopVaultPolicy.last_characters;
            const expiresAt = expiry.get(name);
            // A sign-up nobody saw succeed is shown with its site and account, so that it does not pass for a real one.
            const usernameId = signUpMarkOf(name), account = usernameId ? await cli.getSecret(usernameId) : undefined;
            const signUp = usernameId && account ? { host: usernameId.split(':')[1]!, account } : undefined;
            entries.push({ name, service: service?.id ?? null, last4: value && value.length > count ? value.slice(-count) : null, storage: cli.storageBackend(), scope: internal ? 'internal' : 'personal', ...(expiresAt ? { expiresAt } : {}), ...(signUp ? { signUp } : {}) });
          }
          cli.output.log(JSON.stringify({ entries }));
        } else if (ids.length === 0) cli.output.log('no secrets');
        else {
          cli.output.log('id\tstorage\tlast-test');
          for (const id of ids) cli.output.log(`${id}\t${cli.storageBackend()}\tunknown`);
        }
        cli.setExitCode(0);
      } catch {
        cli.output.error('secret list failed');
        cli.setExitCode(1);
      }
    });

  const checkAndSaveCommand = secret.command('check-and-save')
    .description('Check a piped key before saving; values are never accepted as arguments.')
    .option('--stdin', 'Read JSON from a pipe')
    .allowExcessArguments(false)
    .action(async (options: { stdin?: boolean }) => {
      try {
        if (!options.stdin || cli.isTerminalFd(0)) throw new Error('pipe required');
        const input: unknown = JSON.parse(await cli.readValueFd(0));
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
        const fields = input as { value?: unknown; service?: unknown; replace?: unknown; saveWithoutChecking?: unknown; priorUnavailable?: unknown };
        if (typeof fields.value !== 'string' || !fields.value.trim() || /[\u0000\r\n]/.test(fields.value)) throw new Error('invalid input');
        const value = fields.value.trim();
        const inferred = recognizeServiceKey(value);
        const service = typeof fields.service === 'string'
          ? SERVICE_KEY_CATALOG.find((entry: ServiceKeyCatalogEntry) => entry.id === fields.service && entry.kind === 'api-key')
          : inferred;
        if (!service) { cli.output.log(JSON.stringify({ status: 'choose-provider' })); cli.setExitCode(0); return; }
        cli.initializeBackend();
        const ids = await cli.listSecrets();
        let name: string | undefined;
        if (typeof fields.replace === 'string') {
          const previousService = serviceForStoredName(fields.replace);
          if (!validId(fields.replace) || isInternalVaultName(fields.replace) || !ids.includes(fields.replace) || (previousService && previousService.id !== service.id)) throw new Error('invalid replacement');
          name = fields.replace;
        } else {
          const base = service.envNames[0];
          if (!base) throw new Error('service has no key slot');
          name = base;
          for (let n = desktopVaultPolicy.next_account_start; ids.includes(name); n++) name = `${base}_${n}`;
        }
        const acceptedOffline = fields.saveWithoutChecking === true && fields.priorUnavailable === true;
        const result = acceptedOffline ? { result: 'unavailable' as const } : await cli.verifySecret(service.id, value);
        // «Save without checking» also covers a service that has no check at all; a key its service refused is never saved this way.
        const accepted = result.result === 'verified' || (result.result === 'unavailable' && acceptedOffline)
          || (result.result === 'unsupported' && fields.saveWithoutChecking === true);
        if (!accepted) { cli.output.log(JSON.stringify({ status: result.result, service: service.id })); cli.setExitCode(0); return; }
        if (name.startsWith('cred:')) {
          if (!parseCredentialSlotId(name)) throw new Error('invalid slot');
          await cli.saveCredentialSlot(name, value);
        } else await cli.saveSecret(name, value);
        cli.output.log(JSON.stringify({ status: 'saved', service: service.id, name, ...(result.result === 'verified' ? {} : { unchecked: true }) }));
        await changedHere([name]);
        cli.setExitCode(0);
      } catch {
        cli.output.log(JSON.stringify({ status: 'error' }));
        cli.setExitCode(1);
      }
    });
  redactParserErrors(checkAndSaveCommand);

  const removeCommand = secret.command('rm <id>')
    .description('Remove a stored secret by name; legacy app-prefixed IDs remain removable unless their lifecycle ledger owns them.')
    .allowExcessArguments(false)
    .action(async (id: string) => {
      if (!validRemovalId(id)) {
        cli.output.error('invalid secret identifier');
        cli.setExitCode(1);
        return;
      }
      try {
        cli.initializeBackend();
        const removed = id.startsWith('cred:')
          ? parseCredentialSlotId(id) ? await cli.removeCredentialSlot(id) : false
          : await cli.removeSecret(id);
        cli.output.log(removed ? `removed ${id}` : `not found ${id}`);
        if (removed) await changedHere([id]);
        cli.setExitCode(removed ? 0 : 1);
      } catch {
        cli.output.error('secret could not be removed');
        cli.setExitCode(1);
      }
    });

  const testCommand = secret.command('test <id>')
    .description('Make one bounded service verification request; only a status is displayed.')
    .option('--json', 'Print a structured result without the secret value')
    .option('--report-status', 'Return a successful exit when a JSON status is available')
    .allowExcessArguments(false)
    .action(async (id: string, options: { json?: boolean; reportStatus?: boolean }) => {
      if (!validId(id)) {
        cli.output.error('invalid secret identifier');
        cli.setExitCode(1);
        return;
      }
      const service = serviceForStoredName(id);
      if (!service) {
        if (options.json) cli.output.log(JSON.stringify({ id, status: 'unsupported' }));
        else cli.output.error('secret test is unsupported for this id');
        cli.setExitCode(options.json && options.reportStatus ? 0 : 2);
        return;
      }
      try {
        cli.initializeBackend();
        const value = await cli.getSecret(id);
        if (!value) {
          cli.output.log(options.json ? JSON.stringify({ id, service: service.id, status: 'missing' }) : `test ${id} · missing`);
          cli.setExitCode(options.json && options.reportStatus ? 0 : 1);
          return;
        }
        const result = await cli.verifySecret(service.id, value);
        const status = result.httpStatus === undefined ? result.result : `${result.result} · HTTP ${result.httpStatus}`;
        cli.output.log(options.json ? JSON.stringify({ id, service: service.id, status: result.result, ...(result.httpStatus === undefined ? {} : { httpStatus: result.httpStatus }) }) : `test ${id} · ${status}`);
        cli.setExitCode(result.result === 'verified' || (options.json && options.reportStatus) ? 0 : 1);
      } catch {
        if (options.json) cli.output.log(JSON.stringify({ id, status: 'error' }));
        else cli.output.error('secret test failed');
        cli.setExitCode(1);
      }
    });

  registerEncryptedExport(secret, 'secret');
  registerEncryptedImport(secret, 'secret');

  const syncCommand = vaultSyncOptions(secret.command('sync [host]'))
    .description('Keep the member vault the same on every computer; with a host, send an encrypted bundle over SSH instead.')
    .option('--watch', 'Go on until standard input closes: one line after each change')
    .allowExcessArguments(false)
    .action(async (host: string | undefined, options: SecretSyncCliOptions) => {
      if (host === undefined) { await syncMemberVault(options, vaultSyncDeps()); return; }
      if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,253}$/.test(host)) {
        cli.output.error('invalid SSH host');
        cli.setExitCode(1);
        return;
      }
      if (!cli.isInteractive()) {
        cli.output.error('secret sync requires an interactive terminal');
        cli.setExitCode(1);
        return;
      }
      try {
        cli.initializeBackend();
        const first = await cli.promptSecret('Bundle passphrase (12+ characters): ');
        const second = await cli.promptSecret('Repeat bundle passphrase: ');
        if (first === undefined || second === undefined || first !== second || first.length < 12) {
          cli.output.error('bundle passphrase was not accepted');
          cli.setExitCode(1);
          return;
        }
        const secrets: Record<string, string> = {};
        for (const id of await cli.listSecrets()) {
          if (!isExportableSecretId(id)) continue;
          const value = await cli.getSecret(id);
          if (value !== undefined) secrets[id] = value;
        }
        const contents = await encryptSecretBundle({ version: SECRETS_VERSION, secrets }, first);
        await cli.syncBundle(host, contents);
        cli.output.log(`synced ${Object.keys(secrets).length} secrets · encrypted · non-catalog names and rotating login credentials excluded; destination import confirmed`);
        cli.setExitCode(0);
      } catch (error) {
        cli.output.error(error instanceof Error && error.message.startsWith('ELANOUS_SECRET_SYNC_CLEANUP:')
          ? error.message.slice('ELANOUS_SECRET_SYNC_CLEANUP: '.length)
          : 'secret sync failed');
        cli.setExitCode(1);
      }
    });

  const importEnvCommand = secret.command('import-env <file>')
    .description('Absorb literal export KEY=value lines into the secret store without displaying values.')
    .option('--overwrite', 'Allow replacing names already in the secret store after confirmation')
    .allowExcessArguments(false)
    .action(async (file: string, options: { overwrite?: boolean }) => {
      if (!cli.isInteractive()) {
        cli.output.error('secret import-env requires an interactive terminal');
        cli.setExitCode(1);
        return;
      }
      try {
        cli.initializeBackend();
        const secrets = parseSecretEnvFile(await cli.readEnvFile(file));
        if (!Object.keys(secrets).length) {
          cli.output.error('environment file contains no secret assignments');
          cli.setExitCode(1);
          return;
        }
        const unsupported = Object.keys(secrets).filter((name) => !isImportableEnvName(name));
        if (unsupported.length) {
          cli.output.error(`unsupported environment variable names: ${unsupported.join(', ')}`);
          cli.setExitCode(1);
          return;
        }
        const firstImport = await cli.importSecrets(secrets, false);
        const collisions = firstImport.conflicts;
        if (collisions.length && !options.overwrite) {
          cli.output.error(`name conflicts: ${collisions.join(', ')} · rerun with --overwrite to confirm`);
          cli.setExitCode(1);
          return;
        }
        if (collisions.length) {
          cli.output.log(`replace names: ${collisions.join(', ')}`);
          const exact = `REPLACE ${collisions.join(',')}`;
          if (await cli.promptSecret(`Type exactly: ${exact}`) !== exact) {
            cli.output.error('secret import-env cancelled');
            cli.setExitCode(1);
            return;
          }
        }
        const result = collisions.length ? await cli.importSecrets(secrets, true, collisions) : firstImport;
        if (!result.imported) {
          cli.output.error(result.changedSinceConfirmation ? 'secret names changed during import confirmation' : 'secret import-env was not applied');
          cli.setExitCode(1);
          return;
        }
        cli.output.log(`absorbed ${Object.keys(secrets).length} environment names · values hidden · back up then empty the plaintext file`);
        await changedHere(Object.keys(secrets));
        cli.setExitCode(0);
      } catch {
        cli.output.error('secret import-env failed');
        cli.setExitCode(1);
      }
    });

  const envCommand = secret.command('env')
    .description('Print shell-quoted exports to a pipe; terminal output requires --print.')
    .option('--print', 'Explicitly allow secret values on a terminal')
    .requiredOption('--names <names>', 'Comma-separated environment variable names')
    .allowExcessArguments(false)
    .action(async (options: { names: string; print?: boolean }) => {
      try {
        if (cli.isStdoutTTY() && options.print !== true) {
          cli.output.error('secret env refuses terminal output; use a pipe or explicitly pass --print');
          cli.setExitCode(1);
          return;
        }
        cli.initializeBackend();
        const names = options.names.split(',');
        const secrets: Record<string, string> = {};
        for (const name of names) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('invalid environment variable name');
          const value = await cli.getSecret(name);
          if (value !== undefined) secrets[name] = value;
        }
        cli.output.log(renderSecretEnvExports(secrets, names).trimEnd());
        cli.setExitCode(0);
      } catch (error) {
        cli.output.error(error instanceof Error && /^(missing secrets:|invalid environment variable name|duplicate environment variable name|at least one environment variable name)/.test(error.message)
          ? error.message
          : 'secret env failed');
        cli.setExitCode(1);
      }
    });

  for (const command of [setCommand, listCommand, removeCommand, testCommand, syncCommand, importEnvCommand, envCommand]) redactParserErrors(command);
  return secret;
}
