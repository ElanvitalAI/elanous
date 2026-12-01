import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface PluginSearchWeights {
  exactIdMatch: number;
  exactCapabilityMatch: number;
  exactKeywordMatch: number;
  partialIdMatch: number;
  partialCapabilityMatch: number;
  partialKeywordMatch: number;
  descriptionTokenMatch: number;
  whenToUseTokenMatch: number;
  exampleTokenMatch: number;
  installedBonus: number;
}

export interface PluginSearchPolicy {
  schema: number;
  minTokenLength: number;
  maxResultsDefault: number;
  weights: PluginSearchWeights;
}

export interface PluginSearchCapability {
  name: string;
  description?: string;
  whenToUse?: string;
  examples?: readonly string[];
}

export interface PluginSearchDocument {
  id: string;
  name?: string;
  source: 'installed' | 'market';
  market?: string;
  version?: string;
  description?: string;
  keywords?: readonly string[];
  capabilities?: readonly PluginSearchCapability[];
}

export type PluginSearchEvidenceField =
  | 'id'
  | 'name'
  | 'keyword'
  | 'capability'
  | 'description'
  | 'whenToUse'
  | 'example';

export interface PluginSearchMatchEvidence {
  field: PluginSearchEvidenceField;
  matchedToken: string;
  matchedValue: string;
  points: number;
}

export interface PluginSearchResultItem {
  id: string;
  name: string;
  source: 'installed' | 'market';
  market?: string;
  version?: string;
  score: number;
  matchedFields: PluginSearchEvidenceField[];
  evidence: PluginSearchMatchEvidence[];
  description: string;
}

export interface PluginSearchResponse {
  query: string;
  tokens: string[];
  totalIndexed: number;
  results: PluginSearchResultItem[];
  canonicalDigest: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/plugin-search-keyword-desc.yaml',
);

const TOKEN_SPLIT_RE = /[\s,.;:/\\|()[\]{}"'`!?~·]+/;

export function loadPluginSearchPolicy(policyPath = DEFAULT_POLICY_PATH): PluginSearchPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<PluginSearchPolicy> | null;
  if (!parsed || typeof parsed !== 'object' || !parsed.weights || typeof parsed.weights !== 'object') {
    throw new Error(`Invalid plugin-search-keyword-desc policy at ${policyPath}`);
  }
  const weightKeys: (keyof PluginSearchWeights)[] = [
    'exactIdMatch',
    'exactCapabilityMatch',
    'exactKeywordMatch',
    'partialIdMatch',
    'partialCapabilityMatch',
    'partialKeywordMatch',
    'descriptionTokenMatch',
    'whenToUseTokenMatch',
    'exampleTokenMatch',
    'installedBonus',
  ];
  for (const key of weightKeys) {
    if (typeof parsed.weights[key] !== 'number' || !Number.isFinite(parsed.weights[key])) {
      throw new Error(`Invalid numeric weight "${key}" in ${policyPath}`);
    }
  }
  if (
    typeof parsed.schema !== 'number' ||
    typeof parsed.minTokenLength !== 'number' ||
    typeof parsed.maxResultsDefault !== 'number'
  ) {
    throw new Error(`Malformed plugin-search-keyword-desc policy at ${policyPath}`);
  }
  return parsed as PluginSearchPolicy;
}

export function tokenizeSearchQuery(query: string, minTokenLength: number): string[] {
  const parts = query
    .trim()
    .toLowerCase()
    .split(TOKEN_SPLIT_RE)
    .map((t) => t.trim())
    .filter((t) => t.length >= minTokenLength);
  return [...new Set(parts)];
}

