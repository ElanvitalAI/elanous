import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface MarketIndexSymbolPolicyEntry {
  id: string;
  symbol?: string;
  symbols?: string[];
  market: 'US' | 'KR' | 'GLOBAL';
  fallbackOnly?: boolean;
  label: string;
  patterns: string[];
}

export interface MarketIndexSymbolPolicy {
  schema: number;
  maxResolvedSymbols: number;
  entries: MarketIndexSymbolPolicyEntry[];
}

export interface ResolvedMarketIndexMatch {
  entryId: string;
  label: string;
  symbols: string[];
}

export interface MarketIndexResolution {
  symbols: string[];
  matches: ResolvedMarketIndexMatch[];
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/webchat-market-index-symbols.yaml',
);

let cachedPolicy: MarketIndexSymbolPolicy | null = null;

export function loadMarketIndexSymbolPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): MarketIndexSymbolPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) {
    return cachedPolicy;
  }
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<MarketIndexSymbolPolicy> | null;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.schema !== 'number' ||
    typeof parsed.maxResolvedSymbols !== 'number' ||
    !Array.isArray(parsed.entries)
  ) {
    throw new Error(`Invalid webchat-market-index-symbols policy at ${policyPath}`);
  }
  const policy = parsed as MarketIndexSymbolPolicy;
  if (policyPath === DEFAULT_POLICY_PATH) {
    cachedPolicy = policy;
  }
  return policy;
}

/**
 * Resolves benchmark index / broad-market proxy symbols from a user query when the research plan
 * omitted explicit symbols (`symbols: []`). Returns `[]` for single-stock or unrelated questions so
 * `no-symbols` semantics remain intact when no market index is referenced.
 */
export function resolveMarketIndexDetails(
  query: string,
  options?: { policy?: MarketIndexSymbolPolicy },
): MarketIndexResolution {
  const policy = options?.policy ?? loadMarketIndexSymbolPolicy();
  const text = query.trim();
  if (!text) return { symbols: [], matches: [] };

  const symbols: string[] = [];
  const seen = new Set<string>();
  const matches: ResolvedMarketIndexMatch[] = [];

  for (const entry of policy.entries) {
    if (entry.fallbackOnly && symbols.length > 0) continue;
    const matched = entry.patterns.some((pat) => {
      try {
        return new RegExp(pat, 'iu').test(text);
      } catch {
        return false;
      }
    });
    if (!matched) continue;
    const entrySymbols = entry.symbols && entry.symbols.length > 0
      ? entry.symbols
      : entry.symbol
        ? [entry.symbol]
        : [];
    if (entrySymbols.length === 0) continue;

    const added: string[] = [];
    for (const sym of entrySymbols) {
      if (symbols.length >= policy.maxResolvedSymbols) break;
      if (seen.has(sym)) continue;
      seen.add(sym);
      symbols.push(sym);
      added.push(sym);
    }
    if (added.length > 0) {
      matches.push({ entryId: entry.id, label: entry.label, symbols: added });
    }
    if (symbols.length >= policy.maxResolvedSymbols) break;
  }

  return { symbols, matches };
}

export function resolveMarketIndexSymbols(
  query: string,
  options?: { policy?: MarketIndexSymbolPolicy },
): string[] {
  return resolveMarketIndexDetails(query, options).symbols;
}
