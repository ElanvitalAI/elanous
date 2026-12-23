import * as readline from 'node:readline/promises';
import { existsSync } from 'node:fs';
import { detectProviders, type DetectedProvider } from '../llm/provider-detect.js';
import { debug } from '../debug/log.js';
import { detectLocale, type Locale } from '../expression/locale.js';
import { unattendedNextStepLine } from './entry-hints.js';
import { providerEnvKey, resolveProviderCredential, resolveProviderCredentialAsync } from '../llm/provider-credentials.js';
import { zaiCodingPlanAvailable } from '../llm/zai-coding-plan.js';
import { confirmedSubscriptionRef, parseAcpModelRef } from '../llm/acp-llm/backends.js';
import { collectServiceKeys, printKeySetupReport } from './key-setup.js';
import { getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';
import { probeProvider } from '../llm/provider-probe.js';
import { createSecretPrompt } from './secret-prompt.js';
import { parseMenuAnswer as parseNumericMenuAnswer } from './menu-answer.js';
import { getUserConfig, saveUserConfig, userConfigPath, MODEL_ROLES } from '../user-config.js';
import type { LLMProviderName, UserConfig } from '../user-config/types.js';
import { OPENROUTER_ONBOARDING_CHOICES, SOLAR_DEMO_PRESET_ID, type OpenRouterPick } from '../cli/first-run/openrouter-picker.js';
import { promptOpenRouterModel, SOLAR_DEMO_CHAT_MODEL } from './openrouter-model-picker.js';
import { solarDemoRoleDefaults } from './openrouter-model-picker.js';

export interface FirstRunDeps {
  config?: UserConfig;
  env?: NodeJS.ProcessEnv;
  path?: string;
  detectProviders?: () => Promise<DetectedProvider[]>;
  isTTY?: boolean;
  /** Locale for user-facing wording; defaults to the shared ambient decision (detectLocale). */
  locale?: Locale;
  chooseProvider?: (detected: readonly LLMProviderName[]) => Promise<LLMProviderName | null>;
  chooseOpenRouterModel?: (current?: string) => Promise<OpenRouterPick>;
  promptSecret?: (message: string) => Promise<string | undefined>;
  getSecretAsync?: typeof getSecretAsync;
  setSecretAsync?: typeof setSecretAsync;
  probeKey?: typeof probeProvider;
  setupWhenNoProvider?: (config: UserConfig) => Promise<FirstRunProviderSetupResult>;
  print?: (message: string) => void;
  saveConfig?: (config: UserConfig, path: string) => void;
  /** SUB-ONBOARDING-ZERO-FRICTION — the first screen in a terminal with no usable LLM offers a subscription sign-in
   *  (ChatGPT · Claude · Google) before keys; true = a brain was verified and saved. Default: `elanous onboarding sign-in` (not in tests). */
  signInWithSubscription?: () => Promise<boolean>;
  /** One real tiny turn on a detected ACP brain before it is saved (default: a real probe; never in tests). */
  verifyBrain?: (ref: string) => Promise<boolean>;
  /** Is a saved ACP brain's CLI here and signed in? (default: the vendor CLI's own status; never in tests). */
  acpBrainReady?: (backend: 'claude' | 'agy') => Promise<boolean>;
}

export type FirstRunProviderSetupResult = LLMProviderName | null | { kind: 'needs-llm' }
  | { provider: 'openrouter'; model: string; solar: boolean }
  /** SUB-ONBOARDING-ZERO-FRICTION — a verified subscription brain from its own sign-in (Claude/Google → provider auto + the ACP
   *  ref · Grok · GLM): no key prompt follows. */
  | { provider: LLMProviderName; model: string; solar: false; signedIn: true };

const CHOICE_BASE: readonly LLMProviderName[] = ['openai-codex', 'grok', 'anthropic', 'openrouter', 'glm'];
const CHOICE_LABEL: Partial<Record<LLMProviderName, string>> = { 'openai-codex': 'Codex', grok: 'Grok', anthropic: 'Claude', openrouter: 'OpenRouter', glm: 'GLM' };
const SUBSCRIPTION_PRIORITY = ['openai-codex', 'grok', 'anthropic', 'gemini', 'openai', 'glm', 'openrouter'] as const;

/** Menu order: detected usable providers first, then the remaining supported choices. */
export function orderProviderChoices(detected: readonly LLMProviderName[] = []): LLMProviderName[] {
  return [...detected, ...CHOICE_BASE.filter((name) => !detected.includes(name))];
}

export type MenuAnswer = import('./menu-answer.js').MenuAnswer<LLMProviderName>;

// FIRST10-FIX: 첫 화면의 오타 한 번이 first-run 전체를 취소하던 마찰 — 빈 입력(취소 의사)과 달리
// 선택지를 가리키지 못하는 입력(범위 밖·전각·비정수)은 취소가 아니라 다시 묻는다.
// 메뉴 답으로 인정하는 건 반각 십진 자릿수 문자열뿐이다 — Number() 는 '1e0'·'0x1'·'+1' 같은
// 수식 표기를 정수로 강제 변환해 선택지로 샌다(0.2.35 재측정).
export function parseMenuAnswer(answer: string, choices: readonly LLMProviderName[]): MenuAnswer {
  return parseNumericMenuAnswer(answer, choices);
}

/**
 * The choice line of the first-run menu.
 * Single source of the wording: the prompt below renders it, and the ux-sim
 * first-run device asserts against it, so a wording change cannot drift apart.
 */
export function formatProviderMenu(choices: readonly LLMProviderName[]): string {
  // DEMO-ENGLISH-FIRST-RUN: one choice per row — a narrow terminal never wraps the menu into a raw one-liner.
  return choices.map((name, i) => `  ${i + 1}  ${CHOICE_LABEL[name] ?? name}`).join('\n');
}

export const FIRST_RUN_PROVIDER_MENU_PROMPT = 'Choose LLM';
/** Printed when provider setup is skipped and the first screen opens without an LLM (DEMO-ONBOARD-EN-COPY). */
export const FIRST_RUN_NO_LLM_LINE = 'Opening without an LLM; chat will not answer yet. Set one up: `elanous onboarding sign-in` (ChatGPT, Claude or Google subscription) or `elanous setup keys`.';

export async function promptProviderMenu(
  ask: (prompt: string) => Promise<string>,
  detected: readonly LLMProviderName[] = [],
): Promise<LLMProviderName | null> {
  const choices = orderProviderChoices(detected);
  const menu = formatProviderMenu(choices);
  for (;;) {
    const parsed = parseMenuAnswer(await ask(`${FIRST_RUN_PROVIDER_MENU_PROMPT}\n${menu}\nType a number, or press Enter to cancel: `), choices);
    if (parsed.kind === 'chosen') return parsed.provider;
    if (parsed.kind === 'cancel') return null;
  }
}

async function chooseProvider(detected: readonly LLMProviderName[] = []): Promise<LLMProviderName | null> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await promptProviderMenu((prompt) => rl.question(prompt), detected);
  } finally {
    rl.close();
  }
}

