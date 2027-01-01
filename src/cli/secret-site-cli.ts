import { localMyInfoPresence } from '../nexus/config/secrets/file-backend.js';
import { MY_INFO_PREFIX, isMyInfoId, validProfile } from '../browser-shared/my-info-policy.js';
import { selectSiteCredentialIds, signUpMarkId, siteAccountTag } from '../browser-shared/site-credentials.js';
import { localPasswordHealth } from '../browser-shared/leaked-passwords.js';
// BROWSER-SECRET-INJECT (0.4.5) · `elanous secret site <host> [--check]` — the desktop app's one door to a saved site sign-in.
// The Elanous desktop main process (Electron/Node — it cannot load the bun-only vault backend) runs this command with a pipe,
// gets {username?, password?} for the legacy ids or the account-tagged ids, and fills the page itself; agents never call it
// and never see its output. Account names arrive in stdin JSON and --check answers presence only (no value is read).
// Values go to a pipe only: a terminal is refused,
// like `secret env`. Ids come from graphs/policies/desktop-browser.yaml (credentials.id_prefix / *_suffix).

import type { Command } from 'commander';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isatty } from 'node:tty';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { checkVaultOwner, holdsCompanyVault, readVaultOwner, vaultOwnerPath, writeVaultOwner, type VaultAccount, type VaultClaim } from './vault-owner.js';
import policyPack from '../../graphs/policies/desktop-browser.yaml';
import { deleteSecretAsync, getSecretAsync, listSecretIdsAsync, selectBackendFromConfig, importSecretBatchAsync } from '../nexus/config/secrets/index.js';

const SITE_HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;

export interface SecretSiteCliDeps {
  isStdoutTTY?: () => boolean;
  isStdinTTY?: () => boolean;
  readInput?: () => Promise<string>;
  inputLines?: () => AsyncIterable<string>;
  importSecrets?: typeof importSecretBatchAsync;
  fieldStore?: () => Promise<BrowserFieldStore>;
  recordUse?: (row: BrowserFieldUse) => void;
  initializeBackend?: () => void;
  getSecret?: (id: string) => Promise<string | undefined>;
  listSecrets?: () => Promise<string[]>;
  leakFetch?: typeof fetch;
  removeSecret?: (id: string) => Promise<unknown>;
  myInfoPresence?: (profile: string) => ReturnType<typeof localMyInfoPresence>;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
  /** The account signed in now, null when nobody is. */
  readAccount?: (session?: string) => Promise<VaultAccount | null>;
  companyKeys?: () => boolean;
  ownerPath?: string;
}

function siteIds(host: string): { username: string; password: string } {
  const c = (policyPack as { credentials?: { id_prefix?: unknown; username_suffix?: unknown; password_suffix?: unknown } }).credentials;
  if (typeof c?.id_prefix !== 'string' || typeof c.username_suffix !== 'string' || typeof c.password_suffix !== 'string') {
    throw new Error('desktop-browser policy: credentials.id_prefix / username_suffix / password_suffix missing');
  }
  return { username: `${c.id_prefix}${host}${c.username_suffix}`, password: `${c.id_prefix}${host}${c.password_suffix}` };
}
function siteCredentialRules(): { idPrefix: string; usernameSuffix: string; passwordSuffix: string; httpHosts: readonly string[] } {
  const c = (policyPack as { credentials?: { id_prefix?: unknown; username_suffix?: unknown; password_suffix?: unknown } }).credentials;
  if (typeof c?.id_prefix !== 'string' || typeof c.username_suffix !== 'string' || typeof c.password_suffix !== 'string') throw new Error('desktop-browser policy: credential suffixes missing');
  return { idPrefix: c.id_prefix, usernameSuffix: c.username_suffix, passwordSuffix: c.password_suffix, httpHosts: [] };
}

function accountTag(host: string, account: string): string {
  return siteAccountTag(host, account);
}

