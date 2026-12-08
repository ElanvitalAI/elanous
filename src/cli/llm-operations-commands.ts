import type { Command } from 'commander';

/** Register the routing and spend operations beneath the existing llm command. */
export function registerLlmOperationsCommands(llmCommand: Command): void {
  // LLM-PICK-RESOLVER (대표 12-02 16:3x «고정 값밖에 처리 못 하는 구조») — 쓰임·호스트별 계정·CODEX_HOME·모델 판정 한 곳.
  // 운영 셸은 값을 들고 있지 않고 이것만 부른다(src/kit/resource-facts/llm-pick.ts). 거절 = exit 4 ⊕ why.
  llmCommand.command('pick').description('Which account · CODEX_HOME · model may run this use now, and why — roles order ⊕ the llm-accounts decision ⊕ account homes ⊕ quota signal age (unknown → subscription first) · exit 4 = refused')
    .requiredOption('--use <use>', 'implement | hand | review | author')
    .option('--tier <tier>', 'hand tier: hard | medium | easy (default medium)')
    .option('--provider <provider>', 'only this provider')
    .option('--account <account>', 'pin one account (still judged)')
    .option('--host <host>', 'a remote host → its CLI-mirror home (default: this machine)')
    .option('--json', 'one JSON line')
    .action(async (opts: { use: string; tier?: string; provider?: string; account?: string; host?: string; json?: boolean }) => {
      const pick = await import('../kit/resource-facts/llm-pick.js');
      if (!(pick.PICK_USES as readonly string[]).includes(opts.use)) { console.error(`--use must be one of ${pick.PICK_USES.join(' | ')}`); process.exitCode = 2; return; }
      if (opts.tier !== undefined && !(pick.PICK_TIERS as readonly string[]).includes(opts.tier)) { console.error(`--tier must be one of ${pick.PICK_TIERS.join(' | ')}`); process.exitCode = 2; return; }
      process.exitCode = pick.runLlmPick({ use: opts.use as never, ...(opts.tier ? { tier: opts.tier as never } : {}), provider: opts.provider ?? null, account: opts.account ?? null, host: opts.host ?? null, json: Boolean(opts.json) });
    });
  // LLM 지출 정책 한 장(ONE-SHOT) — 조회만. 쓰기는 «패널» 칸(넥서스 편집 API · owner 인증)이 맡는다.
  const policyCommand = llmCommand.command('policy').description('Show effective LLM spend policy, value sources, and observed provider status')
    .option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => {
      const { runLlmPolicyView } = await import('./llm-policy-cli.js');
      await runLlmPolicyView({ json: Boolean(opts.json) });
    });
  // LLM-ROUTING-POLICY-PACK (대표 12-01 08:0x «이 모든 정책이 yaml 로 정리되나요?») — graphs/policies/llm/ 한 팩: 쓰임별 주 경로·폴백·비율·지불 ·
  // 손 배분(난이도 → 런타임 → 모델) · 계정(상한·크레딧·예산·바닥) · Claude · agy 할당. 조회·lint 만.
  policyCommand.command('show').description('LLM routing policy pack (graphs/policies/llm) as one table — uses · fallback chains · mix · pays · hand allocation · accounts')
    .option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => {
      const { runLlmPackShow } = await import('../kit/resource-facts/llm-pack-cli.js');
      await runLlmPackShow({ json: Boolean(opts.json) });
    });
  policyCommand.command('lint').description('Lint the LLM routing policy pack — chains end · mix sums 100 · no GLM review/author · credits have budget and floor (exit 1 on a problem)')
    .action(async () => {
      const { runLlmPackLint } = await import('../kit/resource-facts/llm-pack-cli.js');
      await runLlmPackLint();
    });
  // 합성 사건 주입 — 정책이 있는 우주에서만. 관측 저장소 source 'synthetic' + 전환 원장 synthetic:true 강제 표시. 비밀 입력 0.
  policyCommand.command('inject').description('Preview the routing decision for a synthetic event using the configured policy')
    .option('--row <row>', 'Policy row name')
    .option('--event <event>', 'usage_limit_reached|insufficient_credits|window-reset|spend-cap|auto-topup|window-usage')
    .option('--resets-at <ISO>', 'Window reset time for usage_limit_reached')
    .option('--used-pct <N>', 'Window usage for window-usage (%)')
    .option('--slope-pct-per-hour <N>', 'Usage rate for window-usage (%/hour)')
    .option('--amount-usd <N>', 'Spend cap or auto-topup amount in USD')
    .option('--role <role>', 'Role for the preview (default: authoring)')
    .option('--difficulty <tier>', 'high|mid|low')
    .option('--model <model>', 'Model for the preview')
    .option('--live-synthetic', 'Persist synthetic observations in the gate store using a test universe identity')
    .option('--json', 'JSON output')
    .action(async (opts: { row?: string; event?: string; resetsAt?: string; amountUsd?: string; usedPct?: string; slopePctPerHour?: string; role?: string; difficulty?: string; model?: string; liveSynthetic?: boolean; json?: boolean }) => {
      const { runLlmPolicyInject } = await import('./llm-policy-cli.js');
      const result = await runLlmPolicyInject({
        ...(opts.row !== undefined ? { row: opts.row } : {}), ...(opts.event !== undefined ? { event: opts.event } : {}),
        ...(opts.resetsAt !== undefined ? { resetsAt: opts.resetsAt } : {}), ...(opts.amountUsd !== undefined ? { amountUsd: opts.amountUsd } : {}),
        ...(opts.usedPct !== undefined ? { usedPct: opts.usedPct } : {}), ...(opts.slopePctPerHour !== undefined ? { slopePctPerHour: opts.slopePctPerHour } : {}),
        ...(opts.role !== undefined ? { role: opts.role } : {}), ...(opts.difficulty !== undefined ? { difficulty: opts.difficulty } : {}),
        ...(opts.model !== undefined ? { model: opts.model } : {}), liveSynthetic: Boolean(opts.liveSynthetic), json: Boolean(opts.json),
      });
      if (!result.ok) process.exitCode = 2;
    });
  // LLM 지출 절감 영수 — SMART-ROUTER-DEMO-SAVINGS(타임리 시연 · OP #116366). 실측 원장(llm-usage)만 · 가격 비공개(비율만).
  llmCommand.command('savings').description('Show observed routing savings versus using the premium model for every call')
    .option('--premium-model <model>', 'Required model ID for the all-premium baseline')
    .option('--premium-include <models>', 'Comma-separated model IDs to include in the premium call count')
    .option('--minutes <N>', 'Measurement window in minutes (default: 60)')
    .option('--run-id <id>', 'Limit the receipt to one run')
    .option('--json', 'JSON receipt')
    .action(async (opts: { premiumModel?: string; premiumInclude?: string; minutes?: string; runId?: string; json?: boolean }) => {
      const { runLlmSavings } = await import('./llm-savings-cli.js');
      if (opts.premiumInclude !== undefined && opts.premiumInclude.split(',').some(value => !value.trim())) {
        console.error('--premium-include requires comma-separated model IDs'); process.exitCode = 2; return;
      }
      const minutes = opts.minutes !== undefined ? Number(opts.minutes) : undefined;
      const result = await runLlmSavings({
        ...(opts.premiumModel !== undefined ? { premiumModel: opts.premiumModel } : {}),
        ...(opts.premiumInclude !== undefined ? { premiumModels: opts.premiumInclude.split(',').map(value => value.trim()).filter(Boolean) } : {}),
        ...((minutes !== undefined && Number.isFinite(minutes)) ? { minutes } : {}),
        ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
        json: Boolean(opts.json),
      });
      if (result.error) { console.error(result.error); process.exitCode = 2; }
    });
}
