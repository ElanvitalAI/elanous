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

## K-REVIEW-LOOP-003 같은 head 옛 결과는 루프가 정리한다 — 결과 파일을 옮기지 않는다 (2026-12-02)
- 상황: review-required PR 의 같은 head 리뷰 결과(review-results/pr-<PR>-<head12>.json)가 있는데 이 루프의 실행이 아니고(다른 호스트 캡슐 · 손 `eln self review` · 재시작으로 잃은 실행) 정리 기록(review-loop.json settled)도 없다 — 예전엔 리뷰도 정리도 안 돼 PR 이 review-required 에 멈췄고, 사람이 옛 결과 파일을 옆으로 옮겨 새 리뷰를 억지로 돌렸다.
- 처방(힐링): 다음 틱에 settle 이 그 결과를 그대로 정리한다(판정 줄 · 보안 지적 없는 FAIL = 판정 파일 · 보안 실결함 = 작성자 카드) — 한 번만(정리 기록이 있으면 다시 안 함) · 다른 head 의 결과는 새 head 에 쓰지 않는다 · 읽기 실패한 결과는 사유를 남기고 보류. 결과 파일을 옮기지 않는다.
- 재는 명령: eln loop agent review-loop status
- 종류: rule
- 검증: 2026-12-02 참 (sim SUP-REVIEW-ADOPT-STALE)
- 출처: REVIEW-LOOP-CLEAR-STALE · 상태: active

## K-REVIEW-LOOP-004 Security review waits (2026-12-23)
- Situation: A security-4 review wait before landing contradicts the post-landing directive; path contact alone is not a review requirement.
- Action: Read `review-triage/status.json` `pre_land_security_waits` and `pre_land_security_wait_rows`; investigate each policy key. A null key means attribution is unmeasured, not that no policy was responsible. Preserve real core defects.
- Measure: `eln sim run supervisors/SECURITY-POST-LAND-METRIC-ALIGN --cell SECURITY-POST-LAND-METRIC-ALIGN`.
- Status: active; broader hold and park attribution remains unfinished.
