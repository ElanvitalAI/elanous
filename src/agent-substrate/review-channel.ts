// REVIEW-NATIVE-ACP-CHANNELS (대표 12-03 17:5x «리뷰도 native 구독» ⊕ 18:0x «native, ACP 두 채널로 다 공급»).
//
// S: reviews ran only over ACP (src/agent-substrate/acp-reviewer.ts) or as a plain API model; a grok review went to ACP grok, and
//    an old incident had `--acp-backend grok` silently answered by the paid xAI API.
// C: codex and grok each have two sanctioned ways in — our native provider on the subscription, and the vendor CLI over ACP —
//    but nothing chose between them, nothing failed over to the other one, and the native route could still reach a paid key.
// Q: one read-only rule, one subscription rule, one failover rule for both channels?
// A: this module holds the two rules both channels share; the channel order lives in graphs/policies/llm/uses.yaml
//    (`review.reviewers.<r>.channels` ⊕ `review.channel` · kit/review-mix reviewChannels) and the lane loop of
//    self-review-cli tries the other channel of the same subscription before the next reviewer.
//
//   read-only  `isReadOnlyReviewTool` — the ONE rule. ACP: the permission approver (acp-reviewer) asks it for every tool call.
//              native: the review is one text turn through `streamLLM` (no tool definitions are sent, nothing is executed —
//              streamLLM has no tool loop), so there is nothing to approve; a native reviewer that ever gets tools must route
//              them through this rule.
//   no paid    native runs pinned to the subscription provider (terra → openai-codex · grok → grok) with `subscriptionOnly`
//              (grok: no API-key credential, no 401 → key downgrade); a missing subscription is a visible failure
//              (`native-review-no-subscription:<provider>`), which the lane loop answers with the ACP channel.
import { peekGrokCredential } from '../grok/credential.js';

// ACP ToolKind(zToolKind) 중 read-only(부작용 없음) — 리뷰어에게 허가할 계열.
const READONLY_TOOL_KINDS = new Set(['read', 'search', 'fetch', 'think', 'switch_mode']);
// 명시적 변경/실행 계열 — 리뷰(read-only)에선 절대 불허.
const MUTATING_TOOL_KINDS = new Set(['edit', 'delete', 'move', 'execute']);

/** ★ 리뷰어 퍼미션 화이트리스트 — read-only 툴만 허가(#5171 셀프리뷰 지적 반영). kind 우선, kind 가
 *  other/미상이면 title 휴리스틱으로 read 계열만 통과(그 외 보수적 거부). 프롬프트 인젝션·모델 오작동이
 *  Write/Bash 를 부르는 공격 표면을 프리앰플 지시가 아니라 **구조적으로** 차단. 순수 함수(테스트 가능).
 *  REVIEW-NATIVE-ACP-CHANNELS: the ONE rule for both channels (ACP approver · native tool list). */
export function isReadOnlyReviewTool(kind: string | undefined, title: string): boolean {
  if (kind && MUTATING_TOOL_KINDS.has(kind)) return false;
  if (kind && READONLY_TOOL_KINDS.has(kind)) return true;
  // kind='other'/미상 → title 로 read 계열만 허용(보수적).
  return /\b(read|grep|glob|search|find|list|fetch|view|cat|ls|head|tail)\b/i.test(title);
}

/** The subscription provider a native review is pinned to — review.yaml `reviewers.<r>.native_provider` (REVIEW-NO-HARDCODED-REVIEWERS:
 *  the reviewer → provider table lives in the policy, kit/review-mix NATIVE_SUBSCRIPTION_PROVIDERS bounds it). */
export type NativeReviewProvider = string;

export const NATIVE_REVIEW_NO_SUBSCRIPTION = 'native-review-no-subscription:';

/** Refuse a native review that could not run on the subscription (fail visible — the lane loop then tries the ACP channel). */
export function assertNativeReviewSubscription(provider: string, deps: { grokCredentialKind?: () => string | undefined } = {}): void {
  if (provider === 'grok') {
    const kind = (deps.grokCredentialKind ?? (() => peekGrokCredential()?.kind))();
    if (kind !== 'subscription') {
      throw new Error(`${NATIVE_REVIEW_NO_SUBSCRIPTION}grok — no Grok subscription login here (\`grok login\`); an API key is never used for a review`);
    }
    return;
  }
  // openai-codex is the Codex OAuth subscription provider itself (no API key route inside it).
  if (provider !== 'openai-codex') throw new Error(`${NATIVE_REVIEW_NO_SUBSCRIPTION}${provider} — not a subscription provider`);
}
