/**
 * SMART-RECEIPT-GAPS-REVIEW (0.4.18 P0 · 대표 12-17 «스마트 영수증 보강» · 감사 seat-state/OP/evidence/20261217/smart-receipt-gaps.md):
 * S: 12h 델타 리뷰 8건이 `why=full-requested`(전체 diff · 입력 5.5배)였는데, 누가 왜 `--full` 을 붙였는지 어느 원장에도 없었다.
 * A: `--full` 을 붙이는 자리(review loop fullNext · review route retry-full · 바깥 호출)가 이 env 하나에 «누가|왜» 를 싣고,
 *    `self review` 가 `review.full-requested {pr, by, why}` 로그와 저장 결과 `fullRequestBy · fullRequestWhy` 로 남긴다.
 *    env 가 없는 `--full` = 직접 호출(`cli`).
 * 세 얼굴: 관측 = 그 로그·결과 필드 · 판단 근거 = 붙인 자리의 사유 · 수복과 인계 = 반복되는 by/why 가 다음 칸의 근거.
 */
export const REVIEW_FULL_BY_ENV = 'ELANOUS_REVIEW_FULL_BY';

/** `by|why` (one line · capped) — the value a `--full` adder puts into the child env. */
export function fullByValue(by: string, why: string): string {
  const clean = (s: string, n: number) => s.replace(/[\r\n|]+/gu, ' ').trim().slice(0, n);
  return `${clean(by, 60) || 'unknown'}|${clean(why, 240)}`;
}

/** The recorded request of a `--full` run · absent env = a direct invocation. */
export function fullRequestOf(env: Readonly<Record<string, string | undefined>>): { by: string; why: string } {
  const raw = env[REVIEW_FULL_BY_ENV]?.trim();
  if (!raw) return { by: 'cli', why: 'direct --full (no adder recorded)' };
  const i = raw.indexOf('|');
  return i < 0 ? { by: raw.slice(0, 60), why: '' } : { by: raw.slice(0, i).slice(0, 60) || 'unknown', why: raw.slice(i + 1).slice(0, 240) };
}

/** A refusal the next run clears by itself with `--full` (the refusal text names it: «전체 검사가 필요하면 --full»). One rule for the
 *  review loop and `eln review`: each asks for one full review, never twice in a row. */
export const refusalWantsFull = (refusal: string | null): boolean =>
  refusal !== null && (refusal.startsWith('delta-base-invalid') || refusal.startsWith('delta-diff-unavailable'));
