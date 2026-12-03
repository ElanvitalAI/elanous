import type { Command } from 'commander';
import type { LLMProvider } from '../llm.js';
import { detectProviders, type DetectedProvider } from '../llm/provider-detect.js';
import { confirmedSubscriptionRef, SUBSCRIPTION_BRAIN_REF } from '../llm/acp-llm/backends.js';
import { liveSubscriptionFallback, orderLoginsSubscriptionFirst, subscriptionProviderOfLogin, type SubscriptionFallbackPlan } from '../llm/acp-llm/subscription-fallback.js';
import { probeProvider, type ProviderProbeResult } from '../llm/provider-probe.js';
import { openrouterSource } from '../registry/discovery/sources/openrouter.js';
import { getUserConfig, reloadUserConfig, saveUserConfig, userConfigPath } from '../user-config.js';
import type { UserConfig } from '../user-config/types.js';

export interface LlmDetectOptions {
  json?: boolean;
  probe?: boolean;
  apply?: boolean;
}

export interface LlmDetectDeps {
  /** The ACP brain provider for a model ref (a real turn checks it before --apply saves it). */
  resolveBrain?: (ref: string) => Promise<LLMProvider>;
  detect?: () => Promise<DetectedProvider[]>;
  resolve?: (candidate: DetectedProvider, config: UserConfig) => LLMProvider;
  probeProvider?: (provider: LLMProvider) => Promise<ProviderProbeResult>;
  config?: () => UserConfig;
  save?: (config: UserConfig) => void;
  output?: (line: string) => void;
  discoverUpstageModels?: () => Promise<string[] | null>;
  /** uses.yaml subscription_fallback (default: the live policy) — the one order of subscription brains. */
  subscriptionPlan?: () => Pick<SubscriptionFallbackPlan, 'steps'>;
}

export interface LlmDetectResult {
  candidates: Array<DetectedProvider & { probe?: ProviderProbeResult; command?: string }>;
  selected: string | null;
  applied: boolean;
  /** Why a selected provider was not written (an explicit llm.provider is never overwritten). */
  notApplied?: string;
  error?: string;
  /** OpenRouter /models candidates; null means discovery was unavailable, not an empty catalogue. */
  upstageCandidates?: string[] | null;
  /** ACP-FALLBACK-TOOLLESS: a signed-in subscription CLI ranked ahead of every paid key, so no paid key was probed or applied. */
  subscriptionAhead?: string;
}

/** ACP-PARITY-ONBOARDING — the model ref a detected subscription CLI is offered as (the ACP brain; billed to the user's plan). */
export function subscriptionBrainRef(cli: 'claude' | 'agy'): string {
  return SUBSCRIPTION_BRAIN_REF[cli];
}

/** A detected CLI usable as a subscription brain: its sign-in is confirmed (claude: a plan method, never an API key). */
function subscriptionBrain(row: { auth: string; available: boolean; agent?: { cli: 'claude' | 'agy'; loggedIn: boolean | null; method?: string } }): string | null {
  if (row.auth !== 'agent-cli' || !row.available) return null;
  return confirmedSubscriptionRef(row.agent);
}

async function discoverUpstageModels(): Promise<string[] | null> {
  const result = await openrouterSource.run({ timeoutMs: 3_000 });
  if (!result.ok) return null;
  return result.models.map(({ id }) => id).filter((id) => /^upstage\/[^/]+$/.test(id))
    .map((id) => `openrouter/${id}`).sort();
}

