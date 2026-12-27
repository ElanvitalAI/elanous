import { existsSync } from 'node:fs';

import { debug } from '../debug/log.js';
import { buildUserConfig, resolveSkillSources } from '../user-config.js';
import type { UserConfig as MainUserConfig } from '../user-config/types.js';
import { codexOAuthAvailable, decideProviderForConfig, PROVIDER_DECISION_ORDER } from '../llm.js';
import { resolveProviderCredentialAsync } from '../llm/provider-credentials.js';
import { resolveGrokCredential } from '../grok/credential.js';
import { authStorePath, loadTokens } from '../oauth/store.js';
import {
  readUserConfig as readNexusUserConfig,
  readSwitchValue,
} from './config/user-config.js';
import type { UserConfig as NexusUserConfig } from './config/types.js';
import { resolveLaunchdEnvironment } from './install/launchd.js';
import { resolveSystemdEnvironment } from './install/systemd.js';
import { resolvePwaStaticDir } from './static-dir-resolve.js';
import { SKILLS_STEP_COMMAND, unattendedSetupHint } from '../onboarding/entry-hints.js';
import { CREDENTIAL_SLOT_DEFINITIONS, parseCredentialSlotId, type CredentialSlotId } from './config/secrets/cred-slots.js';
import { assessCredentialHealth, assessOAuthCredentialHealth, type CredentialHealthObserver, type CredentialHealthStatus } from './config/secrets/cred-health.js';

export type SetupItemId = 'llm' | 'pwa-build' | 'channel-bot' | 'skill-dirs' | 'os-install';

export interface SetupItem {
  id: SetupItemId;
  label: string;
  passed: boolean;
  hint: string;
  detail?: string;
}

export interface SetupCheckResult {
  required: SetupItem[];
  recommended: SetupItem[];
  ok: boolean;
}

export interface CredentialSetupOption {
  id: CredentialSlotId;
  service: string;
  label: string;
  field: string;
  setupUrl: string;
  registerable: boolean;
  /** Owner web form route; only slots supported by the verified registration handler expose it. */
  registrationPath: string | null;
  /** No persisted verification receipt exists yet; never infer a check from presence. */
  lastCheckedAt: null;
  /** Present only when expiry and permission metadata were explicitly observed. */
  healthStatus?: CredentialHealthStatus;
}

/** Safe metadata for the web credential surface; unsupported verifiers stay fail-closed. */
export function credentialSetupOptions(): CredentialSetupOption[] {
  return CREDENTIAL_SLOT_DEFINITIONS.flatMap((definition) => definition.fields.map((field) => {
    const id = `cred:${definition.service}.${field}` as CredentialSlotId;
    const parsed = parseCredentialSlotId(id);
    const registerable = parsed !== undefined && (definition.service === 'openai' || definition.service === 'elevenlabs' || definition.service === 'openrouter');
    return {
      id,
      service: definition.service,
      label: definition.label,
      field,
      setupUrl: definition.setupUrl,
      registerable,
      registrationPath: registerable ? '/credentials/register' : null,
      lastCheckedAt: null,
    };
  }));
}

/** Attach health only from an explicit metadata observer; the secret store provides presence alone. */
export function credentialSetupOptionsWithHealth(health: CredentialHealthObserver): CredentialSetupOption[] {
  return credentialSetupOptions().map((option) => ({ ...option,
    healthStatus: assessCredentialHealth(health.inspect(option.id), health.permissionFor(option.id),
      health.now(), health.warningWindowMs),
  }));
}

export interface OAuthCredentialHealthOption { provider: string; healthStatus: CredentialHealthStatus }

/** The OAuth store has expiry and scope metadata; its token values are never returned. */
export function oauthCredentialHealthOptions(options: { storePath?: string; now?: number } = {}): OAuthCredentialHealthOption[] {
  const path = options.storePath ?? authStorePath();
  const now = options.now ?? Date.now();
  // Source: codex-owner-mirror.ts treats an access token within 120,000 ms of expiry as expiring.
  const warningWindowMs = 120_000;
  const providers: ReadonlyArray<{ provider: string; requiredScopes: readonly string[] | null }> = [
    { provider: 'openai-codex', requiredScopes: ['openid', 'profile', 'email', 'offline_access'] },
    { provider: 'anthropic', requiredScopes: null },
  ];
  return providers.map(({ provider, requiredScopes }) => {
    const tokens = loadTokens(provider, path)?.tokens;
    const observation = tokens?.accessToken ? { present: true as const, expiresAt: tokens.expiresAt,
      ...(typeof tokens.scope === 'string' ? { scope: tokens.scope } : {}) } : { present: false as const };
    return { provider, healthStatus: assessOAuthCredentialHealth(observation, requiredScopes, now, warningWindowMs) };
  });
}

