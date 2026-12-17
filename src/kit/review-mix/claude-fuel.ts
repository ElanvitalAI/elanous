import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { accountHome, fuelSampleFromEvent, reviewAccounts, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import type { ClaudeAccountState, ReviewMixPolicy } from './index.js';

export const claudeFuelPath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel.json');
/** REVIEW-LOOP-TICK-FAST: when each account was last PROBED (success or not) — a probe that saw no rate_limit_event used to leave
 *  no trace, so every decision (one per waiting PR, every tick, every door) spawned `claude -p` again with its 90 s timeout. */
export const claudeProbePath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel-probes.json');

/** A home holds a login: `<home>/.credentials.json`, or a `.claude.json` with an oauthAccount (the default home's sits beside it). */
export function homeLoggedIn(home: string, isDefault: boolean, userHome = homedir()): boolean {
  if (existsSync(join(home, '.credentials.json'))) return true;
  for (const f of [join(home, '.claude.json'), ...(isDefault ? [join(userHome, '.claude.json')] : [])]) {
    try { const d = JSON.parse(readFileSync(f, 'utf8')) as { oauthAccount?: unknown }; if (d.oauthAccount && typeof d.oauthAccount === 'object') return true; } catch { /* next */ }
  }
  return false;
}

export function readFuel(path: string): Record<string, FuelSample> {
  try { const d = JSON.parse(readFileSync(path, 'utf8')) as unknown; return d && typeof d === 'object' && !Array.isArray(d) ? d as Record<string, FuelSample> : {}; } catch { return {}; }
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

/** One cheap subscription call on the account's home; its stream-json `rate_limit_event` line → a sample (null = none seen). */
export function probeClaudeFuel(account: string, home: string, isDefault: boolean, model: string, now = Date.now()): FuelSample | null {
  // A test run never spends a subscription call: no sample (the account reads as unmeasured).
  if (process.env.NODE_ENV === 'test') return null;
  const { resolveBackendSpawn, claudeBackend } = require('../../agent-mission/backends.js') as typeof import('../../agent-mission/backends.js');
  const { env } = resolveBackendSpawn(claudeBackend, process.env);
  const r = spawnSync('claude', ['-p', '--model', model, '--output-format', 'stream-json', '--verbose', 'reply with: ok'], {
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

/** The Claude pool states, probing a stale logged-in account once (sample cache under the state root). */
export function liveClaudeAccounts(deps: ClaudeSignalDeps, policy: ReviewMixPolicy, hands: ClaudeHandsPolicy, now: number): ClaudeAccountState[] {
  const path = claudeFuelPath(deps.stateRoot);
  const cache = readFuel(path);
  let dirty = false;
  const probePath = claudeProbePath(deps.stateRoot);
  const probes = readProbes(probePath);
  const out = reviewAccounts(hands).map((account) => {
    const isDefault = account === 'default';
    const home = accountHome(account, hands);
    const loggedIn = (deps.loggedIn ?? homeLoggedIn)(home, isDefault);
    let sample = cache[account] ?? null;
    const maxAgeMs = policy.claudePool.probeMaxAgeMin * 60_000;
    // one probe per account per probe_max_age_min, whatever it returned (a failed probe is not retried on the next PR)
    const probedAt = probes[account];
    const probedRecently = typeof probedAt === 'number' && now >= probedAt && now - probedAt < maxAgeMs;
    if (loggedIn && (!sample || now - sample.at > maxAgeMs) && !probedRecently && claimProbe(probePath, account, now, maxAgeMs)) {
      // the claim is written BEFORE the probe (#43194 review): a concurrent process (another door · the train) sees it and skips
      const fresh = (deps.probe ?? probeClaudeFuel)(account, home, isDefault, policy.claudePool.probeModel, now);
      if (fresh) { sample = fresh; cache[account] = fresh; dirty = true; }
      // REVIEW-ROUTE-HONORS-MIX ②: the brain door's quota hold on THIS account stays until a success on it — no Claude review runs
      // while held, so none comes (12-14 → 12-18 self-perpetuating). A fresh sample of this account with room is that success.
      if (fresh && fuelReleasesHold(fresh, account, hands.fuel.stopAt, now, hands.fuel.fiveHourHold)) {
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
    return { account, home, loggedIn, sample, resetHint: hands.accounts[account]?.resetHint ?? null };
  });
  if (dirty) writeFuel(path, cache);
  return out;
}
