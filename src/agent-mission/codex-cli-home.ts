// CODEX-CLI-BODY-ACCOUNT-HOME (P0 · 12-13 14:2x 실측).
//
// S: a remote hand host runs the codex CLI body (`codex exec` — the fleet capsule's agent-mission body and the
//    `eln mission run --agent codex` worker with --approve-for-me). The placement picks an account (ELANOUS_CODEX_ACCOUNT), but the
//    child CLI was spawned with the host's ~/.codex — the default login. 24 h: msb1 569 · minim5 130 · minih 30 sessions, every one
//    default (team/third 0) · msb1's 279 --approve-for-me sessions too (15.2 M uncached tokens · 35 %).
// C: the account name reached the env; the CLI reads only CODEX_HOME. Nothing mapped one to the other on the CLI side.
// Q: one rule that turns «this account» into «this CODEX_HOME» on the host that runs the CLI — and, with no pin, picks one?
// A: `chooseCodexCliHome` (pure) — the account → home map is llm/accounts.yaml `providers.openai-codex.accounts.<a>.homes`
//    ⊕ this host's overlay (<state>/resource-facts/llm-accounts.yaml) · none declared = the resource-facts last resort
//    (defaults.ts DEFAULT_CODEX_ACCOUNT_HOMES · logged «default used») · ~ = this host's home · no literal here; a home counts
//    only while it holds a login (auth.json). Order:
//      1. pinned ⊕ ELANOUS_CODEX_ACCOUNT_HOME → that home (the caller named it)
//      2. pinned ⊕ the account has a login home on this host → it
//      3. no pin ⊕ CODEX_HOME already set → left as is (the caller chose the home)
//      4. otherwise (no pin · or the pinned account has no login here) → the logged-in account with the LOWEST pace
//         (mix.yaml pace · unknown pace = 0 = subscription first · ties = pack order) — the reason says why
//      5. no login home at all → unchanged (the CLI's own default) with the reason
//    Each host logs in on its own (device-code) — this never copies a token or shares a login between hosts.
// 세 얼굴: 관측 = `elanous logs --category codex-cli-home` (event pick · account · home · source · why) / 판단 근거 =
//          llm/accounts.yaml homes ⊕ the host's auth.json ⊕ mix.yaml pace / 수복과 인계 = a missing login falls to the lowest-pace
//          logged-in account (one line why) · no login at all = the CLI default, said in the line.
import { mirrorHome } from '../secret/codex-cli-mirror.js';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
  /** pack accounts of openai-codex in order, with their declared homes (~ allowed) */
  readonly accounts: () => ReadonlyArray<{ readonly account: string; readonly homes: readonly string[] }>;
  readonly pace: () => Readonly<Record<string, { readonly pace: number | null }>>;
  readonly hasLogin: (home: string) => boolean;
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

/* eslint-disable @typescript-eslint/no-require-imports */
export const liveCodexHomePorts = (homeDir: string = homedir()): LiveCodexHomePorts => ({
  accounts: () => {
    const acc = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
    const provider = acc.loadLlmAccountPack().pack?.providers[CODEX_PROVIDER_ID];
    const rows = provider?.accounts ?? {};
    const order = provider?.order ?? [];
    const names = [...new Set([...order, ...Object.keys(rows)])].filter(n => rows[n]);
    const { DEFAULT_CODEX_ACCOUNT_HOMES } = require('../kit/resource-facts/defaults.js') as typeof import('../kit/resource-facts/defaults.js');
    return names.map(n => {
      const declared = rows[n]!.homes;
      if (declared.length || !DEFAULT_CODEX_ACCOUNT_HOMES[n]) return { account: n, homes: declared };
      debug.log('codex-cli-home', 'default used', { account: n, homes: DEFAULT_CODEX_ACCOUNT_HOMES[n] });
      return { account: n, homes: DEFAULT_CODEX_ACCOUNT_HOMES[n]! };
    });
  },
  pace: () => (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).livePaceById(),
  // readable, not just present: a home parked with mode 000 (a disabled login, seen 12-13) is no login
  hasLogin: (home) => { try { accessSync(join(home, 'auth.json'), constants.R_OK); return true; } catch { return false; } },
  home: () => homeDir,
});
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * Live: set CODEX_HOME (⊕ ELANOUS_CODEX_ACCOUNT) on a codex CLI child env, in place. `pinSource` is where the pin is read
 * (the parent env — a mission child env may have dropped it). An unusable managed mirror blocks launch.
 */
export function applyCodexCliHome(env: Record<string, string | undefined>, pinSource: Readonly<Record<string, string | undefined>> = env, portsIn?: LiveCodexHomePorts): CodexCliHomeChoice {
  const home = pinSource.HOME || env.HOME;
  const account = pinSource.ELANOUS_CODEX_ACCOUNT?.trim() || undefined;
  const mirrored = home && mirrorHome(home, account, env.CODEX_HOME);
  if (mirrored) {
    env.CODEX_HOME = mirrored;
    return { account: account ?? null, home: mirrored, source: 'mirror', why: 'Verified access-only CLI mirror' };
  }
  const ports = portsIn ?? liveCodexHomePorts(pinSource.HOME?.trim() || env.HOME?.trim() || homedir());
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
