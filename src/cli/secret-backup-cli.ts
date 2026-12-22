import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/desktop-first-run.yaml';
import { readBoundedFd } from '../platform/read-bounded-fd.js';
import { wrapRecovery } from './backup-handoff.js';
import type { Command } from 'commander';
import { selectBackendFromConfig } from '../nexus/config/secrets/index.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { requestSecretCloudScope } from '../secret/sync/generation.js';
import { privateText, writeBackupPrivate, recoveryText, drillSecretBackup, readBackupDrillDigest, pushSecretBackup, restoreSecretBackup, statusSecretBackup,
  type SecretBackupDeps, type SecretBackupOptions } from './secret-backup-service.js';

export interface SecretBackupCliDeps extends SecretBackupDeps {
  initializeBackend?: () => void;
  environment?: Readonly<Record<string, string | undefined>>;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
}

type CliOptions = { url?: string; sessionFile?: string; identityFile?: string; json?: boolean; recoveryKeyStdin?: boolean; overwrite?: boolean };

function safeBackupFailure(error: unknown): { code: string; retry: string } {
  const message = error instanceof Error ? error.message : '';
  const code = /^(BACKUP_[A-Z0-9_]+(?::\d{3}(?::[a-z0-9-]+)*)?|ELANOUS_[A-Z0-9_]+)$/.test(message)
    ? message
    : 'unexpected-error';
  let retry = 'keep-identity-and-retry';
  if (code.includes(':401:') || code === 'BACKUP_SESSION_INVALID') retry = 'relogin-and-retry';
  else if (code.includes('backup-plan-required') || code.includes('backup-quota-exceeded')) retry = 'upgrade-or-provision-plan-then-retry';
  else if (code === 'BACKUP_EMPTY') retry = 'store-secret-then-retry';
  else if (code === 'BACKUP_NEWER_REMOTE' || code === 'BACKUP_UPLOAD_FAILED:409:generation-conflict')
    retry = 'restore-latest-before-pushing';
  else if (code === 'BACKUP_IMPORT_CONFLICT') retry = 'rerun-with-overwrite-or-review-conflicts';
  else if (code === 'BACKUP_RECOVERY_DENIED') retry = 'verify-member-session-and-recovery-identity';
  return { code, retry };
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
      : code.includes(':403:backup-') ? 'BACKUP_PLAN_REQUIRED' : code.split(':')[0] }));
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
  const context = (value: CliOptions): SecretBackupOptions => {
    const origin = new URL(policy.desktop_first_run.member.session_cookie_url).origin;
    const baseUrl = value.url ?? (environment.ELANOUS_NEXUS_URL || origin);
    if (!value.sessionFile && !baseUrl.startsWith('gs:') && new URL(baseUrl).origin !== origin)
      throw new Error('BACKUP_SESSION_SCOPE_MISMATCH');
    const sessionFile = value.sessionFile ?? sessionPath();
    if (!baseUrl.startsWith('gs:') && !existsSync(sessionFile)) throw new Error('BACKUP_SESSION_MISSING');
    return { baseUrl, sessionFile, identityFile: value.identityFile ?? identityPath(),
      machineIdentity: !value.identityFile, ...(value.recoveryKeyStdin ? { recoveryKey: input() } : {}) };
  };
  options(backup.command('push').description('Encrypt local static secrets before uploading ciphertext.'))
    .action(async (value: CliOptions) => {
      try {
        initializeBackend();
        const result = await pushSecretBackup(context(value), deps);
        if (value.json) success(result); else io.log(`backup\t${result.id}\tgeneration=${result.generation}`);
        exit(0);
      } catch (error) {
        if (value.json) return fail(error);
        const { code, retry } = safeBackupFailure(error);
        io.error(`secret backup push failed · reason=${code} · retry=${retry}`);
        exit(1);
      }
    });
  options(backup.command('restore').description('Restore after member authentication and local recovery-key verification.'))
    .option('--recovery-key-stdin', 'Recover a missing machine identity from piped input')
    .option('--overwrite', 'explicitly allow replacement of existing supported static secrets')
    .action(async (value: CliOptions) => {
      try {
        initializeBackend();
        const result = await restoreSecretBackup({ ...context(value), overwrite: value.overwrite === true }, deps);
        if (value.json) success(result); else io.log(`restored\t${result.count}\tgeneration=${result.generation}`);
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
  options(backup.command('status').description('Show member-scoped backup presence without secret values.'))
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
