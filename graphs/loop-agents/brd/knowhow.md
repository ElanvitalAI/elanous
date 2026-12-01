# BRD — 노하우 팩 (씨앗 · seat KNOWHOW 항목 형식)

> 씨앗 출처: BRD 탭 지침(seats/BRD/AGENTS.local.md 임무 ①~③) · 판단 원장 seat-state/BRD/LEDGER.md(11-30~12-01).

## K-BRD-001 공급이 모자라면 새 칸보다 이미 있는 칸을 준비 상태로 (2026-12-01)
- 상황: 상황판 준비 칸 < ready_cells_min.
- 처방(힐링): ① 진짜 의존이 아닌 선행 비우기(cell-unblock) ② 완료조건이 live 꼴이라 막힌 칸은 합성 E4 로 고쳐 쓰기(cell-done) ③ 다음 판의 준비된 P0 당기기(cell-move) ④ 주인 정하고 DSP 에 배정 요청(ask-dsp). 새 칸(cell-add)은 겹침이 없을 때만.
- 재는 명령: eln release checklist green-triage --json · eln pulse throughput
- 종류: rule
- 검증: 2026-12-01 참 (rights-turn sim · 합성)
- 출처: BRD-LOOP-AGENT · 상태: active

## K-BRD-002 칸 근거는 덮어쓰지 않는다 (2026-12-01)
- 상황: 근거·판단을 칸에 남길 때.
- 처방(힐링): `set --evidence` 는 덮어쓰기라 쓰지 않는다 — cell-note(evidence add)로 한 줄씩 덧붙인다. 닫기도 cell-close(근거 ⊕ status done) · 삭제(rm) 없음.
- 재는 명령: eln release checklist history <ID>
- 종류: rule
- 검증: 2026-12-01 참 (brd.yaml#rights 표)
- 출처: BRD 탭 규칙 · 상태: active