export type SetupBootMode = 'normal' | 'setup' | 'refuse';

export function shouldCheckHeadlessSetup(opts: {
  headless: boolean;
  detachedForTesting: boolean;
  skipForTesting: boolean;
  testInstance: boolean;
}): boolean {
  return opts.headless && !opts.detachedForTesting && !opts.skipForTesting && !opts.testInstance;
}

export interface SetupBootDecision {
  mode: SetupBootMode;
  missing: string[];
}

/** LLM 만 빠졌으면 PWA `/setup` 으로 채울 수 있다. PWA 빌드가 없으면 셋업 화면 자체가 없다. */
export function setupBootMode(result: SetupCheckResult): SetupBootDecision {
  const missing = result.required.filter((item) => !item.passed).map((item) => item.label);
  const pwaMissing = result.required.some((item) => item.id === 'pwa-build' && !item.passed);
  const onlyLlmMissing = missing.length > 0
    && result.required.every((item) => item.passed || item.id === 'llm');
  const mode: SetupBootMode = missing.length === 0
    ? 'normal'
    : (pwaMissing ? 'refuse' : (onlyLlmMissing ? 'setup' : 'refuse'));
  debug.log('nexus.boot', 'setup-mode', { mode, missing });
  return { mode, missing };
}

export interface SetupModeBootPlan {
  skipTabKinds: string[];
  skipCrons: string[];
}

/** 셋업 모드면 채널 봇·데몬 탭과 탐색·기기 크론을 띄우지 않는다. pwa-host 는 셋업 화면이라 남긴다. */
export function setupModeBootPlan(setupMode: boolean): SetupModeBootPlan {
  if (!setupMode) return { skipTabKinds: [], skipCrons: [] };
  return {
    skipTabKinds: ['daemon', 'channel-bot'],
    skipCrons: ['discovery', 'devices'],
  };
}

/** Resume each skipped synchronous start once, retrying failed checks and starts on later polls. */
export function createSetupRecovery(opts: {
  check: () => SetupCheckResult | Promise<SetupCheckResult>;
  starts: Record<string, () => void>;
  onReady?: () => void;
  onError?: (stage: string, error: unknown) => void;
}): { poll(): void | Promise<void>; stop(): void } {
  const pending = new Map(Object.entries(opts.starts));
  let stopped = false;
  let activated = false;
  let checking = false;
  const resume = (result?: SetupCheckResult) => {
    if (stopped) return;
    if (!activated) {
      if (!result?.ok || !result.required.some(item => item.id === 'llm' && item.passed) ||
          !result.required.some(item => item.id === 'pwa-build' && item.passed)) return;
      opts.onReady?.();
      activated = true;
    }
    for (const [name, start] of pending) {
      try { start(); pending.delete(name); }
      catch (error) { opts.onError?.(name, error); }
    }
  };
  return {
    poll() {
      if (stopped || checking || (activated && pending.size === 0)) return;
      if (activated) return resume();
      try {
        const result = opts.check();
        if (result instanceof Promise) {
          checking = true;
          return result.then(resume).catch(error => { opts.onError?.('check', error); }).finally(() => { checking = false; });
        }
        resume(result);
      } catch (error) { opts.onError?.('check', error); }
    },
    stop() { stopped = true; },
  };
}

export interface NexusSetupModeRead {
  setupMode: boolean;
  setupMissing: string[];
}

/**
 * 기동 때 한 번. `ELANOUS_NEXUS_SETUP_MODE === '1'` 이면
 * `setupBootMode(checkSetupStatus()).missing` 을 읽는다.
 * `check` 는 테스트가 LLM 만 빠진 설정을 주입할 때 쓴다. 기동 경로는 넘기지 않는다.
 */
export function readNexusSetupMode(
  env: NodeJS.ProcessEnv,
  check: () => SetupCheckResult = () => checkSetupStatus(),
): NexusSetupModeRead {
  if (env.ELANOUS_NEXUS_SETUP_MODE !== '1') {
    return { setupMode: false, setupMissing: [] };
  }
  const missing = setupBootMode(check()).missing;
  // DESKTOP-HUB-KEY-NOT-BRAIN — a flag inherited from an earlier boot (a supervisor's environment) does not keep a daemon whose
  // setup is complete now in setup mode: nothing missing = normal mode
  if (missing.length === 0) {
    // Do not pass a stale supervisor flag on to child processes after recovery.
    delete env.ELANOUS_NEXUS_SETUP_MODE;
    return { setupMode: false, setupMissing: [] };
  }
  return { setupMode: true, setupMissing: missing };
}

