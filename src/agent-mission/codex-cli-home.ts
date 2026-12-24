// Pad and HQ CLI launches share llmAccountDecision (levels, ranked overrides, pace).
// Resolve only the selected account's verified access-only mirror; missing or denied pins refuse launch.
// Observation: codex-cli-home/pick records the account and policy revision.
// Judgment: subscription capacity precedes L3 credit spending; policy overrides remain authoritative.
// Recovery: choose another eligible verified account, or return an explicit refusal to the caller.
import { CODEX_LEASE_REMOTE_DIR, codexMirrorHomes, mirrorHome, mirrorRefusal } from '../secret/codex-cli-mirror.js';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LlmAccountDecision } from '../kit/resource-facts/llm-decide.js';
import { codexAccountRefusal, codexFleetHost, liveCodexRefusalPorts, unnamedDefaultRefusalOf, type CodexRefusalPorts } from '../kit/resource-facts/codex-account-refusal.js';
import { debug } from '../debug/log.js';

export const CODEX_PROVIDER_ID = 'openai-codex';
const ACCOUNT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

export interface CodexHomeCandidate {
  /** account name (pack order) */
  readonly account: string;
  /** a home on THIS host holding this account's login · null = no login here */
  readonly home: string | null;
  /** mix.yaml pace of `openai-codex:<account>` · null = unknown */
  readonly pace: number | null;
}

export type CodexCliHomeSource = 'mirror' | 'pinned-home' | 'pinned' | 'caller-codex-home' | 'pace' | 'none';
export interface CodexCliHomeChoice {
  /** the account the CLI runs on · null = unchanged / unknown */
  readonly account: string | null;
  /** the CODEX_HOME to set · null = leave the env as it is */
  readonly home: string | null;
  readonly source: CodexCliHomeSource;
  readonly why: string;
}

export interface CodexCliHomeInput {
  readonly pinned: string | null;
  readonly pinnedHome: string | null;
  readonly callerCodexHome: string | null;
  readonly candidates: readonly CodexHomeCandidate[];
}

/** Pure: which CODEX_HOME the codex CLI child runs with. */
export function chooseCodexCliHome(i: CodexCliHomeInput): CodexCliHomeChoice {
  const pinned = i.pinned && ACCOUNT_RE.test(i.pinned) ? i.pinned : null;
  if (pinned && i.pinnedHome) return { account: pinned, home: i.pinnedHome, source: 'pinned-home', why: `ELANOUS_CODEX_ACCOUNT=${pinned} ⊕ ELANOUS_CODEX_ACCOUNT_HOME` };
  const own = pinned ? i.candidates.find(c => c.account === pinned) : undefined;
  if (pinned && own?.home) return { account: pinned, home: own.home, source: 'pinned', why: `ELANOUS_CODEX_ACCOUNT=${pinned} → ${own.home} (llm/accounts.yaml homes)` };
  if (!pinned && i.callerCodexHome) return { account: null, home: null, source: 'caller-codex-home', why: `no account pin · caller CODEX_HOME kept (${i.callerCodexHome})` };
  const lead = pinned ? `${pinned} has no login on this host${own ? '' : ' (not in llm/accounts.yaml)'}` : 'no account pin';
  const logged = i.candidates.map((c, n) => ({ ...c, n })).filter(c => c.home);
  if (!logged.length) return { account: null, home: null, source: 'none', why: `${lead} · no codex login home on this host — CLI default` };
  const best = [...logged].sort((a, b) => (a.pace ?? 0) - (b.pace ?? 0) || a.n - b.n)[0]!;
  const paces = logged.map(c => `${c.account} ${c.pace === null ? '?' : c.pace.toFixed(2)}`).join(' · ');
  return { account: best.account, home: best.home, source: 'pace', why: `${lead} → lowest pace ${best.account} (${paces})` };
}

/** Pure: the env patch for a choice (CODEX_HOME ⊕ the account name the run carries). */
export function codexCliHomePatch(c: CodexCliHomeChoice): Record<string, string> {
  if (!c.home) return {};
  return { CODEX_HOME: c.home, ...(c.account ? { ELANOUS_CODEX_ACCOUNT: c.account } : {}) };
}

