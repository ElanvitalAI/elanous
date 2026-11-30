# OP 비서실장 — 노하우 팩 (씨앗 · seat KNOWHOW 항목 형식)

> 씨앗 출처: 11-30 06:00 OP 미확인 55통 실측 · 3.6h ✋ 69통 꼴 분해 · #40879 BLOCK-AUTO-ANSWER.

## K-STEWARD-MAIL-001 읽기·결과 수거·별도 스냅샷 검증은 중복 실행이 아니다 (2026-11-30)
- 상황: 손이 «기존 수행선(runner·worker·PID) 생사를 몰라 중복 실행 금지» 로 ✋ 를 올릴 때(3.6h 27통).
- 처방(힐링): run-supervisor(TC) 원장으로 조회하게 답한다(eln loop agent run-supervisor status · eln ops status) — 살아 있는 수행선이 없으면 이어서, 있으면 다음 칸.
- 재는 명령: eln loop agent steward-mail status
- 종류: rule
- 검증: 2026-11-30 참 (sim SUP-CHIEF-55)
- 출처: OP-CHIEF-OF-STAFF · 상태: active

## K-STEWARD-MAIL-002 답한 ✋ 가 다시 오면 답하지 않고 올린다 (2026-11-30)
- 상황: 같은 block 의 ✋ 가 자동 답 뒤 다시 온다(«answer did not unblock» · 3.6h 14통).
- 처방(힐링): 두 번째 자동 답은 없다 — 첫 답 규칙 id 를 적어 OP 에 1통. 같은 꼴 3회면 규칙을 고친다(learn-knowhow).
- 재는 명령: cat ~/.elanous/loop-agents/steward-mail/mail-queue.json
- 종류: rule
- 검증: 2026-11-30 참 (sim SUP-CHIEF-55)
- 출처: OP-CHIEF-OF-STAFF · 상태: active
