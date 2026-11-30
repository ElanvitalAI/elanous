# 리뷰 루프 — 노하우 팩 (씨앗 · seat KNOWHOW 항목 형식)

> 씨앗 출처: REVIEW-1·JUD 탭 손순서(review-required 확인 → `eln self review <PR>` → 결과 판정) · 대표 11-11 리뷰 폴백 · 11-29 17:0x 과한 지적 리젝 · 11-30 08:0x 리뷰 혼합.

## K-REVIEW-LOOP-001 과부하는 두 번까지 같은 리뷰어 (2026-11-30)
- 상황: 리뷰 실행이 결과 없이 끝났고 로그에 overload · rate limit · 429/529 · usage limit 이 있다.
- 처방(힐링): 그 리뷰어의 과부하 연속 횟수를 올린다. overload_streak_max(2) 에 닿으면 overload_cool_min 동안 그 리뷰어를 빼고 다른 반쪽으로 · 둘 다 빠지면 grok(사용량 상한 미만) · grok 도 막히면 판정국 델타 waiver 카드.
- 재는 명령: eln loop agent review-loop status
- 종류: rule
- 검증: 2026-11-30 참 (sim SUP-REVIEW-OVERLOAD)
- 출처: JUD-LOOP-REVIEW · 상태: active

## K-REVIEW-LOOP-002 보안 4종 실결함만 구속 (2026-11-30)
- 상황: 리뷰 결과가 FAIL 인데 보안 4종 지적이 없다.
- 처방(힐링): must-fix 를 «과한 지적 리젝» 사유와 함께 판정 줄에 남기고 같은 head 판정 파일(triage-<PR>-<head12>.json)을 쓴다 — 착지 그래프가 그 head 를 통과로 읽는다. 엣지는 FU 분류만 · 칸은 만들지 않는다.
- 재는 명령: eln loop agent review-loop status
- 종류: rule
- 검증: 2026-11-30 참 (sim SUP-REVIEW-MIX-CAP)
- 출처: JUD-LOOP-REVIEW · 상태: active
