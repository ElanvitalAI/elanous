// ENT-MARKET-PUBLISH-UI (0.4.13 P0 · accelerator · ENTERPRISE-SPACE.md):
// Pure metadata, semver, permission declaration, preview, and review-state validation model.

export type PublishScope = 'org' | 'public';
export type PublishCategory = 'education' | 'productivity' | 'automation' | 'analytics';
export type PublishReviewStatus = 'published-org' | 'pending-review';

export const PUBLISHABLE_PERMISSIONS = [
  'fs:read',
  'fs:write',
  'llm:chat',
  'bucket:read',
  'bucket:write',
  'network:allowlist',
] as const;

export type PublishablePermission = (typeof PUBLISHABLE_PERMISSIONS)[number];

export interface MarketPublishDraft {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly description: string;
  readonly version: string;
  readonly category: PublishCategory;
  readonly scope: PublishScope;
  readonly permissions: readonly PublishablePermission[];
  readonly entryUrl: string;
}

export interface PublishedOrgListing {
  readonly slug: string;
  readonly title: string;
  readonly version: string;
  readonly scope: PublishScope;
  readonly orgId: string;
  readonly reviewStatus: PublishReviewStatus;
  readonly permissions: readonly string[];
}

export interface PublishValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly expectedStatus: PublishReviewStatus;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validatePublishDraft(draft: MarketPublishDraft): PublishValidationResult {
  const errors: string[] = [];
  if (!SLUG_RE.test(draft.slug.trim())) {
    errors.push('슬러그는 영문 소문자·숫자·하이픈 3~64자여야 합니다.');
  }
  if (!draft.title.trim()) {
    errors.push('앱/플러그인 이름을 입력하세요.');
  }
  if (!draft.summary.trim()) {
    errors.push('한 줄 요약을 입력하세요.');
  }
  if (!SEMVER_RE.test(draft.version.trim())) {
    errors.push('버전은 SemVer 형식(예: 1.0.0)이어야 합니다.');
  }
  if (!isSafeHttpsUrl(draft.entryUrl)) {
    errors.push('실행 주소는 https:// 형식이어야 합니다.');
  }
  return {
    ok: errors.length === 0,
    errors,
    expectedStatus: draft.scope === 'org' ? 'published-org' : 'pending-review',
  };
}
