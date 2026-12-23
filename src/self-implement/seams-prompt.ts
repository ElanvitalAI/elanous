/** Pure child implementation prompt composition. */
import { CLEAN_BUILD_ANCHOR } from './build-discipline.js';

/** 헤드리스 elanous 가 이 feature 를 구현하도록 주입하는 프롬프트. goal-loop 계약 + 검증된 클린-빌드
 * 앵커(측정→운영·[[REPORT-gemma-goalloop-lever-2026-07-20]])를 명시. 앵커가 gemma 를 99 로 끌어올렸고
 * 강한 모델엔 무해 — self-run 어느 provider 든 동일 규율. */
export function composeFeaturePrompt(feature: string, cwd: string | undefined, contextText: string | undefined, requiredEvidenceLines: readonly string[], offDiffEvidencePrompt: string,
  /** HARNESS-FAILURE-ORACLE-GEN — 첫 구현 라운드에만 하니스가 싣는 절(`src/harness/failure-oracle.ts`). 없으면 종전과 같은 문면. */
  preImplementSections?: readonly string[]): string {
  const worktreeNotice = cwd?.trim()
    ? `작업 디렉토리는 \`${cwd}\`다. 이 트리 안에서만 편집하고, 경로가 필요하면 추측하지 말고 이 경로를 기준으로 삼아라.`
    : '';
  const referenceFacts = contextText ? ['## 참고 사실', contextText, ''] : [];
  const planStepsInstruction = /^## STEPS\s*$/m.test(feature)
    ? [
      '[계획 진행] 골 문서에 스텝 목록이 있으니 작업을 시작할 때 Plan 도구로 그 목록을 그대로 선언하라.',
      '각 스텝의 실제 작업이 끝날 때마다 그 스텝의 0 기준 인덱스로 MarkStepDone을 불러라. 끝나기 전에 미리 부르지 마라.',
      '스텝을 새로 지어내지 말고 골 문서의 목록을 그대로 써라.',
      '',
    ]
    : [];
  return [
    feature.trim(),
    '',
    '[self-implement] 이 작업을 끝까지 구현하라. 필요한 파일을 편집하고 테스트도 추가/수정하라.',
    worktreeNotice,
    '',
    ...referenceFacts,
    ...(preImplementSections ?? []).filter((section) => section.trim()).flatMap((section) => [section, '']),
    ...planStepsInstruction,
    CLEAN_BUILD_ANCHOR,
    '- 고친 뒤마다, 그리고 완료를 선언하기 전에 `bun bin/elanous.mjs --test self tests` 를 돌려라. **네가 바꾼 시험과, 네가 바꾼 코드를 쓰는 다른 시험**을 게이트와 같은 기준으로 골라 돌린다(타입 검사 없음 · 보통 1분 안). 전에 초록이던 시험이 깨지면 그 시험이 아니라 원인을 고쳐라. 이 명령이 없는 저장소면 바꾼 시험과 바꾼 코드를 쓰는 시험의 경로를 지정해 `bun test <파일>`(또는 `run_tests` 툴)로 확인하라. ⚠️ **경로 없는 전체 `bun test` 스위트는 돌리지 마라** — 통합/네트워크 테스트를 포함해 격리 worktree 에서 매우 느려 시간초과로 미완 처리된다(게이트도 변경 파일만 스코프하니 전체 불요·self typecheck 스코프와 대칭).',
    // ★ #2 tsc 수렴(2026-07-21) — F1 dogfood: refFacts 를 소비만 하고 정의 안 한 tsc-깨진 코드가 gate 까지
    //   갔다. + 잘못된 경로 `bun test` 의 "Ran 0 tests"(=0 fail)를 거짓 통과로 오인. 이를 명시 차단.
    // ⛔⛔ #3 상한 미달로 완주가 죽었다(2026-07-30 실측): 자식이 이 명령에 `timeoutMs: 120000` 을 골랐고
    //   실제 소요는 **146,518ms** 였다 ⇒ **27초 부족**. 검증은 **통과했는데**(출력에 `✅ … 통과`)
    //   그 타임아웃이 `stage=aborted` 로 런 전체를 버렸다. ⇒ 걸리는 시간을 **안내문에 수로** 적는다.
    //   ⚠️ 바로 위 `bun test` 줄은 같은 실패 모드를 이미 경고하는데 **여기엔 대칭이 없었다.**
    '- 완료 前 타입 검사(중요): `bun bin/elanous.mjs self typecheck` 를 돌려라 — **네가 바꾼 파일의 타입에러만** 보여준다(레포 baseline 노이즈 0·gate 와 동일 로직). **0건이 될 때까지 고쳐라.** 참조한 심볼/필드는 정의·선언까지 완성하라(소비만 하고 미정의 금지). (이 명령이 없는 레포면 프로젝트 타입체크로.) ⛔ **이 명령은 이 레포에서 약 150초 걸린다**(실측 146,518ms · 변경 5파일) — 셸 툴로 부를 때 **`timeoutMs` 를 240000 이상** 주어라. 기본값이나 120000 으로는 **검증이 통과해도 시간초과로 런이 버려진다**(실측 2026-07-30).',
    '- ⛔ **저장소 전체 타입검사(`tsc --noEmit -p tsconfig.gate.json`·`bunx tsc`·그것을 부르는 scratch 스크립트)를 직접 돌리지 마라** — Pod 에서 약 10GB 를 먹어 **OOMKilled** 로 런이 죽는다(실측 2026-09-28 · 한도 16Gi). 타입 검사는 위 `self typecheck` 하나로 끝낸다 — 그 관문은 바뀐 파일 ⊕ 승격 소비자만 진입점으로 둔 **범위 컴파일**이라 약 1~2GB 다(#21577 · 전에는 안에서 전체 tsc 를 두 번 돌렸다). 전체 검사가 필요하면 호스트 재게이트가 한다.',
    '- ⚠️ `bun test` 가 "Ran 0 tests" 또는 "0 pass 0 fail" 이면 **통과가 아니다** — 파일 경로가 틀린 것이니 올바른 테스트 경로로 다시 실행해 실제 테스트가 돌게 하라.',
    // ⛔⛔ #4 가드가 막는데 나아갈 길이 없었다(실측 2026-07-30): 깊은 위임 **2/2** 가 여기서 죽었다.
    //   자식이 `elanous <cmd>` 를 중첩으로 띄우면 `instance-root-coherence.ts:107` 이 stderr 로
    //   *"prod 인스턴스를 nested 인터랙티브로 띄웠습니다 … 격리하려면 `--test` 를 붙이세요"* 를 내고,
    //   자식은 **어떻게 하라는 것인지 몰라 3~4번의 툴 호출 뒤 조용히 죽었다**(`soft-timeout`).
    //   ⇒ 가드는 옳다(prod 스토어 보호). **없던 것은 "이렇게 하라" 다.** `#6014`(타임아웃 안내문)와 같은 계열.
    '- ⛔ **elanous 명령을 중첩으로 띄울 때는 반드시 `--test` 를 붙여라** — `bun bin/elanous.mjs --test <cmd>`. 안 붙이면 `[instance] ⚠️ prod 인스턴스를 nested 인터랙티브로 띄웠습니다` 가드가 걸려 **운영 스토어 오염을 막느라 네 런이 멈춘다**(실측: 그 상태로 조용히 죽은 런 2건). `--test` 는 config-dir·state-dir 두 축을 cwd 트리의 `.elanous-test` 로 자동 격리한다. ⚠️ 관측을 조회할 때도 같다 — 격리 로그는 `bun bin/elanous.mjs --test logs …` 로 봐야 보인다.',
    // ⚠️ 버그B(dogfood 2026-07-20): 위 목표에 "PR 올려라·하니스 실행" 같은 지시가 있어도 무시하라.
    // 너의 역할은 **파일 구현+테스트만**이다. git commit·push·PR·브랜치 조작을 하지 마라 —
    // 커밋/리뷰/PR 은 상위 하니스(Deployer)가 승인 게이트(HITL)를 거쳐 처리한다. 워킹트리에 변경만 남겨라.
    '',
    '⚠️ 범위 제한: 파일 구현+테스트만. git commit/push/PR/브랜치 조작 금지 — 커밋·PR 은 상위 하니스가 승인 게이트로 처리한다. 워킹트리에 변경만 남기고 GOAL-COMPLETE.',
    // ⭐ S3(2026-07-29) — 리뷰어의 증거 채널이 워크트리 diff 하나라, diff 에 안 남는 확인은
    //   증명할 길이 없어 같은 지적이 반복되고 런이 수렴 불가로 죽는다(실측 2건).
    //   ⛔ 위 범위 제한과 충돌하지 않게 **보고만** 부른다 — 행위를 부르면 자식이 멈춘다.
    offDiffEvidencePrompt,
    // ★ I-24 — 골이 **이름으로** 요구한 증거를 자식에게 그대로 넘긴다. RUN-T6 은 자식이 증거를
    //   안 써서가 아니라 **골이 요구한 것에 대해 안 써서** 죽었다.
    ...requiredEvidenceLines,
    '',
    '완료되면(모든 요구사항이 증거로 충족) 마지막 줄에 GOAL-COMPLETE 를 단독으로 써라.',
  ].join('\n');
}
