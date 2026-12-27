import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudeParticipation, accountHome, fuelSampleFromEvent, reviewAccounts, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import type { ClaudeAccountState, ReviewMixPolicy } from './index.js';

export const claudeFuelPath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel.json');
/** REVIEW-LOOP-TICK-FAST: when each account was last PROBED (success or not) — a probe that saw no rate_limit_event used to leave
 *  no trace, so every decision (one per waiting PR, every tick, every door) spawned `claude -p` again with its 90 s timeout. */
export const claudeProbePath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel-probes.json');

export interface ClaudeIdentity { readonly email: string; readonly orgId: string }
type IdentifiedFuel = FuelSample & { readonly identity: ClaudeIdentity };

function claudeCommand(): string {
  const { bodyCommand, loadBodyLoginPolicy } = require('../body-login/index.js') as typeof import('../body-login/index.js');
  return bodyCommand(loadBodyLoginPolicy().bodies.claude);
}

/** Ask the CLI, not the directory name. Never expose its raw output. */
export function claudeIdentity(home: string, isDefault: boolean): ClaudeIdentity | null {
  try {
    const env = { ...process.env };
    if (isDefault) delete env.CLAUDE_CONFIG_DIR; else env.CLAUDE_CONFIG_DIR = home;
    const r = spawnSync(claudeCommand(), ['auth', 'status', '--json'], { encoding: 'utf8', timeout: 10_000, env });
    if (r.status !== 0) return null;
    const d = JSON.parse(r.stdout);
    if (d.loggedIn !== true || typeof d.email !== 'string' || !d.email.trim() || typeof d.orgId !== 'string' || !d.orgId.trim()) return null;
    return { email: d.email.trim().toLowerCase(), orgId: d.orgId.trim() };
  } catch { return null; }
}

/** What the CLI's answer depends on: the account its config names, and the credential file. null = the home names no account (ask each time). */
function loginEvidence(home: string, isDefault: boolean, userHome: string): string | null {
  try {
    const o = JSON.parse(readFileSync(join(isDefault ? userHome : home, '.claude.json'), 'utf8')).oauthAccount;
    if (!o?.accountUuid || !o.organizationUuid) return null;
    const credentials = statSync(join(home, '.credentials.json'), { throwIfNoEntry: false })?.mtimeMs ?? null;
    return createHash('sha256').update(JSON.stringify([o.accountUuid, o.organizationUuid, o.emailAddress, credentials])).digest('hex');
  } catch { return null; }
}
/** CLAUDE-IDENTITY-REMEMBERED (12-23): `claude auth status` starts a whole CLI. Every tick that reads the review pool ran it once per
 *  account (over 2 s of a stage-slots tick). The answer is kept while the home still names the same login, at most `maxAgeMs`.
 *  Only a full answer is kept; a probe still asks the CLI itself right after it ran (liveClaudeAccounts). */
export function rememberedIdentity(stateRoot: string, maxAgeMs: number, ask: typeof claudeIdentity = claudeIdentity, now: () => number = Date.now, userHome = homedir()): typeof claudeIdentity {
  const file = join(stateRoot, 'review-mix', 'claude-identity.json');
  type Kept = { evidence: string; at: number; identity: ClaudeIdentity };
  const read = (): Record<string, Kept> => { try { return JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { return {}; } };
  return (home, isDefault) => {
    const evidence = loginEvidence(home, isDefault, userHome), kept = read()[home];
    const age = kept ? now() - kept.at : NaN;
    if (evidence && kept?.evidence === evidence && age >= 0 && age <= maxAgeMs && validIdentity(kept.identity)) return kept.identity;
    const identity = ask(home, isDefault);
    // The login may have changed while the CLI answered: an answer is kept only when the home names the same login before and after.
    if (evidence && identity && loginEvidence(home, isDefault, userHome) === evidence) try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ ...read(), [home]: { evidence, at: now(), identity } satisfies Kept }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch { /* not kept: the next tick asks again */ }
    return identity;
  };
}
const identityKey = (i: ClaudeIdentity): string => JSON.stringify([i.email.trim().toLowerCase(), i.orgId.trim()]);
const validIdentity = (i: ClaudeIdentity | undefined | null): i is ClaudeIdentity => !!i && typeof i.email === 'string' && !!i.email.trim() && typeof i.orgId === 'string' && !!i.orgId.trim();

export function matchesLogin(sample: IdentifiedFuel, account: string, identity: ClaudeIdentity | null): boolean {
  return sample.account === account && validIdentity(identity) && validIdentity(sample.identity)
    && identityKey(sample.identity) === identityKey(identity);
}

