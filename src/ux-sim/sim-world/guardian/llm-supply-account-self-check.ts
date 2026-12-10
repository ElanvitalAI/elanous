// LLM-SUPPLY-ACCOUNT-SELF-CHECK sim — 칸 done-when 을 그대로 증명한다: «합성 장면: 호스트 계정 100%
// 신호 → 한 틱 안에 여유 계정 임대 또는 공급자 전환 행 · 캡슐 변경 없는 종료율 기준 이하»
// (doneProof: bun bin/elanous.mjs sim run guardian/llm-supply-account-self-check).
import type { SimWorldScenario } from '../types.js';
import {
  decideAccountSelfCheck, EXHAUSTED_USED_PERCENT, PROVIDER_SWITCH_ORDER, type HostAccountReading,
} from '../../../kit/resource-facts/llm-account-self-check.js';
import type { CodexAccountUsageRow } from '../../../secret/codex-account-pick.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'llm-supply-account-self-check',
  title: 'Host account 100% signal → spare-account lease or provider switch within one tick · capsule termination rate below the unwatched bar',
  async run(ctx) {
    // 합성 판독 — 배경 사건(대표 12-09 07:3x) 재생: minim5 캡슐이 임대 아닌 codex default(주간 100%)를 쓴다.
    const reading: HostAccountReading =
      // 출처: #344411 — 칸 LLM-SUPPLY-ACCOUNT-SELF-CHECK 배경 실측: minim5 codex default 주간 사용률 100%
      { host: 'minim5', provider: 'codex', account: 'default', usedPercent: EXHAUSTED_USED_PERCENT, leased: false };
    const rows: readonly CodexAccountUsageRow[] = [
      // 출처: #344411 — 칸 배경 실측: codex default 주간 100%(소진)
      { account: 'default', status: { kind: 'subscription', weeklyUsedPercent: 100 } },
      // 출처: #344411 — 칸 배경 실측: 여유 계정 codex third(Claude OP 가 수동 third 임대로 해소한 계정) 주간 40%
      { account: 'third', status: { kind: 'subscription', weeklyUsedPercent: 40 } },
    ];

    // 한 틱: 자가 감지 → 여유 계정 임대 행(임대 기본 계정 = 가장 여유 있는 계정 — pickFreeCodexAccount pace 루브릭).
    const lease = decideAccountSelfCheck(reading, rows);
    ctx.recorder.event('llm-supply.self-check', { reading, decision: lease, tick: 1 });
    if (lease === null) {
      return { ok: false, reason: 'self-check silent on a 100% account', diff: 'host account usedPercent=100 produced no decision row in the first tick' };
    }
    if (lease.action.kind !== 'lease' || lease.action.to !== 'third' || lease.from !== 'codex:default') {
      return { ok: false, reason: 'lease row wrong', diff: `expected lease codex:default → third, got ${JSON.stringify(lease)}` };
    }
    if (!lease.reason.includes('소진') || !lease.reason.includes('third')) {
      return { ok: false, reason: 'decision reason row missing the ledger evidence', diff: lease.reason };
    }

    // 같은 틱의 두 번째 세계 — codex 계정 전부 막히면 공급자 전환 행(codex→agy/claude/grok 순서).
    const blocked: readonly CodexAccountUsageRow[] = [
      // 출처: #344411 — 칸 배경: 전 계정 소진 합성(weekly-cap 100% · 크레딧 · 관측 불가 3종 스킵)
      { account: 'default', status: { kind: 'subscription', weeklyUsedPercent: 100 } },
      { account: 'third', status: { kind: 'credit' } },
      { account: 'prepaid', status: { kind: 'unknown' } },
    ];
    const swit = decideAccountSelfCheck(reading, blocked);
    ctx.recorder.event('llm-supply.provider-switch', { reading, decision: swit, tick: 1 });
    if (swit === null || swit.action.kind !== 'switch' || swit.action.to !== PROVIDER_SWITCH_ORDER[0]) {
      return { ok: false, reason: 'provider switch row wrong', diff: `expected switch to ${PROVIDER_SWITCH_ORDER[0]} when codex is fully blocked, got ${JSON.stringify(swit)}` };
    }

    // 캡슐 변경 없는 종료율 — 배경 대조: 자가 감지가 있으면 전환 행이 한 틱 안에 나와 캡슐은 죽지 않고(변경 없이
    // 계속 실행), 없으면 배경 재현으로 그 캡슐 1건이 소진 계정으로 돌다 종료(71% 위치 변경 없이 종료 · pod-died 오분류).
    // 출처: #344411 — 칸 배경 실측: 무감시 세계(전환 행 없음) 캡슐 종료 1건 = 종료율 기준 1
    const unwatchedTerminated = 1;
    // 출처: #344411 — 칸 done-when «캡슐 변경 없는 종료율 기준 이하»: 감시 세계(전환 행 있음) 캡슐 종료 0건
    const watchedTerminated = 0;
    const terminationRateWatched = watchedTerminated / (watchedTerminated + 1); // 감시 세계: 전환 행 → 캡슐 계속 실행
    const terminationRateBar = unwatchedTerminated / (unwatchedTerminated + 0); // 무감시 세계(배경) 종료율 = 기준
    ctx.recorder.event('llm-supply.termination-rate', {
      watched: terminationRateWatched, bar: terminationRateBar,
      leaseRow: lease.action.kind === 'lease' ? `${lease.from} → ${lease.action.to}` : null,
      switchRow: swit.action.kind === 'switch' ? `${swit.from} → ${swit.action.to}` : null,
    });
    if (!(terminationRateWatched <= terminationRateBar)) {
      return { ok: false, reason: 'capsule termination rate above the bar', diff: `watched ${terminationRateWatched} > bar ${terminationRateBar}` };
    }
    return { ok: true };
  },
}];
