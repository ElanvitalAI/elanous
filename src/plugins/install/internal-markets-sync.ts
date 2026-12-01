/**
 * ENT-MARKET-SERVE — automatic daemon synchronization of `config.market.internalMarkets`
 * from authenticated org memberships (ENTERPRISE-SPACE.md §3e, §7).
 *
 * When a member joins, switches, or leaves an org, the daemon reconciles
 * `config.market.internalMarkets` atomically (preserving unrelated user config keys
 * and public `market.markets`), eliminating manual `internalMarkets` edits.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { OrgInternalMarketDescriptor } from '../../nexus/members/org-market-api.js';
import { userConfigPath } from '../../user-config.js';
import type { MarketConfig } from './market-fetch.js';

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const KEY_ID_RE = /^[a-fA-F0-9]{8}$/;

export interface SyncInternalMarketsOptions {
  readonly configPath?: string;
}

export interface SyncInternalMarketsResult {
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly removed: readonly string[];
  readonly internalMarkets: readonly MarketConfig[];
}

function normalizeHttpsUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname) {
    throw new Error(`unsafe internal market URL: ${raw}`);
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

function validateDescriptor(desc: OrgInternalMarketDescriptor): MarketConfig {
  if (!NAME_RE.test(desc.name) || desc.name === 'elanous') {
    throw new Error(`invalid org internal market name: ${desc.name}`);
  }
  const enterpriseIds = [...new Set(desc.enterpriseIds.map(id => id.trim()).filter(Boolean))];
  if (!enterpriseIds.length) throw new Error(`missing enterpriseIds for internal market: ${desc.name}`);
  if (!desc.trustedKeys.length) throw new Error(`missing trustedKeys for internal market: ${desc.name}`);
  const trustedKeys = desc.trustedKeys.map(k => {
    if (!KEY_ID_RE.test(k.keyId) || !k.publicKey.trim()) {
      throw new Error(`invalid trusted key for internal market: ${desc.name}`);
    }
    return { keyId: k.keyId, publicKey: k.publicKey.trim() };
  });
  return {
    name: desc.name,
    url: normalizeHttpsUrl(desc.url),
    enterpriseIds,
    trustedKeys,
  };
}

function readConfigObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid user configuration JSON');
  }
  return parsed as Record<string, unknown>;
}

/**
 * Reconcile `market.internalMarkets` in `config.json` to match the member's active org markets.
 * Non-org manual internal markets (names not starting with `org-`) are preserved untouched;
 * `org-*` entries are added, updated, or removed automatically on membership change.
 */
export function syncInternalMarketsFromMemberships(
  descriptors: readonly OrgInternalMarketDescriptor[],
  options: SyncInternalMarketsOptions = {},
): SyncInternalMarketsResult {
  const path = options.configPath ?? userConfigPath();
  const root = readConfigObject(path);
  const existingMarket = root.market && typeof root.market === 'object' && !Array.isArray(root.market)
    ? (root.market as Record<string, unknown>)
    : {};
  const prevEntries = Array.isArray(existingMarket.internalMarkets)
    ? (existingMarket.internalMarkets as MarketConfig[])
    : [];

  const prevOrgByName = new Map<string, MarketConfig>();
  const manualEntries: MarketConfig[] = [];
  for (const entry of prevEntries) {
    if (entry && typeof entry.name === 'string' && entry.name.startsWith('org-')) {
      prevOrgByName.set(entry.name, entry);
    } else if (entry && typeof entry.name === 'string') {
      manualEntries.push(entry);
    }
  }

  const nextOrgEntries: MarketConfig[] = [];
  const nextNames = new Set<string>();
  const added: string[] = [];
  const updated: string[] = [];

  for (const desc of descriptors) {
    const normalized = validateDescriptor(desc);
    if (nextNames.has(normalized.name)) continue;
    nextNames.add(normalized.name);
    const prev = prevOrgByName.get(normalized.name);
    if (!prev) {
      added.push(normalized.name);
    } else if (JSON.stringify(prev) !== JSON.stringify(normalized)) {
      updated.push(normalized.name);
    }
    nextOrgEntries.push(normalized);
  }

  const removed: string[] = [];
  for (const prevName of prevOrgByName.keys()) {
    if (!nextNames.has(prevName)) removed.push(prevName);
  }

  const combined: MarketConfig[] = [...manualEntries, ...nextOrgEntries];
  const nextConfig: Record<string, unknown> = {
    ...root,
    market: {
      ...existingMarket,
      internalMarkets: combined,
    },
  };

  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(nextConfig, null, 2)}\n`);
    chmodSync(temp, existsSync(path) ? statSync(path).mode & 0o777 : 0o600);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }

  return {
    added: added.sort(),
    updated: updated.sort(),
    removed: removed.sort(),
    internalMarkets: combined,
  };
}

/**
 * Fetch active org markets from the member server (`GET /v1/members/me/markets`) and
 * reconcile `config.market.internalMarkets` automatically.
 */
export async function refreshInternalMarketsFromMemberServer(input: {
  readonly serverOrigin: string;
  readonly headers?: HeadersInit;
  readonly configPath?: string;
  readonly fetcher?: typeof fetch;
}): Promise<SyncInternalMarketsResult> {
  const fetchFn = input.fetcher ?? fetch;
  const endpoint = `${input.serverOrigin.replace(/\/+$/, '')}/v1/members/me/markets`;
  const response = await fetchFn(endpoint, { method: 'GET', headers: input.headers });
  if (!response.ok) {
    throw new Error(`failed to fetch member internal markets: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { internalMarkets?: unknown };
  if (!payload || !Array.isArray(payload.internalMarkets)) {
    throw new Error('invalid /v1/members/me/markets response');
  }
  return syncInternalMarketsFromMemberships(payload.internalMarkets as OrgInternalMarketDescriptor[], {
    configPath: input.configPath,
  });
}
