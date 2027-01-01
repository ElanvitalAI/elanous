// ── app-try-change — 앱 변경 미리보기 · 적용 · 폐기 · 드리프트 선택 상태기 (APP-TRY-CHANGE) ──
//
// `app-versions.ts` 의 불변 체크포인트 계약 위에서 사용자가 앱 변경안을
// 미리보기(preview) → 적용(apply) 또는 폐기(discard)할 수 있게 한다.
// 미리보기 생성 뒤 live 버전이 이동(drift)했다면 조용한 덮어쓰기를 거부하고
// 명시적 드리프트 선택지(`rebase-onto-latest` | `apply-as-new-version` | `discard`)를 돌려준다.

import { randomUUID } from 'node:crypto';
import type { AppVersionCheckpoint } from './app-versions.js';

export type AppTryChangeStatus =
  | 'previewing'
  | 'drift-detected'
  | 'applied'
  | 'discarded';

export type AppTryDriftChoice =
  | 'rebase-onto-latest'
  | 'apply-as-new-version'
  | 'discard';

export interface AppTryChangeSession {
  readonly changeId: string;
  readonly appId: string;
  readonly baseVersionId: string;
  readonly baseFingerprint: string;
  readonly previewVersionId: string;
  readonly previewFingerprint: string;
  readonly previewUrl: string;
  readonly summary: string;
  readonly status: AppTryChangeStatus;
  readonly createdAt: string;
  readonly resolvedAt?: string;
  readonly appliedVersionId?: string;
  readonly driftLatestVersionId?: string;
  readonly driftChoices?: readonly AppTryDriftChoice[];
}

export interface StartTryChangeInput {
  readonly changeId?: string;
  readonly appId: string;
  readonly baseCheckpoint: Pick<AppVersionCheckpoint, 'versionId' | 'fingerprint'>;
  readonly previewVersionId: string;
  readonly previewFingerprint: string;
  readonly previewUrl: string;
  readonly summary: string;
}

export type ApplyTryChangeOutcome =
  | { readonly ok: true; readonly session: AppTryChangeSession; readonly appliedVersionId: string }
  | {
      readonly ok: false;
      readonly reason: 'drift-detected';
      readonly session: AppTryChangeSession;
      readonly currentVersionId: string;
      readonly choices: readonly AppTryDriftChoice[];
    }
  | { readonly ok: false; readonly reason: 'not-found' | 'already-resolved'; readonly session?: AppTryChangeSession };

export type DiscardTryChangeOutcome =
  | { readonly ok: true; readonly session: AppTryChangeSession }
  | { readonly ok: false; readonly reason: 'not-found' | 'already-resolved'; readonly session?: AppTryChangeSession };

const DRIFT_CHOICES: readonly AppTryDriftChoice[] = [
  'rebase-onto-latest',
  'apply-as-new-version',
  'discard',
];

/** 미리보기 → 적용/폐기 + 드리프트 감지를 관리하는 결정론적 앱 변경 트라이 매니저. */
export class AppTryChangeManager {
  readonly #sessions = new Map<string, AppTryChangeSession>();
  readonly #applying = new Set<string>();
  readonly #now: () => Date;

