# 행정 집사 — 노하우 팩 (씨앗 · seat KNOWHOW 항목 형식)

> 씨앗 출처: ADMIN 자리 손순서(근거 서류 확인 → 기한 확정된 것만 D-30·D-7·D-1 준비 → 사람 단계는 자료·순서만) · 11-28 원본 대조(전 항목 기한 미확정).

## K-ADMIN-001 날짜는 근거로만 기한이 된다 (2026-11-30)
- 상황: 원장 항목의 due 가 unknown 이거나 YYYY-MM-DD 가 아닐 때.
- 처방(힐링): 기한 카드를 만들지 않는다 — 주 1회 확인 질문 묶음에 넣는다. 답이 오면 사람이 근거와 함께 원장 due 를 적고, 다음 틱부터 준비 카드로 바뀐다.
- 재는 명령: eln loop agent admin status
- 종류: rule
- 검증: 2026-11-30 참 (sim SUP-ADMIN-LEDGER)
- 출처: ADMIN-STEWARD-LOOP · 상태: active

## K-ADMIN-002 원장 위치는 인스턴스 설정 (2026-11-30)
- 상황: 설정이 없거나 원장을 못 읽을 때(KPI 모름 · 사실 줄 «원장 위치 설정 없음»).
- 처방(힐링): 에이전트 집의 설정 파일(팩 ledger.instance_file)에 팩 ledger.instance_key 로 원장 경로를 적는다 — 저장소·PR 에는 경로를 두지 않는다. subject_lost_ticks 틱 동안 못 읽으면 OP 에 재연결 제안 한 장.
- 재는 명령: eln loop agent admin status
- 종류: rule
- 검증: 2026-11-30 참 (sim SUP-ADMIN-NO-LEDGER)
- 출처: ADMIN-STEWARD-LOOP · 상태: active
