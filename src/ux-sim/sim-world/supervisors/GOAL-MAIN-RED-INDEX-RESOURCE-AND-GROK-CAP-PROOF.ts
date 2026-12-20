// GOAL-MAIN-RED-INDEX-RESOURCE-AND-GROK-CAP-PROOF — MAIN-RED-INDEX-RESOURCE-AND-GROK-CAP (0.4.22).
// S: 12-19 02:1x two main baseline REDs failed every other PR's pregate · ② REVIEW-MIX-GROK tests expected grokCapPercent 70 while the
//    live value was 80 — OPS-VALUE-DIVERGENT-COPIES (12-18) had merged the review copy into accounts.yaml grok.weekly_cap_percent, and the
//    tests kept the old literal. (① the index resource-subcommand list is already green on main · src/index.test.ts.)
// Q: is the grok review cap one value — the shipped accounts.yaml weekly cap — that the review policy loads and the placement block
//    decides with (usable one point under it · blocked at it and over it · unmeasured blocked), so no copy can drift from it again?
// REAL path: graphs/policies/llm/accounts.yaml · loadReviewMixPolicy · grokPlacementBlock (live.ts). Fakes: the grok quota store
//   (usage rows · cached verdict · account cap = the shipped value).
// Literal expectations over the shipped value · no LLM · no shadow mode.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { grokPlacementBlock, type GrokQuotaIo } from '../../../kit/review-mix/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ACCOUNTS = resolve(import.meta.dir, '../../../../graphs/policies/llm/accounts.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-INDEX-RESOURCE-AND-GROK-CAP-PROOF',
  title: 'grok 리뷰 상한은 한 값(accounts.yaml weekly_cap_percent) — 정책이 그 값을 싣고 배치 판정이 상한 1 아래 허용 · 상한·초과·미측정 차단',
  async run(ctx) {
    const shipped = (parse(readFileSync(ACCOUNTS, 'utf8')) as { providers: { grok: { weekly_cap_percent: number } } }).providers.grok.weekly_cap_percent;
    const policy = loadReviewMixPolicy();
    if (policy.grokCapPercent !== shipped) return simWorldFailure(JSON.stringify({ policy: policy.grokCapPercent, shipped }), 'the review policy carries the shipped grok cap');
    const io = (used: number | null, cached: 'usable' | 'exhausted' | 'unknown' = 'usable'): GrokQuotaIo => ({
      cached: () => cached, accountCapPercent: () => shipped,
      rows: () => used === null ? [] : [{ provider: 'grok', usedPercent: used, status: 'ok' }] as ReturnType<GrokQuotaIo['rows']>,
    });
    const at = (used: number | null) => grokPlacementBlock(policy, io(used));
    const got = { under: at(shipped - 1), cap: at(shipped), over: at(shipped + 5), unmeasured: at(null) };
    ctx.recorder.event('grok-cap', { shipped, ...got });
    if (got.under !== null || got.cap === null || got.over === null || got.unmeasured === null)
      return simWorldFailure(JSON.stringify({ shipped, ...got }), 'usable one under the shipped cap · blocked at it, over it and unmeasured');
    return { ok: true };
  },
}];