/** User-facing first-run fallback wording, routed by the shared locale decision (detectLocale). */
const FIRST_RUN_TEXT = {
  ko: {
    detectedPrefix: '감지: ',
    subscription: ' 구독',
    needsLlm: 'eln setup llm 으로 고르세요',
    keyStoredNotReady: '키를 저장하고 검증했지만 첫 실행에서 사용할 provider 연결은 아직 완료되지 않았습니다.',
    keySetupFailed: '키 설정을 완료하지 못했습니다. 비밀 값을 표시하지 않고 중단했습니다.',
    claudeNoPath: 'claude-code 가 Claude 구독이 아니라 API 키로 로그인되어 있어 자동 선택하지 않음 — `elanous login claude` 로 구독 계정에 로그인하세요',
    multipleDetected: '둘 이상 감지되어 고르세요',
  },
  en: {
    detectedPrefix: 'detected: ',
    subscription: ' subscription',
    needsLlm: 'pick a provider via eln setup llm',
    keyStoredNotReady: 'The key was saved and verified, but first-run provider setup is not complete yet.',
    keySetupFailed: 'Key setup could not be completed. It stopped without displaying secret values.',
    claudeNoPath: 'Claude Code is signed in with an API key, not a Claude subscription; not auto-selecting — run `elanous login claude` to use your plan',
    multipleDetected: 'more than one detected; pick one',
  },
} as const;

