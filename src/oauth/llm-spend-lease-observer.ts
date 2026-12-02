/**
 * Vault-lease row-state observer for the LLM spend gate (LLM-SPEND-LEASE-ISSUE · 0.4.6 · P1).
 *
 * Supplies values-free `VaultLeaseState` (`leaseId`, `expiresAt` or `leaseId: null, reason`)
 * for Codex OAuth rows (`codex-*`) and static-key credit rows (`openrouter`, etc.) from the
 * effective universe's vault lease stores, eliminating `no-lease-fallback` when valid leases
 * exist while staying strictly fail-closed on missing, expired, or revoked leases.
 *
 * Secret-free invariant: NEVER reads secret key files or exposes any access/refresh token value.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmSpendPolicyDoc, LlmSpendRowState, VaultLeaseState } from '../nexus/llm-spend-policy/types.js';
import { readCodexLeaseMarker } from '../secret/codex-lease-guard.js';
import { readLeaseRecords, secretLeaseStorePath } from '../secret/lease-store.js';
import { codexStoreKey } from './codex-account.js';
import { leaseRoots } from './llm-call-live-lease-source.js';

export interface VaultLeaseObserverDeps {
  /** Explicit isolated universe roots to inspect (defaults to `leaseRoots()`, never leaks prod root into isolated tests). */
  readonly roots?: readonly string[];
  /** Optional clock override for deterministic expiry checks. */
  readonly now?: () => Date;
  /** Default validity window (ms) for owner-host refresh-capable Codex OAuth entries without an explicit `expiresAt`. */
  readonly ownerDefaultLeaseMs?: number;
}

interface StaticLeaseMetaShape {
  readonly leaseId?: unknown;
  readonly cacheName?: unknown;
  readonly expiresAt?: unknown;
  readonly revokedAt?: unknown;
}

const STATIC_CACHE_BY_PROVIDER: Readonly<Record<string, string>> = {
  openrouter: 'openrouter_api_key',
  anthropic: 'anthropic_api_key',
  xai: 'xai_api_key',
  gemini: 'gemini_api_key',
  openai: 'openai_api_key',
};

const ownerDefaultLeaseMs = 60 * 60 * 1000; // Source: #41300 conservative 1h lease descriptor for refresh-owner local OAuth entries.