export interface SetupCheckOpts {
  cfg?: MainUserConfig;
  nexusCfg?: NexusUserConfig;
  pwaBuilt?: boolean;
  argvBin?: string;
  exists?: (path: string) => boolean;
  resolveGrokCredential?: typeof resolveGrokCredential;
  decideProviderForConfig?: typeof decideProviderForConfig;
  codexOAuthAvailable?: typeof codexOAuthAvailable;
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasOAuthToken(provider: 'openai-codex' | 'anthropic'): boolean {
  const state = loadTokens(provider);
  return Boolean(state?.tokens?.accessToken || state?.tokens?.refreshToken);
}

function checkLlm(
  cfg: MainUserConfig,
  resolveGrokCredentialDependency: typeof resolveGrokCredential,
  decideProviderForConfigDependency: typeof decideProviderForConfig,
  codexOAuthAvailableDependency: typeof codexOAuthAvailable,
): SetupItem {
  const provider = cfg.llm.provider as string | undefined;
  let passed = false;
  let credential: string | undefined;
  let detailProvider = provider;
  if (provider === 'auto') {
    const decision = decideProviderForConfigDependency(cfg);
    passed = decision.auth !== 'none';
    detailProvider = decision.provider;
    credential = passed ? decision.auth : undefined;
  } else if (provider && provider !== 'none') {
    if (provider === 'local') {
      passed = hasText(cfg.llm.baseUrl);
    } else if (provider === 'openai-codex') {
      passed = hasText(cfg.llm.apiKey) || hasOAuthToken('openai-codex') || codexOAuthAvailableDependency();
    } else if (provider === 'anthropic') {
      passed = hasText(cfg.llm.apiKey) || hasOAuthToken('anthropic') || (() => {
        try {
          const decision = decideProviderForConfigDependency(cfg);
          return decision.auth !== 'none' && decision.provider === provider;
        } catch { return false; }
      })();
    } else if (provider === 'grok') {
      if (hasText(cfg.llm.apiKey)) {
        passed = true;
        credential = 'api-key';
      } else {
        const resolved = resolveGrokCredentialDependency();
        passed = resolved?.kind === 'subscription';
        credential = passed ? 'subscription' : undefined;
      }
    } else {
      // DESKTOP-HUB-KEY-NOT-BRAIN — an API-key provider is ready with a key from config OR where its own getter reads it
      // (env · key cache · the vault keys loaded at boot): the runtime's own decision, not a second rule here
      //   only a decision for THIS provider counts (a config model routed elsewhere is not this key) · a provider the decision does
      //   not know (glm · kimi · qwen) never throws out of the setup check — it reads «not passed» as before (review #45155)
      passed = hasText(cfg.llm.apiKey) || (() => {
        try {
          const decision = decideProviderForConfigDependency(cfg);
          return decision.auth !== 'none' && (decision.provider === provider || decision.provider === `auto:${provider}`);
        } catch { return false; }
      })();
    }
  }
  if (!passed && provider && provider !== 'none' && provider !== 'auto') {
    try {
      const decision = decideProviderForConfigDependency(cfg);
      if (decision.grantRelay) {
        passed = true;
        detailProvider = decision.provider;
        credential = decision.auth;
      }
    } catch { /* unsupported provider stays in setup */ }
  }
  return {
    id: 'llm',
    label: 'LLM provider',
    passed,
    hint: `run \`elanous onboarding llm\` or interactive \`elanous nexus\`; ${unattendedSetupHint()}`,
    ...(detailProvider && detailProvider !== 'none' ? {
      detail: `provider=${detailProvider}${credential ? ` · credential=${credential}` : ''}`,
    } : {}),
  };
}

function checkPwaBuild(opts: SetupCheckOpts): SetupItem {
  const built = opts.pwaBuilt ?? Boolean(resolvePwaStaticDir({
    argvBin: opts.argvBin ?? process.argv[1] ?? '',
    ...(opts.exists ? { exists: opts.exists } : {}),
  }));
  return {
    id: 'pwa-build',
    label: 'PWA build',
    passed: built,
    hint: 'run `elanous nexus build`',
  };
}

function checkChannelBot(cfg: NexusUserConfig): SetupItem {
  const telegram = readSwitchValue(cfg, 'tabs.telegram:1.tokenRef');
  const discord = readSwitchValue(cfg, 'tabs.discord:1.tokenRef');
  return {
    id: 'channel-bot',
    label: 'Channel bot',
    passed: hasText(telegram) || hasText(discord),
    hint: `run \`elanous nexus channel-bot setup telegram|discord\`; ${unattendedSetupHint()}`,
  };
}

function checkSkillDirs(cfg: MainUserConfig, exists: (path: string) => boolean): SetupItem {
  // EN5 — the same list the loader reads (resolveSkillSources): the preset and what `elanous connect` registered.
  // Derived roots (shared ~/.agents/skills, Claude package roots) are optional extras, not «configured» dirs.
  const dirs = resolveSkillSources(cfg)
    .filter((source) => source.enabled && (source.kind === 'preset' || source.kind === 'connected'))
    .map((source) => source.path)
    .filter(hasText);
  const existingDirs = dirs.filter(exists);
  const missingDirs = dirs.filter((dir) => !exists(dir));
  const detail = `${dirs.length} dir${dirs.length === 1 ? '' : 's'} · ${existingDirs.length} exist`;
  return {
    id: 'skill-dirs',
    label: 'Skill dirs',
    passed: existingDirs.length > 0,
    hint: missingDirs.length > 0
      ? `create the missing skill directories or choose an already-existing skill directory; run \`${SKILLS_STEP_COMMAND}\`; ${unattendedSetupHint()}`
      : '',
    ...(dirs.length > 0 ? {
      detail: missingDirs.length > 0 ? `${detail} · missing: ${missingDirs.join(', ')}` : detail,
    } : {}),
  };
}

function osInstallHint(): string {
  if (process.platform === 'darwin') return 'run `elanous nexus install --launchd`';
  if (process.platform === 'linux') return 'run `elanous nexus install --systemd-user`';
  return 'run `elanous nexus install --launchd|--systemd-user`';
}

function checkOsInstall(exists: (path: string) => boolean): SetupItem {
  const launchdInstalled = exists(resolveLaunchdEnvironment().plistPath);
  const systemdInstalled = exists(resolveSystemdEnvironment().unitPath);
  return {
    id: 'os-install',
    label: 'OS install',
    passed: launchdInstalled || systemdInstalled,
    hint: osInstallHint(),
    ...(launchdInstalled
      ? { detail: 'launchd installed' }
      : (systemdInstalled ? { detail: 'systemd-user installed' } : {})),
  };
}

export function checkSetupStatus(opts: SetupCheckOpts = {}): SetupCheckResult {
  const cfg = opts.cfg ?? buildUserConfig();
  const nexusCfg = opts.nexusCfg ?? readNexusUserConfig();
  const exists = opts.exists ?? existsSync;
  const resolveGrokCredentialDependency = opts.resolveGrokCredential ?? resolveGrokCredential;
  const decideProviderForConfigDependency = opts.decideProviderForConfig ?? decideProviderForConfig;
  const required = [
    checkLlm(cfg, resolveGrokCredentialDependency, decideProviderForConfigDependency, opts.codexOAuthAvailable ?? codexOAuthAvailable),
    checkPwaBuild(opts),
  ];
  const recommended = [
    checkChannelBot(nexusCfg),
    checkSkillDirs(cfg, exists),
    checkOsInstall(exists),
  ];
  return {
    required,
    recommended,
    ok: required.every((item) => item.passed),
  };
}

/** Recheck credentials saved after boot using the same secret-store resolver as the LLM runtime. */
export async function checkSetupStatusAsync(opts: SetupCheckOpts & {
  getSecret?: (id: string) => Promise<string | undefined>;
} = {}): Promise<SetupCheckResult> {
  const cfg = opts.cfg ?? buildUserConfig();
  const result = checkSetupStatus({ ...opts, cfg });
  const llm = result.required.find(item => item.id === 'llm');
  if (llm && !llm.passed && cfg.llm.provider) {
    const candidates = cfg.llm.provider === 'auto' ? PROVIDER_DECISION_ORDER : [cfg.llm.provider];
    for (const provider of candidates) {
      if (provider === 'local') continue;
      const credential = await resolveProviderCredentialAsync({
        provider, rotation: cfg.llm.rotation,
        baseApiKey: cfg.llm.apiKey, baseProvider: cfg.llm.provider,
      }, opts.getSecret);
      if (credential.source === 'secret-store' && credential.apiKey?.trim()) {
        llm.passed = true;
        break;
      }
    }
  }
  return { ...result, ok: result.required.every(item => item.passed) };
}

function formatItem(item: SetupItem, recommended: boolean): string {
  const glyph = item.passed ? '✓' : (recommended ? '○' : '✗');
  const detail = item.detail ? ` (${item.detail})` : '';
  return `    [${glyph}] ${item.label}${detail}  ${item.hint}`;
}

export function renderSetupStatus(
  result: SetupCheckResult,
  sink: { log: (s: string) => void; error: (s: string) => void },
): void {
  sink.log('');
  sink.log('  required:');
  for (const item of result.required) {
    sink.log(formatItem(item, false));
  }
  sink.log('');
  sink.log('  recommended (won\'t block boot):');
  for (const item of result.recommended) {
    sink.log(formatItem(item, true));
  }
}
