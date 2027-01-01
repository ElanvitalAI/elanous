import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/desktop-first-run.yaml';
import { readBoundedFd } from '../platform/read-bounded-fd.js';
import { wrapRecovery } from './backup-handoff.js';
import type { Command } from 'commander';
import { selectBackendFromConfig } from '../nexus/config/secrets/index.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { requestSecretCloudScope } from '../secret/sync/generation.js';
import { privateText, writeBackupPrivate, recoveryText, drillSecretBackup, readBackupDrillDigest, pushSecretBackup, restoreSecretBackup, statusSecretBackup, askVaultAccount, listBackupDevices, decideBackupDevice,
  type SecretBackupDeps, type SecretBackupOptions } from './secret-backup-service.js';
import type { VaultAccount, VaultClaim } from './vault-owner.js';

export interface SecretBackupCliDeps extends SecretBackupDeps {
  initializeBackend?: () => void;
  environment?: Readonly<Record<string, string | undefined>>;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
}

type CliOptions = { empty?: boolean; url?: string; sessionFile?: string; sessionStdin?: boolean; identityFile?: string; json?: boolean; recoveryKeyStdin?: boolean; overwrite?: boolean; owner?: string; org?: string };

/** What the member server refused, as one word for the app. A refusal that is not named here is never called a plan. */
const REFUSED: readonly (readonly [string, string])[] = [
  [':device-waiting', 'DEVICE_WAITING'], [':device-refused', 'DEVICE_REFUSED'], [':device-limit', 'DEVICE_LIMIT'], [':device-self', 'DEVICE_SELF'],
  [':device-not-allowed', 'DEVICE_NOT_ALLOWED'], [':device-gone', 'DEVICE_GONE'],
  // Asked again right after this computer signed: the server did not take the time it signed with.
  [':device-required', 'DEVICE_CLOCK'],
  ['backup-company-unknown', 'BACKUP_COMPANY_UNKNOWN'],
  ['policy-consent-required', 'POLICY_CONSENT_REQUIRED'],
  ['backup-app-update-required', 'BACKUP_APP_UPDATE_REQUIRED'], ['backup-company-account-required', 'BACKUP_COMPANY_ACCOUNT_REQUIRED'],
  ['google-signin-required-for-company', 'BACKUP_COMPANY_ACCOUNT_REQUIRED'], [':item-bytes', 'BACKUP_TOO_LARGE'],
  ['backup-quota-exceeded:bytes', 'BACKUP_FULL'], ['backup-quota-exceeded:generations', 'BACKUP_FULL'],
  ['backup-quota-exceeded:kind', 'BACKUP_PLAN_REQUIRED'], ['backup-plan-required', 'BACKUP_PLAN_REQUIRED']];

