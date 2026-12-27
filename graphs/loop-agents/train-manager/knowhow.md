# 기차 매니저 — 노하우 팩 (씨앗 · seat KNOWHOW 항목 형식)

> 씨앗 출처: seat-state/OP/LANDING-KNOWHOW.md (L1 · L14 · L22) · src/land-graph/land-graph.ts landOrder (#40285) · 같은 핫파일 PR 직렬 착지 노하우(11-26).

## K-TRAIN-MANAGER-001 main 진전 뒤 충돌 — 같은 파일 대기 PR 은 순서표로 (2026-11-18)
- 상황: 한 PR 이 착지한 직후 같은 파일을 건드린 대기 PR 이 merge-tree 충돌로 거부된다.
- 처방(힐링): 착지 전에 같은 파일 줄의 순서를 정한다(순서표). 거부된 PR 은 주인이 main 위 새 가지에 cherry-pick(merge·rebase 금지) → light pregate.
- 재는 명령: eln land graph status
- 종류: playbook
- 검증: 2026-11-18 참 (LANDING-KNOWHOW L1 · #38545 #38561 #38563)
- 출처: LANDING-KNOWHOW L1 · 상태: active

## K-TRAIN-MANAGER-002 충돌 피해 PR 은 줄에서 먼저 착지 (2026-11-26)
- 상황: 같은 줄 PR 이 충돌 거부를 여러 번 받는다(#40285 한 저녁 5회).
- 처방(힐링): 최근 2시간 안에 옛 head 에서 충돌 거부를 받고 main 을 병합한 PR 이 줄에서 가장 신선하다 — 먼저 착지시키고 나머지는 번호순. land-graph landOrder 가 이 판정이다.
- 재는 명령: eln land graph plan
- 종류: heuristic
- 검증: 2026-11-26 참 (src/land-graph/land-graph.ts landOrder)
- 출처: THROUGHPUT-CONTROLLER · land-graph landOrder · 상태: active

## K-TRAIN-MANAGER-003 각자 초록이어도 합친 main 이 타입 빨강일 수 있다 (2026-11-18)
- 상황: 같은 타입 표면을 건드린 두 PR 이 각자 light·isolation PASS 인데 합친 main 에서 tsc 빨강(TS2741).
- 처방(힐링): 같은 파일/타입 표면 PR 쌍은 직렬로 — 앞 PR 착지 뒤 뒤 PR 은 main 병합 후 changed-tsc 를 보고 착지. 빨강이면 1줄 수리 PR 선착지.
- 재는 명령: (없음)
- 종류: warning
- 검증: 2026-11-18 참 (LANDING-KNOWHOW L22 · #38537×#38605)
- 출처: LANDING-KNOWHOW L22 · 상태: active

## K-TRAIN-MANAGER-004 hold 는 JUD 거부권만 막는다 — 순서는 hold 로 걸지 않는다 (2026-11-27)
- 상황: 줄의 뒤 PR 을 잠깐 멈추고 싶을 때.
- 처방(힐링): land-graph 는 거부권 주인(JUD)의 hold 만 막고 다른 자리의 hold 는 기록만 하고 무시한다. 순서는 착지 집사 정책 팩(graphs/loop-agents/land-steward/policies.yaml lane_order.pins)에 PR 로 넣는다 — 기차 매니저는 핀을 TC 에 제안만 한다.
- 재는 명령: eln land graph status
- 종류: fact
- 검증: 2026-11-27 참 (src/land-graph/land-graph.ts holdVerdict)
- 출처: land-graph holdVerdict · org land-authority · 상태: active

## K-TRAIN-MANAGER-005 직렬 상한 — 시간당 착지 10 을 넘기려면 병렬 pregate (2026-11-18)
- 상황: 착지가 시간당 10 근처에서 멈춘다.
- 처방(힐링): pregate 는 병렬로 먼저 돌리고 잠금 안에서는 merge 만 한다. 영수증 재사용(≤10 커밋). 같은 파일만 직렬.
- 재는 명령: eln land graph status
- 종류: heuristic
- 검증: 2026-11-18 참 (LANDING-KNOWHOW L14)
- 출처: LANDING-KNOWHOW L14 · 상태: active

## K-TRAIN-MANAGER-006 같은 head GREEN 영수가 있는 draft 는 줄을 굶긴다 — ready 로 (2026-11-29)
- 상황: 열린 PR 267 중 draft 225 · 그중 68 이 같은 head pregate GREEN 영수를 갖고도 draft 에 머물렀다 — land-graph 는 draft 를 건너뛴다.
- 처방(힐링): PR 트리아지 그래프(graphs/triggers/pr-triage.yaml)가 KPI green_draft_prs 를 재고, 0 이 아니면 같은 head GREEN ⊕ base main ⊕ 충돌 신호 없음인 draft 를 gh pr ready 한다. 7일+ 무활동은 칸 상태를 먼저 보고(진행 중 칸 = 닫지 않음) 닫는다.
- 재는 명령: eln land triage count --json
- 종류: playbook
- 검증: 2026-11-29 참 (src/kit/pr-aging/pr-aging.test.ts PR triage 시뮬 엣지)
- 출처: 대표 11-29 21:4x · 상태: active

## K-TRAIN-MANAGER-DUTY-TICK 틱이 늦으면 다시 틱 — 착지 판단은 대리하지 않는다 (2026-12-05)
- 의무: tick · lane-order (homeostasis) · 대리 없음(착지 판단은 결정적 플레이북이 아니다).
- 증상: last-tick.json 30분+ 정지 · lane-order.json 2시간+ 정지인데 틱도 멈춤.
- 먼저 볼 것: eln loop homeostasis status train-manager · eln loop trigger fires train-manager-agent.
- 처방(힐링): 안쪽 와치독이 멈춘 턴을 끊고 재틱 → 재기동(최대 횟수) → 사람 카드 한 장.
- 하지 말 것: 착지 동결 없음 · 직접 머지 금지.
- 올릴 곳: 사람 카드(텔레그램) · COS 다이제스트 한 줄.
- 재는 명령: eln loop homeostasis status train-manager
- 종류: playbook
- 검증: 2026-12-05 참
- 출처: 대표 12-05 08:31 · 상태: active

## K-TRAIN-MANAGER-101 착지가 멈추면 이 순서로 본다 — 수만 세지 말고 거절 1위를 고친다 (2026-12-06)
- 상황: 12-06 착지가 몇 시간 0 근처였는데 원인이 여러 겹(옛 사본에서 도는 열차 · 41커밋 뒤처진 러너 트리 · 면제 틱 정지 · 열차 1대)이었다.
- 처방(힐링): ① 열차 서비스가 설치본(current)에서 도는가(launchd plist 경로) ② 착지 러너 트리(seats/OP 체크아웃)가 main 과 같은가 ③ 면제 틱 판정 나이(`eln land review-waiver status`) ④ 열차 compose cars 수(1대면 손잡이·사슬 확인) ⑤ 원장 거절 사유 상위 5 → 1위를 그 시간 안에 수리 ⑥ ratchet 플레이키(5s 타임아웃 = 부하). 같은 head 재게이트 · 꺼진 호스트 고정은 하지 않는다.
- 재는 명령: eln land review-waiver status
- 종류: playbook
- 검증: 2026-12-06 참 (Claude OP · 12-06 착지 정체 진단)
- 출처: 대표 12-06 «착지 점검 = 거절 사유 상위 → 1위 직접 수리» · 상태: active

## K-TRAIN-MANAGER-102 직권 착지 rc 읽는 법 — rc=6 ratchet · rc=75 GitHub HOLD (2026-12-06)
- 상황: op-direct-land 가 rc≠0 으로 끝나면 같은 PR 을 같은 head 로 되풀이해 시간이 샜다.
- 처방(힐링): rc=6 = ratchet 실패 — 플레이키(부하 5s 타임아웃)면 1회만 재시도, 같은 head 반복 금지 · rc=75 = GitHub HOLD — 행위자/차선이 `ELANOUS_ACTOR=op-land-chain` 인지부터 · merge 뒤 fetch 경합 WARN 은 무해(착지는 됐다 — git log 로 확인).
- 재는 명령: git log --oneline -5 origin/main
- 종류: fact
- 검증: 2026-12-06 참 (Claude OP)
- 출처: OPS-RULES «운영 노하우 12-06» · 상태: active

## K-TRAIN-MANAGER-103 열차가 옛 사본에서 돈다 — 서비스 경로부터 본다 (2026-12-06)
- 상황: 12-06 열차 serve 가 launchd plist 에 박힌 옛 사본 경로에서 돌아 새 수리가 착지해도 효과가 없었다.
- 처방(힐링): plist ProgramArguments 가 설치본 current 를 가리키는지 `plutil -p` 로 배열 전체 확인 · 바꾼 뒤엔 bootout + bootstrap(`kickstart -k` 는 plist 를 다시 읽지 않는다) · 상세 = guardian K-GUARDIAN-102.
- 재는 명령: eln loop agent train-manager status
- 종류: warning
- 검증: 2026-12-06 참 (Claude OP)
- 출처: OPS-RULES «운영 노하우 12-06» · 상태: active

## K-TRAIN-MANAGER-104 착지 러너 트리(seats/OP)가 main 에서 뒤처지면 tsc 가 «빈 호스트» 로 깨진다 (2026-12-06)
- 상황: 12-06 seats/OP 체크아웃이 main 보다 41커밋 뒤 — 러너가 그 트리로 타입검사를 돌려 «빈 호스트» 류 오류로 착지를 거절했다.
- 처방(힐링): 착지 거절이 PR 과 무관한 tsc/경로 오류면 러너 트리를 먼저 `git rev-list --count HEAD..origin/main` 으로 잰다 · 0 이 아니면 트리를 main 으로 맞춘 뒤(WIP 보존) 다시 판정 — PR 탓으로 돌리지 않는다.
- 재는 명령: git rev-list --count HEAD..origin/main
- 종류: warning
- 검증: 2026-12-06 참 (Claude OP)
- 출처: OPS-RULES «운영 노하우 12-06» · 상태: active

## K-TRAIN-MANAGER-105 리뷰 면제 틱 — 수집 비용 × 대상 수 · 잠금 · 예산 (2026-12-06)
- 상황: 12-06 review-waiver 수집이 열린 PR 219개 전부의 영수 정체(rev-parse·merge-base·diff·patch-id)를 재느라 5분→15분+ · 기본 파일 잠금 30초가 산 런의 잠금을 깨 같은 면제를 두 번 돌릴 뻔 · 첫 단독 틱은 15분 레시피 타임아웃으로 «never (STALE)».
- 처방(힐링): FAIL 있는 PR 만 잰다(#42929) · 잠금 stale = 정책 run.lock_stale_min(죽은 pid 만 즉시 회수) · 런 예산 run.budget_sec 120 + 입장 캐시 30분 + 미룬 PR 먼저(#42940) · 막힌 틱은 attempt 줄로 바로 보인다. 새 틱을 만들 땐 «대상 수 × 건당 비용» 을 먼저 재고 예산을 둔다.
- 재는 명령: eln land review-waiver status
- 종류: playbook
- 검증: 2026-12-06 참 (#42929 · #42934 · #42940)
- 출처: REVIEW-WAIVER-COLLECT-PREFILTER · REVIEW-WAIVER-BUDGET · 상태: active

## K-TRAIN-MANAGER-106 Landing progress incident (2026-12-24)
- Situation: The train ledger's last row or the land progress probe stops advancing.
- Action: Inspect the shared `land-tick-age` P0 incident and restore progress; an unreadable signal is not a healthy reading.
- 재는 명령: eln sim run supervisors/TRAIN-HOTPATH-SCALE-SCENE --cell TRAIN-HOTPATH-SCALE-SCENE
- 종류: playbook
- 검증: 2026-12-24 참 (TRAIN-HOTPATH-SCALE-SCENE)
- 출처: TRAIN-MANAGER · 상태: active