function accountSiteIds(host: string, account: string): { username: string; password: string } {
  const ids = siteIds(host);
  const tag = `-${accountTag(host, account)}`;
  const username = `${ids.username}${tag}`;
  const password = `${ids.password}${tag}`;
  if (username.length > 128 || password.length > 128) throw new Error('saved sign-in name is too long');
  return { username, password };
}

function accountName(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const normalized = value.trim().normalize('NFC').toLowerCase();
  return normalized || undefined;
}

function parseAccountInput(text: string): { account?: string; credential?: { username?: string; password: string }; claim?: VaultClaim; session?: string; signUp?: true } {
  if (Buffer.byteLength(text) > 64 * 1024) throw new Error('input too large');
  if (!text.trim()) return {};
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid input');
  const record = value as Record<string, unknown>;
  const account = record.account === undefined ? undefined : accountName(record.account);
  if (record.account !== undefined && !account) throw new Error('invalid account');
  const claimRaw = record.claim;
  const claim = claimRaw && typeof claimRaw === 'object' ? claimRaw as Record<string, unknown> : undefined;
  const parsedClaim = claim && (claim.kind === 'personal' || claim.kind === 'company') ? { kind: claim.kind, ...(typeof claim.org === 'string' && claim.org ? { org: claim.org } : {}) } as VaultClaim : undefined;
  const hasCredential = 'password' in record || 'username' in record;
  if (!hasCredential) return { account };
  if (claimRaw !== undefined && !parsedClaim) throw new Error('invalid input');
  if (record.session !== undefined && (typeof record.session !== 'string' || !record.session)) throw new Error('invalid input');
  if (Object.keys(record).some(k => !['account', 'username', 'password', 'claim', 'session', 'signUp'].includes(k)) || (record.signUp !== undefined && record.signUp !== true) || typeof record.password !== 'string' || !record.password ||
      (record.username !== undefined && typeof record.username !== 'string')) throw new Error('invalid input');
  return { account, credential: { ...(record.username !== undefined ? { username: record.username } : {}), password: record.password }, ...(parsedClaim ? { claim: parsedClaim } : {}), ...(record.session ? { session: record.session as string } : {}), ...(record.signUp ? { signUp: true as const } : {}) };
}
const signedInAccount = async (session?: string): Promise<VaultAccount | null> => (await import('./secret-backup-cli.js')).signedInVaultAccount(session);
/** Only a known reason word leaves this command; anything else leaves without one. */
function safeReason(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : '';
  return message.includes(':401') ? 'BACKUP_SESSION_EXPIRED' : /^BACKUP_[A-Z_]+/.exec(message)?.[0];
}

interface BrowserFieldStore {
  getSecretAsync(id: string): Promise<string | undefined>;
  setSecretAsync(id: string, value: string): Promise<unknown>;
}

interface BrowserFieldUse { service: string; name: string; operation: 'read' | 'save'; actor: 'secret browser-field' }

/** One line per call, written before the vault is touched. A line that cannot be written stops the call. Never a value. */
function recordFieldUse(row: BrowserFieldUse): void {
  const dir = join(getElanousConfigDir(), 'desktop');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dir, 'browser-vault.jsonl'), JSON.stringify({ ...row, time: new Date().toISOString() }) + '\n', { mode: 0o600 });
}

