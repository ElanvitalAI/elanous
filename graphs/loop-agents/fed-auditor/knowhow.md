# 연방 감사관 엘란 — 진단 레시피 (징후·위생 종류마다 한 절 · FEDERATION-HOMEOSTASIS §5 꼴: 증상 · 먼저 볼 것 · 처방 · 하지 말 것 · 상향)

## 생존 (alive)
- 증상: 마지막 틱이 주기 × 1.5 넘음(경고) · 멈춤 기준 넘음(실패).
- 먼저 볼 것: `eln loop dump --agent <id>` 막힘 줄 · 트리거 마지막 상태(running 이 오래면 도는 중) · 같은 호스트 인프라 위생(디스크·부하 — 원인 후보로 카드에 붙는다).
- 처방: `restart-tick` → 수호자(대리 RUN-DOCTOR) · 기한 30분.
- 하지 말 것: 도는 중(running ≤ 기준)인 틱을 멈춤으로 세기.
- 상향: 기한 넘김 → OP 카드 1.

## 배선 (wired)
- 증상: «등록된 트리거 없음» 또는 한 번도 안 돎 — 프로세스가 있어도 죽음.
- 먼저 볼 것: agent.yaml `wake.registered_as` ⊕ graphs/triggers/<id>.yaml shim ⊕ `eln loop triggers`.
- 처방: `re-register-trigger` → 수호자 · 기한 30분.
- 하지 말 것: 그림자(shadow) 에이전트라고 넘기기 — 그림자도 돌아야 일치율이 나온다.

## 응답 (responsive)
- 증상: 가장 오래된 미답 > SLA(liaison-map sla_min) 경고 · > SLA × 3 실패 · 미답 한 주기에 +5 이상 경고(추세).
- 먼저 볼 것: 깊은 덤프의 «받은편지함 가장 오래된 것» · 목소리 예산 소진 줄 · 두뇌 오류.
- 처방: `fold-backlog`(대표·P0 제외 요약 접기) → 수호자 · 기한 60분.

## 행동 (acting)
- 증상: KPI 위반인데 창 안 행동 0(실패) · 시도 10 이상에서 실패율 30% 경고 / 50% 실패(예: DSP 배정 202 · 실패 108).
- 먼저 볼 것: 실패 줄의 같은 꼴(거절 이유 · rc) · 교훈이 인용만 되고 규칙이 안 바뀌었는지.
- 처방: `hand-duty-to-deputy` → 수호자(대리 RUN-DOCTOR) · 기한 60분.

## 정직한 KPI (honest_kpi)
- 증상: 재고 KPI 초록인데 연방 결과(착지/h < 목표 × 0.5) 빨강 · 행동 0(예: BRD 준비 칸 70 · 착지 5/h).
- 먼저 볼 것: situation.json 착지/h · 그 조율자의 KPI 가 흐름(flow)이 아니라 재고(stock)인지.
- 처방: `wake-with-outcome`(결과 숫자로 깨움) → 수호자 · 기한 60분 · KPI 꼴 고치기는 FU 칸(COORD-KPI-ALIGN-FLOW-LINT).

## 약속 (promises)
- 증상: 약속 원장(commitments/<주소>.json) open 인데 checkAt + 30분 지남 · 자기가 쥔 사건(holder = owner = 자기) 30분 넘음 — «blocked» 표시만은 지킨 것이 아니다.
- 처방: `hand-duty-to-deputy` → 수호자 · 기한 60분.

## 두뇌 (brain)
- 증상: 목소리 실패·오류 줄(401 · unauthorized · parse · refresh token) 2 경고 / 5 실패 · 자기 주소로 보낸 상향 1 이상 = 실패.
- 처방: `swap-brain` → 수호자 · 기한 60분. 같은 주기 여러 조율자면 폭풍 카드 1장(공통 원인 = 키·구독부터).

## 인프라 위생 (호스트 · 계정 — 수호자 박동 world 행)
- 도달: unreachable = 죽음 → `hold-out-of-placement` · 최근 6주기에 2번 이상 바뀌면 «흔들림» 경고 한 건(카드 한 번).
- 부하: load/코어 ≥ 1.5 경고 · ≥ 3 실패 → `move-heavy-work`.
- 디스크: 여유 < 20GB 경고 · < 5GB 또는 압박 보류(#42812 diskHold) 실패 → `disk-pressure-gc` · 그 호스트의 조율자 생존·행동 카드에 원인 후보로 붙는다(12-05 한 호스트 디스크 100% 5시간 씨앗).
- 구독·키: 계정 행 error·expired·401 실패 · exhausted 경고 → `swap-brain`.
- 원장: 박동 파일 없음·손상·15분 묵음 = «측정 불가» 한 건(호스트마다 카드 금지) → `restore-ledger`.
- 미측정(원천 없음 · FU): 새는 프로세스 · 틱 몰림 · git ref · 서비스 버전 — 페이지에 «미측정» 으로만.

## K-FED-AUDITOR-CYCLE 내 주기가 늦으면 — 공용 항상성 사다리가 나를 본다 (2026-12-05)
- 증명 사실 = `<home>/homeostasis/facts.jsonl` 한 줄/주기 (agent.yaml `homeostasis.duties[probe-30m]`). 틱은 도는데 사실이 안 쌓이면 = 사이클 잠금(lock_stale_min) 또는 덤프 실패 — `eln loop probe --json` 으로 한 번 재어 본다.
- 진단 표 지시자는 `diagnosis.table` 이다(`homeostasis:` 는 공용 의무 계약 — 뜻이 다르다).
