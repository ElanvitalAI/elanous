// kit/brain-door/probe — the guardian's cheap probes for the brain ledger (GUARDIAN-BRAIN-ROUTER ②). Run on the host they describe
// (the guardian graph runs it locally and on each world host over the host-exec kit):
//   sign-in  = the product's own provider detection (llm/provider-detect · `claude auth status` · agy · codex/grok stores) — no LLM ·
//              once a turn was refused for its login, only an answered turn (ping) says «signed in» again
//   ping     = one tiny tool-free turn for an ACP brain that is signed in OR whose sign-in is unknown (agy answers null) and whose
//              last ok/fail fact is older than facts.stale_after_min
//              (that is how «Claude at its limit until 12-09» is learned before an Elan spends a run on it)
// Every result is a brain-observed fact through the door (ledger ⊕ view). Never throws: a probe that cannot run says so in its row.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolvePortablePath } from '../host-paths/index.js';
import { claudeHomes, claudeLoginId, loginBan, readClaudeHomeUsage } from './claude-logins.js';
import { classifyBrainError } from './door.js';
import { ALL_MODELS, LOGIN_FAULTS, UNREAD_LOGIN } from './ledger.js';
import type { BrainDoor } from './live.js';
import type { BrainDoorPolicy } from './policy.js';

export interface ProbeRow { readonly provider: string; readonly signedIn: boolean | null; readonly via: string; readonly ping: 'ok' | 'fail' | 'skipped'; readonly detail: string | null; /** the vendor account of the default login, as a short one-way name */ readonly login?: string | null }

/** detected provider name (provider-detect) → usage provider (the ledger's vocabulary). */
const DETECT_USAGE: Readonly<Record<string, string>> = { 'openai-codex': 'codex', grok: 'grok', openrouter: 'openrouter' };

export interface ProbePorts {
  loginHash?(provider: string): string | null;
  loginBan?(provider: string, login: string | null, nowMs: number): string | null;
  detect(): Promise<readonly { provider: string; available: boolean; agent?: { cli: 'claude' | 'agy'; loggedIn: boolean | null } }[]>;
  /** One tiny turn on an ACP brain (`claude:` / `agy:` model ref) → null = answered · text = the error. */
  ping(model: string, timeoutSec: number): Promise<string | null>;
  pingModel(provider: string, policy: BrainDoorPolicy): string | null;
  /** REVIEW-TERRA-LOCAL-SLOT: the codex accounts this host holds a credential for (the codex account store · names only, never a
   *  token). Absent = not asked. 12-09: team · third were re-logged on mshq only, but the door knew one host-wide '*' sign-in and
   *  mapped it to `default` (100 % until 12-10) — so terra had «no brain» on every host while two accounts had room. */
  codexAccounts?(): readonly string[];
  /** REVIEW-CLAUDE-THIRD-1213: the Claude accounts (llm/accounts.yaml claude.accounts) whose home holds a login on this host (names
   *  only, never a token). Absent = not asked. 12-13: the door knew one host-wide '*' Claude sign-in → «default» (~/.claude · spent
   *  · «unusable») — every claude-acp review ran on it while `third` (~/.claude-third) had room and was never offered.
   *  Every declared account is listed: loggedIn false records «not signed in» so a logged-out home stops being offered. */
  claudeAccounts?(): readonly { readonly account: string; readonly loggedIn: boolean; readonly login?: string | null }[];
  /** Is the default login of this vendor out of its window now (its own status command, no model turn)? A turn on it could be paid. */
  full?(provider: string): Promise<boolean>;
}

export async function pingAndRecord(
  door: BrainDoor,
  policy: BrainDoorPolicy | null,
  host: string,
  provider: string,
  model: string,
  ping: ProbePorts['ping'],
  opts: { nowMs: number; doubted?: boolean; login?: string; loginHash?: string | null; timeoutSec?: number },
): Promise<{ ok: boolean; err: string | null; loginFault: boolean }> {
  const timeoutSec = opts.timeoutSec ?? policy?.pingTimeoutSec ?? 60;
  const err = await ping(model, timeoutSec).catch((e: unknown) => String(e));
  // The turn decides, whatever the CLI's own status said: a login failure belongs to this host, not to the account's quota.
  const loginFault = err !== null && (
    /\bSilent sign-in failed\b/iu.test(err)
    || (policy !== null && LOGIN_FAULTS.has(classifyBrainError(err, policy, new Date(opts.nowMs)).class))
  );
  if (loginFault || (opts.doubted && err === null)) {
    door.signin(host, provider, !loginFault, 'brain-door.probe', undefined, opts.login, opts.loginHash);
  }
  door.report({
    host,
    candidate: { id: `probe:${provider}`, provider },
    result: err === null ? { ok: true } : { ok: false, error: err },
    consumer: 'brain-door.probe',
    loginHash: opts.loginHash,
  });
  return { ok: err === null, err, loginFault };
}