function safeBackupFailure(error: unknown): { code: string; retry: string } {
  const message = error instanceof Error ? error.message : '';
  const code = /^(BACKUP_[A-Z0-9_]+(?::\d{3}(?::[a-z0-9-]+)*)?|ELANOUS_[A-Z0-9_]+)$/.test(message)
    ? message
    : 'unexpected-error';
  let retry = 'keep-identity-and-retry';
  if (code.includes(':401:') || code === 'BACKUP_SESSION_INVALID') retry = 'relogin-and-retry';
  else if (code.includes(':device-waiting')) retry = 'ask-an-approved-computer-or-a-company-admin-then-retry';
  else if (code.includes('backup-company-unknown')) retry = 'back-up-once-from-the-computer-that-made-this-backup-then-retry';
  else if (code.includes(':device-limit')) retry = 'take-a-computer-off-your-account-then-retry';
  else if (code.includes(':device-required')) retry = 'set-this-computers-clock-then-retry';
  else if (code.includes('policy-consent-required')) retry = 'read-https://elanous.ai/privacy-then-elanous-member-consent-accept';
  else if (code.includes('backup-app-update-required')) retry = 'update-elanous-then-retry';
  else if (code.includes(':item-bytes')) retry = 'remove-keys-you-no-longer-use-then-retry';
  else if (/backup-quota-exceeded:(?:bytes|generations)/.test(code)) retry = 'remove-a-backup-you-no-longer-need-then-retry';
  else if (code.includes('backup-plan-required') || code.includes('backup-quota-exceeded')) retry = 'upgrade-or-provision-plan-then-retry';
  else if (code === 'BACKUP_EMPTY') retry = 'store-secret-then-retry';
  else if (code === 'BACKUP_NEWER_REMOTE' || code === 'BACKUP_UPLOAD_FAILED:409:generation-conflict')
    retry = 'restore-latest-before-pushing';
  else if (code === 'BACKUP_IMPORT_CONFLICT') retry = 'rerun-with-overwrite-or-review-conflicts';
  else if (code === 'BACKUP_OWNER_UNKNOWN') retry = 'say-whose-keys-with---owner-personal-or-company';
  else if (code === 'BACKUP_OWNER_MISMATCH') retry = 'sign-in-with-the-account-this-vault-belongs-to';
  else if (code === 'BACKUP_COMPANY_VAULT' || code === 'BACKUP_COMPANY_ACCOUNT_REQUIRED' || code.includes('company-account-required')) retry = 'sign-in-with-the-company-account';
  else if (code === 'BACKUP_COMPANY_CHOICE_REQUIRED') retry = 'name-the-company-with---org';
  else if (code === 'BACKUP_RECOVERY_DENIED') retry = 'verify-member-session-and-recovery-identity';
  return { code, retry };
}

/** The saved sign-in goes to our own server only; another address needs a session file that was named for it. */
export function memberBaseUrl(value: { readonly url?: string; readonly sessionFile?: string }, environment: Readonly<Record<string, string | undefined>>): string {
  const origin = new URL(policy.desktop_first_run.member.session_cookie_url).origin;
  const baseUrl = value.url ?? (environment.ELANOUS_NEXUS_URL || origin);
  if (!value.sessionFile && !baseUrl.startsWith('gs:') && new URL(baseUrl).origin !== origin)
    throw new Error('BACKUP_SESSION_SCOPE_MISMATCH');
  return baseUrl;
}

/** Who is signed in to Elanous on this computer. null = nobody. An account that cannot be asked right now is a reason, never «nobody». */
export async function signedInVaultAccount(given?: string, deps: SecretBackupCliDeps = {}): Promise<VaultAccount | null> {
  const file = join(deps.stateDir ?? elanousStateRoot(), 'secret-backup', 'member.session');
  const session = given ?? (existsSync(file) ? privateText(file).trim() : undefined);
  if (!session) return null;
  return askVaultAccount({ baseUrl: memberBaseUrl({}, deps.environment ?? process.env), session }, deps);
}