/** Discovery alone cannot validate credentials. Only a successful probe can select a provider. */
export async function runLlmDetect(
  options: LlmDetectOptions = {}, deps: LlmDetectDeps = {},
): Promise<LlmDetectResult> {
  const output = deps.output ?? console.log;
  if (options.apply && !options.probe) {
    const result: LlmDetectResult = { candidates: [], selected: null, applied: false, error: '--apply requires --probe' };
    output(options.json ? JSON.stringify(result) : result.error!);
    return result;
  }

  const config = (deps.config ?? getUserConfig)();
  // ACP-FALLBACK-TOOLLESS: subscription logins first in uses.yaml subscription_fallback.order (the router's ladder), then the rest.
  const detected = (await (deps.detect ?? detectProviders)()).sort((a, b) => a.rank - b.rank);
  const candidates = orderLoginsSubscriptionFirst(detected, (deps.subscriptionPlan ?? liveSubscriptionFallback)())
    .map(({ provider, auth, source, available, rank, agent }) => ({
      provider, auth, source, available, rank, ...(agent ? {
        // ACP-PARITY-ONBOARDING: a signed-in subscription CLI is a brain for eln itself (no API key), not only a mission backend.
        agent, command: `elanous --model ${subscriptionBrainRef(agent.cli)}`,
      } : {}),
    }));
  const rows: LlmDetectResult['candidates'] = candidates;
  let selected: string | null = null;
  let subscriptionAhead: string | undefined;
  if (options.probe) {
    for (const candidate of rows) {
      // A signed-in subscription CLI ahead in the order: from here on only another subscription may be picked — a paid
      // API key never wins over a signed-in subscription (대표 12-03).
      if (candidate.auth === 'agent-cli') {
        if (candidate.available && subscriptionProviderOfLogin(candidate)) subscriptionAhead ??= candidate.provider;
        continue;
      }
      if (!candidate.available) continue;
      if (subscriptionAhead && !subscriptionProviderOfLogin(candidate)) continue;
      try {
        const provider = await (deps.resolve ?? (async (entry, cfg) => {
          const { getProviderForConfig } = await import('../llm.js');
          return getProviderForConfig({
            ...cfg,
            llm: { ...cfg.llm, provider: entry.provider as UserConfig['llm']['provider'] },
          });
        }))(candidate, config);
        if (provider.name !== candidate.provider || !provider.available()) continue;
        const outcome = await (deps.probeProvider ?? probeProvider)(provider);
        candidate.probe = {
          success: outcome.success, durationMs: outcome.durationMs, model: outcome.model,
          ...(outcome.error ? { error: ['timeout', 'empty response', 'probe failed'].includes(outcome.error) ? outcome.error : 'probe failed' } : {}),
        };
        if (outcome.success) { selected = candidate.provider; break; }
      } catch {
        candidate.probe = { success: false, durationMs: 0, model: '', error: 'probe failed' };
      }
    }
  }

  let upstageCandidates: string[] | null | undefined;
  if (!options.apply && (!options.probe || selected === 'openrouter')
    && rows.some((row) => row.provider === 'openrouter' && row.available && row.auth === 'apikey')) {
    try { upstageCandidates = await (deps.discoverUpstageModels ?? discoverUpstageModels)(); }
    catch { upstageCandidates = null; }
  }

  let applied = false;
  let notApplied: string | undefined;
  const previous = config.llm?.provider ?? 'auto';
  // No key or login passed the probe, but a subscription CLI is signed in: it becomes the brain (llm.model), provider stays auto.
  const candidateBrain = options.apply && !selected && previous === 'auto' && !config.llm?.model
    ? rows.map(subscriptionBrain).find((ref): ref is string => ref !== null) ?? null : null;
  // One real tiny turn before the brain is saved (review #42234): a sign-in the status reported can still be refused.
  let brain: string | null = null;
  if (candidateBrain) {
    try {
      const provider = await (deps.resolveBrain ?? (async (ref: string) => {
        const { getProviderForConfig } = await import('../llm.js');
        return getProviderForConfig({ ...config, llm: { ...config.llm, provider: 'auto' as UserConfig['llm']['provider'], model: ref } }, ref);
      }))(candidateBrain);
      if ((await (deps.probeProvider ?? probeProvider)(provider)).success) brain = candidateBrain;
    } catch { /* not applied */ }
    if (!brain) notApplied = `${candidateBrain} did not answer one short message — not saved; run \`elanous onboarding sign-in\``;
  }
  if (brain) {
    const next = { ...config, llm: { ...config.llm, provider: 'auto' as UserConfig['llm']['provider'], model: brain } };
    if (deps.save) deps.save(next);
    else {
      const path = userConfigPath();
      saveUserConfig(next, path);
      reloadUserConfig(path);
    }
    selected = brain;
    applied = true;
  } else if (options.apply && selected && previous !== 'auto') {
    notApplied = `llm.provider is already ${previous} — left unchanged`;
  } else if (options.apply && selected) {
    const next = { ...config, llm: { ...config.llm, provider: selected as UserConfig['llm']['provider'] } };
    if (deps.save) deps.save(next);
    else {
      const path = userConfigPath();
      saveUserConfig(next, path);
      reloadUserConfig(path);
    }
    applied = true;
  }
  const result: LlmDetectResult = { candidates: rows, selected, applied,
    ...(upstageCandidates !== undefined ? { upstageCandidates } : {}), ...(notApplied ? { notApplied } : {}),
    ...(!selected && subscriptionAhead ? { subscriptionAhead } : {}) };
  if (options.json) output(JSON.stringify(result));
  else {
    if (rows.length === 0) output('No LLM providers detected.');
    for (const row of rows) {
      if (row.auth === 'agent-cli') {
        const claude = row.agent?.cli === 'claude';
        const stored = claude && row.agent?.loggedIn === true && row.agent.storedLoggedIn === true;
        const sessionOnly = claude && row.agent?.loggedIn === true && row.agent.storedLoggedIn === false;
        const apiKeyLogin = claude && row.agent?.loggedIn === true && row.agent.method === 'api_key';
        const status = apiKeyLogin ? 'signed in with an API key, not a Claude subscription — run `claude` and use /login with your Claude account to use your plan'
          : stored ? 'logged-in (stored)'
          : sessionOnly ? 'session token only — run `claude` then `/login` in a normal terminal for unattended use'
          : row.agent?.loggedIn === true ? 'logged-in' : row.agent?.loggedIn === false ? 'logged-out' : 'login unknown';
        const method = !stored && !sessionOnly && row.agent?.method
          ? ` (${row.agent.method === 'claude.ai' || row.agent.method === 'oauth_token' ? 'oauth' : row.agent.method})` : '';
        output(`agent  ${row.provider}  ${status}${method}  → ${row.command}`);
      } else {
        output(`${row.provider}  ${row.auth}  ${row.source}  ${row.probe ? (row.probe.success ? `probe passed (${row.probe.model})` : `probe ${row.probe.error ?? 'failed'}`) : 'not probed'}`);
      }
    }
    if (options.probe && !selected && subscriptionAhead) output(`Your signed-in ${subscriptionAhead === 'claude-code' ? 'Claude' : subscriptionAhead === 'antigravity' ? 'Antigravity' : subscriptionAhead} subscription comes before paid API keys, so no API key was set up; configuration unchanged.`);
    else if (options.probe && !selected) output('No provider passed the probe; configuration unchanged.');
    if (upstageCandidates !== undefined) output(upstageCandidates === null
      ? 'Upstage candidates: catalogue unavailable'
      : `Upstage candidates: ${upstageCandidates.join(', ') || '(none in OpenRouter /models)'}`);
    if (applied && selected?.includes(':')) output(`Applied llm.model=${selected} (your subscription, no API key) — revert: elanous config set llm.model ""`);
    else if (applied) output(`Applied llm.provider=${selected} — revert: elanous config set llm.provider auto`);
    if (notApplied) output(notApplied);
  }
  return result;
}