export async function probeHere(door: BrainDoor, policy: BrainDoorPolicy, host: string, ports: ProbePorts, opts: { ping: boolean; nowMs: number }): Promise<ProbeRow[]> {
  const rows: ProbeRow[] = [];
  let detected: Awaited<ReturnType<ProbePorts['detect']>> = [];
  try { detected = await ports.detect(); } catch (e) { return [{ provider: '*', signedIn: null, via: 'provider-detect', ping: 'skipped', detail: `detect failed: ${String(e).slice(0, 120)}` }]; }
  const seen = new Set<string>();
  for (const d of detected) {
    const provider = d.agent ? d.agent.cli : DETECT_USAGE[d.provider];
    if (!provider || seen.has(provider)) continue;
    seen.add(provider);
    let signedIn = d.agent ? d.agent.loggedIn : d.available;
    let loginHash: string | null | undefined;
    try { loginHash = ports.loginHash?.(provider); } catch { loginHash = null; }
    let homes: readonly { account: string; loggedIn: boolean; login?: string | null }[] = [];
    const looks = provider === 'claude' && !!ports.claudeAccounts;
    if (looks) {
      try { homes = ports.claudeAccounts!(); } catch { homes = []; }
      // an account the ledger knows here and the list does not name was not read either
      const known = door.status({ host }).filter(x => x.provider === provider && x.account !== '*' && x.factAccount === x.account && x.signedIn === true).map(x => x.account);
      homes = [...homes, ...known.filter(a => !homes.some(h => h.account === a)).map(account => ({ account, loggedIn: true, login: null }))];
    }
    const login = homes.find(h => h.account === 'default')?.login ?? null;
    /** What the ledger is told, in one place: the account, else that it could not be read (undefined = this probe does not look at accounts). */
    const told = (l: string | null | undefined): string | undefined => l ?? (looks ? UNREAD_LOGIN : undefined);
    const row = told(login);
    // SIGNIN-BY-A-REAL-WORD: `auth status` says «signed in» on an expired session too (minih 12-22 · its hold was lifted every other
    // probe). After a turn here was refused for its login, only an answered turn says it is back.
    const doubted = signedIn !== false && !!d.agent && door.status({ host }).some(x => x.provider === provider && x.factAccount === '*' && !!x.loginRefusedAt);
    if (doubted) signedIn = null;
    if (signedIn !== null) door.signin(host, provider, signedIn, 'brain-door.probe', undefined, row, loginHash);
    // its last turn was refused and nobody can read whose login it is: «signed in» would lift that refusal, and silence would keep the old account
    else if (doubted && row === UNREAD_LOGIN) door.signin(host, provider, false, 'brain-door.probe', undefined, row, loginHash);
    // Per-account sign-in: every codex account with a stored credential here is signed in on THIS host (the door then picks the
    // account with room · forHostRoute keeps only accounts whose own sign-in fact is on the host).
    if (provider === 'codex' && ports.codexAccounts) {
      try {
        const names = new Set(signedIn === false ? [] : ports.codexAccounts());
        // A successful store read is a complete snapshot: revoke accounts no longer held here.
        const previous = door.status({ host }).filter(r => r.provider === provider && r.account !== '*' && r.factAccount === r.account);
        for (const row of previous) if (!names.has(row.account)) door.signin(host, provider, false, 'brain-door.probe', row.account);
        for (const account of names) if (account) door.signin(host, provider, true, 'brain-door.probe', account);
      } catch { /* an unreadable store is unknown, not an empty snapshot */ }
    }
    // REVIEW-CLAUDE-THIRD-1213: each Claude account home with its own login is signed in on THIS host (independent of the default
    // home's `claude auth status` — a named home is its own login).
    if (provider === 'claude' && ports.claudeAccounts) {
      const seenAccounts = new Set<string>();
      for (const h of homes) if (h.account && !seenAccounts.has(h.account)) { seenAccounts.add(h.account); door.signin(host, provider, h.loggedIn, 'brain-door.probe', h.account, told(h.login)); }
    }
    let ping: ProbeRow['ping'] = 'skipped'; let detail: string | null = null;
    const model = ports.pingModel(provider, policy);
    // an UNKNOWN sign-in (agy answers loggedIn=null on aws2 · demo run7) is exactly when the one tiny turn must decide
    if (opts.ping && signedIn !== false && d.agent && model) {
      const book = door.status({ host }).filter(r => r.provider === provider);
      const lastMs = Math.max(-Infinity, ...book.flatMap(r => [r.lastOkAt, r.lastFail?.at].filter((x): x is string => !!x).map(x => Date.parse(x))));
      const due = doubted || opts.nowMs - lastMs > policy.staleAfterMin * 60_000;
      if (due && await ports.full?.(provider).catch(() => false)) detail = 'window full — no turn sent (it could be paid extra usage)';
      else if ((ports.loginBan ?? loginBan)(provider, login, opts.nowMs)) detail = 'account banned — no turn sent';
      else if (due) {
        const { err, loginFault } = await pingAndRecord(door, policy, host, provider, model, ports.ping, { nowMs: opts.nowMs, doubted, login: row, loginHash });
        if (loginFault || (doubted && err === null)) signedIn = !loginFault;
        ping = err === null ? 'ok' : 'fail'; detail = err ? err.slice(0, 160) : null;
      }
    }
    rows.push({ provider, signedIn, via: d.agent ? `${d.agent.cli} cli` : d.provider, ping, detail, ...(row ? { login: row } : {}) });
  }
  return rows;
}

