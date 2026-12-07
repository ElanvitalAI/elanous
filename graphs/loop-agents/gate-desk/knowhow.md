# gate-desk knowhow

> 카드 꼴(`## K-GATE-DESK-<번호>`)이어야 틱마다 기억 팩에 실린다 — 12-06 전까지는 줄글이라 0 items 였다(`eln loop agent gate-desk knowhow ls`).

## K-GATE-DESK-001 발급 창이 닫힌 클라우드 호스트를 다시 고르지 않는다 (2026-12-01)
- 상황: 발급 창이 닫힌 클라우드 호스트를 같은 요청마다 다시 골라 준비 실패가 반복됐다.
- 처방(힐링): 준비 실패 2회(60분 안) = 그 호스트 30분 쿨다운(수호자 응답의 why 에 남는다).
- 재는 명령: (없음)
- 종류: heuristic
- 검증: 2026-12-01 참 (GATE-DESK)
- 출처: 12-01 · 상태: active

## K-GATE-DESK-002 증설 거부는 유실이 아니다 (2026-12-01)
- 상황: 증설 거부(서명 계획 없음 · 예산 상한)를 유실로 보고 같은 줄을 곧바로 재요청했다.
- 처방(힐링): 거부돼도 room 안에서 계속 돌고 대기만 자란다 — 같은 줄 재요청은 cooldown 뒤.
- 재는 명령: (없음)
- 종류: fact
- 검증: 2026-12-01 참 (GATE-DESK)
- 출처: 12-01 · 상태: active

## K-GATE-DESK-003 영수 «no merge-base» = 얕은 clone — PR 탓이 아니다 (2026-12-06)
- 상황: HQ 착지 저장소가 얕은 blob:none clone(main 이력이 12-05 11:50 부터)이라 그 전에 갈라진 PR head 마다 merge-base 없음 → 영수 정체 «unmeasured» → 영수 무효 → 재pregate·재리뷰(8시간 1,551줄 · 35 PR).
- 처방(힐링): 영수 무효 사유가 unmeasured/no-merge-base 면 PR 을 다시 게이트하지 말고 저장소 깊이부터 본다 · 수리 = 얕으면 한 번 깊게(identity.shallow_deepen_days) ⊕ 기록된 patch-id 로 판정(#42920).
- 재는 명령: git rev-parse --is-shallow-repository
- 종류: warning
- 검증: 2026-12-06 참 (#42920 RECEIPT-IDENTITY-NO-MERGE-BASE)
- 출처: 12-06 · 상태: active

## K-GATE-DESK-004 pregate 는 원격 · light · 예약 차선 — 같은 head 재게이트 금지 (2026-12-06)
- 상황: 본부 부하가 높을 때 로컬 시험이 ratchet 5s 타임아웃 플레이키를 만들고, 같은 head 재게이트가 슬롯을 먹었다.
- 처방(힐링): pregate 는 `ELANOUS_ACTOR=op-land-chain` 로 `--light` · 호스트는 원장(`eln world facts`)의 원격 게이트 호스트 · 본부에서 전체 tsc·넓은 시험 금지 · 같은 head GREEN 영수가 있으면 재게이트하지 않는다(영수는 main 병합 뒤에도 자기 diff 가 같으면 유효) · PASS 면 같은 자리에서 `gh pr ready`.
- 재는 명령: (없음)
- 종류: playbook
- 검증: 2026-12-06 참 (Claude OP)
- 출처: 11-18 · 11-28 · 12-03 · 12-06 · 상태: active
