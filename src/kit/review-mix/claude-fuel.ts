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

function readFuel(path: string): Record<string, FuelSample> {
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

export interface ClaudeSignalDeps {
  readonly stateRoot: string;
  readonly probe?: typeof probeClaudeFuel;
  readonly loggedIn?: (home: string, isDefault: boolean) => boolean;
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
    }
    return { account, home, loggedIn, sample, resetHint: hands.accounts[account]?.resetHint ?? null };
  });
  if (dirty) writeFuel(path, cache);
  return out;
}