export interface LiveCodexHomePorts {
  readonly decision?: () => LlmAccountDecision;
  /** CODEX-PAID-REFUSE-UNREAD facts (default live): has this host read HQ's decision · may the account bill credits */
  readonly refusal?: Pick<CodexRefusalPorts, 'hqUnread' | 'mayBill' | 'elsewhere'>;
  /** pack accounts of openai-codex in order, with their declared homes (~ allowed) */
  readonly accounts: () => ReadonlyArray<{ readonly account: string; readonly homes: readonly string[]; /** may bill paid credits (accounts.yaml credits) */ readonly credits?: boolean;
    /** the policy lets it pay only between its line and its reset, so a decision that denies its credits leaves a plain subscription */ readonly untilReset?: boolean }>;
  readonly pace: () => Readonly<Record<string, { readonly pace: number | null }>>;
  readonly hasLogin: (home: string) => boolean;
  /** shares codex logins with a fleet (absent = decided by the managed mirror alone) */
  readonly fleet?: () => boolean;
  /** this host owns the codex logins (absent = it does not) */
  readonly owner?: () => boolean;
  readonly home: () => string;
}

const expand = (h: string, home: string): string => h.replace(/^~(?=\/|$)/u, home);

/** The candidates on this host: declared homes holding a login · default also falls back to the CLI's own ~/.codex. */
export function codexHomeCandidates(ports: LiveCodexHomePorts): CodexHomeCandidate[] {
  let pace: Readonly<Record<string, { readonly pace: number | null }>> = {};
  try { pace = ports.pace(); } catch { pace = {}; }
  const h = ports.home();
  return ports.accounts().map(({ account, homes }) => {
    const declared = homes.map(x => expand(x, h));
    if (account === 'default' && !declared.length) declared.push(join(h, '.codex'));
    return { account, home: declared.find(d => ports.hasLogin(d)) ?? null, pace: pace[`${CODEX_PROVIDER_ID}:${account}`]?.pace ?? null };
  });
}

/** The account a CODEX_HOME belongs to on this host: its managed mirror or one of its declared homes · null = nobody's. */
export function codexAccountOfHome(codexHome: string | null | undefined, ports: LiveCodexHomePorts = liveCodexHomePorts()): string | null {
  if (!codexHome?.trim()) return null;
  const h = ports.home(), at = (x: string): string => resolve(expand(x.trim(), h)), wanted = at(codexHome);
  return ports.accounts().find(({ account, homes }) => join(h, CODEX_LEASE_REMOTE_DIR, 'codex-accounts', account) === wanted || homes.some(x => at(x) === wanted))?.account ?? null;
}

const refusalOf = (ports: LiveCodexHomePorts, decision: LlmAccountDecision, account: string): string | null =>
  codexAccountRefusal(account, { ...liveCodexRefusalPorts, ...ports.refusal, decision: () => decision }, decision);