function codexAccountOfRow(rowKey: string, vault?: string): string | null {
  if (vault && vault.startsWith('oauth:codex:')) {
    const acc = vault.slice('oauth:codex:'.length).trim();
    if (acc.length > 0) return acc;
  }
  const m = /^codex-([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/u.exec(rowKey);
  return m ? m[1]! : null;
}

function readAuthJsonProviders(authPath: string): Record<string, unknown> | null {
  if (!existsSync(authPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(authPath, 'utf8')) as { providers?: unknown };
    return parsed && typeof parsed.providers === 'object' && parsed.providers !== null && !Array.isArray(parsed.providers)
      ? parsed.providers as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function inspectCodexLeaseFromRoots(
  account: string,
  roots: readonly string[],
  nowMs: number,
  ownerDefaultMs: number,
): VaultLeaseState | undefined {
  const storeKey = codexStoreKey(account);
  let fallbackIssue: VaultLeaseState | undefined;

  for (const root of roots) {
    // 1) Consumer mirror lease markers in auth.json or remote-parent cli-mirror auth.json
    const authCandidates = [
      join(root, 'auth.json'),
      join(root, 'remote-parent-credentials', 'cli-mirror', 'auth.json'),
    ];
    for (const authPath of authCandidates) {
      const providers = readAuthJsonProviders(authPath);
      if (!providers) continue;
      const entry = providers[storeKey] as {
        expiresAt?: unknown;
        tokens?: { accessToken?: unknown; refreshToken?: unknown; refresh_token?: unknown };
      } | undefined;
      if (!entry || typeof entry !== 'object') continue;

      const marker = readCodexLeaseMarker(entry);
      if (marker === 'malformed') {
        fallbackIssue ??= { leaseId: null, reason: 'marker-malformed' };
        continue;
      }
      if (marker !== null) {
        if (marker.revokedAt !== undefined) {
          fallbackIssue ??= { leaseId: null, reason: 'revoked' };
          continue;
        }
        const expiresIso = new Date(marker.expiresAt).toISOString();
        if (marker.expiresAt > nowMs) {
          return { leaseId: marker.leaseId, expiresAt: expiresIso };
        }
        fallbackIssue ??= { leaseId: marker.leaseId, expiresAt: expiresIso };
        continue;
      }

      // Refresh-owner local OAuth entry (refresh-owner cannot mirror-lease onto itself):
      // Emit values-free owner-authority lease metadata if access + refresh tokens exist.
      const tokens = entry.tokens;
      const hasAccess = typeof tokens?.accessToken === 'string' && tokens.accessToken.length > 0;
      const hasRefresh = (typeof tokens?.refreshToken === 'string' && tokens.refreshToken.length > 0)
        || (typeof tokens?.refresh_token === 'string' && tokens.refresh_token.length > 0);
      if (hasAccess && hasRefresh) {
        const expMs = typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt) && entry.expiresAt > nowMs
          ? entry.expiresAt
          : nowMs + ownerDefaultMs;
        return { leaseId: `owner:codex:${account}`, expiresAt: new Date(expMs).toISOString() };
      }
    }

    // 2) Owner vault lease ledger (<root>/secret-leases.json — values-free)
    const ledgerPath = secretLeaseStorePath(root);
    if (existsSync(ledgerPath)) {
      try {
        const rows = readLeaseRecords(ledgerPath)
          .filter((r) => r.provider === 'codex' && r.account === account)
          .sort((a, b) => b.issuedAt - a.issuedAt);
        const active = rows.find((r) => r.revokedAt === undefined && r.expiresAt > nowMs);
        if (active) {
          return { leaseId: active.leaseId, expiresAt: new Date(active.expiresAt).toISOString() };
        }
        const latest = rows[0];
        if (latest) {
          fallbackIssue ??= latest.revokedAt !== undefined
            ? { leaseId: null, reason: 'revoked' }
            : { leaseId: latest.leaseId, expiresAt: new Date(latest.expiresAt).toISOString() };
        }
      } catch {
        fallbackIssue ??= { leaseId: null, reason: 'lease-store-unreadable' };
      }
    }
  }

  return fallbackIssue;
}

function inspectStaticLeaseFromRoots(
  provider: string,
  roots: readonly string[],
  nowMs: number,
): VaultLeaseState | undefined {
  const cacheName = STATIC_CACHE_BY_PROVIDER[provider];
  if (!cacheName) return undefined;
  let fallbackIssue: VaultLeaseState | undefined;

  for (const root of roots) {
    const metaPath = join(root, 'secrets-lease', 'meta', `${cacheName}.json`);
    if (!existsSync(metaPath)) continue;
    try {
      const m = JSON.parse(readFileSync(metaPath, 'utf8')) as StaticLeaseMetaShape;
      if (typeof m.leaseId !== 'string' || !m.leaseId || typeof m.expiresAt !== 'string') {
        fallbackIssue ??= { leaseId: null, reason: 'static-meta-malformed' };
        continue;
      }
      if (typeof m.revokedAt === 'string' && m.revokedAt.length > 0) {
        fallbackIssue ??= { leaseId: null, reason: 'revoked' };
        continue;
      }
      const expMs = Date.parse(m.expiresAt);
      if (Number.isFinite(expMs) && expMs > nowMs) {
        return { leaseId: m.leaseId, expiresAt: m.expiresAt };
      }
      fallbackIssue ??= { leaseId: m.leaseId, expiresAt: m.expiresAt };
    } catch {
      fallbackIssue ??= { leaseId: null, reason: 'static-meta-unreadable' };
    }
  }

  return fallbackIssue;
}

/** Collect values-free `VaultLeaseState` for every matching row in the active spend policy. */
export function observeVaultLeasesForPolicy(
  policy: LlmSpendPolicyDoc,
  deps: VaultLeaseObserverDeps = {},
): LlmSpendRowState[] {
  const roots = deps.roots ?? leaseRoots();
  if (roots.length === 0) return [];
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const ownerDefaultMs = deps.ownerDefaultLeaseMs ?? ownerDefaultLeaseMs;
  const out: LlmSpendRowState[] = [];

  for (const [rowKey, row] of Object.entries(policy.providers)) {
    if (row.provider === 'openai-codex') {
      const account = codexAccountOfRow(rowKey, row.vault);
      if (!account) continue;
      const lease = inspectCodexLeaseFromRoots(account, roots, nowMs, ownerDefaultMs);
      if (lease) out.push({ row: rowKey, provider: row.provider, lease });
      continue;
    }
    if (row.kind === 'credit') {
      const lease = inspectStaticLeaseFromRoots(row.provider, roots, nowMs);
      if (lease) out.push({ row: rowKey, provider: row.provider, lease });
    }
  }

  return out;
}

/** RowStateObserver that populates values-free vault leases for policy rows without touching secrets. */
export function createVaultLeaseRowStateObserver(
  readPolicy: () => Promise<LlmSpendPolicyDoc | null>,
  deps: VaultLeaseObserverDeps = {},
): () => Promise<LlmSpendRowState[]> {
  return async () => {
    const policy = await readPolicy();
    if (policy === null) return [];
    return observeVaultLeasesForPolicy(policy, deps);
  };
}