/** The provider this config already uses with a credential that resolves (a member session's proxy token, a saved
 *  key, an env key, Z.ai coding plan), or undefined. Shared by first-run and the bare-entry gate so both judge the
 *  same thing: a session that can already chat must not be sent through setup (TUI-FIRSTRUN-BLOCKS-MEMBER-SESSION). */
export async function configuredFirstRunProvider(
  cfg: UserConfig,
  deps: Pick<FirstRunDeps, 'env' | 'getSecretAsync' | 'acpBrainReady'> = {},
): Promise<UserConfig['llm']['provider'] | undefined> {
  // A saved subscription brain (provider auto + `claude:…` / `agy:…`) already chats — when its CLI is here and signed in
  // (review #42234: a removed or signed-out CLI must send the person through setup, not into a chat that cannot answer).
  const savedRef = cfg.llm.provider === 'auto' ? parseAcpModelRef(cfg.llm.model) : null;
  if (savedRef) return (await (deps.acpBrainReady ?? defaultAcpBrainReady)(savedRef.backend)) ? 'auto' : undefined;
  const existing = cfg.llm.provider !== 'auto'
    ? await resolveProviderCredentialAsync({ provider: cfg.llm.provider, rotation: cfg.llm.rotation,
        baseProvider: cfg.llm.provider, baseApiKey: cfg.llm.apiKey, env: deps.env }, deps.getSecretAsync)
    : undefined;
  return existing && existing.source !== 'none'
    ? cfg.llm.provider
    // Z.ai's coding-plan credential is stored in its dedicated cache/env, not llm.apiKey.
    : cfg.llm.provider === 'glm' && zaiCodingPlanAvailable() ? 'glm' : undefined;
}

/** The ACP brain ref for a detected, usable subscription CLI in 대표 priority order (claude before agy), or undefined.
 *  A Claude Code signed in with an API key is not a subscription. */
export function acpSubscriptionBrain(detected: readonly DetectedProvider[]): string | undefined {
  for (const cli of ['claude', 'agy'] as const) {
    const row = detected.find((d) => d.available && d.auth === 'agent-cli' && d.agent?.cli === cli);
    // Only a confirmed sign-in (review #42234: an installed agy with an unknown login is not a brain).
    const ref = confirmedSubscriptionRef(row?.agent);
    if (ref) return ref;
  }
  return undefined;
}

/** One real tiny turn on an ACP brain. Never in the test runtime without a seam (no real CLI there). */
async function defaultVerifyBrain(ref: string): Promise<boolean> {
  if (process.env.NODE_ENV === 'test') return false;
  try {
    const { getProviderForConfig } = await import('../llm.js');
    const { disposeAcpBrainPools } = await import('../llm/acp-llm/route.js');
    const cfg = getUserConfig();
    try {
      return (await probeProvider(getProviderForConfig({ ...cfg, llm: { ...cfg.llm, provider: 'auto', model: ref } }, ref))).success;
    } finally { await disposeAcpBrainPools().catch(() => {}); }
  } catch { return false; }
}

/** Is a saved ACP brain usable right now (its CLI here and signed in)? Never in the test runtime without a seam. */
async function defaultAcpBrainReady(backend: 'claude' | 'agy'): Promise<boolean> {
  if (process.env.NODE_ENV === 'test') return false;
  try {
    const signIn = await import('./subscription-sign-in.js');
    return signIn.ready(await signIn.detectVendor(backend));
  } catch { return false; }
}

/** SUB-ONBOARDING-ZERO-FRICTION — the config file exists after first run, whatever was chosen (skip · no LLM yet), so every
 *  later process (the chat screen's turn child, `elanous doctor`) reads the same config instead of «No config yet».
 *  Writes only when the file is missing; never changes an existing one. Returns whether it wrote. */
export function ensureConfigWritten(
  cfg: UserConfig, path: string,
  deps: { exists?: (path: string) => boolean; save?: (config: UserConfig, path: string) => void } = {},
): boolean {
  if ((deps.exists ?? existsSync)(path)) return false;
  try { (deps.save ?? saveUserConfig)(cfg, path); } catch (error) {
    debug.log('onboarding.first-run', 'config-write-failed', { message: (error as Error)?.message ?? String(error) }, { level: 'warn' });
    return false;
  }
  debug.log('onboarding.first-run', 'config-written', { path });
  return true;
}

