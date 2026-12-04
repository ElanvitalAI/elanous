'use client';

// ENT-MARKET-PUBLISH-UI (0.4.13 P0 · accelerator · ENTERPRISE-SPACE.md):
// Marketplace publish form with metadata, semver, declared permissions, live card preview,
// review status gate, and immediate colleague-visible org catalog reflection.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import {
  PUBLISHABLE_PERMISSIONS,
  validatePublishDraft,
  type MarketPublishDraft,
  type PublishablePermission,
  type PublishCategory,
  type PublishedOrgListing,
  type PublishScope,
} from './market-publish-model';

interface PublishResponse {
  readonly listing: PublishedOrgListing;
}

interface OrgCatalogResponse {
  readonly items: PublishedOrgListing[];
}

export interface MarketPublishViewProps {
  readonly orgId?: string;
  readonly initialDraft?: Partial<MarketPublishDraft>;
}

const INITIAL_DRAFT: MarketPublishDraft = {
  slug: '',
  title: '',
  summary: '',
  description: '',
  version: '1.0.0',
  category: 'education',
  scope: 'org',
  permissions: ['llm:chat'],
  entryUrl: 'https://apps.example.test/',
};

export function MarketPublishView({ orgId = 'org-default', initialDraft }: MarketPublishViewProps) {
  const { client } = useDaemon();
  const [draft, setDraft] = useState<MarketPublishDraft>(() => ({ ...INITIAL_DRAFT, ...initialDraft }));
  const [orgListings, setOrgListings] = useState<PublishedOrgListing[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitErrors, setSubmitErrors] = useState<readonly string[]>([]);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void client
      .fetchJson<OrgCatalogResponse>(`/v1/market/catalog?orgId=${encodeURIComponent(orgId)}&scope=org`)
      .then((res) => {
        if (active) setOrgListings(res.items);
      })
      .catch(() => {
        if (active) setOrgListings([]);
      });
    return () => { active = false; };
  }, [client, orgId]);

  const validation = useMemo(() => validatePublishDraft(draft), [draft]);

  const togglePermission = useCallback((perm: PublishablePermission) => {
    setDraft((prev) => {
      const exists = prev.permissions.includes(perm);
      return {
        ...prev,
        permissions: exists
          ? prev.permissions.filter((p) => p !== perm)
          : [...prev.permissions, perm],
      };
    });
  }, []);

  const handleSubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitNotice(null);
    const check = validatePublishDraft(draft);
    if (!check.ok) {
      setSubmitErrors(check.errors);
      return;
    }
    setSubmitErrors([]);
    setSubmitting(true);
    try {
      const res = await client.fetchJson<PublishResponse>('/v1/market/packages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...draft, orgId }),
      });
      if (res.listing.scope === 'org') {
        setOrgListings((prev) => {
          const without = prev.filter((item) => item.slug !== res.listing.slug);
          return [res.listing, ...without];
        });
        setSubmitNotice(`기업 내부 마켓 등재 완료: ${res.listing.title} v${res.listing.version} — 동료의 마켓 화면에 바로 표시됩니다.`);
      } else {
        setSubmitNotice(`공개 마켓 검수 요청 완료: ${res.listing.title} v${res.listing.version} (검수 대기)`);
      }
    } catch (err) {
      setSubmitErrors([err instanceof Error ? err.message : '등재 요청에 실패했습니다.']);
    } finally {
      setSubmitting(false);
    }
  }, [client, draft, orgId]);

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-5 py-10">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-primary">Elanous · Marketplace Publish</p>
        <h1 className="text-2xl font-semibold tracking-tight">마켓 패키지 등재</h1>
        <p className="text-sm text-muted-foreground">메타데이터·버전·권한을 선언하고 미리보기 후 기업 내부 또는 공개 마켓에 등재합니다.</p>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={(e) => { void handleSubmit(e); }} className="space-y-4 rounded-xl border border-border bg-card p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">패키지 슬러그</span>
              <input
                aria-label="패키지 슬러그"
                value={draft.slug}
                onChange={(e) => setDraft((d) => ({ ...d, slug: e.target.value }))}
                placeholder="course-helper"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">버전 (SemVer)</span>
              <input
                aria-label="버전"
                value={draft.version}
                onChange={(e) => setDraft((d) => ({ ...d, version: e.target.value }))}
                placeholder="1.0.0"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
          </div>

          <label className="block space-y-1 text-sm">
            <span className="font-medium">이름</span>
            <input
              aria-label="패키지 이름"
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              placeholder="강의 보조 도구"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </label>

          <label className="block space-y-1 text-sm">
            <span className="font-medium">한 줄 요약</span>
            <input
              aria-label="한 줄 요약"
              value={draft.summary}
              onChange={(e) => setDraft((d) => ({ ...d, summary: e.target.value }))}
              placeholder="수업 자료를 정리하고 퀴즈를 만듭니다."
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </label>

          <label className="block space-y-1 text-sm">
            <span className="font-medium">실행 주소 (HTTPS)</span>
            <input
              aria-label="실행 주소"
              value={draft.entryUrl}
              onChange={(e) => setDraft((d) => ({ ...d, entryUrl: e.target.value }))}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">분류</span>
              <select
                aria-label="분류"
                value={draft.category}
                onChange={(e) => setDraft((d) => ({ ...d, category: e.target.value as PublishCategory }))}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="education">교육</option>
                <option value="productivity">생산성</option>
                <option value="automation">자동화</option>
                <option value="analytics">분석</option>
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">등재 범위</span>
              <select
                aria-label="등재 범위"
                value={draft.scope}
                onChange={(e) => setDraft((d) => ({ ...d, scope: e.target.value as PublishScope }))}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="org">기업 내부 전용 (즉시 등재)</option>
                <option value="public">공개 마켓 (검수 후 게시)</option>
              </select>
            </label>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">선언 권한</legend>
            <div className="flex flex-wrap gap-2">
              {PUBLISHABLE_PERMISSIONS.map((perm) => (
                <label key={perm} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.permissions.includes(perm)}
                    onChange={() => togglePermission(perm)}
                  />
                  <span className="font-mono">{perm}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {submitErrors.length > 0 && (
            <ul role="alert" className="list-disc space-y-1 rounded-lg border border-destructive/40 bg-destructive/10 px-6 py-2.5 text-sm text-destructive">
              {submitErrors.map((err) => <li key={err}>{err}</li>)}
            </ul>
          )}

          {submitNotice && (
            <p role="status" data-testid="publish-notice" className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-medium text-primary">
              {submitNotice}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            {submitting ? '등재 중…' : draft.scope === 'org' ? '기업 마켓에 등재' : '공개 마켓 검수 요청'}
          </button>
        </form>

        <div className="space-y-6">
          <section aria-label="미리보기" data-testid="publish-preview" className="space-y-3 rounded-xl border border-border bg-card p-5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="rounded-full border border-border px-2.5 py-0.5 font-medium text-foreground">
                {draft.scope === 'org' ? '기업 전용' : '공개 (검수 필요)'}
              </span>
              <span>v{draft.version || '0.0.0'} · {validation.expectedStatus === 'published-org' ? '즉시 게시' : '검수 대기'}</span>
            </div>
            <h2 className="text-lg font-semibold">{draft.title || '패키지 이름 미리보기'}</h2>
            <p className="text-sm text-muted-foreground">{draft.summary || '한 줄 요약이 여기에 표시됩니다.'}</p>
            <div className="flex flex-wrap gap-1.5">
              {draft.permissions.map((perm) => (
                <span key={perm} className="rounded bg-muted px-2 py-0.5 font-mono text-xs">{perm}</span>
              ))}
            </div>
          </section>

          <section aria-label="동료에게 보이는 기업 마켓 목록" data-testid="colleague-org-catalog" className="space-y-3 rounded-xl border border-border bg-card p-5">
            <h2 className="text-base font-semibold">동료 화면 표시 목록 ({orgListings.length})</h2>
            {orgListings.length === 0 ? (
              <p className="text-sm text-muted-foreground">아직 기업 내부에 등재된 패키지가 없습니다.</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {orgListings.map((item) => (
                  <li key={item.slug} className="flex items-center justify-between py-2">
                    <span className="font-medium">{item.title}</span>
                    <span className="text-xs text-muted-foreground">{item.slug} · v{item.version}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
