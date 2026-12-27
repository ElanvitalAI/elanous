// ENT-MARKET-BROWSE-UI (0.4.11 P0 · accelerator · ENTERPRISE-SPACE.md):
// Pure search, category, org/public scope filtering, and one-click desktop install model.

export type MarketScopeFilter = 'all' | 'org' | 'public';
export type MarketCategory = 'all' | 'education' | 'productivity' | 'automation' | 'analytics';

export interface MarketCatalogItem {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly description: string;
  readonly version: string;
  readonly category: Exclude<MarketCategory, 'all'>;
  readonly scope: 'org' | 'public';
  readonly orgId?: string;
  readonly publisher: string;
  readonly permissions: readonly string[];
  readonly desktopSupported: boolean;
  readonly installed: boolean;
}

export interface MarketFilterInput {
  readonly query: string;
  readonly scope: MarketScopeFilter;
  readonly category: MarketCategory;
}

export const MARKET_CATEGORIES: ReadonlyArray<{ readonly id: MarketCategory; readonly label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'education', label: '교육' },
  { id: 'productivity', label: '생산성' },
  { id: 'automation', label: '자동화' },
  { id: 'analytics', label: '분석' },
];

export const MARKET_SCOPE_LABELS: Readonly<Record<MarketScopeFilter, string>> = {
  all: '전체',
  org: '기업 전용',
  public: '공개',
};

// These catalog entries describe built-in jobs, not user-facing packages.
const INTERNAL_JOBS = new Set(['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup']);

export function filterMarketItems(
  items: readonly MarketCatalogItem[],
  filter: MarketFilterInput,
): MarketCatalogItem[] {
  const q = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (INTERNAL_JOBS.has(item.slug)) return false;
    if (filter.scope !== 'all' && item.scope !== filter.scope) return false;
    if (filter.category !== 'all' && item.category !== filter.category) return false;
    if (!q) return true;
    const haystack = `${item.slug} ${item.title} ${item.summary} ${item.description} ${item.publisher}`.toLowerCase();
    return haystack.includes(q);
  });
}
