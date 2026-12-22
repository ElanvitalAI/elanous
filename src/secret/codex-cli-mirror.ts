import * as fs from 'node:fs';
import { join } from 'node:path';

export const CODEX_LEASE_REMOTE_DIR = '.elanous/remote-parent-credentials/cli-mirror';

type Verdict = 'absent' | 'expired' | 'revoked' | 'invalid' | 'ready';

// Self-contained for the SSH probe. Only a verdict and a constrained directory can leave this function.
function inspectMirror(io: typeof fs, dir: string, account?: string, accessOnly = false): { status: Verdict; home?: string } {
  const invalid = { status: 'invalid' } as const;
  const read = (file: string) => {
    if (!io.lstatSync(file).isFile()) throw Error();
    return JSON.parse(io.readFileSync(file, 'utf8'));
  };
  try {
    if (!io.lstatSync(dir).isDirectory()) return invalid;
    const store = read(dir + '/auth.json');
    const primary = store.providers?.['openai-codex'];
    // Other-provider stores and pod snapshots without CLI bindings have their own login path.
    if (!primary || (primary.lease === undefined && !primary.codexHome && primary.source !== 'mirror')) {
      return io.existsSync(dir + '/codex-default') ? invalid : { status: 'absent' };
    }
    const named = account && account !== 'default';
    if (named && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(account)) return invalid;
    const entry = named ? store.providers['openai-codex:' + account] : primary;
    const now = Date.now();
    if (named && primary.lease !== undefined) return invalid;
    if (accessOnly && (entry?.source !== 'mirror' || entry.lease !== undefined)) return invalid;
    const lease = entry?.lease;
    if (lease !== undefined) {
      if (lease?.kind !== 'oauth' || lease.provider !== 'codex' || typeof lease.leaseId !== 'string' || !lease.leaseId
        || typeof lease.owner !== 'string' || !Number.isFinite(lease.issuedAt) || !Number.isFinite(lease.expiresAt)) return invalid;
      if (lease.revokedAt !== undefined) return { status: 'revoked' };
      if (lease.expiresAt <= now) return { status: 'expired' };
    }
    const tokens = entry?.tokens;
    if (!Number.isFinite(tokens?.expiresAt) || tokens.refreshToken || tokens.refresh_token) return invalid;
    if (tokens.expiresAt <= now) return { status: 'expired' };
    const home = dir + (named ? '/codex-accounts/' + account : '/codex-default');
    if (entry.codexHome !== undefined && entry.codexHome !== home) return invalid;
    if (named && !io.lstatSync(dir + '/codex-accounts').isDirectory()) return invalid;
    if (!io.lstatSync(home).isDirectory()) return invalid;
    const cli = read(home + '/auth.json');
    if (cli.auth_mode !== 'chatgpt' || cli.OPENAI_API_KEY || cli.tokens?.refresh_token || cli.tokens?.refreshToken
      || typeof tokens.accessToken !== 'string' || !tokens.accessToken || cli.tokens?.access_token !== tokens.accessToken) return invalid;
    return { status: 'ready', home };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' && !io.existsSync(dir) ? { status: 'absent' } : invalid;
  }
}

export function mirrorHome(home: string, account?: string, pinnedHome?: string) {
  const dir = join(home, CODEX_LEASE_REMOTE_DIR);
  const prefix = join(dir, 'codex-accounts') + '/';
  const pin = account || (pinnedHome?.startsWith(prefix) ? pinnedHome.slice(prefix.length) : undefined);
  const result = inspectMirror(fs, dir, pin);
  if (result.status !== 'ready' && result.status !== 'absent')
    throw mirrorRefusal(result.status);
  return result.home;
}

/** Enumerate verified homes only; credential material never leaves this module. Each account gets the SAME verdict mirrorHome
 *  gives a launch (a current lease-paired mirror stays usable) · an account the store has no entry for is absent, not invalid. */