/* eslint-disable @typescript-eslint/no-require-imports */
export const liveCodexHomePorts = (homeDir: string = homedir()): LiveCodexHomePorts => ({
  decision: () => (require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js')).llmAccountDecision('codex-cli-home'),
  accounts: () => {
    const acc = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
    const provider = acc.loadLlmAccountPack().pack?.providers[CODEX_PROVIDER_ID];
    const rows = provider?.accounts ?? {};
    const order = provider?.order ?? [];
    const names = [...new Set([...order, ...Object.keys(rows)])].filter(n => rows[n]);
    const { DEFAULT_CODEX_ACCOUNT_HOMES } = require('../kit/resource-facts/defaults.js') as typeof import('../kit/resource-facts/defaults.js');
    return names.map(n => {
      const declared = rows[n]!.homes;
      const credits = rows[n]!.credits !== false, untilReset = rows[n]!.credits === 'until_reset';
      if (declared.length || !DEFAULT_CODEX_ACCOUNT_HOMES[n]) return { account: n, homes: declared, credits, untilReset };
      debug.log('codex-cli-home', 'default used', { account: n, homes: DEFAULT_CODEX_ACCOUNT_HOMES[n] });
      return { account: n, homes: DEFAULT_CODEX_ACCOUNT_HOMES[n]!, credits, untilReset };
    });
  },
  pace: () => (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).livePaceById(),
  // readable, not just present: a home parked with mode 000 (a disabled login, seen 12-13) is no login
  hasLogin: (home) => { try { accessSync(join(home, 'auth.json'), constants.R_OK); return true; } catch { return false; } },
  home: () => homeDir,
  fleet: codexFleetHost,
  owner: () => (require('../oauth/codex-owner-mirror.js') as typeof import('../oauth/codex-owner-mirror.js')).isCodexTokenOwnerHost(),
});
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * Live: set CODEX_HOME (⊕ ELANOUS_CODEX_ACCOUNT) on a codex CLI child env, in place. `pinSource` is where the pin is read
 * (the parent env — a mission child env may have dropped it). An unusable managed mirror blocks launch.
 */
export function applyCodexCliHome(env: Record<string, string | undefined>, pinSource: Readonly<Record<string, string | undefined>> = env, portsIn?: LiveCodexHomePorts): CodexCliHomeChoice {
  const home = pinSource.HOME || env.HOME;
  const account = pinSource.ELANOUS_CODEX_ACCOUNT?.trim() || undefined;
  const ports = portsIn ?? liveCodexHomePorts(home?.trim() || homedir());
  if (ports.decision) {
    const decision = ports.decision();
    // Without a readable pack nobody can say who pays, and the CLI would run on the login in ~/.codex: refuse.
    // Only a run that was itself pointed at a pack file that does not exist (the test suite) keeps the legacy home pick.
    const named = process.env.LLM_ACCOUNT_POLICY_PACK?.trim();
    if (!decision.revision && (!named || existsSync(named))) throw new Error('Codex launch refused: account policy unavailable');
    if (!decision.revision) {
      try { debug.log('codex-cli-home', 'fallback', { why: 'the named pack file does not exist — legacy home pick' }); } catch { /* observation only */ }
    } else {
    const rows = decision.accounts.filter(a => a.provider === CODEX_PROVIDER_ID);
    // The owner host keeps the logins themselves; a mirror left there from a test push only grows old and would refuse every launch.
    const managed = ports.owner?.() ? null : codexMirrorHomes(ports.home(), rows.map(a => a.account));
    const mirrors = managed?.homes ?? null;
    const local = mirrors === null ? codexHomeCandidates(ports) : [];
    const homes = mirrors ?? Object.fromEntries(local.map(c => [c.account, c.home]));
    const pinnedHome = pinSource.ELANOUS_CODEX_ACCOUNT_HOME?.trim();
    if (mirrors === null && account && pinnedHome && ports.hasLogin(pinnedHome)) homes[account] = pinnedHome;
    const refusals = new Map(rows.map(a => [a.account, refusalOf(ports, decision, a.account)] as const));
    const allowed = (a: typeof rows[number]) => a.routable && !refusals.get(a.account);
    // CODEX-UNNAMED-NEVER-DEFAULT: a fleet host that knows another account never answers «default» to a launch that named none.
    // «Knows» = declared: an account whose login file is missing or unreadable is unusable, not unknown.
    const others = rows.map(a => a.account).filter(a => a !== 'default');
    const unnamed = unnamedDefaultRefusalOf({ account: 'default', ...(account ? { name: account } : {}), fleet: mirrors !== null || (ports.fleet?.() ?? false), others });
    if (unnamed) refusals.set('default', refusals.get('default') ?? unnamed);
    const eligible = rows.filter(a => allowed(a) && homes[a.account]);
    const order = decision.route[CODEX_PROVIDER_ID] ?? [];
    const ranked = eligible.sort((a, b) => Number(a.level === 'L3') - Number(b.level === 'L3') || order.indexOf(a.account) - order.indexOf(b.account));
    const picked = account ? rows.find(a => a.account === account) : ranked[0];
    if (!picked || !allowed(picked) || !homes[picked.account]) {
      // A managed mirror that is expired, revoked or invalid is the reason, not «no eligible account»: name it
      // (the same refusal mirrorHome throws) so the owner host renews the access-only mirror.
      if (managed && (!picked || allowed(picked))) {
        const blamed = (picked ? [picked] : rows.filter(allowed).sort((a, b) => order.indexOf(a.account) - order.indexOf(b.account)))
          .map(a => managed.status[a.account]).find(st => st !== undefined && st !== 'ready' && st !== 'absent');
        if (blamed) throw mirrorRefusal(blamed);
      }
      const why = (picked && refusals.get(picked.account)) ?? (picked?.skip.value ? picked.skip.winner?.why : picked?.credits.winner?.why);
      throw new Error(`Codex launch refused: ${account ?? 'no eligible account'} — ${why ?? 'policy denied or verified login unavailable'}`);
    }
    const choice: CodexCliHomeChoice = { account: picked.account, home: homes[picked.account]!, source: mirrors ? 'mirror' : account ? 'pinned' : 'pace', why: `HQ account decision ${decision.revision}: ${picked.id} ${picked.level}` };
    Object.assign(env, codexCliHomePatch(choice));
    try { debug.log('codex-cli-home', 'pick', choice); } catch { /* observation only */ }
    return choice;
    }
  }
  let choice: CodexCliHomeChoice;
  try {
    choice = chooseCodexCliHome({
      pinned: pinSource.ELANOUS_CODEX_ACCOUNT?.trim() || null,
      pinnedHome: pinSource.ELANOUS_CODEX_ACCOUNT_HOME?.trim() || null,
      callerCodexHome: env.CODEX_HOME?.trim() || null,
      candidates: codexHomeCandidates(ports),
    });
  } catch (e) {
    choice = { account: null, home: null, source: 'none', why: `codex home pick failed — ${String(e).slice(0, 160)} · env unchanged` };
  }
  Object.assign(env, codexCliHomePatch(choice));
  try { debug.log('codex-cli-home', 'pick', { account: choice.account, home: choice.home, source: choice.source, why: choice.why }); } catch { /* observation only */ }
  return choice;
}

/** What the brain door chose for a mission (`doorChosen` = nobody named this body or this account). */
export interface MissionCodexChoice { readonly account?: string | undefined; readonly doorChosen?: boolean | undefined }

/**
 * MISSION-RUN-REFUSE-MISSING-BODY: the CODEX_HOME of an `eln mission run` codex child. 12-22: an agy mission whose sign-in was
 * missing moved to codex with no account named, the managed mirror answered with its `codex-default` home, and the run billed
 * paid credits. With no account named, an account that may bill credits is used only when nothing else is signed in here AND the
 * caller asked for codex itself; a codex the door chose never lands on it (throws).
 */
export function applyMissionCodexHome(env: Record<string, string | undefined>, pinSource: Readonly<Record<string, string | undefined>>, choice: MissionCodexChoice = {}, portsIn?: LiveCodexHomePorts): CodexCliHomeChoice {
  const host = pinSource.HOME?.trim() || env.HOME?.trim() || homedir();
  const mirrorDir = join(host, CODEX_LEASE_REMOTE_DIR);
  const ports = portsIn ?? liveCodexHomePorts(host);
  const decision = ports.decision?.();
  const refused = (account: string): string | null => decision ? refusalOf(ports, decision, account) : null;
  if (!choice.doorChosen) {
    if (pinSource.ELANOUS_CODEX_ACCOUNT?.trim()) return applyCodexCliHome(env, pinSource, portsIn);
    const caller = env.CODEX_HOME?.trim();
    // a home outside the mirror is the caller's own choice — the mirror's default must not replace it
    const owned = caller ? codexHomeCandidates(ports).find(c => c.home === caller) : undefined;
    const name = owned?.account ?? (choice.account?.trim() || null);
    const ban = name ? refused(name) : null;
    if (ban) throw new Error(`Codex launch refused: ${name} — ${ban}`);
    if (caller?.startsWith(`${mirrorDir}/`)) return applyCodexCliHome(env, choice.account ? { ...pinSource, ELANOUS_CODEX_ACCOUNT: choice.account } : pinSource, portsIn);
    // CODEX-MISSION-NAMED: a home no declared account owns = nobody can say who pays (12-22: an unnamed run billed `default`)
    if (caller && !name && ports.accounts().length) throw new Error(`Codex launch refused: CODEX_HOME ${caller} belongs to no declared account, so nobody can say who pays. Name one — ELANOUS_CODEX_ACCOUNT=<${ports.accounts().filter(a => !a.credits).map(a => a.account).join(' | ') || 'account'}> elanous mission run --agent codex … — or unset CODEX_HOME and the policy picks a named one`);
    if (caller) return { account: name, home: name ? caller : null, source: 'caller-codex-home', why: `caller CODEX_HOME kept (${name ?? caller})` };
  }
  const denied = (account: string): boolean => decision?.accounts.find(a => a.provider === CODEX_PROVIDER_ID && a.account === account)?.credits.value === false;
  const paying = new Set(ports.accounts().filter(a => a.credits && !(a.untilReset && denied(a.account))).map(a => a.account));
  const mirrorErrors: string[] = [];
  const ownsLogins = ports.owner?.() ?? false; // as in applyCodexCliHome: the owner host runs on the logins themselves
  const free = codexHomeCandidates(ports).filter(c => !paying.has(c.account) && !refused(c.account)).map((c) => {
    if (ownsLogins) return c;
    try { return { ...c, home: mirrorHome(host, c.account) ?? c.home }; }
    catch (e) { mirrorErrors.push(`${c.account}: ${String((e as Error).message)}`); return { ...c, home: null }; }
  });
  const picked = chooseCodexCliHome({ pinned: choice.account ?? null, pinnedHome: null, callerCodexHome: null, candidates: free });
  if (!picked.home) {
    if (choice.doorChosen) throw new Error(`not signed in: no codex account without paid credits has a login on this host${mirrorErrors.length ? ` (${mirrorErrors.join(' · ')})` : ''} — name one with ELANOUS_CODEX_ACCOUNT`);
    // A named account stays named: without the name the shared door answers with whichever account is first at that moment.
    return applyCodexCliHome(env, choice.account ? { ...pinSource, ELANOUS_CODEX_ACCOUNT: choice.account } : pinSource, portsIn);
  }
  Object.assign(env, codexCliHomePatch(picked));
  try { debug.log('codex-cli-home', 'pick', { account: picked.account, home: picked.home, source: picked.source, why: picked.why }); } catch { /* observation only */ }
  return picked;
}

/** Why the policy itself lets no job start on this account now (its line, a ban) · null = it does, or nobody says. A missing login is not this. */
export function codexAccountClosed(account: string, env: Readonly<Record<string, string | undefined>>, portsIn?: LiveCodexHomePorts): string | null {
  const ports = portsIn ?? liveCodexHomePorts(env.HOME?.trim() || undefined), decision = ports.decision?.();
  const row = decision?.revision ? decision.accounts.find(a => a.provider === CODEX_PROVIDER_ID && a.account === account) : undefined;
  if (!decision || !row) return null;
  return refusalOf(ports, decision, account) ?? (row.routable ? null : row.skip.winner?.why ?? 'its subscription is at its line');
}

/** Who may go on after `left` reached its line, by the rules a mission's own takeover uses (never an account that may bill credits). Starts nothing. */
export function codexNextAccount(left: string, env: Readonly<Record<string, string | undefined>>, portsIn?: LiveCodexHomePorts): { readonly account: string | null; readonly why: string } {
  try {
    const ports = portsIn ?? liveCodexHomePorts(env.HOME?.trim() || undefined);
    const c = applyMissionCodexHome({}, { HOME: env.HOME }, { doorChosen: true }, { ...ports, accounts: () => ports.accounts().filter(a => a.account !== left) });
    return { account: c.account, why: c.why };
  } catch (e) { return { account: null, why: String((e as Error)?.message ?? e) }; }
}

/**
 * `eln mission run` parent → detached worker: the worker env keeps only the workdir policy's names (ELANOUS_CODEX_ACCOUNT is
 * dropped, CODEX_HOME is kept). A parent pin is resolved HERE into the kept CODEX_HOME, so the worker (no pin · caller
 * CODEX_HOME) runs the pinned account. No pin = nothing here (the worker picks by pace itself).
 */
export function pinCodexWorkerHome(workerEnv: Record<string, string | undefined>, parentEnv: Readonly<Record<string, string | undefined>>, ports?: LiveCodexHomePorts): CodexCliHomeChoice | null {
  if (!parentEnv.ELANOUS_CODEX_ACCOUNT?.trim()) return null;
  const probe: Record<string, string | undefined> = { CODEX_HOME: workerEnv.CODEX_HOME };
  const c = applyCodexCliHome(probe, parentEnv, ports);
  if (probe.CODEX_HOME) workerEnv.CODEX_HOME = probe.CODEX_HOME;
  return c;
}