async function defaultBrowserFieldStore(): Promise<BrowserFieldStore> {
  const vault = await import('../nexus/config/secrets/index.js');
  if (process.platform === 'win32' && vault.selectBackendFromConfig() === 'file') {
    const { createNodeDpapi } = await import('../platform/dpapi-node.js');
    const { protectedSiteVault } = await import('../nexus/config/secrets/file-backend.js');
    const policy = (await import('../../graphs/policies/desktop-browser-policy.js')).default as { credentials: { cli_timeout_ms: number } };
    return protectedSiteVault(createNodeDpapi(Math.min(2 ** 31 - 1, Math.max(1, policy.credentials.cli_timeout_ms))));
  }
  return vault;
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 64 * 1024) throw new Error('input too large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function registerSecretSiteCommand(secret: Command, deps: SecretSiteCliDeps = {}): Command {
  const io = deps.output ?? console;
  const exit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const stdoutTTY = deps.isStdoutTTY ?? (() => isatty(1));
  const init = deps.initializeBackend ?? (() => { selectBackendFromConfig(); });
  const get = deps.getSecret ?? getSecretAsync;
  const list = deps.listSecrets ?? listSecretIdsAsync;
  secret.command('browser-field <id>')
    .option('--save-stdin', 'Save the protected field from stdin')
    .option('--check', 'Report presence only')
    .allowExcessArguments(false)
    .action(async (id: string, opts: { saveStdin?: boolean; check?: boolean }) => {
      try {
        if (isMyInfoId(id)) {
          if (!opts.check || opts.saveStdin || !validProfile(id.slice(MY_INFO_PREFIX.length))) throw new Error('private field');
          io.log(JSON.stringify((deps.myInfoPresence ?? localMyInfoPresence)(id.slice(MY_INFO_PREFIX.length))));
          exit(0);
          return;
        }
        const match = /^site:([^:]+):([A-Za-z][\w.-]*)$/.exec(id);
        if (!match || !/^[a-z0-9][a-z0-9.-]{0,252}$/.test(match[1]!)) throw new Error('invalid field');
        if (opts.check) {
          if (opts.saveStdin) throw new Error('invalid input');
          init();
          io.log(JSON.stringify({ name: id, exists: (await list()).includes(id) }));
          exit(0);
          return;
        }
        if (opts.saveStdin && (deps.isStdinTTY ?? (() => isatty(0)))()) throw new Error('terminal');
        if (!opts.saveStdin && stdoutTTY()) throw new Error('terminal');
        let value: string | undefined;
        if (opts.saveStdin) {
          const input = await (deps.readInput ?? readStdin)();
          if (Buffer.byteLength(input) > 64 * 1024) throw new Error('input too large');
          const parsed: unknown = JSON.parse(input);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid input');
          const record = parsed as Record<string, unknown>;
          if (Object.keys(record).length !== 1 || typeof record.value !== 'string' || !record.value) throw new Error('invalid input');
          value = record.value;
        }
        (deps.recordUse ?? recordFieldUse)({ service: match[1]!, name: id, operation: opts.saveStdin ? 'save' : 'read', actor: 'secret browser-field' });
        init();
        const store = await (deps.fieldStore ?? defaultBrowserFieldStore)();
        if (value !== undefined) {
          await store.setSecretAsync(id, value);
          io.log('{"saved":true}');
        } else {
          io.log(JSON.stringify({ value: (await store.getSecretAsync(id)) ?? null }));
        }
        exit(0);
      } catch {
        io.error('secret browser-field failed');
        exit(1);
      }
    });

  /** One question about one site, for the one-shot command and for the command that stays up. */
  const answerSite = async (host: string, ask: { check?: boolean; list?: boolean; account?: string; claim?: VaultClaim; session?: string; credential?: { username?: string; password: string }; signUp?: true }): Promise<Record<string, unknown>> => {
    init();
    const legacy = siteIds(host);
    if (ask.credential) {
      const { username, password } = ask.credential;
      const ownerPath = deps.ownerPath ?? vaultOwnerPath();
      const recorded = readVaultOwner(ownerPath), companyKeys = (deps.companyKeys ?? holdsCompanyVault)();
      const account = await (deps.readAccount ?? signedInAccount)(ask.session);
      // Nobody is signed in, nobody owns this vault and it holds no company keys: the sign-in stays on this computer, as before.
      const ownerless = !recorded && !companyKeys && !account;
      if (!ownerless && !account) throw new Error('BACKUP_SESSION_MISSING');
      const owner = account ? checkVaultOwner({ owner: recorded, account, companyKeys, claim: recorded ? undefined : ask.claim }) : null;
      const selection = await selectSiteCredentialIds(host, siteCredentialRules(), ask.account, username, get, list);
      let ids = selection.primary;
      if (ask.account) {
        if (typeof username !== 'string' || !username || accountTag(host, username) !== accountTag(host, ask.account)) throw new Error('account does not match username');
      } else if (!username && ((await get(legacy.username)) !== undefined || (await get(legacy.password)) !== undefined || (await list()).some(id => id.startsWith(`${legacy.username}-`) || id.startsWith(`${legacy.password}-`)))) {
        throw new Error('a sign-in without a username can only be saved when the site has no saved sign-in');
      }
      // A sign-in for a sign-up that is still open carries its mark from the first moment. Any other save is one that worked.
      const mark = signUpMarkId(ids.username);
      if (ask.signUp && (!mark || (await list()).some(id => id === ids.username || id === ids.password))) throw new Error('a sign-up needs a new account');
      const values = {
        ...(ask.signUp && mark ? { [mark]: 'open' } : {}),
        [ids.password]: password,
        ...(username !== undefined ? { [ids.username]: username } : {}),
        ...(selection.secondary ? { [selection.secondary.password]: password, ...(username !== undefined ? { [selection.secondary.username]: username } : {}) } : {}),
      };
      const result = await (deps.importSecrets ?? importSecretBatchAsync)(values, true);
      if (!result.imported) throw new Error('save failed');
      if (!ask.signUp && mark && (await list()).includes(mark)) await (deps.removeSecret ?? deleteSecretAsync)(mark);
      if (owner && !recorded) writeVaultOwner(ownerPath, owner);
      return { saved: true };
    }
    if (ask.check) {
      const selection = await selectSiteCredentialIds(host, siteCredentialRules(), ask.account, undefined, get, list);
      const ids = selection.primary;
      const present = new Set(await list());
      const username = present.has(ids.username), password = present.has(ids.password);
      if (!ask.account) return { username, password };
      if (username && password) return { username: true, password: true, ...(ids.username === legacy.username ? { legacy: true } : {}) };
      return { username: false, password: false };
    }
    if (ask.list) {
      const prefix = `${siteIds(host).username}-`;
      const names = new Set<string>(), unconfirmed: string[] = [];
      const present = new Set(await list());
      for (const id of present) {
        if (!id.startsWith(prefix) || !/^[0-9a-f]{16}$/.test(id.slice(prefix.length))) continue;
        const passwordId = `${siteIds(host).password}-${id.slice(prefix.length)}`;
        if (!present.has(passwordId)) continue;
        const value = await get(id);
        if (typeof value === 'string' && value && accountTag(host, value) === id.slice(prefix.length)) { names.add(value); if (present.has(signUpMarkId(id)!)) unconfirmed.push(value); }
      }
      // Which accounts there are needs no password: that one exists is enough, and it is read only to be filled in.
      const legacyUsername = present.has(legacy.password) ? await get(legacy.username) : undefined;
      if (typeof legacyUsername === 'string' && legacyUsername) names.add(legacyUsername);
      let vault: string | undefined;
      try { vault = readVaultOwner(deps.ownerPath ?? vaultOwnerPath())?.kind; } catch { /* the save itself refuses an unreadable record */ }
      return { accounts: [...names], ...(unconfirmed.length ? { unconfirmed } : {}), ...(vault ? { vault } : {}) };
    }
    const ids = (await selectSiteCredentialIds(host, siteCredentialRules(), ask.account, undefined, get, list)).primary;
    const [username, password] = await Promise.all([get(ids.username), get(ids.password)]);
    if (ask.account && (typeof username !== 'string' || !username || typeof password !== 'string' || !password || accountTag(host, username) !== accountTag(host, ask.account))) return {};
    return { ...(username ? { username } : {}), ...(password ? { password } : {}) };
  };

  // Only metadata crosses the pipe; a failed read is never reported as a clean result.
  secret.command('site-health')
    .description('For the desktop vault: local site password health over a pipe.')
    .allowExcessArguments(false)
    .action(async () => {
      if (stdoutTTY() || (deps.isStdinTTY ?? (() => isatty(0)))()) { io.error('secret site-health requires a pipe'); exit(1); return; }
      try {
        const input: unknown = JSON.parse(await (deps.readInput ?? readStdin)());
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join() !== 'externalChecks' || typeof (input as { externalChecks?: unknown }).externalChecks !== 'boolean') throw new Error('invalid input');
        init();
        io.log(JSON.stringify(await localPasswordHealth(list, get, { enabled: (input as { externalChecks: boolean }).externalChecks, fetch: deps.leakFetch })));
        exit(0);
      } catch { io.error('secret site-health failed'); exit(1); }
    });

  // The start of this command takes seconds on a slow PC, the vault itself milliseconds: the app starts it once and asks many times.
  secret.command('site-serve')
    .description('For the Elanous desktop app: answers saved site sign-in questions, one JSON line each, over its own pipe until the pipe closes.')
    .allowExcessArguments(false)
    .action(async () => {
      if (stdoutTTY() || (deps.isStdinTTY ?? (() => isatty(0)))()) { io.error('secret site-serve is read by the desktop app through a pipe'); exit(1); return; }
      for await (const line of (deps.inputLines ?? (() => createInterface({ input: process.stdin })))()) {
        let id: unknown;
        try {
          const ask = JSON.parse(line) as Record<string, unknown>;
          id = ask.id;
          if (!Number.isInteger(id) || !['capabilities', 'list', 'check', 'read', 'save'].includes(String(ask.op))) throw new Error('invalid input');
          if (ask.op === 'capabilities') { io.log(JSON.stringify({ id, answer: { accounts: true } })); continue; }
          const host = String(ask.host).toLowerCase();
          if (!SITE_HOST.test(host)) throw new Error('invalid input');
          const input = ask.credential && typeof ask.credential === 'object' ? parseAccountInput(JSON.stringify(ask.credential)) : {};
          if (ask.op === 'save' && !input.credential) throw new Error('invalid input');
          const answer = await answerSite(host, ask.op === 'save' ? input : { account: input.account ?? accountName(ask.account), check: ask.op === 'check', list: ask.op === 'list' });
          io.log(JSON.stringify({ id, answer }));
        } catch (error) {
          io.log(JSON.stringify({ id: Number.isInteger(id) ? id : null, failed: true, ...(safeReason(error) ? { code: safeReason(error) } : {}) }));
        }
      }
      exit(0);
    });

  return secret.command('site <host>')
    .description('For the Elanous desktop app: a saved site sign-in (site:<host>:username/password) as JSON to a pipe; --check reports presence only.')
    .option('--check', 'Report which of username/password are saved, without reading values')
    .option('--save-stdin', 'Save a sign-in from a JSON object on stdin')
    .option('--account-stdin', 'Read the account name from the JSON object on stdin')
    .option('--list', 'List account names saved for this host')
    .allowExcessArguments(false)
    .action(async (rawHost: string, opts: { check?: boolean; saveStdin?: boolean; accountStdin?: boolean; list?: boolean }) => {
      const host = rawHost.toLowerCase();
      if (!SITE_HOST.test(host)) { io.error('secret site: invalid host'); exit(2); return; }
      try {
        if (opts.saveStdin && (opts.check || opts.list || (deps.isStdinTTY ?? (() => isatty(0)))())) throw new Error('invalid input');
        if (opts.accountStdin && (deps.isStdinTTY ?? (() => isatty(0)))()) throw new Error('terminal');
        if (!opts.saveStdin && !opts.check && stdoutTTY()) { io.error('secret site refuses terminal output; it is read by the desktop app through a pipe'); exit(1); return; }
        const needsInput = opts.accountStdin || opts.saveStdin;
        const input = needsInput ? parseAccountInput(await (deps.readInput ?? readStdin)()) : {};
        if (opts.accountStdin && !input.account) throw new Error('invalid account');
        io.log(JSON.stringify(await answerSite(host, { ...input, check: opts.check, list: opts.list })));
        exit(0);
      } catch (error) {
        io.error(['secret site failed', safeReason(error)].filter(Boolean).join(' '));
        exit(1);
      }
    });
}
