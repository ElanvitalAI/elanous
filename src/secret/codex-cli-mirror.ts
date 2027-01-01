import { AUTO_PAID_DIR, autoPaidDays } from '../kit/resource-facts/auto-paid.js';
import * as fs from 'node:fs';
import { join } from 'node:path';

export const CODEX_LEASE_REMOTE_DIR = '.elanous/remote-parent-credentials/cli-mirror';

type Verdict = 'absent' | 'expired' | 'revoked' | 'invalid' | 'ready';

// Self-contained for the SSH probe. Only a verdict and a constrained directory can leave this function.
// MIRROR-REAL-ACCOUNT-NAME: a push without `default` used to write its first account under that name too. Such an entry says so
// (`aliasOf`); it is never `default`, and a store without it is as good. Nobody named = the first account that was really sent.
function inspectMirror(io: typeof fs, dir: string, asked?: string, accessOnly = false): { status: Verdict; home?: string; leaseStatus?: 'ready' | 'none' | 'unverified' } {
  const invalid = { status: 'invalid' } as const;
  const read = (file: string) => {
    if (!io.lstatSync(file).isFile()) throw Error();
    return JSON.parse(io.readFileSync(file, 'utf8'));
  };
  try {
    if (!io.lstatSync(dir).isDirectory()) return invalid;
    const store = read(dir + '/auth.json');
    const bare = store.providers?.['openai-codex'];
    // The installer writes the entries in the order they were sent, so the first real one leads.
    const lead = Object.keys(store.providers || {}).find(key => key === 'openai-codex' ? bare && !bare.aliasOf : key.startsWith('openai-codex:') && store.providers[key]?.source === 'mirror');
    if (asked === 'default' && lead && (!bare || bare.aliasOf)) return { status: 'absent' };
    const account = asked || (lead?.startsWith('openai-codex:') ? lead.slice('openai-codex:'.length) : undefined);
    const primary = asked === 'default' || !lead ? bare : store.providers[lead];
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
    const leaseStatus = lease === undefined ? 'none' : lease.owner && lease.issuedAt <= now ? 'ready' : 'unverified';
    return { status: 'ready', home, leaseStatus };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      && !io.existsSync(dir + '/auth.json') && !io.existsSync(dir + '/codex-default') && !io.existsSync(dir + '/codex-accounts')
      ? { status: 'absent' } : invalid;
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
    const unlisted = account !== 'default' && Object.keys(providers).some(key => /^openai-codex(?::|$)/u.test(key)) && providers['openai-codex:' + account] === undefined;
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
const autoPaid = (${autoPaidDays.toString()})(fs, (process.env.ELANOUS_STATE_DIR || host + "/.elanous") + "/${AUTO_PAID_DIR}");
if (Object.keys(autoPaid).length) emit("auto_paid=" + JSON.stringify(autoPaid));
`;
export const codexAccountsProbe = "node -e 'const fs=require(\"node:fs\"),host=process.env.HOME;const emit=console.log;" + codexAccountsScript.replaceAll("'", "'\\''") + "' 2>/dev/null";

/** Who still signs in with this server's own ~/.codex/auth.json. A plain `codex` reads CODEX_HOME of its shell, or ~/.codex: a verified mirror
 *  elsewhere does not help it. Remote node source, no single quotes. `copyUse()` = "" when nobody does. Another user's process is not looked at: it has another home. */
export const nativeCopyUse = `
const plainShells = [["sh", "-c"], [process.env.SHELL || "bash", "-lc"]];
const run = (sh, line) => require("node:child_process").spawnSync(sh[0], [sh[1], line], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }); // not-policy: one shell start on the server
const copyUse = () => {
  const own = fs.realpathSync(host + "/.codex");
  const isOwn = dir => { try { return !dir || fs.realpathSync(dir) === own; } catch { return true; } };
  for (const sh of plainShells) {
    const r = run(sh, "printf \\"\\\\n%s\\" \\"$CODEX_HOME\\"");
    if (r.status !== 0 || isOwn(r.stdout.split("\\n").pop())) return "a plain codex call signs in with it";
  }
  if (!fs.existsSync("/proc/self/environ")) return run(["sh", "-c"], "ps -axo comm=").stdout.split("\\n").some(c => /(^|\\/)codex$/.test(c.trim())) ? "a codex process is running" : "";
  for (const pid of fs.readdirSync("/proc").filter(p => /^[0-9]+$/.test(p))) try {
    if (!fs.readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\\0").some(c => /(^|\\/)codex$/.test(c))) continue;
    if (isOwn((fs.readFileSync("/proc/" + pid + "/environ", "utf8").split("\\0").find(e => e.startsWith("CODEX_HOME=")) || "").slice(11))) return "a running codex process uses it";
  } catch { /* gone, or another user */ }
  return "";
};`;

const probe = (accessOnly: boolean) => `
const fs = require("node:fs"), host = process.env.HOME;
const result = (${inspectMirror.toString()})(fs, host + "/${CODEX_LEASE_REMOTE_DIR}", process.env.ELANOUS_CODEX_ACCOUNT, ${accessOnly});
const emit = line => fs.writeSync(1, line + "\\n");
emit("brain_mirror=" + result.status);
emit("brain_lease=" + (result.status === "ready" ? result.leaseStatus : "unverified"));
${codexAccountsScript}
if (fs.existsSync(host + "/.codex/auth.json")) {
  emit("brain_copy=present");
  ${nativeCopyUse}
  let used; try { used = copyUse(); } catch { used = "its use could not be read"; }
  if (used) emit("brain_copy_used=" + used);
}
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