export function codexMirrorHomes(home: string, accounts: readonly string[]): { homes: Record<string, string>; status: Record<string, Verdict> } | null {
  const dir = join(home, CODEX_LEASE_REMOTE_DIR);
  if (!fs.existsSync(dir)) return null;
  let providers: Record<string, unknown> = {};
  try { providers = JSON.parse(fs.readFileSync(join(dir, 'auth.json'), 'utf8')).providers ?? {}; } catch { /* inspectMirror judges the store */ }
  const homes: Record<string, string> = {};
  const status: Record<string, Verdict> = {};
  let managed = false;
  for (const account of accounts) {
    const unlisted = account !== 'default' && providers['openai-codex'] !== undefined && providers['openai-codex:' + account] === undefined;
    const result = unlisted ? { status: 'absent' as Verdict } : inspectMirror(fs, dir, account);
    status[account] = result.status;
    managed ||= result.status !== 'absent';
    if (result.status === 'ready' && result.home) homes[account] = result.home;
  }
  return managed ? { homes, status } : null;
}

/** The launch refusal for a managed mirror that is not ready (the same words mirrorHome uses). */
export const mirrorRefusal = (status: string): Error => Error('Codex CLI mirror ' + status + '. Renew the access-only mirror on the owner host.');

const codexAccountsScript = `
try {
  const store = JSON.parse(fs.readFileSync(host + "/${CODEX_LEASE_REMOTE_DIR}/auth.json", "utf8"));
  const homes = Object.fromEntries(Object.entries(store.providers || {}).filter(([k]) => k === "openai-codex" || k.startsWith("openai-codex:")).map(([k,v]) => [k.includes(":") ? k.split(":")[1] : "default", [v.codexHome]]));
  const accounts = (${runningCodexAccounts.toString()})(fs, homes);
  if (accounts.length) emit("codex_cli_accounts=" + JSON.stringify(accounts));
} catch {}
`;
export const codexAccountsProbe = "node -e 'const fs=require(\"node:fs\"),host=process.env.HOME;const emit=console.log;" + codexAccountsScript.replaceAll("'", "'\\''") + "' 2>/dev/null";

const probe = (accessOnly: boolean) => `
const fs = require("node:fs"), host = process.env.HOME;
const result = (${inspectMirror.toString()})(fs, host + "/${CODEX_LEASE_REMOTE_DIR}", process.env.ELANOUS_CODEX_ACCOUNT, ${accessOnly});
const emit = line => fs.writeSync(1, line + "\\n");
emit("brain_mirror=" + result.status);
${codexAccountsScript}
if (fs.existsSync(host + "/.codex/auth.json")) emit("brain_copy=present");
if (result.status === "ready" || result.status === "absent") {
  const env = { ...process.env, CODEX_HOME: result.home || host + "/.codex" };
  if (require("node:child_process").spawnSync("codex", ["login", "status"], { env, stdio: "ignore" }).status === 0)
    emit("brain_login=ok");
}`;
export const brainLoginProbe = "node -e '" + probe(false).replaceAll("'", "'\\''") + "' 2>/dev/null";
export const padMirrorProbe = "node -e '" + probe(true).replaceAll("'", "'\\''") + "' 2>/dev/null";

/** Inspect only owned CLI processes; return account names, never process environments. */
export function runningCodexAccounts(io: typeof fs, homes: Record<string, string[]>): string[] {
  const accounts = new Set<string>();
  try { for (const pid of io.readdirSync('/proc').filter(p => /^\d+$/.test(p))) {
    try {
      const cmd = io.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (!cmd.some(c => /(?:^|\/)codex$/.test(c)) || !cmd.includes('exec')) continue;
      const home = io.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find(e => e.startsWith('CODEX_HOME='))?.slice(11);
      for (const [account, dirs] of Object.entries(homes)) if (home && dirs.includes(home)) accounts.add(account);
    } catch { /* exited or inaccessible process */ }
  } } catch { /* non-Linux host: unknown */ }
  return [...accounts];
}
