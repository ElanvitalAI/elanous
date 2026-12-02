// Owner-side snapshots for subscription CLIs. Only access credentials cross hosts.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  refreshGrokSubscriptionToken,
  type GrokRefreshOutcome,
} from '../grok/credential.js';

export type ProviderAccessMirror = { provider: 'grok' | 'claude'; access: string; expiresAt: number; userId?: string; scopes?: string[] };

export interface ProviderAccessMirrorPolicy {
  readonly schemaVersion: number;
  readonly policyId: string;
  readonly grokMinMirrorLifetimeMs: number;
  readonly grokRefreshBelowMs: number;
  readonly claudeMinMirrorLifetimeMs: number;
  readonly neverCopyRefreshToken: boolean;
}

export interface ProviderMirrorSkip {
  readonly provider: 'grok' | 'claude';
  readonly reason: 'missing' | 'expiring' | 'expired' | 'invalid';
}

export interface ProviderAccessMirrorReport {
  readonly mirrors: ProviderAccessMirror[];
  readonly skipped: ProviderMirrorSkip[];
  readonly grokRefreshOutcome?: GrokRefreshOutcome;
}

export interface CollectProviderAccessMirrorsOpts {
  readonly home?: string;
  readonly now?: number;
  /** Owner-side one-shot refresh when Grok access lifetime is below policy.grokRefreshBelowMs. */
  readonly autoRefreshGrok?: boolean;
  /** Test seam for owner-side Grok refresh without launching external binaries. */
  readonly refreshGrok?: () => GrokRefreshOutcome;
  readonly policy?: ProviderAccessMirrorPolicy;
}

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY_PATH = resolve(THIS_DIR, '../../graphs/policies/codex-mirror-grok-policy.yaml');
let cachedDefaultPolicy: ProviderAccessMirrorPolicy | null = null;

function assertPositiveSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.sign(value) !== 1) {
    throw new Error(`PROVIDER_MIRROR_POLICY_INVALID:${label}`);
  }
  return value;
}

export function loadProviderAccessMirrorPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): ProviderAccessMirrorPolicy {
  const isDefault = policyPath === DEFAULT_POLICY_PATH;
  if (isDefault && cachedDefaultPolicy) return cachedDefaultPolicy;
  if (!existsSync(policyPath)) {
    throw new Error(`PROVIDER_MIRROR_POLICY_MISSING:${policyPath}`);
  }
  const parsed: unknown = parseYaml(readFileSync(policyPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PROVIDER_MIRROR_POLICY_INVALID:root');
  }
  const raw = parsed as Record<string, unknown>;
  if (typeof raw.policyId !== 'string' || raw.policyId.trim().length === 0) {
    throw new Error('PROVIDER_MIRROR_POLICY_INVALID:policyId');
  }
  if (typeof raw.neverCopyRefreshToken !== 'boolean' || raw.neverCopyRefreshToken !== true) {
    throw new Error('PROVIDER_MIRROR_POLICY_INVALID:neverCopyRefreshToken');
  }
  const loaded: ProviderAccessMirrorPolicy = {
    schemaVersion: assertPositiveSafeInt(raw.schemaVersion, 'schemaVersion'),
    policyId: raw.policyId.trim(),
    grokMinMirrorLifetimeMs: assertPositiveSafeInt(raw.grokMinMirrorLifetimeMs, 'grokMinMirrorLifetimeMs'),
    grokRefreshBelowMs: assertPositiveSafeInt(raw.grokRefreshBelowMs, 'grokRefreshBelowMs'),
    claudeMinMirrorLifetimeMs: assertPositiveSafeInt(raw.claudeMinMirrorLifetimeMs, 'claudeMinMirrorLifetimeMs'),
    neverCopyRefreshToken: raw.neverCopyRefreshToken,
  };
  if (isDefault) cachedDefaultPolicy = loaded;
  return loaded;
}

function json(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function expiry(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

function selectGrokScopes(grok: Record<string, unknown>): Array<{ scopeName: string; scope: Record<string, unknown> }> {
  return Object.entries(grok)
    .filter((entry): entry is [string, Record<string, unknown>] => !!entry[1] && typeof entry[1] === 'object' && !Array.isArray(entry[1]))
    .map(([scopeName, scope]) => ({ scopeName, scope }))
    .filter(({ scope }) => typeof scope.key === 'string' && scope.key.length !== 0 && Number.isFinite(expiry(scope.expires_at)))
    .sort((a, b) => expiry(b.scope.expires_at) - expiry(a.scope.expires_at));
}

/**
 * CODEX-MIRROR-GROK-DROPPED:
 * Grok subscription access tokens have a 6-hour total lifetime; requiring 2 hours remaining without
 * attempting an owner-side refresh silently dropped Grok for 33% of every cycle (`providers=없음`).
 * We now (1) optionally run a one-shot owner-side refresh when remaining lifetime is below
 * policy.grokRefreshBelowMs and the selected non-mirror scope carries a refresh_token, and
 * (2) mirror any live Grok token whose remaining lifetime exceeds policy.grokMinMirrorLifetimeMs
 * (15m) — never copying refresh tokens.
 */
export function collectProviderAccessMirrorsWithReport(
  opts: CollectProviderAccessMirrorsOpts = {},
): ProviderAccessMirrorReport {
  const home = opts.home ?? homedir();
  const now = opts.now ?? Date.now();
  const policy = opts.policy ?? loadProviderAccessMirrorPolicy();
  const mirrors: ProviderAccessMirror[] = [];
  const skipped: ProviderMirrorSkip[] = [];
  let grokRefreshOutcome: GrokRefreshOutcome | undefined;

  const grokPath = join(home, '.grok', 'auth.json');
  let grok = json(grokPath);
  if (!grok) {
    skipped.push({ provider: 'grok', reason: 'missing' });
  } else {
    let scopes = selectGrokScopes(grok);
    let freshest = scopes[0];
    // Select the freshest refreshable owner scope independently of any mirror/refreshless scopes
    // so a newer `hq-mirror` or refresh-less scope cannot mask an expiring owner scope.
    const refreshableOwner = scopes.find(
      ({ scopeName, scope }) =>
        scopeName !== 'https://auth.x.ai::hq-mirror'
        && typeof scope.refresh_token === 'string'
        && scope.refresh_token.trim().length !== 0,
    );
    const needsRefresh = !freshest
      || expiry(freshest.scope.expires_at) <= now + policy.grokRefreshBelowMs
      || (!!refreshableOwner && expiry(refreshableOwner.scope.expires_at) <= now + policy.grokRefreshBelowMs);
    const shouldAutoRefresh = opts.autoRefreshGrok === true;
    if (shouldAutoRefresh && needsRefresh && refreshableOwner) {
      const runner = opts.refreshGrok ?? (() => refreshGrokSubscriptionToken({
        home,
        requireRefreshToken: true,
        requiredValidityMs: policy.grokRefreshBelowMs,
        nowMs: now,
      }));
      try {
        grokRefreshOutcome = runner();
      } catch {
        grokRefreshOutcome = 'failed';
      }
      grok = json(grokPath);
      scopes = grok ? selectGrokScopes(grok) : [];
      freshest = scopes[0];
    }
    const best = scopes.find(({ scope }) => expiry(scope.expires_at) > now + policy.grokMinMirrorLifetimeMs)?.scope;
    if (best) {
      mirrors.push({
        provider: 'grok',
        access: best.key as string,
        expiresAt: expiry(best.expires_at),
        ...(typeof best.user_id === 'string' ? { userId: best.user_id } : {}),
      });
    } else if (!freshest) {
      skipped.push({ provider: 'grok', reason: 'invalid' });
    } else {
      skipped.push({ provider: 'grok', reason: expiry(freshest.scope.expires_at) <= now ? 'expired' : 'expiring' });
    }
  }

  const claude = json(join(home, '.claude', '.credentials.json'));
  const oauth = claude?.claudeAiOauth;
  if (!claude) {
    skipped.push({ provider: 'claude', reason: 'missing' });
  } else if (oauth && typeof oauth === 'object' && !Array.isArray(oauth)) {
    const record = oauth as Record<string, unknown>;
    const expiresAt = expiry(record.expiresAt);
    if (typeof record.accessToken === 'string' && record.accessToken && expiresAt > now + policy.claudeMinMirrorLifetimeMs) {
      mirrors.push({
        provider: 'claude',
        access: record.accessToken,
        expiresAt,
        ...(Array.isArray(record.scopes) ? { scopes: record.scopes.filter((s): s is string => typeof s === 'string') } : {}),
      });
    } else if (!Number.isFinite(expiresAt) || typeof record.accessToken !== 'string' || !record.accessToken) {
      skipped.push({ provider: 'claude', reason: 'invalid' });
    } else {
      skipped.push({ provider: 'claude', reason: expiresAt <= now ? 'expired' : 'expiring' });
    }
  } else {
    skipped.push({ provider: 'claude', reason: 'invalid' });
  }

  return {
    mirrors,
    skipped,
    ...(grokRefreshOutcome !== undefined ? { grokRefreshOutcome } : {}),
  };
}

/** Unknown/near expiry is skipped. The owner remains the only refresh authority. */
export function collectProviderAccessMirrors(opts: CollectProviderAccessMirrorsOpts = {}): ProviderAccessMirror[] {
  return collectProviderAccessMirrorsWithReport(opts).mirrors;
}

export function formatProviderMirrorSummary(report: ProviderAccessMirrorReport): string {
  const present = report.mirrors.map((m) => m.provider).join(',') || '없음';
  const nonMissingSkipped = report.skipped.filter((s) => s.reason !== 'missing');
  const skipNote = nonMissingSkipped.length !== 0
    ? ` · provider건너뜀=${nonMissingSkipped.map((s) => `${s.provider}(${s.reason})`).join(',')}`
    : '';
  return `providers=${present}${skipNote}`;
}