export function registerLlmDetectCommand(program: Command): void {
  const llmCommand = program.command('llm [text...]')
    .description('Ask a model without Elanous context, tools, or a session; use `detect` to inspect providers')
    .option('--json', 'Emit one JSON line with provider, model, and reply')
    .action(async (parts: string[] = [], options: { json?: boolean }) => {
      const text = parts.join(' ');
      if (!text.trim()) {
        console.error("error: missing required argument 'text'");
        process.exitCode = 1;
        return;
      }
      try {
        const { llmQuery } = await import('./llm-cli.js');
        const llm = await import('../llm.js');
        const { getUserConfig } = await import('../user-config.js');
        const { trimToBudget } = await import('../tokens.js');
        // Plain mode streams the reply as it arrives (an orchestration's reduce tab fills in live); --json stays one line.
        let streamed = false;
        const onDelta = options.json ? undefined : (delta: string): void => { if (delta) { streamed = true; process.stdout.write(delta); } };
        const result = await llmQuery({ text, ...(onDelta ? { onDelta } : {}), deps: {
          getUserConfig, decideProviderForConfig: llm.decideProviderForConfig, getProviderForConfig: llm.getProviderForConfig,
          streamLLM: llm.streamLLM, trimToBudget,
        } });
        if (options.json) process.stdout.write(JSON.stringify({ sessionId: null, ...result, logPath: null, budget: null }) + '\n');
        else if (streamed) process.stdout.write('\n');
        else process.stdout.write(result.reply.endsWith('\n') ? result.reply : `${result.reply}\n`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (options.json) process.stdout.write(JSON.stringify({ error: message }) + '\n');
        else console.error(`llm failed: ${message}`);
        process.exitCode = 1;
      }
    });
  llmCommand.command('detect').description('이 기계에 이미 있는 구독·키를 찾아 순위대로 보여 준다 (--probe 한 턴 검증 · --apply 는 llm.provider 가 auto 일 때만 쓴다)')
    .option('--probe', '위에서부터 한 턴(«OK») 검증해 첫 통과를 고른다')
    .option('--apply', '검증을 통과한 공급자를 llm.provider 로 저장 (--probe 필요 · 이미 명시돼 있으면 안 바꾼다)')
    .option('--json', 'JSON 출력')
    .action(async (opts: LlmDetectOptions) => {
      const result = await runLlmDetect(opts);
      if (result.error) process.exitCode = 2;
    });
  // LLM-PICK-RESOLVER (대표 12-02 16:3x «고정 값밖에 처리 못 하는 구조») — 쓰임·호스트별 계정·CODEX_HOME·모델 판정 한 곳.
  // 운영 셸은 값을 들고 있지 않고 이것만 부른다(src/kit/resource-facts/llm-pick.ts). 거절 = exit 4 ⊕ why.
  llmCommand.command('pick').description('Which account · CODEX_HOME · model may run this use now, and why — roles order ⊕ the llm-accounts decision ⊕ account homes ⊕ quota signal age (unknown → subscription first) · exit 4 = refused')
    .requiredOption('--use <use>', 'implement | hand | review | author')
    .option('--tier <tier>', 'hand tier: hard | medium | easy (default medium)')
    .option('--provider <provider>', 'only this provider (e.g. openai-codex for a codex CLI launch)')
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
  const policyCommand = llmCommand.command('policy').description('LLM 지출 정책 한 장 — 적용 값 전부(코드 기본+저장 덮어씀) · 각 값 출처(default/yaml) · 공급자 상태는 주입된 실측만(없으면 unmeasured)')
    .option('--json', 'JSON 출력(패널·시험용)')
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
  policyCommand.command('inject').description('합성 사건 «결정 드라이런» — 지금 이 사건이면 무엇을 골랐나(실호출 0 · 실 저장소 쓰기 0) · 정책 정본이 있는 우주에서만')
    .option('--row <행>', '정책 행 이름')
    .option('--event <사건>', 'usage_limit_reached|insufficient_credits|window-reset|spend-cap|auto-topup|window-usage')
    .option('--resets-at <ISO>', 'usage_limit_reached 의 창 리셋 시각')
    .option('--used-pct <N>', 'window-usage 의 창 사용률(%)')
    .option('--slope-pct-per-hour <N>', 'window-usage 의 소진 기울기(%/h)')
    .option('--amount-usd <N>', 'spend-cap(지출액)·auto-topup(충전액) USD')
    .option('--role <역할>', '드라이런 결정 요청 역할(기본 authoring)')
    .option('--difficulty <등급>', 'high|mid|low')
    .option('--model <모델>', '드라이런 요청 모델')
    .option('--live-synthetic', '시험 우주 전용 — 실 관문 저장소에 합성 관측 저장(시험 우주 신원 필요 · 운영 신원이면 거부)')
    .option('--json', 'JSON 출력')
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
  llmCommand.command('savings').description('스마트 라우터 절감 영수 — 실측 원장 창의 호출 표 · 고급/전체 · «강 단독» 대비 절감 비율(가격·금액 비공개)')
    .option('--premium-model <모델>', '«강 단독» 기준 모델 id(필수 — 이 모델로 다 돌았을 때와 비교)')
    .option('--premium-include <모델들>', '고급 호출 수에 추가할 정확한 모델 id(쉼표 구분); 비용 기준 모델은 바꾸지 않는다')
    .option('--minutes <N>', '측정 창(분 · 기본 60)')
    .option('--run-id <id>', '특정 런만')
    .option('--json', 'JSON 출력(영수 수치)')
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
