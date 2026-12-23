// kit/brain-door/claude-logins — which Claude account each login is, and how full that account is (BRAIN-HOLD-REAL-ACCOUNT).
// S: «default» is a different account on every host, and one Claude account can be signed in under two names (12-22: HQ's `default` at
//    39 % spoke for hosts whose login was at 100 %, and those hosts went on answering on paid extra credits).
// Q: how can the door judge the account that would really pay?
// A: every login is named by a short hash of its account id (never the mail or the id itself), every login this host holds is measured
//    with the CLI's own `/usage` (not a model turn), and the snapshot keeps since when an account has been full.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SubscriptionWindow } from '../../llm/acp-llm/backends.js';
import { ALL_MODELS, type LoginUsage } from './ledger.js';

const PROVIDER = 'claude';
export interface ClaudeHome { readonly account: string; readonly home: string; readonly isDefault: boolean }

/** The account a Claude home is signed in to, as a short one-way name · null = no login recorded there. */
export function claudeLoginId(h: Pick<ClaudeHome, 'home' | 'isDefault'>, userHome = homedir()): string | null {
  try {
    // the CLI keeps the default login's record beside ~/.claude, a named home's inside it
    const d = JSON.parse(readFileSync(join(h.isDefault ? userHome : h.home, '.claude.json'), 'utf8')) as { oauthAccount?: { accountUuid?: unknown } };
    const id = d.oauthAccount?.accountUuid;
    return typeof id === 'string' && id.trim() ? createHash('sha256').update(id.trim()).digest('hex').slice(0, 8) : null;
  } catch { return null; }
}

type Ban = { readonly scope: string; readonly by: string; readonly until: string; readonly why: string };
/** The bans in force · throws when the list cannot be read. */
export type BanList = (now: Date) => readonly Ban[];
const liveBans: BanList = (now) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const D = require('../resource-facts/llm-decide.js') as typeof import('../resource-facts/llm-decide.js');
  const { events, warning, hqPolicy } = D.readLlmPolicyEvents(now.getTime());
  // HQ's bundle, while it is fresh, is the whole list of a host that cannot ask HQ (HQ-POLICY-REACH)
  if (hqPolicy === 'unread') throw new Error('what HQ sent to this host is damaged');
  if (warning && hqPolicy !== 'fresh') throw new Error(warning); // what it still returns is an older read, or nothing
  return D.foldOverrides(events, D.latestState(events), now).active.filter(o => o.action === 'skip');
};

/** Why nobody may use this vendor account (null = it may): an active `skip` override whose scope is `<provider>:<login>` — the account
 *  itself, whatever name a host gives it. Not known = refused, because a banned account goes on with paid use: a list that cannot be read
 *  closes this provider (the other brains go on), and so does a login nobody can name while an account of the provider is banned. */
export function loginBan(provider: string, login: string | null, nowMs = Date.now(), list: BanList = liveBans): string | null {
  if (provider !== PROVIDER) return null; // only these logins have a name of their own
  let bans: readonly Ban[];
  try { bans = list(new Date(nowMs)).filter(b => /^claude:[0-9a-f]{8}$/.test(b.scope)); }
  catch (e) { return `${provider}: the ban list cannot be read, so no account of it is used (${String((e as Error)?.message ?? e).slice(0, 80)})`; }
  const ban = login ? bans.find(b => b.scope === `${provider}:${login}`) : bans[0];
  if (!ban) return null;
  return login ? `${provider}:${login} banned by ${ban.by} until ${ban.until.slice(0, 16)}Z — ${ban.why}`
    : `${provider}: nobody knows which account this login is, and ${ban.scope} is banned until ${ban.until.slice(0, 16)}Z`;
}

/** The declared Claude homes of this host (llm/accounts.yaml claude.accounts). */
export function claudeHomes(): ClaudeHome[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { accountHome, loadClaudeHandsPolicy } = require('../claude-hands/index.js') as typeof import('../claude-hands/index.js');
  const policy = loadClaudeHandsPolicy();
  return Object.keys(policy.accounts).map(account => ({ account, home: accountHome(account, policy), isDefault: account === 'default' }));
}

/** `claude -p /usage` of one home: the vendor's own numbers, no model turn. */
export async function readClaudeHomeUsage(h: ClaudeHome): Promise<SubscriptionWindow[]> {
  const [{ readAcpSubscriptionUsage }, { claudeBackend }, { bodyCommand, loadBodyLoginPolicy }] = await Promise.all([
    import('../../llm/acp-llm/subscription-usage.js'), import('../../agent-mission/backends.js'), import('../body-login/index.js')]);
  const spec = loadBodyLoginPolicy().bodies.claude;
  const command = bodyCommand(spec);
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The subscription login only: an API key or a proxy address would answer for another account.
  for (const key of claudeBackend.scrubEnv ?? []) delete env[key];
  if (h.isDefault) delete env.CLAUDE_CONFIG_DIR; else env.CLAUDE_CONFIG_DIR = h.home;
  const run = (cmd: string, args: readonly string[]) => new Promise<string>((ok, fail) => {
    execFile(cmd, [...args], { env, cwd: tmpdir(), timeout: 60_000, killSignal: 'SIGKILL' }, (error, stdout) => (error ? fail(error) : ok(String(stdout))));
  });
  return (await readAcpSubscriptionUsage(PROVIDER, { run, command })).pools;
}

/** Every login of this host, measured at most once per `everyMin` · a read that fails keeps the last numbers (their time says how old). */
export async function measureClaudeLogins(prior: readonly LoginUsage[], everyMin: number, nowMs: number,
  ports: { homes(): readonly ClaudeHome[]; id(h: ClaudeHome): string | null; read(h: ClaudeHome): Promise<SubscriptionWindow[]> }
  = { homes: claudeHomes, id: claudeLoginId, read: readClaudeHomeUsage }): Promise<LoginUsage[]> {
  const seen = new Map<string, ClaudeHome>();
  for (const h of ports.homes()) { const id = ports.id(h); if (id && !seen.has(id)) seen.set(id, h); }
  return (await Promise.all([...seen].map(async ([login, h]): Promise<LoginUsage[]> => {
    const last = prior.find(p => p.provider === PROVIDER && p.login === login);
    if (last && nowMs >= last.observedAtMs && nowMs - last.observedAtMs < everyMin * 60_000) return [last];
    let pools: SubscriptionWindow[] = [];
    try { pools = await ports.read(h); } catch { pools = []; }
    const windows = pools.map(p => ({ pool: p.pool, window: p.window, usedPercent: 100 - p.remainingPct, resetsAt: p.resetAt ? Date.parse(p.resetAt) : null }));
    if (!windows.length) return last ? [last] : [];
    return [{ provider: PROVIDER, login, account: h.account, observedAtMs: nowMs, windows,
      ...(pools.some(p => p.pool === ALL_MODELS && p.remainingPct <= 0) ? { fullSinceMs: last?.fullSinceMs ?? nowMs } : {}) }];
  }))).flat();
}
