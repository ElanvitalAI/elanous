'use client';

// ENT-MARKET-BROWSE-UI (0.4.11 P0 · accelerator · ENTERPRISE-SPACE.md):
// Enterprise & Public Marketplace browse view — search, category filter, org/public filter,
// package detail inspection with declared permissions, and one-click desktop install.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import {
  filterMarketItems,
  MARKET_CATEGORIES,
  MARKET_SCOPE_LABELS,
  type MarketCatalogItem,
  type MarketCategory,
  type MarketScopeFilter,
} from './market-browse-model';

interface MarketCatalogResponse {
  readonly items: MarketCatalogItem[];
}

interface MarketInstallResponse {
  readonly installed: true;
  readonly slug: string;
  readonly version: string;
  readonly target: 'desktop' | 'web';
  readonly launchRoute?: string;
}

export interface MarketBrowseViewProps {
  readonly orgId?: string;
  readonly installTarget?: 'desktop' | 'web';
}

export function MarketBrowseView({ orgId = 'org-default', installTarget = 'desktop' }: MarketBrowseViewProps) {
  const { client } = useDaemon();
  const [state, setState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const [items, setItems] = useState<MarketCatalogItem[]>([]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<MarketScopeFilter>('all');
  const [category, setCategory] = useState<MarketCategory>('all');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setState('loading');
    void client
      .fetchJson<MarketCatalogResponse>(`/v1/market/catalog?orgId=${encodeURIComponent(orgId)}`)
      .then((res) => {
        if (!active) return;
        setItems(res.items);
        setState('ready');
      })
      .catch(() => {
        if (!active) return;
        setItems([]);
        setState('offline');
      });
    return () => { active = false; };
  }, [client, orgId]);

  const filtered = useMemo(
    () => filterMarketItems(items, { query, scope, category }),
    [items, query, scope, category],
  );

  const selected = useMemo(
    () => items.find((item) => item.slug === selectedSlug) ?? null,
    [items, selectedSlug],
  );

  const handleInstall = useCallback(async (item: MarketCatalogItem) => {
    setInstallingSlug(item.slug);
    setInstallError(null);
    setInstallNotice(null);
    try {
      const res = await client.fetchJson<MarketInstallResponse>(
        `/v1/market/packages/${encodeURIComponent(item.slug)}/install`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orgId, target: installTarget, version: item.version }),
        },
      );
      setItems((prev) => prev.map((row) => (row.slug === item.slug ? { ...row, installed: true } : row)));
      setInstallNotice(
        res.target === 'desktop'
          ? `데스크톱 설치 완료: ${item.title} v${res.version} — 앱 탭에서 바로 열 수 있습니다.`
          : `설치 완료: ${item.title} v${res.version}`,
      );
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : '설치에 실패했습니다.');
    } finally {
      setInstallingSlug(null);
    }
  }, [client, installTarget, orgId]);

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-5 py-10">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-primary">Elanous · Marketplace</p>
        <h1 className="text-2xl font-semibold tracking-tight">마켓플레이스 탐색</h1>
        <p className="text-sm text-muted-foreground">기업 내부 플러그인·앱과 공개 마켓 패키지를 검색하고 한 번에 설치합니다.</p>
      </header>

      <section aria-label="마켓 검색 및 필터" className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            aria-label="마켓 검색"
            placeholder="이름, 설명, 제작자로 검색…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-[220px] flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
          <div role="group" aria-label="공개 범위 필터" className="flex gap-1.5">
            {(['all', 'org', 'public'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={scope === s}
                data-scope-filter={s}
                onClick={() => setScope(s)}
                className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${
                  scope === s ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:bg-muted'
                }`}
              >
                {MARKET_SCOPE_LABELS[s]}
              </button>
            ))}
          </div>
        </div>
        <div role="group" aria-label="카테고리 필터" className="flex flex-wrap gap-1.5">
          {MARKET_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              aria-pressed={category === cat.id}
              data-category-filter={cat.id}
              onClick={() => setCategory(cat.id)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                category === cat.id ? 'border-primary bg-primary/15 text-primary' : 'border-border bg-background hover:bg-muted'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>
      </section>

      {installNotice && <p role="status" data-testid="install-notice" className="rounded-lg border border-primary/40 bg-primary/10 px-4 py-2.5 text-sm font-medium text-primary">{installNotice}</p>}
      {installError && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">{installError}</p>}

      {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">마켓 카탈로그를 불러오는 중…</p>}
      {state === 'offline' && (
        <section role="status" className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <h2 className="font-semibold text-foreground">마켓 서버에 연결되지 않았습니다</h2>
          <p className="mt-1">데몬 연결과 기업 공간 로그인 상태를 확인한 뒤 다시 시도하세요.</p>
        </section>
      )}

      {state === 'ready' && selected && (
        <section aria-label="패키지 상세" data-testid="market-detail" className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="inline-block rounded-full border border-border px-2.5 py-0.5 text-xs font-medium">
                {selected.scope === 'org' ? '기업 전용' : '공개'}
              </span>
              <h2 className="mt-2 text-xl font-semibold">{selected.title}</h2>
              <p className="text-sm text-muted-foreground">v{selected.version} · {selected.publisher}</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSelectedSlug(null)}
                className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
              >
                목록으로
              </button>
              <button
                type="button"
                data-testid="one-click-install"
                disabled={selected.installed || installingSlug === selected.slug}
                onClick={() => { void handleInstall(selected); }}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
              >
                {selected.installed ? '설치됨' : installingSlug === selected.slug ? '설치 중…' : '한 번에 설치'}
              </button>
            </div>
          </div>
          <p className="text-sm leading-relaxed">{selected.description}</p>
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">선언된 권한</h3>
            <ul className="mt-2 flex flex-wrap gap-2">
              {selected.permissions.map((perm) => (
                <li key={perm} className="rounded-md border border-border bg-muted px-2.5 py-1 font-mono text-xs">{perm}</li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {state === 'ready' && !selected && (
        filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            조건에 맞는 마켓 항목이 없습니다.
          </p>
        ) : (
          <ul aria-label="마켓 패키지 목록" className="grid gap-4 md:grid-cols-2">
            {filtered.map((item) => (
              <li key={item.slug}>
                <article className="flex h-full flex-col justify-between gap-4 rounded-xl border border-border bg-card p-5 shadow-sm">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="rounded-full border border-border px-2 py-0.5 font-medium text-foreground">
                        {item.scope === 'org' ? '기업 전용' : '공개'}
                      </span>
                      <span>v{item.version} · {item.publisher}</span>
                    </div>
                    <h2 className="text-lg font-semibold">{item.title}</h2>
                    <p className="text-sm text-muted-foreground">{item.summary}</p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2">
                    <button
                      type="button"
                      data-detail-btn={item.slug}
                      onClick={() => setSelectedSlug(item.slug)}
                      className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                    >
                      상세 보기
                    </button>
                    <button
                      type="button"
                      data-install-btn={item.slug}
                      disabled={item.installed || installingSlug === item.slug}
                      onClick={() => { void handleInstall(item); }}
                      className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
                    >
                      {item.installed ? '설치됨' : installingSlug === item.slug ? '설치 중…' : '한 번에 설치'}
                    </button>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        )
      )}
    </main>
  );
}
