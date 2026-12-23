# 수호자 — 노하우 팩 (씨앗 · seat KNOWHOW 항목 형식)

> 씨앗 출처: 내부 문서 `GUARDIAN` §2~§8 · 내부 문서 `FEDERATION-ORG` §2·§5 · 11-27 아침 전수조사(msb1 load 135/32 · 고아 300+). 배운 것은 knowhow/learned.md 에 쌓인다(같은 실패 3회 → 원인 있는 한 줄 · 다음 맥박의 plan 이 읽는다).

## K-GUARDIAN-001 과부하 호스트는 경로부터 돌린다 — 정리는 그다음 (2026-11-27)
- 상황: 한 호스트 load/ncpu 가 1.0 을 넘고 다른 로컬 호스트는 한가할 때.
- 처방(힐링): 임대관이 다음 pregate·TA·게이트를 가장 한가한 로컬로 보낸다(route.json). 대식세포가 그 호스트의 고아를 정확 PID 로 걷는다. 로컬이 모자라면 스팟 함대 그래프가 예산 안에서 늘린다. OP 에 묻는 것은 예산 초과와 고정 VM 새 구매뿐이다.
- 재는 명령: eln loop guardian world
- 종류: playbook
- 검증: 2026-11-27 참 (msb1 135/32 · minim5 1.9/18)
- 출처: GUARDIAN §7 · FEDERATION-ORG §5 · 상태: active

## K-GUARDIAN-002 재기동이 세 번 안 먹히면 감독자가 아니라 대상이 죽었다 (2026-11-27)
- 상황: 트리거 레지스트리가 창마다 다시 쏘고 재시도해도 같은 감독자가 계속 dead·결과 나쁨으로 보일 때.
- 처방(힐링): 수호자는 재기동하지 않는다(11-28 P1 — 깨움·예외 카드는 레지스트리 하나). 결과가 오래 나쁘면 주인(L0)에게 «재부착» 제안 한 장 — 새 대상·목표로 다시 붙인다. 은퇴는 없다.
- 재는 명령: eln loop trigger list · eln loop guardian status
- 종류: heuristic
- 검증: 2026-11-27 참 (FEDERATION-ORG §4 «환자를 잃은 의사»)
- 출처: FEDERATION-ORG §4 · 상태: active

## K-GUARDIAN-003 본 것은 사건이다 — 정상으로 돌아올 때까지 닫지 않는다 (2026-11-27)
- 상황: 탐지기가 정상 아닌 것을 봤을 때.
- 처방(힐링): kit/case-ledger 사건을 연다 → 정책 안 사다리(normalize)를 돈다 → 다시 봐서 정상이면 resolved. 정책 밖이거나 SLA 가 지나면 주인에게 한 장(escalated). «본 채로» 남기지 않는다.
- 재는 명령: eln loop guardian status · <state>/cases/guardian-*.jsonl
- 종류: playbook
- 검증: 2026-11-27 참 (대표 «1. 본다 2. 정상화»)
- 출처: DETECT-TO-ACTION · 상태: active

## K-GUARDIAN-SPOT 끊겨도 되는 일은 스팟이 기본 — 수요 × 게이트 시간이 대수를 정하고 예산 페이스가 막는다 (2026-12-04)
- 상황: 일이 호스트 자리를 기다릴 때(stage-slots 의 대기/슬롯 > 목표 · host-room), 또는 온디맨드 VM 이 일 없이 켜져 있을 때.
- 처방(힐링): guardian-spot-workers 가 스팟 워커를 띄운다(r8g.2xlarge arm · 가격·재고 순 · 온보딩 PASS 뒤 gate·test 풀). 대수 = max(바닥 2 · ⌈대기 초과 × 게이트 분 ÷ (슬롯 3 × 30분)⌉) ≤ 6. 바닥 위 증설은 월말 페이스가 예산 안일 때만. 넘으면 바닥 위부터 줄이고, 30분 보고에 온디맨드 정지 후보를 올린다(정지는 대표 결정). 선점 예고 → «곧 떠남» 사실 → 드레인. 대량 선점이면 60분 보류. 착지 기록자·본부·루프·레일은 스팟 금지.
- 재는 명령: cat <seatState>/RES/graph-state/spot-workers/status.json · eln loop trigger list
- 종류: playbook
- 검증: 2026-12-04 참 (실주행 스팟 1대 온보딩 → 과제 3 → 합성 선점 → 드레인 → 종료 ≈ $0.04)
- 출처: graphs/policies/guardian-spot-workers.yaml · 대표 12-04 05:46·06:38·06:39·06:41·07:02 · 상태: active