/** Registered under the existing `secret` command in secret-cli.ts. */
export function registerSecretBackupCommands(secret: Command, deps: SecretBackupCliDeps = {}): Command {
  const io = deps.output ?? console;
  const exit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const environment = deps.environment ?? process.env;
  const initializeBackend = deps.initializeBackend ?? (() => { selectBackendFromConfig(); });
  const backup = secret.command('backup').description('Client-encrypted member backup of supported static secrets.');
  const options = (command: Command) => command
    .option('--url <url>', 'HTTPS Nexus origin or approved gs://bucket?names=NAME[,NAME] scope (or ELANOUS_NEXUS_URL)')
    .option('--session-file <path>', 'private member session file (defaults to the active instance)')
    .option('--json')
    .option('--identity-file <path>', 'private local recovery and sender identity file')
    .allowExcessArguments(false);
  const root = () => {
    const dir = join(deps.stateDir ?? elanousStateRoot(), 'secret-backup');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  };
  const input = () => {
    if (process.stdin.isTTY) throw new Error('BACKUP_PIPE_REQUIRED');
    return readBoundedFd(0, 4096).toString().trim(); // browser cookie size ceiling
  };
  const success = (result: object) => io.log(JSON.stringify({ ok: true, ...result }));
  const fail = (error: unknown) => {
    const { code } = safeBackupFailure(error);
    io.log(JSON.stringify({ ok: false, code: code.includes(':401') ? 'BACKUP_SESSION_EXPIRED'
      : REFUSED.find(([sign]) => code.includes(sign))?.[1] ?? code.split(':')[0] }));
    exit(1);
  };
  const sessionPath = () => join(root(), 'member.session');
  const session = backup.command('session');
  for (const op of ['save', 'clear', 'status']) {
    session.command(op).option('--session-file <path>').option('--json').allowExcessArguments(false)
      .action((value: CliOptions) => {
        try {
          const file = value.sessionFile ?? sessionPath();
          if (op === 'clear' && existsSync(file)) unlinkSync(file);
          const present = op === 'save' || existsSync(file);
          if (present) {
            const token = op === 'save' ? input() : privateText(file).trim();
            if (!token || /[\s;\x00-\x1f]/.test(token)) throw new Error('BACKUP_SESSION_INVALID');
            if (op === 'save') writeBackupPrivate(file, token);
          }
          success({ present });
          exit(0);
        } catch (error) { fail(error); }
      });
  }
  const identityPath = () => join(root(), 'identity.json');
  backup.command('recovery-key').option('--json').allowExcessArguments(false).action(() => {
    try {
      success({ wrapped: wrapRecovery(recoveryText(identityPath()), input()) });
      exit(0);
    } catch (error) { fail(error); }
  });
  const claimOf = (value: CliOptions): VaultClaim => {
    if (value.owner !== 'personal' && value.owner !== 'company') throw new Error('BACKUP_OWNER_INVALID');
    return { kind: value.owner, ...(value.org ? { org: value.org } : {}) };
  };
  const owned = (command: Command) => command
    .option('--owner <kind>', 'whose keys these are, asked once: personal | company')
    .option('--org <slug>', 'which company, when the account belongs to several')
    .option('--session-stdin', 'Read the member session from standard input without saving it');
  const context = (value: CliOptions): SecretBackupOptions => {
    const baseUrl = memberBaseUrl(value, environment);
    if (value.sessionStdin && (value.sessionFile || value.recoveryKeyStdin)) throw new Error('BACKUP_SESSION_INVALID'); // one pipe carries one secret
    const sessionFile = value.sessionStdin ? undefined : value.sessionFile ?? sessionPath();
    if (!baseUrl.startsWith('gs:') && !value.sessionStdin && (!sessionFile || !existsSync(sessionFile))) throw new Error('BACKUP_SESSION_MISSING');
    return { baseUrl, sessionFile, ...(value.sessionStdin ? { session: input() } : {}), identityFile: value.identityFile ?? identityPath(),
      machineIdentity: !value.identityFile, ...(value.owner ? { claim: claimOf(value) } : {}), ...(value.recoveryKeyStdin ? { recoveryKey: input() } : {}) };
  };
  owned(options(backup.command('push').description('Encrypt local static secrets before uploading ciphertext.')))
    .option('--empty', 'turn the vault on although nothing is saved here yet')
    .action(async (value: CliOptions) => {
      try {
        initializeBackend();
        const result = await pushSecretBackup({ ...context(value), ...(value.empty ? { empty: true } : {}) }, deps);
        if (value.json) success(result); else io.log(`backup\t${result.id}\tgeneration=${result.generation}`);
        exit(0);
      } catch (error) {
        if (value.json) return fail(error);
        const { code, retry } = safeBackupFailure(error);
        io.error(`secret backup push failed · reason=${code} · retry=${retry}`);
        exit(1);
      }
    });
  owned(options(backup.command('restore').description('Restore after member authentication and local recovery-key verification.')))
    .option('--recovery-key-stdin', 'Recover a missing machine identity from piped input')
    .option('--overwrite', 'explicitly allow replacement of existing supported static secrets')
    .action(async (value: CliOptions) => {
      try {
        initializeBackend();
        const result = await restoreSecretBackup({ ...context(value), overwrite: value.overwrite === true }, deps);
        if (value.json) success(result); else io.log(`restored\t${result.count}\tgeneration=${result.generation}\tsame=${result.same}${result.kept.length ? `\tkept-here=${result.kept.join(',')}` : ''}`);
        exit(0);
      } catch (error) {
        if (value.json) return fail(error);
        const { code, retry } = safeBackupFailure(error);
        io.error(`secret backup restore failed · reason=${code} · retry=${retry}`);
        exit(1);
      }
    });
  backup.command('request-org-scope').description('Request owner review of an organization cloud backup scope.')
    .requiredOption('--bucket <name>', 'proposed cloud bucket')
    .requiredOption('--names <names...>', 'secret names proposed for backup')
    .allowExcessArguments(false)
    .action((value: { bucket: string; names: string[] }) => {
      try {
        const card = requestSecretCloudScope(deps.stateDir ?? elanousStateRoot(), value.bucket, value.names);
        io.log(`cloud-scope\t${card.status}\tdecision=${card.id}`);
        exit(0);
      } catch (error) {
        const { code, retry } = safeBackupFailure(error);
        io.error(`secret backup scope failed · reason=${code} · retry=${retry}`);
        exit(1);
      }
    });
  options(backup.command('drill').description('Verify a recovery without importing secrets.'))
    .requiredOption('--digest-file <path>', 'private file containing the expected recovery digest')
    .requiredOption('--ledger-file <path>', 'private recovery drill ledger')
    .action(async (value: CliOptions & { digestFile: string; ledgerFile: string }) => {
      try {
        const result = await drillSecretBackup({ ...context(value), ledgerFile: value.ledgerFile,
          expectedDigest: readBackupDrillDigest(value.digestFile) }, deps);
        if (value.json) success(result); else io.log(`drill\t${result.status}\tgeneration=${result.generation}`);
        exit(0);
      } catch (error) {
        if (value.json) return fail(error);
        const { code, retry } = safeBackupFailure(error);
        io.error(`secret backup drill failed · reason=${code} · retry=${retry}`);
        exit(1);
      }
    });
  const org = ['--org <slug>', 'which company, when the account belongs to several'] as const;
  const stdin = ['--session-stdin', 'Read the member session from standard input without saving it'] as const;
  const deviceRun = async (value: CliOptions, work: (context: SecretBackupOptions) => Promise<object>) => {
    try {
      const result = await work(context(value));
      if (value.json) success(result); else io.log(JSON.stringify(result, null, 2));
      exit(0);
    } catch (error) {
      if (value.json) return fail(error);
      const { code, retry } = safeBackupFailure(error);
      io.error(`secret backup device failed · reason=${code} · retry=${retry}`);
      exit(1);
    }
  };
  options(backup.command('devices').description('Computers that asked to open the company vault.')).option(...org).option(...stdin)
    .action((value: CliOptions) => deviceRun(value, input => listBackupDevices({ ...input, ...(value.org ? { org: value.org } : {}) }, deps)));
  const device = backup.command('device').description('Answer a computer that asks to open the company vault.');
  for (const decision of ['approve', 'refuse'] as const) options(device.command(`${decision} <id>`)).option(...org).option(...stdin)
    .action((id: string, value: CliOptions) => deviceRun(value, input => decideBackupDevice({ ...input, deviceId: id, decision, ...(value.org ? { org: value.org } : {}) }, deps)));
  options(backup.command('status').description('Show member-scoped backup presence without secret values.'))
    .option('--session-stdin', 'Read the member session from standard input without saving it')
    .action(async (value: CliOptions) => {
      try {
        const result = await statusSecretBackup(context(value), deps);
        if (value.json) success(result); else io.log(`backup\t${result.remote}\tremote=${result.generation ?? 'none'}\tlocal=${result.localGeneration ?? 'none'}`);
        exit(0);
      } catch (error) {
        if (value.json) return fail(error);
        const { code, retry } = safeBackupFailure(error);
        io.error(`secret backup status failed · reason=${code} · retry=${retry}`);
        exit(1);
      }
    });
  return backup;
}