/** A home holds a login: `<home>/.credentials.json`, or a `.claude.json` with an oauthAccount (the default home's sits beside it). */
export function homeLoggedIn(home: string, isDefault: boolean, userHome = homedir()): boolean {
  if (existsSync(join(home, '.credentials.json'))) return true;
  for (const f of [join(home, '.claude.json'), ...(isDefault ? [join(userHome, '.claude.json')] : [])]) {
    try { const d = JSON.parse(readFileSync(f, 'utf8')) as { oauthAccount?: unknown }; if (d.oauthAccount && typeof d.oauthAccount === 'object') return true; } catch { /* next */ }
  }
  return false;
}

export function readFuel(path: string): Record<string, IdentifiedFuel> {
  try { const d = JSON.parse(readFileSync(path, 'utf8')) as unknown; return d && typeof d === 'object' && !Array.isArray(d) ? d as Record<string, IdentifiedFuel> : {}; } catch { return {}; }
}
function readProbes(path: string): Record<string, number> {
  try {
    const d = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
    return Object.fromEntries(Object.entries(d as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch { return {}; }
}
/** Claim this account's probe under a lock (re-read inside it): true = this process probes now · false = another process claimed it
 *  inside the window. A lock failure claims nothing (no probe this decision — the stale sample stands; the next decision retries). */
function claimProbe(path: string, account: string, now: number, maxAgeMs: number): boolean {
  try {
    const { acquireLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
    mkdirSync(dirname(path), { recursive: true });
    const release = acquireLockSync(`${path}.lock`);
    try {
      const cur = readProbes(path); const at = cur[account];
      if (typeof at === 'number' && now >= at && now - at < maxAgeMs) return false;
      cur[account] = now; writeFuel(path, cur as unknown as Record<string, FuelSample>);
      return true;
    } finally { release(); }
  } catch { return false; }
}
function writeFuel(path: string, d: Record<string, FuelSample>): void {
  try { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(d)}\n`); renameSync(tmp, path); } catch { /* fail-open: the next decision re-probes */ }
}

/** A ban on the account this home is signed in to (kit/brain-door claude-logins loginBan) — reviews keep it too. */
function liveLoginBan(home: string, isDefault: boolean, now: number): string | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { claudeLoginId, loginBan } = require('../brain-door/claude-logins.js') as typeof import('../brain-door/claude-logins.js');
  return loginBan('claude', claudeLoginId({ home, isDefault }), now);
}

/** Write this reading's accounts into the shared file, under a lock and onto what is there now (a probe takes seconds; others measure
 *  meanwhile). null = drop the sample this reading found to be another login's — only while it is still that sample. */
export function saveFuel(path: string, before: Readonly<Record<string, FuelSample>>, own: ReadonlyMap<string, FuelSample | null>): void {
  try {
    const { acquireLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
    mkdirSync(dirname(path), { recursive: true });
    const release = acquireLockSync(`${path}.lock`);
    try {
      const now: Record<string, FuelSample> = readFuel(path);
      for (const [account, sample] of own) {
        if (sample) { if (!now[account] || now[account].at <= sample.at) now[account] = sample; }
        else if (JSON.stringify(now[account]) === JSON.stringify(before[account])) delete now[account];
      }
      writeFuel(path, now);
    } finally { release(); }
  } catch { /* not saved: the sample still serves this decision, the next probe writes again */ }
}

function loginFull(home: string, isDefault: boolean, now: number): boolean {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { claudeLoginId } = require('../brain-door/claude-logins.js') as typeof import('../brain-door/claude-logins.js');
    const { readLlmUsageSnapshot } = require('../../statusline/sources/llm-usage.js') as typeof import('../../statusline/sources/llm-usage.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const login = claudeLoginId({ home, isDefault });
    const l = readLlmUsageSnapshot()?.logins?.find(x => x.login === login);
    return l?.fullSinceMs !== undefined && !l.windows.some(w => w.usedPercent >= 100 && w.resetsAt !== null && w.resetsAt <= now);
  } catch { return false; }
}
/** One cheap subscription call on the account's home; its stream-json `rate_limit_event` line → a sample (null = none seen). */
export function probeClaudeFuel(account: string, home: string, isDefault: boolean, model: string, now = Date.now()): FuelSample | null {
  // A test run never spends a subscription call: no sample (the account reads as unmeasured).
  if (process.env.NODE_ENV === 'test') return null;
  // An account measured full may answer on paid extra credits: no turn until its window resets (BRAIN-HOLD-REAL-ACCOUNT).
  if (loginFull(home, isDefault, now)) return null;
  const { resolveBackendSpawn, claudeBackend } = require('../../agent-mission/backends.js') as typeof import('../../agent-mission/backends.js');
  const { env } = resolveBackendSpawn(claudeBackend, process.env);
  if (isDefault) delete env.CLAUDE_CONFIG_DIR;
  const r = spawnSync(claudeCommand(), ['-p', '--model', model, '--output-format', 'stream-json', '--verbose', 'reply with: ok'], {
    encoding: 'utf8', timeout: 90_000, env: { ...env, NODE_ENV: process.env.NODE_ENV, ...(isDefault ? {} : { CLAUDE_CONFIG_DIR: home }) },
  });
  for (const line of (r.stdout ?? '').split('\n')) {
    if (!line.includes('"rate_limit_event"')) continue;
    try { const s = fuelSampleFromEvent(JSON.parse(line), account, now); if (s) return s; } catch { /* next line */ }
  }
  return null;
}

/** REVIEW-ROUTE-HONORS-MIX ②: the brain door's per-account hold (quota) and its success report — only what the release needs. */
export interface FuelDoorPort {
  holdNow(provider: string, account: string): string | null;
  /** Every live hold's class (newest first) — a release refuses when any is not quota (absent = only holdNow is known). */
  holdClasses?(provider: string, account: string): string[];
  reportOk(provider: string, account: string, consumer: string): void;
}
export interface ClaudeSignalDeps {
  readonly stateRoot: string;
  readonly probe?: typeof probeClaudeFuel;
  readonly identity?: typeof claudeIdentity;
  readonly loginBan?: typeof liveLoginBan;
  readonly loggedIn?: (home: string, isDefault: boolean) => boolean;
  /** absent = the live brain door · null = no door (tests that do not exercise it). */
  readonly door?: FuelDoorPort | null;
}

/** Pure — REVIEW-ROUTE-HONORS-MIX ② (OP 12-17): a fresh fuel sample of account X clears X's quota hold at the brain door only when it
 *  proves room — the SAME account (the probe ran on X's own home) · its seven_day window allowed (not rejected) and used < stop_at ·
 *  no overage · the sample is newer than the hold (it was just probed). Another account's sample never clears X. */
export function fuelReleasesHold(sample: FuelSample | null, account: string, stopAt: number, now: number, fiveHourHold = 1): boolean {
  if (!sample || sample.account !== account) return false;
  const seven = sample.windows.seven_day;
  if (!seven || seven.status === 'rejected' || !(seven.resetsAt > now) || seven.used >= stopAt) return false;
  // the 5-hour window too (#47115 r1 should): a spent 5-hour window would re-hold at once on the next failure
  const five = sample.windows.five_hour;
  if (five && five.resetsAt > now && (five.status === 'rejected' || five.used >= fiveHourHold)) return false;
  if (sample.overage) return false;
  return now - sample.at <= 5 * 60_000; // not-policy: «just probed» — the sample this decision took, not a cached one
}

export function liveFuelDoor(): FuelDoorPort | null {
  // a test run never touches the live brain-door ledger (scenes inject `door`)
  if (process.env.NODE_ENV === 'test') return null;
  try {
    const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
    const door = live.liveBrainDoor(); const host = live.thisHost();
    return {
      holdNow: (provider, account) => door.holdNow(host, provider, account),
      holdClasses: (provider, account) => door.holdsNow(host, provider, account).map((h) => h.cls),
      reportOk: (provider, account, consumer) => { door.report({ host, candidate: { id: 'probe:claude-fuel', provider, account }, result: { ok: true }, consumer }); },
    };
  } catch { return null; }
}

/** A memoized decision is valid only for this ordered set of logins. */
export function reviewLogins(deps: ClaudeSignalDeps, hands: ClaudeHandsPolicy) {
  const identify = deps.identity ?? rememberedIdentity(deps.stateRoot, hands.fuel.sampleMaxAgeMin * 60_000);
  return reviewAccounts(hands).map(account => {
    const isDefault = account === 'default';
    const home = accountHome(account, hands);
    const loggedIn = (deps.loggedIn ?? homeLoggedIn)(home, isDefault);
    const identity = loggedIn ? identify(home, isDefault) : null;
    return { account, home, isDefault, loggedIn, identity };
  });
}

/** The Claude pool states, probing a stale logged-in account once (sample cache under the state root). */
export function liveClaudeAccounts(deps: ClaudeSignalDeps, policy: ReviewMixPolicy, hands: ClaudeHandsPolicy, now: number, logins = reviewLogins(deps, hands)): ClaudeAccountState[] {
  const path = claudeFuelPath(deps.stateRoot);
  const before = readFuel(path);
  const cache = { ...before };
  const changed = new Set<string>();
  const probePath = claudeProbePath(deps.stateRoot);
  const probes = readProbes(probePath);
  const seen = new Map<string, string>();
  const out = logins.map(({ account, home, isDefault, loggedIn, identity }) => {
    const key = validIdentity(identity) ? identityKey(identity) : null;
    const duplicateOf = key ? seen.get(key) : undefined;
    if (key && !duplicateOf) seen.set(key, account);
    const banned = (deps.loginBan ?? liveLoginBan)(home, isDefault, now);
    let sample: IdentifiedFuel | null = cache[account] ?? null;
    if (sample && !matchesLogin(sample, account, identity)) {
      // Only another login makes the sample wrong. A login that could not be read leaves the shared file to the readers that can.
      if (key) { delete cache[account]; changed.add(account); }
      sample = null;
    }
    const probeKey = key ? `${account}:${createHash('sha256').update(key).digest('hex')}` : account;
    const maxAgeMs = policy.claudePool.probeMaxAgeMin * 60_000;
    // one probe per account per probe_max_age_min, whatever it returned (a failed probe is not retried on the next PR)
    const probedAt = probes[probeKey];
    const probedRecently = typeof probedAt === 'number' && now >= probedAt && now - probedAt < maxAgeMs;
    let identityLost = loggedIn && !key;
    if (key && identity && !duplicateOf && !banned && (!sample || now - sample.at > maxAgeMs) && !probedRecently && claimProbe(probePath, probeKey, now, maxAgeMs)) {
      // the claim is written BEFORE the probe (#43194 review): a concurrent process (another door · the train) sees it and skips
      const fresh = (deps.probe ?? probeClaudeFuel)(account, home, isDefault, policy.claudePool.probeModel, now);
      const after = (deps.identity ?? claudeIdentity)(home, isDefault);
      const verified = validIdentity(after) && identityKey(after) === key;
      if (!verified) {
        identityLost = true;
        sample = null;
        // Do not let a home whose post-probe identity changed claim this identity for
        // later homes. A healthy home for the same login must still be measured.
        if (seen.get(key) === account) seen.delete(key);
        if (validIdentity(after)) { delete cache[account]; changed.add(account); }
      }
      if (fresh && verified && fresh.account === account) { sample = { ...fresh, identity }; cache[account] = sample; changed.add(account); }
      // REVIEW-ROUTE-HONORS-MIX ②: the brain door's quota hold on THIS account stays until a success on it — no Claude review runs
      // while held, so none comes (12-14 → 12-18 self-perpetuating). A fresh sample of this account with room is that success.
      if (fresh && verified && !claudeParticipation(hands, fresh, now).stopped && fuelReleasesHold(fresh, account, hands.fuel.stopAt, now, hands.fuel.fiveHourHold)) {
        const door = deps.door === undefined ? liveFuelDoor() : deps.door;
        const held = door?.holdNow('claude', account);
        // only a QUOTA hold is room-shaped — a sign-in / unusable / auth hold is not cleared by a fuel sample (#47115 r1 m1)
        // …and never over a live non-quota hold under it (an older auth / sign-in / unusable hold would ride the same ok · OP 12-17)
        const others = door?.holdClasses?.('claude', account).filter((c) => c !== 'quota') ?? [];
        if (door && held && held.startsWith('quota ') && others.length === 0) {
          // scope = this account only (an account-less '*' row stays — it answers the provider-wide question, OP 12-17)
          const basis = door.holdNow('claude', '*') === held ? "'*' row" : 'account row';
          door.reportOk('claude', account, `review-mix.claude-fuel release scope=${account} basis=${basis} · seven_day ${Math.round(fresh.windows.seven_day!.used * 100)}% < ${Math.round(hands.fuel.stopAt * 100)}% · was: ${held.slice(0, 80)}`);
          try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('review-mix', 'claude-hold-released', { scope: account, basis, used: fresh.windows.seven_day!.used, held: held.slice(0, 160) }); } catch { /* observation only */ }
        }
      }
    }
    const { factor, stopped } = claudeParticipation(hands, sample, now);
    const curveHold = stopped ? `seven_day curve ×${Number(factor.toFixed(3))} — skipped` : undefined;
    return { account, home, loggedIn, sample: duplicateOf ? null : sample, unavailableReason: banned ? banned : duplicateOf ? `same account as ${duplicateOf}` : identityLost ? 'account identity unavailable — unmeasured' : curveHold, resetHint: hands.accounts[account]?.resetHint ?? null };
  });
  if (changed.size) saveFuel(path, before, new Map([...changed].map(a => [a, cache[a] ?? null])));
  return out;
}
