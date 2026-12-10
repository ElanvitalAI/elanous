// LLM-SUPPLY-ACCOUNT-SELF-CHECK (P0 · 대표 12-09 07:3x) — 손·캡슐이 실제로 쓰는 LLM 계정의 소진을
// 스스로 감지해 여유 계정 임대 또는 공급자 전환을 결정한다(순수 함수 · 입출력만). 배경(칸 본문):
// 12-09 밤 minim5 캡슐이 codex default(주간 100%)로 1시간+ 돌다 변경 없이 종료(pod-died 오분류) —
// Claude OP가 third 임대로 수동 해소. 결정 근거(판독값·스킵 사유·선택 계정)는 reason 에 실려
// 원장 행으로 남는다. 계정 선택 자체는 pace 루브릭(주간 사용률 가장 낮은 계정 = pickFreeCodexAccount,
// CODEX-OAUTH-IN-VAULT)을 그대로 재사용한다 — 임대 기본 계정 = 가장 여유 있는 계정.
import { pickFreeCodexAccount, type CodexAccountUsageRow } from '../../secret/codex-account-pick.js';

/** 한 호스트(캡슐)가 실제로 사용 중인 계정 판독(임대 반영) — 판독 시점의 실행 중 계정 한 행. */
export interface HostAccountReading {
  readonly host: string;
  readonly provider: string;
  readonly account: string;
  /** 주간 사용률(%) · null = 관측 안 됨(낙관 전환 금지 — 행 없음). */
  readonly usedPercent: number | null;
  /** 임대(pod-oauth-lease)로 받은 계정이면 true — 판독이 임대 상태를 반영했음을 나타낸다. */
  readonly leased: boolean;
}

export type SupplySelfCheckAction =
  | { readonly kind: 'lease'; readonly provider: 'codex'; readonly to: string; readonly usedPercent: number }
  | { readonly kind: 'switch'; readonly to: string };

export interface SupplySelfCheckDecision {
  readonly host: string;
  /** `provider:account` — 소진이 관측된 사용 중 계정. */
  readonly from: string;
  readonly action: SupplySelfCheckAction;
  /** 결정 근거 원장 행용 — 판독값·스킵 사유·선택 계정을 전부 담는다. */
  readonly reason: string;
}

// 출처: #344411 — 대표 12-09 07:3x 칸 LLM-SUPPLY-ACCOUNT-SELF-CHECK 배경 실측: minim5 캡슐의 codex default 주간 사용률 100%(«호스트 계정 100% 신호») — 이 값 이상이면 소진으로 감지
export const EXHAUSTED_USED_PERCENT = 100;

/** codex 계정 전체가 막혔을 때의 공급자 전환 순서 — 칸 본문: codex→agy/claude/grok. */
export const PROVIDER_SWITCH_ORDER = ['agy', 'claude', 'grok'] as const;

/**
 * Pure: 한 호스트의 사용 계정 판독 한 행 + codex 계정 사용률 표 → 소진이면 임대/전환 결정 한 행, 아니면 null.
 * 감지는 사용률 100%(EXHAUSTED_USED_PERCENT) 신호, 선택은 pickFreeCodexAccount(가장 여유 계정 — pace 루브릭),
 * codex 여유 계정이 없으면 공급자 전환(codex→agy→claude→grok). 관측 안 됨(null)은 행 없음 — 낙관 전환 금지.
 */
export function decideAccountSelfCheck(
  reading: HostAccountReading,
  codexRows: readonly CodexAccountUsageRow[],
): SupplySelfCheckDecision | null {
  if (reading.usedPercent === null) return null;
  if (reading.usedPercent < EXHAUSTED_USED_PERCENT) return null;
  const from = `${reading.provider}:${reading.account}`;
  const pick = pickFreeCodexAccount(codexRows);
  if (pick.ok) {
    return {
      host: reading.host, from,
      action: { kind: 'lease', provider: 'codex', to: pick.account, usedPercent: pick.weeklyUsedPercent },
      reason: `${reading.host} 사용 계정 ${from} 소진(주간 ${reading.usedPercent}%) — 여유 계정 임대 ${pick.account}(주간 ${pick.weeklyUsedPercent}%)`,
    };
  }
  const to = reading.provider === 'codex'
    ? PROVIDER_SWITCH_ORDER[0]
    : (PROVIDER_SWITCH_ORDER.find(p => p !== reading.provider) ?? PROVIDER_SWITCH_ORDER[0]);
  return {
    host: reading.host, from,
    action: { kind: 'switch', to },
    reason: `${reading.host} 사용 계정 ${from} 소진(주간 ${reading.usedPercent}%) · codex 여유 계정 없음(스킵: ${pick.skipped.map(s => `${s.account}=${s.why}`).join(', ')}) — 공급자 전환 ${to}`,
  };
}