/** Live probe ports (provider-detect · the ACP adapter for one tiny turn). */
export function liveProbePorts(): ProbePorts {
  return {
    loginHash(provider) {
      if (provider !== 'claude') return null;
      try {
        const home = homedir();
        const path = resolvePortablePath('${home}/.claude.json', { home, hqRoot: home, stateRoot: home });
        const data = JSON.parse(readFileSync(path, 'utf8'));
        const id = data?.oauthAccount?.accountUuid;
        return typeof id === 'string' && id.trim() ? createHash('sha256').update(`claude:${id.trim()}`).digest('hex') : null;
      } catch { return null; }
    },
    async detect() { return (await import('../../llm/provider-detect.js')).detectProviders(); },
    codexAccounts() {
      const { listCodexAccountsInStore } = require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js');
      return listCodexAccountsInStore().map(a => a.name);
    },
    claudeAccounts() {
      const { accountHome, loadClaudeHandsPolicy } = require('../claude-hands/index.js') as typeof import('../claude-hands/index.js');
      const { homeLoggedIn } = require('../review-mix/claude-fuel.js') as typeof import('../review-mix/claude-fuel.js');
      const policy = loadClaudeHandsPolicy();
      return Object.keys(policy.accounts).map(account => ({ account, loggedIn: homeLoggedIn(accountHome(account, policy), account === 'default'),
        login: claudeLoginId({ home: accountHome(account, policy), isDefault: account === 'default' }) }));
    },
    async full(provider) {
      if (provider !== 'claude') return false;
      const home = claudeHomes().find(h => h.isDefault);
      return !!home && (await readClaudeHomeUsage(home)).some(w => w.pool === ALL_MODELS && w.remainingPct <= 0);
    },
    pingModel(provider, policy) {
      // brain-door.yaml providers.<p>.ping_route — the ACP route a body of that vendor would think with
      try {
        const rule = Object.values(policy.providers).find(r => r.usage === provider && r.pingRoute);
        if (!rule?.pingRoute) return null;
        const { catalogRoute, loadLlmCatalog } = require('../resource-facts/llm-catalog.js') as typeof import('../resource-facts/llm-catalog.js');
        return `${provider}:${catalogRoute(rule.pingRoute, loadLlmCatalog()).modelId}`;
      } catch { return null; }
    },
    async ping(model, timeoutSec) {
      const { acpLlmProviderForModel } = await import('../../llm/acp-llm/route.js');
      const p = acpLlmProviderForModel(model);
      if (!p) return `no ACP provider for ${model}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
      try {
        let got = false;
        for await (const chunk of p.chat([{ role: 'user', content: 'Reply with OK.' }], { model: p.defaultModel, maxTokens: 16, tools: [], toolChoice: 'none', signal: controller.signal })) if (chunk.length) got = true;
        return got ? null : 'empty reply';
      } catch (e) { return e instanceof Error ? e.message : String(e); } finally { clearTimeout(timer); }
    },
  };
}