export function mergeInstalledAndMarketPlugins(
  installed: readonly PluginSearchDocument[],
  market: readonly PluginSearchDocument[],
): PluginSearchDocument[] {
  const byId = new Map<string, PluginSearchDocument>();
  for (const doc of market) {
    const id = doc.id.trim();
    if (!id) continue;
    byId.set(id.toLowerCase(), { ...doc, id, source: 'market' });
  }
  for (const doc of installed) {
    const id = doc.id.trim();
    if (!id) continue;
    const prev = byId.get(id.toLowerCase());
    byId.set(id.toLowerCase(), {
      ...prev,
      ...doc,
      id,
      source: 'installed',
      market: doc.market ?? prev?.market,
      keywords: [...new Set([...(prev?.keywords ?? []), ...(doc.keywords ?? [])])],
      capabilities: doc.capabilities && doc.capabilities.length > 0 ? doc.capabilities : prev?.capabilities,
      description: doc.description ?? prev?.description,
    });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function scoreDocument(
  doc: PluginSearchDocument,
  rawQueryLower: string,
  tokens: readonly string[],
  policy: PluginSearchPolicy,
): PluginSearchResultItem | null {
  const w = policy.weights;
  const evidence: PluginSearchMatchEvidence[] = [];
  const idLower = doc.id.toLowerCase();
  const name = doc.name?.trim() || doc.id;
  const nameLower = name.toLowerCase();
  const desc = doc.description?.trim() ?? '';
  const descLower = desc.toLowerCase();
  const keywords = (doc.keywords ?? []).map((k) => k.trim()).filter(Boolean);
  const capabilities = doc.capabilities ?? [];

  let score = 0;

  if (rawQueryLower && idLower === rawQueryLower) {
    score += w.exactIdMatch;
    evidence.push({ field: 'id', matchedToken: rawQueryLower, matchedValue: doc.id, points: w.exactIdMatch });
  }

  for (const token of tokens) {
    if (idLower === token && rawQueryLower !== token) {
      score += w.exactIdMatch;
      evidence.push({ field: 'id', matchedToken: token, matchedValue: doc.id, points: w.exactIdMatch });
    } else if (idLower.includes(token) && idLower !== rawQueryLower) {
      score += w.partialIdMatch;
      evidence.push({ field: 'id', matchedToken: token, matchedValue: doc.id, points: w.partialIdMatch });
    }

    if (nameLower !== idLower && nameLower.includes(token)) {
      score += w.partialIdMatch;
      evidence.push({ field: 'name', matchedToken: token, matchedValue: name, points: w.partialIdMatch });
    }

    for (const kw of keywords) {
      const kwLower = kw.toLowerCase();
      if (kwLower === token) {
        score += w.exactKeywordMatch;
        evidence.push({ field: 'keyword', matchedToken: token, matchedValue: kw, points: w.exactKeywordMatch });
      } else if (kwLower.includes(token)) {
        score += w.partialKeywordMatch;
        evidence.push({ field: 'keyword', matchedToken: token, matchedValue: kw, points: w.partialKeywordMatch });
      }
    }

    for (const cap of capabilities) {
      const capNameLower = cap.name.toLowerCase();
      if (capNameLower === token || capNameLower === rawQueryLower) {
        score += w.exactCapabilityMatch;
        evidence.push({ field: 'capability', matchedToken: token, matchedValue: cap.name, points: w.exactCapabilityMatch });
      } else if (capNameLower.includes(token)) {
        score += w.partialCapabilityMatch;
        evidence.push({ field: 'capability', matchedToken: token, matchedValue: cap.name, points: w.partialCapabilityMatch });
      }

      if (cap.description && cap.description.toLowerCase().includes(token)) {
        score += w.descriptionTokenMatch;
        evidence.push({ field: 'description', matchedToken: token, matchedValue: cap.description, points: w.descriptionTokenMatch });
      }
      if (cap.whenToUse && cap.whenToUse.toLowerCase().includes(token)) {
        score += w.whenToUseTokenMatch;
        evidence.push({ field: 'whenToUse', matchedToken: token, matchedValue: cap.whenToUse, points: w.whenToUseTokenMatch });
      }
      for (const ex of cap.examples ?? []) {
        if (ex.toLowerCase().includes(token)) {
          score += w.exampleTokenMatch;
          evidence.push({ field: 'example', matchedToken: token, matchedValue: ex, points: w.exampleTokenMatch });
          break;
        }
      }
    }

    if (descLower && descLower.includes(token)) {
      score += w.descriptionTokenMatch;
      evidence.push({ field: 'description', matchedToken: token, matchedValue: desc, points: w.descriptionTokenMatch });
    }
  }

  if (evidence.length === 0) return null;
  if (doc.source === 'installed') {
    score += w.installedBonus;
  }

  const matchedFields = [...new Set(evidence.map((e) => e.field))].sort((a, b) =>
    a.localeCompare(b),
  );

  return {
    id: doc.id,
    name,
    source: doc.source,
    market: doc.market,
    version: doc.version,
    score,
    matchedFields,
    evidence,
    description: desc,
  };
}

export function searchPlugins(
  documents: readonly PluginSearchDocument[],
  query: string,
  options?: {
    limit?: number;
    source?: 'all' | 'installed' | 'market';
    policy?: PluginSearchPolicy;
  },
): PluginSearchResponse {
  const policy = options?.policy ?? loadPluginSearchPolicy();
  const limit = options?.limit ?? policy.maxResultsDefault;
  const sourceFilter = options?.source ?? 'all';
  const rawQueryLower = query.trim().toLowerCase();
  const tokens = tokenizeSearchQuery(query, policy.minTokenLength);

  const scoped = documents.filter((doc) =>
    sourceFilter === 'all' ? true : doc.source === sourceFilter,
  );

  const ranked: PluginSearchResultItem[] = [];
  if (tokens.length > 0 || rawQueryLower.length >= policy.minTokenLength) {
    for (const doc of scoped) {
      const scored = scoreDocument(doc, rawQueryLower, tokens, policy);
      if (scored) ranked.push(scored);
    }
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.source === 'installed') - Number(a.source === 'installed') ||
      a.id.localeCompare(b.id),
  );

  const results = ranked.slice(0, limit);
  const canonicalDigest = createHash('sha256')
    .update(
      JSON.stringify({
        query: rawQueryLower,
        tokens,
        results: results.map((r) => ({
          id: r.id,
          source: r.source,
          score: r.score,
          matchedFields: r.matchedFields,
        })),
      }),
    )
    .digest('hex');

  return {
    query: query.trim(),
    tokens,
    totalIndexed: scoped.length,
    results,
    canonicalDigest,
  };
}

export function formatPluginSearchResults(response: PluginSearchResponse): string {
  if (response.results.length === 0) {
    return `No plugins matched "${response.query}" (indexed=${response.totalIndexed})`;
  }
  const lines = [
    `Plugin search "${response.query}" (${response.results.length}/${response.totalIndexed}):`,
    'ID\tSOURCE\tSCORE\tMATCHED_FIELDS\tDESCRIPTION',
  ];
  for (const item of response.results) {
    const src = item.source === 'market' && item.market ? `market:${item.market}` : item.source;
    lines.push(
      [item.id, src, String(item.score), item.matchedFields.join(','), item.description || '-'].join('\t'),
    );
  }
  return lines.join('\n');
}