## K-GUARDIAN-DUTY-DISK 디스크가 차면 재생성 가능한 캐시부터 · 오래된 워크트리는 패치를 건지고 · 그래도 낮으면 호스트를 뺀다 (2026-12-05)
- 의무: disk-pressure · 플레이북: graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml (결정적 · 두뇌 없이 · 대리 RUN-DOCTOR 도 같은 것을 돈다)
- 상황: 손이 ENOSPC 로 막힌다(12-04 밤 손 호스트 하나 100% 5시간+ · 116MB 남음 · 손 워크트리 62GB · 손 막힘 9회). 수호자는 살아 있었지만 이 의무를 안 했다.
- 증상: 손 로그 «No space left on device» · pregate install 실패 · `df -P /` 사용률 92% 이상 · 같은 호스트에 배치된 손이 연달아 막힘.
- 먼저 볼 것: `ssh <host> df -P /` · `eln hand workspace gc --worktrees`(dry run — 무엇을 지울지 먼저 본다) · `eln loop homeostasis status guardian`.
- 처방(힐링): ① 재생성 가능한 캐시만 비운다 — tsc-dts(~/.cache/elanous-tsc-dts) · pregate bun 캐시(~/.cache/res-pregate-bun-cache) · bun 캐시(~/.bun/install/cache) · 오래된 worktree-deps 저장소(가장 새 것 하나는 남기고 · 먼저 `chmod -R u+w`). ② 오래된(이틀+) 손 워크트리는 지우기 전에 패치를 건진다(.patch · .status · .head → <root>/_salvage/<날짜>/). ③ 다시 재서 97% 이상이면 그 호스트를 배치에서 뺀다(world 행 reserved · 복귀는 85% 아래에서 자동 · 호스트마다 따로). ④ 인프라 실패로 카드가 된 함대 목표는 공간이 돌아온 뒤 되살린다(fleet infra-failure goal revive 의 문).
- 하지 말 것: 개인 앱 캐시(브라우저 · 메신저 · IDE)와 휴지통은 절대 건드리지 않는다 · ~/.elanous 상태 · 미push 가지 · 쓰는 중인 워크트리(프로세스 argv·cwd)는 지우지 않는다 · pkill 금지(정확 PID 만) · 공유 저장소 git gc --prune=now 금지.
- 올릴 곳: 같은 호스트가 하루 두 번 이상 차면 GUARDIAN L0(OP) 에 «용량·배치 구조» 카드 · 캐시 경로가 바뀌었으면 macrophage-hygiene.yaml 주인.
- 재는 명령: eln loop homeostasis kit guardian disk-pressure --by OP · eln hand workspace gc --worktrees
- 종류: playbook
- 검증: 2026-12-05 참 (12-04 밤 실측 · #42812 HAND-WORKTREE-AGE-HYGIENE 문)
- 출처: 대표 12-05 08:27·08:35 · CORE-ELAN-DUTY-SLA-RECOVERY · 상태: active

## K-GUARDIAN-DUTY-PULSE 맥박이 늦으면 두뇌를 고치지 말고 문으로 다시 틱한다 (2026-12-05)
- 의무: pulse · 플레이북: graphs/loop-agents/guardian/homeostasis/pulse.yaml
- 증상: last-pulse.json 의 at 이 10분 넘게 안 바뀜 · 화면 «멈춤» · 맥박 p95 가 주기보다 느림.
- 먼저 볼 것: eln loop homeostasis status guardian (안쪽 와치독의 turn_running_min · rss_mb) · eln loop trigger fires guardian.
- 처방(힐링): 안쪽 와치독이 멈춘 턴을 정확 PID 로 끊고 다시 틱한다(eln loop guardian pulse). 재기동이 같은 실패로 max_restarts 번 돌면 멈추고 사다리가 대리로 올린다.
- 하지 말 것: 대리는 수호자의 LLM 두뇌를 돌리지 않는다 · 재기동 무한 반복 금지.
- 올릴 곳: 대리 예산(45분) 안에 회복이 없으면 텔레그램 카드 한 장(COS 는 알림만).
- 재는 명령: eln loop homeostasis status guardian
- 종류: playbook
- 검증: 2026-12-05 참 (시뮬 S1 · E4)
- 출처: 대표 12-05 08:31 · 상태: active

## K-GUARDIAN-DUTY-HOSTS 호스트 사실이 낡으면 답 없는 호스트부터 뺀다 — 호스트마다 따로 (2026-12-05)
- 의무: host-facts · 플레이북: graphs/loop-agents/guardian/homeostasis/host-facts.yaml
- 증상: world 행의 factsAt 이 30분 넘게 그대로 · 죽은 호스트에 손이 계속 배치됨.
- 먼저 볼 것: eln loop guardian world · ssh <host> true.
- 처방(힐링): 3회 연속 답이 없는 호스트만 배치에서 뺀다(다른 호스트는 건드리지 않는다 · 전역 뒤집기 없음). 맥박이 아직 움직이면(진척 신호) 대신 잡지 않는다.
- 하지 말 것: 한 호스트 문제로 전체를 unhealthy 로 만들지 않는다 · 고정 VM 을 새로 사지 않는다(대표 결정). 스팟은 승인된 예산 안에서 함대가 늘린다(대표 12-23).
- 올릴 곳: 본부(HQ) 자신이 답이 없으면 off-HQ 탐침이 카드를 낸다.
- 재는 명령: eln loop homeostasis kit guardian host-facts --by OP
- 종류: playbook
- 검증: 2026-12-05 참 (시뮬 E7)
- 출처: 대표 12-05 08:27 · 상태: active

## K-GUARDIAN-DUTY-KEYS 자격 만료는 경고까지 — 갱신은 열쇠지기의 문, 재로그인은 사람 (2026-12-05)
- 의무: credential-expiry · 플레이북: graphs/loop-agents/guardian/homeostasis/credential-expiry.yaml
- 증상: keys 서브가 3시간 넘게 안 돎 · 48시간 안에 만료되는 codex 홈.
- 먼저 볼 것: eln loop guardian keys · cases.jsonl 의 keys-* 행.
- 처방(힐링): 만료 임박 묶음마다 카드 한 장(하루 한 번). 갱신은 eln loop guardian keys 의 갱신 문.
- 하지 말 것: 토큰 값 출력 금지 · 계정 전환은 대표 수동.
- 올릴 곳: 재로그인이 필요하면 대표 (보안 · 일급).
- 재는 명령: eln loop homeostasis kit guardian credential-expiry --by OP
- 종류: playbook
- 검증: 2026-12-05 참
- 출처: 대표 12-05 08:27 · 상태: active

## K-GUARDIAN-DUTY-RX 감사 엘란의 처방은 기한 안에 집행만 — 채점은 감사가 한다 (2026-12-05)
- 의무: consume-prescriptions · 플레이북: graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml
- 상황: 진단 엘란 FED-AUDITOR(kit/coord-homeostasis · COORD-PROBE-30M)가 desired-state 처방 행을 덧붙인다(finding · kind · agent · host · sign · action · deadline · state open→verified/escalated).
- 증상: 기한이 지났는데 소비 행이 없는 처방(<state>/coord-homeostasis/prescriptions-consumed.jsonl · 처방 행의 최신 state 가 open 인 것만) → duty:late.
- 처방(힐링): 위생 분류에 맞는 플레이북으로 대상 호스트에서 집행하고 소비 행 하나(executed / unsupported + 흔적)를 남긴다. 모르는 분류는 unsupported 로 소비해 감사가 다시 보낸다.
- 하지 말 것: 자기 결과를 «해결됨»으로 채점하지 않는다 — 검증은 감사의 다음 주기.
- 인프라 위생 분류(대표 08:54 §1b · consume-prescriptions.yaml map): disk/disk-pressure → disk-pressure.yaml(#42812 문) · leaked-process → 정확 PID 회수(명령줄 일치 확인 · pkill 금지) · load → 부하/코어 초과 호스트 배치 보류·회복 시 복귀 · host-unreachable/host-exclude → host-facts.yaml · brain-key/credential → 만료 검사 + 카드(계정 전환은 대표) · ledger-git → 허용된 제품 문만(git worktree prune · git fetch --prune · hand workspace gc · credentials restore · sim world restore) · service → 허용된 제품 문만(nexus restart · nexus pwa restart · els restart · loop agent · loop trigger fire). 허용 밖 argv 는 refused 로 소비 행에 남는다.
- 올릴 곳: 같은 분류가 계속 unsupported 면 감사 엘란 주인에게 분류 지도 갱신 제안.
- 재는 명령: eln loop homeostasis kit guardian consume-prescriptions --by OP
- 종류: playbook
- 검증: 2026-12-05 참
- 출처: 대표 12-05 08:50 · 상태: active

## K-GUARDIAN-HOST-REGISTRY 호스트 원장 절차 — 원장 한 곳 · 태그로 소비 · 대조는 안전 수복만 · VM 삭제는 대표 (2026-12-05)
- 의무: 원장 CRUD 주인 · 절차: graphs/triggers/host-registry-reconcile.yaml (organ registry-reconcile · vm-retire) · graphs/triggers/codex-mirror.yaml · 정의: graphs/policies/host-registry.yaml · 설계: 내부 문서 `GUARDIAN` §3a
- 상황: 호스트 이름을 스크립트 · env · cron 에 박아 두면 VM 하나를 지울 때마다 여러 군데가 함께 깨진다(12-05 지운 AWS VM 하나). 소비자는 태그로 묻는다(`eln world host ls --tag role:<주제>`).
- 증상: host_registry_drift > 0 (원장 ≠ 클라우드) · remnant_cost_usd_per_day > 0 (퇴역했는데 아직 과금되는 VM).
- 처방(힐링): 미등록 클라우드 VM → onboarding 행(클라우드 태그만 · 소비자 0) · 클라우드에 없는 활성 행 → 본부도 아니고 건강하지도 않을 때만 retire · 그 밖은 제안 행(하루 한 번). 퇴역 VM 이 아직 돌면 대표 에 정지 요청(전달돼야 제안 표시 · 실패하면 다음 실행이 다시 보낸다).
- 하지 말 것: 클라우드 자원 정지·삭제(never_auto · 대표 결정) · 원장 밖 파일에 호스트 목록 · 코드에 호스트 이름(scripts/ratchets/host-literals-new.ts).
- 머신 변경 기록(HOST-CHANGE-RECORD · 대표 12-06): 켜짐·꺼짐·삭제·재부팅·편입·퇴역·업데이트는 `eln world host record <h> --state <변경> --reason …`(= `eln guardian vm record`) 한 문 — 다른 머신은 넥서스 POST /v1/world/hosts/change(기계 토큰 · 끊기면 로컬 대기열). 기록 즉시 내가 인지 행을 남기고(꺼짐 → health down = 모든 배치 경로에서 빠짐 · 삭제/퇴역 → retire · 편입 → onboarding) 미터에 없는 돈 행을 더한다. 콘솔·CLI 손 변경은 30분 대조가 out-of-band 행(감사 로그 주체)으로 잡는다 · `eln world host changes` 로 본다.
- 부검: 실패한 실행마다 autopsy 노드가 꼴(census-unavailable · heal-refused · push-failed:<호스트> · escalation-undelivered)을 남기고 교훈을 기억에 넣는다. 같은 꼴이 7일 3회면 정책 YAML 후보가 올라가니 그 절차 단계를 고친다.
- 재는 명령: eln world host ls --all · eln world host reconcile (보고만) · eln world host proposals
- 종류: playbook
- 검증: 2026-12-05 참 (aws·gcp 실측 드리프트 0)
- 출처: 대표 12-05 15:43 · 15:45 · 15:48 · 16:19 · 16:21 · 상태: active

## K-GUARDIAN-101 GitHub 예산은 rate_limit 로 재고 막힘은 우리 상한부터 본다 (2026-12-06)
- 상황: 12-06 «GitHub 한도» 로 착지·pregate 가 멈췄다고 봤는데, 실제 GitHub 잔량은 남아 있었고 막은 것은 우리 gh-governor 상한(행위자 400 · 자리 1200)이었다. GraphQL 사용의 72% 가 `gh pr view` 반복이었다.
- 처방(힐링): 실사용 = `gh api rate_limit`(무료 · GraphQL·REST 각 5000/h 따로) · 착지·pregate 는 `ELANOUS_ACTOR=op-land-chain`(예약 차선) · 읽기는 열린 PR 스냅샷·gh-mirror·`git ls-remote origin refs/pull/<N>/head` · 착지 감지는 git log · `gh pr view` 폴링 금지.
- 재는 명령: gh api rate_limit
- 종류: playbook
- 검증: 2026-12-06 참 (Claude OP)
- 출처: OPS-RULES «운영 노하우 12-06» · 11-28 GraphQL 소진 사고 · 상태: active

## K-GUARDIAN-102 launchd 서비스 경로 교체 — plutil 끼워넣기 함정 · bootout+bootstrap (2026-12-06)
- 상황: 12-06 열차 서비스 경로를 `plutil -replace ProgramArguments.N` 으로 바꿨는데 배열에 값이 «끼워 들어가» 인자가 밀렸고, `launchctl kickstart -k` 는 plist 를 다시 읽지 않아 옛 사본이 계속 돌았다.
- 처방(힐링): 바꾼 뒤 `plutil -p <plist>` 로 ProgramArguments 배열 전체를 눈으로 확인 · 적용은 `launchctl bootout gui/$UID/<label>` → `launchctl bootstrap gui/$UID <plist>` · 그 뒤 `launchctl print` 로 경로 확인.
- 재는 명령: launchctl list
- 종류: warning
- 검증: 2026-12-06 참 (Claude OP)
- 출처: OPS-RULES «운영 노하우 12-06» · 상태: active

## K-GUARDIAN-103 구독을 놀리지 않는다 — 창별 사용률을 보고 공급에 붙인다 (2026-12-06)
- 상황: 12-06 GLM·agy 구독이 거의 안 쓰인 채 착지·구현이 모자랐다 · codex 계정 하나가 «error» 로 순환에서 빠져 있었다.
- 처방(힐링): `eln usage` 로 창별 사용률 · 노는 구독은 즉시 구현·리뷰 공급에 붙인다(먼저 끝나는 창 먼저 · YAML mix) · codex «error» 계정은 조회 실패 원인부터 고친다(순환에서 조용히 빠진 상태가 기본이 되지 않게).
- 재는 명령: eln usage
- 종류: heuristic
- 검증: 2026-12-06 참 (Claude OP)
- 출처: OPS-RULES «운영 노하우 12-06» · 상태: active

## K-GUARDIAN-104 켜진 스팟 사용률·유휴 30분 초과 퇴역·근거 없는 상시 온디맨드 0시간 KPI (2026-12-23)
- 상황: 스팟이 놀거나 종료 사인을 받은 채 유휴로 섞여 잡히고, 근거 행(`meta.justification`) 없는 상시 온디맨드 시간이 KPI로 드러나지 않아 원장 지시(`memory:spot-guardian-forecast-owns-all-1211` · `18584`)가 구멍(`hole`)으로 남았다.
- 처방(힐링): `jointKpi`/`nodeStatus`/`nodeReport` 가 `fleet-spot-kpi/status.json` 에 켜진 스팟 일 사용률(`spotDailyUtilization`)·파킹 중(`draining`/`notice`) 분리 수(`parkingSpots`)·유휴 30분(`idle_over_min`) 초과 대수(`idleOverLimitCount`)·근거 행 없는 상시 온디맨드 시간(`unjustifiedOnDemandHours`)을 기록한다. `idleOverLimitCount > 0` 이면 `guardian-spot-workers`(`retire`)가 끄고, `unjustifiedOnDemandHours > 0` 이면 `reviewOnDemand` 가 `world-on-demand-review`(`drain-proposal`) 재심 행을 남긴다(실측 불가·깨진 줄은 `null`, 0으로 치지 않음).
- 재는 명령: eln sim run supervisors/SPOT-UTIL-ONDEMAND-METRIC --cell SPOT-UTIL-ONDEMAND-METRIC
- 종류: playbook
- 검증: 2026-12-23 참 (시뮬 합성 스팟 10대 중 3대 사용 · 종료 사인 1대 파킹 · 근거 없는 온디맨드 1대)
- 출처: SPOT-UTIL-ONDEMAND-METRIC · 상태: active
