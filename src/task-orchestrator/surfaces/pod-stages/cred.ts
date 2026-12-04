// SI-POD-STAGES-SPLIT (0.4.12 P1): mechanical split of Pod credential formatting,
// Grok token validity fitting, and repository binding helpers from self-implement-pod.ts.

export type PodGrokSkipStageReason = 'missing' | 'expiring' | 'refresh-failed';

/** «1h45m» · «20m» · «만료됨» — remaining-time text for refusal lines (no token value). */
export function formatGrokRemaining(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '알 수 없음';
  if (ms <= 0) return '만료됨';
  const m = Math.floor(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** Fit a Job deadline to a refresh-less grok subscription copy using caller-supplied margin and floor. */
export function fitPodDeadlineToGrokWithBounds(
  o: { requestedSeconds: number; expiresAtMs: number | null; nowMs: number; relay: boolean },
  expiryMarginMs: number,
  minJobSeconds: number,
): { refused: false; deadlineSeconds: number; fitted: boolean; availableSeconds: number | null } | { refused: true; availableSeconds: number } {
  if (o.relay || o.expiresAtMs === null || !Number.isFinite(o.expiresAtMs)) {
    return { refused: false, deadlineSeconds: o.requestedSeconds, fitted: false, availableSeconds: null };
  }
  const availableSeconds = Math.floor((o.expiresAtMs - o.nowMs - expiryMarginMs) / 1000);
  if (availableSeconds < minJobSeconds) return { refused: true, availableSeconds };
  if (availableSeconds >= o.requestedSeconds) {
    return { refused: false, deadlineSeconds: o.requestedSeconds, fitted: false, availableSeconds };
  }
  return { refused: false, deadlineSeconds: availableSeconds, fitted: true, availableSeconds };
}

/** Expiry of the access the Pod will actually use — only scopes with a key, latest wins (same rule as the Pod reader). */
export function shippedGrokExpiresAtMs(grokAuth: string): number | null {
  try {
    const scopes = JSON.parse(grokAuth) as Record<string, { key?: unknown; expires_at?: unknown }>;
    const all = Object.values(scopes).flatMap((sc) => (
      sc && typeof sc.key === 'string' && sc.key && typeof sc.expires_at === 'string' && Number.isFinite(Date.parse(sc.expires_at))
        ? [Date.parse(sc.expires_at)]
        : []
    ));
    return all.length ? Math.max(...all) : null;
  } catch {
    return null;
  }
}

/** Launch notice when a grok subscription copy is excluded from the fallback chain. */
export function formatPodGrokSkippedLine(
  skip: { reason: PodGrokSkipStageReason; expiresAt: string | null },
  minValidityMs: number,
  now?: () => number,
): string {
  const why = skip.reason === 'missing' ? '구독 자격 없음' : skip.reason === 'expiring' ? '만료 임박' : '만료 임박 · 호스트 갱신 실패';
  const at = skip.expiresAt ? Date.parse(skip.expiresAt) : NaN;
  const left = skip.reason !== 'missing' && Number.isFinite(at)
    ? ` · 남은 ${formatGrokRemaining(at - (now ?? Date.now)())} < 기준 ${formatGrokRemaining(minValidityMs)}`
    : '';
  const next = skip.reason === 'missing' ? '' : ' · 다음: 호스트에서 grok login --device-auth';
  return `⚠️ grok 자격 없음(${why}${skip.expiresAt ? ` · 만료 ${skip.expiresAt}` : ''}${left}) — 이 런의 폴백 체인에서 grok 을 뺐다${next}`;
}

/** Bind credential issuance to the repository the host actually supplied to the Pod. */
export function githubRepositoryFromUrl(repoUrl: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?\/?$/.exec(repoUrl);
  const owner = match?.[1];
  const name = match?.[2];
  return owner && name && ![owner, name].some((part) => part === '.' || part === '..') ? `${owner}/${name}` : null;
}