export async function runFirstRun(deps: FirstRunDeps = {}): Promise<{
  outcome: 'ready' | 'needs-llm' | 'cancelled'; provider?: string; inputs: number;
}> {
  const path = deps.path ?? userConfigPath();
  const cfg = deps.config ?? getUserConfig(path);
  const print = deps.print ?? console.log;
  const text = FIRST_RUN_TEXT[(deps.locale ?? detectLocale()) === 'en' ? 'en' : 'ko'];
  const detectionLabel = (provider: string) =>
    `${provider === 'openai-codex' ? 'codex' : provider}${text.subscription}`;
  // An incomplete onboarding marker does not mean the user's LLM is unconfigured.
  // Keep an already usable provider, key and model rather than replacing it with a detected subscription.
  const configured = await configuredFirstRunProvider(cfg, deps);
  let detected: DetectedProvider[] = [];
  // This read-only scan is unconditional, even with an incomplete existing config;
  // provider availability must not depend on the setup marker/config being absent.
  try { detected = await (deps.detectProviders ?? detectProviders)(); }
  catch { /* Detection is advisory; a TTY can still choose. */ }
  const subscriptions = detected.filter((d) => d.available && (d.auth === 'oauth' || d.auth === 'agent-cli'));
  const providers = subscriptions.map((d) => d.provider);
  const observe = (event: 'detected' | 'chosen' | 'ready' | 'needs-llm', inputs: number) =>
    debug.log('onboarding.first-run', event, { providers, inputs });
  observe('detected', 0);
  // claude-code is detected but has no subscription path in elanous: mapping it to the 'anthropic'
  // API-key provider would save a provider whose first call fails for a subscription-only user.
  const usable = SUBSCRIPTION_PRIORITY.filter((name) => providers.includes(name));
  const detectionLine = (outcome: string) => `${text.detectedPrefix}${providers.map(detectionLabel).join(' · ')} → ${outcome}`;
  const needsLlm = (inputs: number, extra: string[] = []) => {
    print(text.needsLlm);
    for (const line of extra) print(line);
    observe('needs-llm', inputs);
    return { outcome: 'needs-llm' as const, inputs };
  };
  // 대표 12-03 17:3x subscription priority: codex → claude → agy → grok. A signed-in Claude plan or Antigravity becomes the brain
  // through ACP (llm.model = claude:… / agy:…, provider auto) — no API key, no menu.
  if (!configured && !usable.includes('openai-codex')) {
    const brain = acpSubscriptionBrain(subscriptions);
    // Saved only after one real tiny turn answers (review #42234).
    if (brain && await (deps.verifyBrain ?? defaultVerifyBrain)(brain)) {
      print(detectionLine(brain));
      (deps.saveConfig ?? saveUserConfig)({
        // A key saved for another provider stays (review #42234 — never wipe a stored credential).
        ...cfg, llm: { ...cfg.llm, provider: 'auto', model: brain, baseUrl: undefined },
        onboarding: { ...cfg.onboarding, ready: true },
      }, path);
      observe('ready', 0);
      return { outcome: 'ready', provider: brain, inputs: 0 };
    }
  }
  let provider: LLMProviderName | null | undefined = configured ?? (usable.length === 1 ? usable[0] : undefined);
  if (!configured && provider) print(detectionLine(provider));
  let inputs = 0;
  let providerSetUpInPlace = false;
  let selectedModel: string | undefined;
  let solarDemoPreset = false;
  let providerSignedIn = false;
  if (!provider) {
    if (providers.length > 0) {
      print(detectionLine(usable.length === 0
        ? text.claudeNoPath
        : text.multipleDetected));
    }
    if ((deps.isTTY ?? process.stdin.isTTY) !== true) {
      // FIRST-CHAT-NONTTY — bare `elanous` with no TTY gets the same one-line next step as the other entrances.
      return needsLlm(0, [unattendedNextStepLine()]);
    }
    const signIn = deps.signInWithSubscription
      // The first-run setup menu (setupWhenNoProvider) carries the same sign-ins as choices; one prompt owner at a time.
      ?? (process.env.NODE_ENV === 'test' || deps.setupWhenNoProvider ? undefined : async () => {
        const { runSignInCommand } = await import('./subscription-sign-in-cli.js');
        return (await runSignInCommand(undefined))?.ok === true;
      });
    if (signIn && usable.length === 0) {
      inputs = 1;
      if (await signIn()) {
        observe('ready', inputs);
        return { outcome: 'ready', inputs };
      }
    }
    if (deps.setupWhenNoProvider && usable.length === 0) {
      inputs = 1;
      const setupResult = await deps.setupWhenNoProvider(cfg);
      if (typeof setupResult === 'object' && setupResult !== null && 'kind' in setupResult && setupResult.kind === 'needs-llm') {
        return needsLlm(inputs);
      }
      provider = typeof setupResult === 'string' ? setupResult
        : setupResult && 'provider' in setupResult ? setupResult.provider : null;
      if (setupResult && typeof setupResult === 'object' && 'model' in setupResult) {
        selectedModel = setupResult.model;
        solarDemoPreset = setupResult.solar;
        providerSignedIn = 'signedIn' in setupResult && setupResult.signedIn === true;
      }
      if (!provider) {
        print(FIRST_RUN_NO_LLM_LINE);
        // The config file itself is written by the chat screen's turn child on its first question (ensureConfigWritten) —
        // writing here too would leave the store's lock timer running under first run's own clock.
        // Skipping provider setup keeps this invocation reachable, but it must
        // not persist `ready`: a later bare launch still needs web-first setup.
        observe('ready', inputs);
        return { outcome: 'ready', inputs };
      }
      providerSetUpInPlace = true;
      observe('chosen', inputs);
    } else {
    inputs = 1;
    provider = await (deps.chooseProvider ?? chooseProvider)(usable);
    if (!provider) return { outcome: 'cancelled', inputs };
    observe('chosen', inputs);
    }
  }
  const credential = inputs === 1 || provider !== cfg.llm.provider
    ? await resolveProviderCredentialAsync({
        provider, rotation: cfg.llm.rotation,
        baseProvider: cfg.llm.provider, baseApiKey: cfg.llm.apiKey,
        env: deps.env,
      }, deps.getSecretAsync)
    : undefined;
  // OAuth and agent-CLI credentials are discovered above, outside the API-key
  // resolver. A user who picked one of those detected subscriptions has a
  // usable provider even when no API key exists; sending them into key setup
  // would contradict the subscription choice and prompt for an irrelevant key.
  const selectedSubscription = subscriptions.some((item) => item.provider === provider);
  const selectModel = async () => {
    if (provider !== 'openrouter' || selectedModel || cfg.llm.provider === 'openrouter' && cfg.llm.model) return;
    if ((deps.isTTY ?? process.stdin.isTTY) !== true) {
      selectedModel = `openrouter/${OPENROUTER_ONBOARDING_CHOICES[0]!.id}`;
      return;
    }
    const currentModel = cfg.llm.provider === 'openrouter' ? cfg.llm.model : undefined;
    const chosen = await (deps.chooseOpenRouterModel ?? (async (current?: string) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { return await promptOpenRouterModel((prompt) => rl.question(prompt), print, current, deps.locale ?? detectLocale()); }
      finally { rl.close(); }
    }))(currentModel);
    if (!OPENROUTER_ONBOARDING_CHOICES.some((model) => model.id === chosen.id)) return;
    solarDemoPreset = chosen.id === SOLAR_DEMO_PRESET_ID;
    selectedModel = solarDemoPreset ? SOLAR_DEMO_CHAT_MODEL : `openrouter/${chosen.id}`;
    if (!solarDemoPreset && MODEL_ROLES.some((role) => {
      const roleModel = cfg.roleLlm?.[role]?.model;
      return Boolean(roleModel && roleModel !== selectedModel);
    })) {
      print('기존 역할별 모델 설정은 유지했습니다. 역할 모델을 바꾸려면 설정에서 직접 변경하세요.');
    }
  };
  const roleDefaults = (): UserConfig['roleLlm'] => {
    if (solarDemoPreset) return solarDemoRoleDefaults();
    if (provider === 'openrouter' && selectedModel) {
      return { ...cfg.roleLlm, ...Object.fromEntries(MODEL_ROLES.map((role) => [role, cfg.roleLlm?.[role] ?? {
        provider: 'openrouter', model: selectedModel,
      }])) } as UserConfig['roleLlm'];
    }
    if ((!configured || providerSetUpInPlace) && provider === 'openai-codex') {
      return { ...cfg.roleLlm, ...Object.fromEntries(MODEL_ROLES.map((role) => [role, cfg.roleLlm?.[role] ?? {
        provider,
        ...(selectedModel ? { model: selectedModel } : {}),
      }])) } as UserConfig['roleLlm'];
    }
    return cfg.roleLlm;
  };
  if (inputs === 1 && credential?.source === 'none'
    && !selectedSubscription
    && !providerSignedIn
    && !(providerSetUpInPlace && provider === 'openai-codex')) {
    if ((deps.isTTY ?? process.stdin.isTTY) !== true) return needsLlm(inputs);
    try {
      const results = await collectServiceKeys({
        config: cfg,
        env: deps.env,
        chooseOpenRouterProbeModel: async () => {
          await selectModel();
          return selectedModel ?? (cfg.llm.provider === 'openrouter' ? cfg.llm.model : undefined);
        },
        promptSecret: deps.promptSecret ?? createSecretPrompt(),
        print,
        getSecret: deps.getSecretAsync,
        setSecret: deps.setSecretAsync,
        probe: deps.probeKey,
        providers: [provider],
      });
      printKeySetupReport(results, print);
      if (results.length === 0 || results.some((result) => result.status !== 'success')) return needsLlm(inputs);
      // Probe the same lookup the runtime will use before marking first-run ready.
      const secretId = providerEnvKey(provider);
      let storedValue: string | undefined;
      try {
        storedValue = secretId
          ? await (deps.getSecretAsync ?? getSecretAsync)(secretId)
          : undefined;
      } catch { /* keep the first-run state unready without exposing backend errors */ }
      const storedCredential = resolveProviderCredential({
        provider,
        rotation: cfg.llm.rotation,
        baseProvider: provider,
        env: deps.env,
        secretStoreApiKey: storedValue,
      });
      if (!storedValue?.trim() || storedCredential.source === 'none') return needsLlm(inputs, [text.keyStoredNotReady]);
      await selectModel();
      // Only remove any legacy config key after the runtime can read its replacement.
      // A failed SecretStore write/readback must leave the prior working config intact.
      (deps.saveConfig ?? saveUserConfig)({
        ...cfg,
        llm: {
          ...cfg.llm,
          provider,
          apiKey: undefined,
          ...(provider !== cfg.llm.provider ? { baseUrl: undefined, model: selectedModel } : {}),
          ...(selectedModel ? { model: selectedModel } : {}),
        },
        roleLlm: roleDefaults(),
      }, path);
      (deps.saveConfig ?? saveUserConfig)({
        ...cfg,
        llm: {
          ...cfg.llm,
          provider,
          apiKey: undefined,
          ...(provider !== cfg.llm.provider ? { baseUrl: undefined, model: selectedModel } : {}),
          ...(selectedModel ? { model: selectedModel } : {}),
        },
        roleLlm: roleDefaults(),
        onboarding: { ...cfg.onboarding, ready: true },
      }, path);
      observe('ready', inputs);
      return { outcome: 'ready', provider, inputs };
    } catch {
      return needsLlm(inputs, [text.keySetupFailed]);
    }
  }
  await selectModel();
  const resetProviderFields = provider !== cfg.llm.provider
    || (providerSetUpInPlace && provider === 'openai-codex');
  (deps.saveConfig ?? saveUserConfig)({
    ...cfg,
    llm: { ...cfg.llm, provider,
      ...(resetProviderFields ? {
        apiKey: credential?.source === 'rotation' ? credential.apiKey : undefined,
        baseUrl: credential?.baseUrl,
        model: selectedModel,
      } : {}),
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(credential?.source === 'rotation' && credential.apiKey ? { apiKey: credential.apiKey } : {}),
      ...(credential?.baseUrl ? { baseUrl: credential.baseUrl } : {}) },
    roleLlm: roleDefaults(),
    onboarding: { ...cfg.onboarding, ready: true },
  }, path);
  observe('ready', inputs);
  return { outcome: 'ready', provider, inputs };
}
