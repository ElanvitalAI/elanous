import type { Command } from 'commander';
import { registerLlmOperationsCommands } from './llm-operations-commands.js';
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
  registerLlmOperationsCommands(llmCommand);
}
