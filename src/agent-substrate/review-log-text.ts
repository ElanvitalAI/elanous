import { redactSecretText } from '../debug/log.js';

/** 사용자 제어 스칼라(pr·model)의 길이 상한 — 전체 payload 비대 방지(리뷰 must-fix). */
const SCALAR_CHARS = 64;

/**
 * ⭐ **재발명 제거**(2026-07-27 · 대표 지시) — 마스킹은 **공용 `redactSecretText`**(`debug/log.ts`)에
 * 위임한다. 이 모듈이 자체 정규식을 들고 있으면 **정책이 두 벌**이 되어 갈라진다.
 *
 * 공용 구현의 패턴은 **gitleaks 기본 config(MIT)** 의 rule 정규식을 이식한 것이다 — 외부 조사 결과
 * npm 의 `fast-redact` 계열은 **객체 경로** redaction 이라 자유 텍스트에 안 맞고, 자유 텍스트 자산인
 * gitleaks 는 외부 Go 바이너리라 in-process 로 못 쓴다 ⇒ **런타임이 아니라 규칙을 재사용**했다.
 */

/**
 * ⭐ **모든 self-review 발화가 쓰는 안전 변환**(리뷰 must-fix 2026-07-27 2R) — 마스킹 **후** 절단.
 * 종전엔 `done` 만 이 정책을 탔고 `start`(pr·model·backend)·`diff-fail`(pr·stderr)은 **원문 그대로**
 * 영속 로그에 들어갔다. 특히 `diff-fail` 은 stderr 를 **먼저 절단**해 "마스킹 후 절단" 규칙을 어겼다
 * (잘린 조각에 비밀이 남을 수 있다). 한 함수로 모아 우회 자체를 없앤다.
 */
export function safeLogText(s: string, max = SCALAR_CHARS): string {
  return redactSecretText(String(s ?? '').replace(/\s+/g, ' ').trim()).slice(0, max);
}