  constructor(options: { readonly now?: () => Date } = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  /** 새 변경 미리보기 세션을 연다(라이브 버전은 변경하지 않는다). */
  startPreview(input: StartTryChangeInput): AppTryChangeSession {
    if (!input.appId.trim() || !input.summary.trim() || !input.previewUrl.trim()) {
      throw new Error('app-try-change requires non-empty appId, summary, and previewUrl');
    }
    const changeId = input.changeId?.trim() || `try-${randomUUID().slice(0, 12)}`;
    const session: AppTryChangeSession = {
      changeId,
      appId: input.appId,
      baseVersionId: input.baseCheckpoint.versionId,
      baseFingerprint: input.baseCheckpoint.fingerprint,
      previewVersionId: input.previewVersionId,
      previewFingerprint: input.previewFingerprint,
      previewUrl: input.previewUrl,
      summary: input.summary.trim(),
      status: 'previewing',
      createdAt: this.#now().toISOString(),
    };
    this.#sessions.set(changeId, session);
    return session;
  }

  get(changeId: string): AppTryChangeSession | null {
    return this.#sessions.get(changeId) ?? null;
  }

  listForApp(appId: string): readonly AppTryChangeSession[] {
    return [...this.#sessions.values()].filter((s) => s.appId === appId);
  }

  /**
   * 미리보기 변경안을 적용한다.
   * 현재 live 체크포인트가 base 에서 이동(drift)했고 `driftChoice` 가 없으면
   * 덮어쓰기를 거부하고 `drift-detected` 와 선택지를 반환한다.
   */
  async apply(options: {
    readonly changeId: string;
    readonly currentLive: Pick<AppVersionCheckpoint, 'versionId' | 'fingerprint'>;
    readonly driftChoice?: AppTryDriftChoice;
    readonly commitNewVersion: (session: AppTryChangeSession) => Promise<{ readonly versionId: string }> | { readonly versionId: string };
  }): Promise<ApplyTryChangeOutcome> {
    const existing = this.#sessions.get(options.changeId);
    if (!existing) return { ok: false, reason: 'not-found' };
    if (existing.status === 'applied' || existing.status === 'discarded' || this.#applying.has(existing.changeId)) {
      return { ok: false, reason: 'already-resolved', session: existing };
    }

    if (options.driftChoice === 'discard') {
      const discarded = this.discard(existing.changeId);
      return {
        ok: false,
        reason: 'already-resolved',
        session: discarded.session,
      };
    }

    const drifted =
      options.currentLive.versionId !== existing.baseVersionId ||
      options.currentLive.fingerprint !== existing.baseFingerprint;

    if (drifted && !options.driftChoice) {
      const driftSession: AppTryChangeSession = {
        ...existing,
        status: 'drift-detected',
        driftLatestVersionId: options.currentLive.versionId,
        driftChoices: DRIFT_CHOICES,
      };
      this.#sessions.set(existing.changeId, driftSession);
      return {
        ok: false,
        reason: 'drift-detected',
        session: driftSession,
        currentVersionId: options.currentLive.versionId,
        choices: DRIFT_CHOICES,
      };
    }

    this.#applying.add(existing.changeId);
    try {
      if (drifted && options.driftChoice === 'rebase-onto-latest') {
        const rebased: AppTryChangeSession = {
          ...existing,
          baseVersionId: options.currentLive.versionId,
          baseFingerprint: options.currentLive.fingerprint,
          status: 'previewing',
          driftLatestVersionId: undefined,
          driftChoices: undefined,
        };
        this.#sessions.set(existing.changeId, rebased);
        const committed = await options.commitNewVersion(rebased);
        const applied: AppTryChangeSession = {
          ...rebased,
          status: 'applied',
          appliedVersionId: committed.versionId,
          resolvedAt: this.#now().toISOString(),
        };
        this.#sessions.set(existing.changeId, applied);
        return { ok: true, session: applied, appliedVersionId: committed.versionId };
      }

      const committed = await options.commitNewVersion(existing);
      const applied: AppTryChangeSession = {
        ...existing,
        status: 'applied',
        appliedVersionId: committed.versionId,
        resolvedAt: this.#now().toISOString(),
      };
      this.#sessions.set(existing.changeId, applied);
      return { ok: true, session: applied, appliedVersionId: committed.versionId };
    } finally {
      this.#applying.delete(existing.changeId);
    }
  }

  /** 미리보기 변경안을 폐기한다(라이브 버전 무변경). */
  discard(changeId: string): DiscardTryChangeOutcome {
    const existing = this.#sessions.get(changeId);
    if (!existing) return { ok: false, reason: 'not-found' };
    if (existing.status === 'applied' || existing.status === 'discarded' || this.#applying.has(existing.changeId)) {
      return { ok: false, reason: 'already-resolved', session: existing };
    }
    const discarded: AppTryChangeSession = {
      ...existing,
      status: 'discarded',
      resolvedAt: this.#now().toISOString(),
    };
    this.#sessions.set(changeId, discarded);
    return { ok: true, session: discarded };
  }
}
