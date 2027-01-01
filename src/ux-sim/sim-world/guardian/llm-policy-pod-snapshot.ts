/**
 * SimKit scene for guardian/LLM-POLICY-POD-SNAPSHOT.
 * Drives the real host decideLlmAccounts -> podSelfImplementSpawn / buildPodConfigSnapshot
 * -> verifyPodConfigSnapshotEnvelope -> Pod child resolveCodexAccountForRun paths
 * against fake devices in ctx.universeRoot, verifying independent literals.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UserConfig } from '../../../user-config/types.js';
import { getUserConfig, resetUserConfig } from '../../../user-config/read.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import {
  decidedPodAccountPolicy,
  llmAccountDecision,
  resetAppliedBeats,
  resetLlmDecisionCache,
} from '../../../kit/resource-facts/llm-decide.js';
import { clearOverride, setOverride } from '../../../kit/resource-facts/llm-override.js';
import { recordLlmPolicyEvent } from '../../../resource-ledger/resource-ledger.js';
import {
  buildPodConfigSnapshot,
  verifyPodConfigSnapshotEnvelope,
} from '../../../task-orchestrator/surfaces/pod-config-snapshot.js';
import {
  podSelfImplementSpawn,
  type Kubectl,
} from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import {
  _resetCodexRotationPinForTesting,
  _setCodexAccountOutboundSenderForTesting,
  _setRotationConfigReaderForTesting,
  resolveCodexAccountForRun,
} from '../../../oauth/codex-account-store.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { saveTokens } from '../../../oauth/store.js';
import { writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import { readCodexCreditAccounts } from '../../../oauth/codex-credit-accounts.js';
import { resolveCodexQuotaPolicy } from '../../../oauth/codex-quota-policy.js';
import { createFakeKubectl } from '../../fake-kubectl.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`LLM-POLICY-POD-SNAPSHOT assertion failed: ${msg}`);
}

function canonicalize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalize);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = canonicalize((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

function assertEqualJson(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(canonicalize(actual));
  const b = JSON.stringify(canonicalize(expected));
  if (a !== b) throw new Error(`LLM-POLICY-POD-SNAPSHOT mismatch (${label}): got ${a}, expected ${b}`);
}

const ENV_KEYS = [
  'LLM_ACCOUNT_POLICY_PACK',
  'LLM_ACCOUNT_POLICY_OVERLAY',
  'RESOURCE_FACTS_LEDGER',
  'ELANOUS_CODEX_QUOTA_POLICY',
  'ELANOUS_STATE_DIR',
  'ELANOUS_STATE_DIR_SOURCE',
  'ELANOUS_CONFIG_PATH',
  'ELANOUS_SUBSTRATE',
  'ELANOUS_POD_NAME',
  'ELANOUS_RUN_ID',
  'CODEX_HOME',
  'ELANOUS_CODEX_ACCOUNT',
] as const;

const PACK_YAML = `version: 1
fallback_credits: true
providers:
  openai-codex:
    order: [default, alpha, beta]
    accounts:
      default: { subscription_cap_percent: 60, credits: false }
      alpha: { subscription_cap_percent: 95, credits: true, daily_credit_budget: 500 }
      beta: { subscription_cap_percent: 80, credits: true, daily_credit_budget: 500 }
`;

const PACK_R2_YAML = `version: 1
providers:
  openai-codex:
    order: [default, alpha, beta]
    accounts:
      default: { subscription_cap_percent: 90, credits: true, daily_credit_budget: 500 }
      alpha: { subscription_cap_percent: 95, credits: true, daily_credit_budget: 500 }
      beta: { subscription_cap_percent: 80, credits: true, daily_credit_budget: 500 }
`;

function resetAllCaches(): void {
  _resetCodexRotationPinForTesting();
  _setRotationConfigReaderForTesting(null);
  _setCodexAccountOutboundSenderForTesting(null);
  resetUserConfig();
  resetLlmAccountPackCache();
  resetLlmDecisionCache();
  resetAppliedBeats();
}

function seedCodexStoreWithUsage(
  baseDir: string,
  storePath: string,
  usages: Readonly<Record<'default' | 'alpha' | 'beta', number>>,
): string {
  rmSync(storePath, { force: true });
  const tokens = { accessToken: 'tok_sim', refreshToken: 'ref_sim', expiresAt: Date.now() + 3_600_000 };
  for (const name of ['default', 'alpha', 'beta'] as const) {
    const home = join(baseDir, `codex-home-${name}`);
    mkdirSync(home, { recursive: true });
    saveTokens(
      name === 'default' ? 'openai-codex' : `openai-codex:${name}`,
      tokens,
      { authMode: 'chatgpt', codexHome: home, mirrorCodex: false },
      storePath,
    );
    writeQuotaSignal(undefined, usages[name], home);
  }
  return join(baseDir, 'codex-home-default');
}

function writeHostLevels(ledgerPath: string, at: string): void {
  recordLlmPolicyEvent({
    event: 'llm-state',
    at,
    by: 'GUARDIAN',
    revision: null,
    phase: 'normal',
    phaseSince: at,
    levels: {
      'openai-codex:default': { level: 'L0', since: at },
      'openai-codex:alpha': { level: 'L0', since: at },
      'openai-codex:beta': { level: 'L0', since: at },
    },
  }, ledgerPath);
  resetLlmDecisionCache();
}

function makeFakePodLauncherDeps(universeRoot: string, opts: { failSecretWrite?: string } = {}) {
  const base = createFakeKubectl({ context: 'test-context', node: 'test-node' });
  let capturedSecret: Record<string, any> | null = null;
  let capturedJobs = 0;
  let jobEnv: Array<{ name: string; value?: string }> = [];

  const kubectl: Kubectl = (args, input) => {
    if (args.includes('apply') && input) {
      const manifest = JSON.parse(input) as Record<string, any>;
      if (manifest.kind === 'Secret') {
        if (opts.failSecretWrite) {
          return { status: 1, stdout: '', stderr: opts.failSecretWrite };
        }
        capturedSecret = manifest;
      }
      if (manifest.kind === 'Job') { capturedJobs++; jobEnv = manifest.spec.template.spec.containers[0].env; }
    }
    if (args.includes('pods') && args.some((a) => a.includes('.terminated.exitCode'))) {
      return { status: 0, stdout: '2026-12-06T00:00:00Z\tCompleted\t0\n', stderr: '' };
    }
    if (args.some((a) => a.startsWith('jsonpath={.metadata.uid} '))) {
      return { status: 1, stdout: '', stderr: 'NotFound' };
    }
    if (args.some((a) => a.includes('conditions[?(@.type=="Failed")].reason'))) {
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args.includes('get') && args.includes('job') && args.some((a) => a.includes('.status.conditions'))) {
      return { status: 0, stdout: 'Complete', stderr: '' };
    }
    if (args.includes('logs')) {
      return { status: 0, stdout: '{"ok":true,"stage":"complete"}\n', stderr: '' };
    }
    return base.kubectl(args, input);
  };

  const pool = {
    tryAcquire: () => ({ context: 'test-context', imageRef: 'registry.example/harness:sim', capacity: 2 }),
    release: () => {},
    snapshot: () => ({}),
  };

  const credsDir = join(universeRoot, 'fake-creds');
  mkdirSync(credsDir, { recursive: true });

  return {
    kubectl,
    pool,
    getCapturedSecret: () => capturedSecret,
    getCapturedJobs: () => capturedJobs,
    getJobEnv: (name: string) => jobEnv.find(e => e.name === name)?.value,
    credentials: () => ({ elanousAuth: '{"m":1}', codexAuth: '{"c":1}', ghToken: 'gho_sim' }),
  };
}

export async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // A simulated run never rotates accounts. This scene is about the rotation itself, on made-up logins in its own folder,
  // so only the environment it hands to the choice is without the marks of a simulation; the process keeps them.
  const rotatingEnv = (): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    for (const mark of ['ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER']) delete env[mark];
    return env;
  };
  const savedEnv = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
  const savedDir = getElanousConfigDirOverride(), savedDirSource = getElanousConfigDirOverrideSource();
  const restoreDir = (): void => { if (savedDir) setElanousConfigDir(savedDir, savedDirSource); else resetElanousConfigDir(); };

  try {
    const hostRoot = join(ctx.universeRoot, 'host');
    const hostPolicyDir = join(hostRoot, 'policy');
    const hostStateDir = join(hostRoot, 'state');
    const hostHomeDir = join(hostRoot, 'home');
    mkdirSync(hostPolicyDir, { recursive: true });
    mkdirSync(hostStateDir, { recursive: true });
    mkdirSync(hostHomeDir, { recursive: true });

    const packPath = join(hostPolicyDir, 'llm-accounts.yaml');
    const overlayPath = join(hostPolicyDir, 'overlay.yaml');
    const ledgerPath = join(hostStateDir, 'events.jsonl');
    writeFileSync(packPath, PACK_YAML);
    writeFileSync(overlayPath, 'version: 1\n');

    const hostConfigPath = join(hostHomeDir, 'config.json');
    const hostConfig: UserConfig = {
      llm: {
        fallbackChain: ['codex-rotate', 'grok'],
        codexAccountOrder: ['default', 'alpha', 'beta'],
        codexQuotaPolicy: 'fallback',
        codexCreditAccounts: ['default'],
        zaiCodingPlan: { overage: 'stop', maxConcurrent: 4 },
        codexTokenOwnerHost: 'sim-hq',
      },
      hq: { hostName: 'sim-hq' }, // the scene's host is HQ, also when it runs on a worker that borrows HQ's login
      harness: { worktreeAddTimeoutSec: 900 },
    } as UserConfig;
    writeFileSync(hostConfigPath, JSON.stringify(hostConfig, null, 2));

    const hostEnv = (): void => {
      process.env.LLM_ACCOUNT_POLICY_PACK = packPath;
      process.env.LLM_ACCOUNT_POLICY_OVERLAY = overlayPath;
      process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
      process.env.ELANOUS_STATE_DIR = hostStateDir;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
      process.env.ELANOUS_CONFIG_PATH = hostConfigPath;
      setElanousConfigDir(hostHomeDir);
      delete process.env.ELANOUS_CODEX_QUOTA_POLICY;
      delete process.env.ELANOUS_SUBSTRATE;
      delete process.env.ELANOUS_POD_NAME;
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      process.env.ELANOUS_RUN_ID = `sim-host-${ctx.seed}`;
      resetAllCaches();
    };

    // --- 1. Host decision with skip(default) + demote(alpha) -> real podSelfImplementSpawn -> snapshot envelope -> Pod child rotation ---
    hostEnv();
    writeHostLevels(ledgerPath, '2026-12-06T01:00:00.000Z');
    const ovrSkipDefault = setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: `sim-${ctx.seed}-skip-default` }, ledgerPath);
    assert('event' in ovrSkipDefault, `setOverride skip default failed: ${JSON.stringify(ovrSkipDefault)}`);
    const ovrDemoteAlpha = setOverride({ by: 'OP', scope: 'openai-codex:alpha', action: 'demote', why: `sim-${ctx.seed}-demote-alpha` }, ledgerPath);
    assert('event' in ovrDemoteAlpha, `setOverride demote alpha failed: ${JSON.stringify(ovrDemoteAlpha)}`);
    resetLlmAccountPackCache();
    resetLlmDecisionCache();

    const hostDecision = llmAccountDecision('pod-snapshot');
    const hostRevision = hostDecision.revision;
    assert(typeof hostRevision === 'string' && hostRevision.length > 0, 'hostDecision.revision must be non-empty');
    assertEqualJson(hostDecision.route['openai-codex'], ['beta', 'alpha'], 'hostDecision.route');

    const hostPolicy = decidedPodAccountPolicy('pod-snapshot');
    assert(hostPolicy, 'decidedPodAccountPolicy must be defined when pack exists');
    assertEqualJson(hostPolicy.revision, hostRevision, 'hostPolicy.revision');
    assertEqualJson(hostPolicy.routeOrder, ['beta', 'alpha'], 'hostPolicy.routeOrder');
    assertEqualJson(hostPolicy.rotateAtPercent, { default: 0, alpha: 95, beta: 80 }, 'hostPolicy.rotateAtPercent');
    assertEqualJson(hostPolicy.skipped, ['default'], 'hostPolicy.skipped');
    assertEqualJson(hostPolicy.creditAccounts, ['alpha', 'beta'], 'hostPolicy.creditAccounts');
    assertEqualJson(hostPolicy.quotaPolicy, 'credits', 'hostPolicy.quotaPolicy');

    const launcher = makeFakePodLauncherDeps(ctx.universeRoot);
    const spawnRes = await podSelfImplementSpawn({
      kubectl: launcher.kubectl,
      pool: launcher.pool as never,
      sleep: async () => {},
      credentials: launcher.credentials,
      fallbackConfig: () => hostConfig,
      openGatewayConfig: () => hostConfig,
      budgetSnapshot: () => undefined,
      githubInstallation: () => null,
      lookupOpenPrByBranch: () => ({ status: 'not-found', reason: 'sim' }),
      env: {
        ...process.env,
        ELANOUS_STATE_DIR: hostStateDir,
        ELANOUS_STATE_DIR_SOURCE: 'derived',
        ELANOUS_RUN_ID: `sim-spawn-${ctx.seed}`,
      },
    })({ feature: 'sim-pod-snapshot', spaceId: `sim-pod-snapshot-${ctx.seed}` }).done;

    assert(spawnRes.exitCode === 0, `expected spawnRes.exitCode === 0, got ${spawnRes.exitCode}`);
    const secret = launcher.getCapturedSecret();
    assert(secret && secret.stringData, 'expected Secret manifest captured from podSelfImplementSpawn');

    const envelopeJson = String(secret.stringData['config-snapshot.json'] ?? '');
    const configJson = String(secret.stringData['llm-fallback-config.json'] ?? '');
    const verified = verifyPodConfigSnapshotEnvelope(envelopeJson, configJson);
    assert(verified.ok, `envelope verification failed: ${verified.reason}`);
    assert(verified.policy, 'verified.policy must exist');

    assertEqualJson(verified.policy.revision, hostRevision, 'envelope.policy.revision');
    assertEqualJson(verified.policy.routeOrder, ['beta', 'alpha'], 'envelope.policy.routeOrder');
    assertEqualJson(verified.policy.rotateAtPercent, { default: 0, alpha: 95, beta: 80 }, 'envelope.policy.rotateAtPercent');
    assertEqualJson(verified.policy.skipped, ['default'], 'envelope.policy.skipped');
    assertEqualJson(verified.policy.creditAccounts, ['alpha', 'beta'], 'envelope.policy.creditAccounts');
    assertEqualJson(verified.policy.quotaPolicy, 'credits', 'envelope.policy.quotaPolicy');

    const parsedConfig = JSON.parse(configJson) as UserConfig;
    assertEqualJson(parsedConfig.llm?.codexAccountOrder, ['beta', 'alpha'], 'config.llm.codexAccountOrder');
    assertEqualJson(
      parsedConfig.llm?.codexAccountRotationThresholdPercentByAccount,
      { default: 0, alpha: 95, beta: 80 },
      'config.llm.codexAccountRotationThresholdPercentByAccount',
    );
    assertEqualJson(parsedConfig.llm?.codexCreditAccounts, ['alpha', 'beta'], 'config.llm.codexCreditAccounts');
    assertEqualJson(parsedConfig.llm?.codexQuotaPolicy, 'credits', 'config.llm.codexQuotaPolicy');
    assertEqualJson(launcher.getJobEnv('ELANOUS_PAID_FALLBACK'), '1', 'the Job carries the host\'s fallback_credits (PAID-FALLBACK-SWITCH-IN-POD)');

    // Write Pod disk artifacts and run Pod child rotation
    const podRoot = join(ctx.universeRoot, 'pod');
    const podCredsDir = join(podRoot, 'creds');
    const podStateDir = join(podRoot, 'state');
    const podHomeDir = join(podRoot, 'home', '.elanous');
    mkdirSync(podCredsDir, { recursive: true });
    mkdirSync(podStateDir, { recursive: true });
    mkdirSync(podHomeDir, { recursive: true });

    writeFileSync(join(podCredsDir, 'config-snapshot.json'), envelopeJson);
    writeFileSync(join(podCredsDir, 'llm-fallback-config.json'), configJson);
    writeFileSync(join(podHomeDir, 'config.json'), configJson);
    // Decoy local policy pack on Pod: Pod child MUST ignore it
    writeFileSync(join(podStateDir, 'llm-accounts.yaml'), PACK_R2_YAML);

    const podAuthStorePath = join(podRoot, 'auth-store.json');
    const hostAuthStorePath = join(hostRoot, 'auth-store.json');
    const enterPodEnv = (cfgPath: string, stDir: string, loadedCfg: UserConfig): void => {
      delete process.env.LLM_ACCOUNT_POLICY_PACK;
      delete process.env.LLM_ACCOUNT_POLICY_OVERLAY;
      delete process.env.RESOURCE_FACTS_LEDGER;
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      process.env.ELANOUS_SUBSTRATE = 'pod';
      process.env.ELANOUS_POD_NAME = 'sim-pod-1';
      process.env.ELANOUS_STATE_DIR = stDir;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
      process.env.ELANOUS_CONFIG_PATH = cfgPath;
      restoreDir();
      process.env.ELANOUS_RUN_ID = `sim-pod-run-${ctx.seed}`;
      resetAllCaches();
      _setRotationConfigReaderForTesting(() => loadedCfg);
      _setCodexAccountOutboundSenderForTesting(() => true);
    };

    const podLoadedConfig = getUserConfig(join(podHomeDir, 'config.json'));
    enterPodEnv(join(podHomeDir, 'config.json'), podStateDir, podLoadedConfig);
    assert(loadLlmAccountPack().pack === null, 'Pod child must refuse to read policy pack from disk');
    assertEqualJson(readCodexCreditAccounts(() => podLoadedConfig.llm, () => undefined), { names: ['alpha', 'beta'], source: 'config' }, 'pod.creditAccounts');
    assertEqualJson(resolveCodexQuotaPolicy(podLoadedConfig.llm), { policy: 'credits', source: 'config' }, 'pod.quotaPolicy');

    const defaultUsedHigh = 65 + Math.floor(ctx.random() * 20);
    // 1a: default high, alpha=35%, beta=25% -> Pod picks 'beta' (demoted alpha comes second)
    process.env.CODEX_HOME = seedCodexStoreWithUsage(podRoot, podAuthStorePath, { default: defaultUsedHigh, alpha: 35, beta: 25 });
    const podRotA = resolveCodexAccountForRun(
      { ...rotatingEnv(), ELANOUS_RUN_ID: `pod-rot-a-${ctx.seed}` },
      { storePath: podAuthStorePath, counterPath: join(podRoot, 'counter-a.json') },
    );
    assertEqualJson(podRotA.name, 'beta', 'podRotA.name (demote alpha honored)');
    assertEqualJson(podRotA.source, 'rotated', 'podRotA.source');

    // 1b: default=5% (<60% normal cap, but skipped -> rotateAtPercent=0!) -> Pod rotates away from default to 'beta'
    process.env.CODEX_HOME = seedCodexStoreWithUsage(podRoot, podAuthStorePath, { default: 5, alpha: 35, beta: 25 });
    _resetCodexRotationPinForTesting();
    const podRotSkip = resolveCodexAccountForRun(
      { ...rotatingEnv(), ELANOUS_RUN_ID: `pod-rot-skip-${ctx.seed}` },
      { storePath: podAuthStorePath, counterPath: join(podRoot, 'counter-skip.json') },
    );
    assertEqualJson(podRotSkip.name, 'beta', 'podRotSkip.name (skip forces rotateAtPercent=0)');
    assertEqualJson(podRotSkip.source, 'rotated', 'podRotSkip.source');

    // 1c: beta exhausted (85% >= 80%), alpha=35%, default=70% (skipped) -> both Host & Pod rotate to 'alpha'
    hostEnv();
    _setCodexAccountOutboundSenderForTesting(() => true);
    process.env.CODEX_HOME = seedCodexStoreWithUsage(hostRoot, hostAuthStorePath, { default: 70, alpha: 35, beta: 85 });
    const hostRotC = resolveCodexAccountForRun(
      { ...rotatingEnv(), ELANOUS_RUN_ID: `host-rot-c-${ctx.seed}` },
      { storePath: hostAuthStorePath, counterPath: join(hostRoot, 'counter-c.json') },
    );
    enterPodEnv(join(podHomeDir, 'config.json'), podStateDir, podLoadedConfig);
    process.env.CODEX_HOME = seedCodexStoreWithUsage(podRoot, podAuthStorePath, { default: 70, alpha: 35, beta: 85 });
    const podRotC = resolveCodexAccountForRun(
      { ...rotatingEnv(), ELANOUS_RUN_ID: `pod-rot-c-${ctx.seed}` },
      { storePath: podAuthStorePath, counterPath: join(podRoot, 'counter-c.json') },
    );
    assertEqualJson(hostRotC.name, 'alpha', 'hostRotC.name');
    assertEqualJson(podRotC.name, hostRotC.name, 'podRotC.name matches hostRotC.name');

    // --- 2. Pod child restart with loaded revision (after host mutates to R2) ---
    const podRestartRoot = join(ctx.universeRoot, 'pod-restart');
    const podRestartCreds = join(podRestartRoot, 'creds');
    const podRestartHome = join(podRestartRoot, 'home', '.elanous');
    const podRestartState = join(podRestartRoot, 'state');
    mkdirSync(podRestartCreds, { recursive: true });
    mkdirSync(podRestartHome, { recursive: true });
    mkdirSync(podRestartState, { recursive: true });
    writeFileSync(join(podRestartCreds, 'config-snapshot.json'), envelopeJson);
    writeFileSync(join(podRestartCreds, 'llm-fallback-config.json'), configJson);
    writeFileSync(join(podRestartHome, 'config.json'), configJson);
    const podRestartAuthPath = join(podRestartRoot, 'auth-store.json');

    // Host mutates pack + clears overrides -> new revision R2
    hostEnv();
    writeFileSync(packPath, PACK_R2_YAML);
    clearOverride({ by: 'OP', id: ovrSkipDefault.event.id, why: 'sim r2 clear default' }, ledgerPath);
    clearOverride({ by: 'OP', id: ovrDemoteAlpha.event.id, why: 'sim r2 clear alpha' }, ledgerPath);
    resetAllCaches();
    const r2Decision = llmAccountDecision('pod-snapshot');
    const r2Revision = r2Decision.revision;
    assert(r2Revision !== hostRevision, 'R2 revision must differ from R1 revision');
    assertEqualJson(r2Decision.route['openai-codex'], ['default', 'alpha', 'beta'], 'R2 host route');

    // Simulate Pod child restart: clear in-memory caches, reload snapshot from disk, check loadedRevision === R1 and rotation still picks 'beta'
    resetAllCaches();
    const reloadedEnvJson = readFileSync(join(podRestartCreds, 'config-snapshot.json'), 'utf8');
    const reloadedCfgJson = readFileSync(join(podRestartCreds, 'llm-fallback-config.json'), 'utf8');
    const restartVerified = verifyPodConfigSnapshotEnvelope(reloadedEnvJson, reloadedCfgJson);
    assert(restartVerified.ok && restartVerified.policy, 'restart snapshot verification must succeed');
    assertEqualJson(restartVerified.policy.revision, hostRevision, 'restarted pod loadedRevision === R1');
    const restartedConfig = getUserConfig(join(podRestartHome, 'config.json'));
    enterPodEnv(join(podRestartHome, 'config.json'), podRestartState, restartedConfig);
    process.env.CODEX_HOME = seedCodexStoreWithUsage(podRestartRoot, podRestartAuthPath, { default: 75, alpha: 35, beta: 25 });
    const restartRot = resolveCodexAccountForRun(
      { ...rotatingEnv(), ELANOUS_RUN_ID: `pod-restart-${ctx.seed}` },
      { storePath: podRestartAuthPath, counterPath: join(podRestartRoot, 'counter-restart.json') },
    );
    assertEqualJson(restartRot.name, 'beta', 'restarted pod rotation honors R1 demote/skip');

    // --- 3. Empty account order (all accounts skipped) -> no account runs ---
    hostEnv();
    writeFileSync(packPath, PACK_YAML);
    const emptySkipDef = setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: 'sim empty order skip default' }, ledgerPath);
    const emptySkipAlpha = setOverride({ by: 'OP', scope: 'openai-codex:alpha', action: 'skip', why: 'sim empty order skip alpha' }, ledgerPath);
    const emptySkipBeta = setOverride({ by: 'OP', scope: 'openai-codex:beta', action: 'skip', why: 'sim empty order skip beta' }, ledgerPath);
    const emptyDenyCredits = setOverride({ by: 'OP', scope: '*', action: 'credits_deny', why: 'sim empty order deny credits' }, ledgerPath);
    assert(
      'event' in emptySkipDef && 'event' in emptySkipAlpha && 'event' in emptySkipBeta && 'event' in emptyDenyCredits,
      'empty-order skips must record',
    );
    resetAllCaches();

    const emptyPolicy = decidedPodAccountPolicy('pod-snapshot');
    assert(emptyPolicy, 'emptyPolicy must be defined');
    assertEqualJson(emptyPolicy.routeOrder, [], 'emptyPolicy.routeOrder');
    assertEqualJson(emptyPolicy.rotateAtPercent, { default: 0, alpha: 0, beta: 0 }, 'emptyPolicy.rotateAtPercent');
    assertEqualJson(emptyPolicy.skipped, ['alpha', 'beta', 'default'], 'emptyPolicy.skipped');

    const emptySnap = buildPodConfigSnapshot(hostConfig, {
      steps: ['codex-rotate', 'grok'],
      overage: 'stop',
      worktreeAddTimeoutSec: 900,
      policyStamp: { revision: emptyPolicy.revision, phase: emptyPolicy.phase },
      accountPolicy: emptyPolicy,
    });
    const emptyVerified = verifyPodConfigSnapshotEnvelope(emptySnap.envelopeJson, emptySnap.configJson);
    assert(emptyVerified.ok && emptyVerified.policy, 'empty snapshot verification must succeed');
    assertEqualJson(emptyVerified.policy.routeOrder, [], 'empty envelope.policy.routeOrder');
    const emptyParsedConfig = JSON.parse(emptySnap.configJson) as UserConfig;
    assertEqualJson(emptyParsedConfig.llm?.codexAccountOrder, [], 'empty config.llm.codexAccountOrder');

    _setCodexAccountOutboundSenderForTesting(() => true);
    process.env.CODEX_HOME = seedCodexStoreWithUsage(hostRoot, hostAuthStorePath, { default: 70, alpha: 20, beta: 20 });
    // Every account is banned here: the host refuses to run any of them (CODEX-PAID-REFUSE-UNREAD), so no child starts from this decision.
    // With no account named, a host of a fleet now says that none can run; asked for by name, each account says its own ban.
    for (const [named, why] of [['', 'Codex account refused'], ['default', 'sim empty order skip default'], ['alpha', 'sim empty order skip alpha'], ['beta', 'sim empty order skip beta']] as const) {
      const env: NodeJS.ProcessEnv = { ...rotatingEnv(), ELANOUS_RUN_ID: `host-empty-${ctx.seed}` };
      delete env.ELANOUS_CODEX_ACCOUNT;
      if (named) env.ELANOUS_CODEX_ACCOUNT = named;
      let refusal = '';
      try {
        refusal = `ran on ${resolveCodexAccountForRun(env, { storePath: hostAuthStorePath, counterPath: join(hostRoot, `counter-empty-${named}.json`) }).name}`;
      } catch (error) { refusal = String(error); }
      assert(refusal.includes('Codex account refused') && refusal.includes(why), `host with every account banned, ${named || 'none'} named: ${refusal}`);
    }

    // --- 4. Snapshot read failure injection (observable) ---
    const corruptRead = verifyPodConfigSnapshotEnvelope('{not-json', configJson);
    assert(!corruptRead.ok && corruptRead.reason?.startsWith('snapshot-parse-error:'), `corrupt read must be observable, got ${JSON.stringify(corruptRead)}`);

    const tamperedObj = JSON.parse(envelopeJson) as Record<string, any>;
    tamperedObj.policy.routeOrder = ['default', 'alpha', 'beta'];
    const tamperedRead = verifyPodConfigSnapshotEnvelope(JSON.stringify(tamperedObj), configJson);
    assert(!tamperedRead.ok && tamperedRead.reason === 'snapshot-hash-mismatch', `tampered read must return snapshot-hash-mismatch, got ${JSON.stringify(tamperedRead)}`);

    const mismatchedKeysRead = verifyPodConfigSnapshotEnvelope(envelopeJson, emptySnap.configJson);
    assert(!mismatchedKeysRead.ok && mismatchedKeysRead.reason === 'snapshot-config-keys-mismatch', `mismatched keys read must return snapshot-config-keys-mismatch, got ${JSON.stringify(mismatchedKeysRead)}`);

    let missingReadCode = '';
    try {
      readFileSync(join(podCredsDir, 'nonexistent-config-snapshot.json'), 'utf8');
    } catch (error) {
      missingReadCode = (error as NodeJS.ErrnoException).code ?? 'ERR';
    }
    assertEqualJson(missingReadCode, 'ENOENT', 'missing snapshot file read throws ENOENT');

    // --- 5. Snapshot write failure injection (observable) ---
    hostEnv();
    writeFileSync(packPath, PACK_YAML);
    clearOverride({ by: 'OP', id: emptySkipDef.event.id, why: 'sim clear' }, ledgerPath);
    clearOverride({ by: 'OP', id: emptySkipAlpha.event.id, why: 'sim clear' }, ledgerPath);
    clearOverride({ by: 'OP', id: emptySkipBeta.event.id, why: 'sim clear' }, ledgerPath);
    clearOverride({ by: 'OP', id: emptyDenyCredits.event.id, why: 'sim clear' }, ledgerPath);
    resetAllCaches();

    const failLauncher = makeFakePodLauncherDeps(ctx.universeRoot, {
      failSecretWrite: 'simulated secret write failure: EACCES',
    });
    const writeFailSpawn = await podSelfImplementSpawn({
      kubectl: failLauncher.kubectl,
      pool: failLauncher.pool as never,
      sleep: async () => {},
      credentials: failLauncher.credentials,
      fallbackConfig: () => hostConfig,
      openGatewayConfig: () => hostConfig,
      budgetSnapshot: () => undefined,
      githubInstallation: () => null,
      lookupOpenPrByBranch: () => ({ status: 'not-found', reason: 'sim' }),
      env: {
        ...process.env,
        ELANOUS_STATE_DIR: hostStateDir,
        ELANOUS_STATE_DIR_SOURCE: 'derived',
        ELANOUS_RUN_ID: `sim-write-fail-${ctx.seed}`,
      },
    })({ feature: 'sim-write-fail', spaceId: `sim-write-fail-${ctx.seed}` }).done;

    assert(writeFailSpawn.exitCode === 1, `expected writeFailSpawn.exitCode === 1, got ${writeFailSpawn.exitCode}`);
    assertEqualJson(writeFailSpawn.error?.code, 'pod-secret', 'writeFailSpawn.error.code');
    assert(writeFailSpawn.error?.message.includes('simulated secret write failure: EACCES'), 'writeFailSpawn.error.message must carry write failure');
    assertEqualJson(failLauncher.getCapturedJobs(), 0, 'write failure must not create any Job');

    let fsWriteErrCode = '';
    try {
      writeFileSync(join(ctx.universeRoot, 'missing-dir', 'config-snapshot.json'), envelopeJson);
    } catch (error) {
      fsWriteErrCode = (error as NodeJS.ErrnoException).code ?? 'ERR';
    }
    assertEqualJson(fsWriteErrCode, 'ENOENT', 'snapshot fs write failure observable');

    // --- 6. Concurrent decision changes and snapshot creation preserve matching values + revisions ---
    hostEnv();
    writeFileSync(packPath, PACK_YAML);
    const aSkipDef = setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: 'sim state A skip default' }, ledgerPath);
    const aDemoteAlpha = setOverride({ by: 'OP', scope: 'openai-codex:alpha', action: 'demote', why: 'sim state A demote alpha' }, ledgerPath);
    assert('event' in aSkipDef && 'event' in aDemoteAlpha, 'state A overrides failed');
    resetAllCaches();
    const stateA = decidedPodAccountPolicy('pod-snapshot')!;
    assertEqualJson(stateA.routeOrder, ['beta', 'alpha'], 'concurrent stateA.routeOrder');
    assertEqualJson(stateA.rotateAtPercent, { default: 0, alpha: 95, beta: 80 }, 'concurrent stateA.rotateAtPercent');

    // Compute exact expected State B independently by setting B once and recording its revision, then resetting back to A
    const bSkipBeta = setOverride({ by: 'OP', scope: 'openai-codex:beta', action: 'skip', why: 'sim state B skip beta' }, ledgerPath);
    const bDenyBeta = setOverride({ by: 'OP', scope: 'openai-codex:beta:credits', action: 'credits_deny', why: 'sim state B deny beta credits' }, ledgerPath);
    assert('event' in bSkipBeta && 'event' in bDenyBeta, 'state B overrides failed');
    clearOverride({ by: 'OP', id: aSkipDef.event.id, why: 'sim state B clear default' }, ledgerPath);
    clearOverride({ by: 'OP', id: aDemoteAlpha.event.id, why: 'sim state B clear alpha' }, ledgerPath);
    resetAllCaches();
    const stateB = decidedPodAccountPolicy('pod-snapshot')!;
    assertEqualJson(stateB.routeOrder, ['default', 'alpha'], 'concurrent stateB.routeOrder');
    assertEqualJson(stateB.rotateAtPercent, { default: 60, alpha: 95, beta: 0 }, 'concurrent stateB.rotateAtPercent');

    // Reset back to State A by clearing stateB skip/deny and re-applying State A overrides
    clearOverride({ by: 'OP', id: bSkipBeta.event.id, why: 'reset to A' }, ledgerPath);
    clearOverride({ by: 'OP', id: bDenyBeta.event.id, why: 'reset to A' }, ledgerPath);
    const a2SkipDef = setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: 'sim state A2 skip default' }, ledgerPath);
    const a2DemoteAlpha = setOverride({ by: 'OP', scope: 'openai-codex:alpha', action: 'demote', why: 'sim state A2 demote alpha' }, ledgerPath);
    assert('event' in a2SkipDef && 'event' in a2DemoteAlpha, 'state A2 overrides failed');
    resetAllCaches();

    const concurrentSnapshots: Array<{ rev: string | null; order: readonly string[]; thresholds: Record<string, number>; skipped: readonly string[] }> = [];
    let tornCount = 0;

    const mutatorTask = async (): Promise<void> => {
      await Promise.resolve();
      clearOverride({ by: 'OP', id: a2SkipDef.event.id, why: 'concurrent B' }, ledgerPath);
      await Promise.resolve();
      clearOverride({ by: 'OP', id: a2DemoteAlpha.event.id, why: 'concurrent B' }, ledgerPath);
      await Promise.resolve();
      setOverride({ by: 'OP', scope: 'openai-codex:beta', action: 'skip', why: 'concurrent B' }, ledgerPath);
      setOverride({ by: 'OP', scope: 'openai-codex:beta:credits', action: 'credits_deny', why: 'concurrent B' }, ledgerPath);
    };

    const snapshotTask = async (iterations: number): Promise<void> => {
      for (let i = 0; i < iterations; i++) {
        const policy = decidedPodAccountPolicy('pod-snapshot');
        assert(policy, 'concurrent policy must be defined');
        const snap = buildPodConfigSnapshot(hostConfig, {
          steps: ['codex-rotate', 'grok'],
          overage: 'stop',
          worktreeAddTimeoutSec: 900,
          policyStamp: { revision: policy.revision, phase: policy.phase },
          accountPolicy: policy,
        });
        const check = verifyPodConfigSnapshotEnvelope(snap.envelopeJson, snap.configJson);
        assert(check.ok && check.policy, `concurrent snapshot ${i} failed verify: ${check.reason}`);
        const cfg = JSON.parse(snap.configJson) as {
          llm: { codexAccountOrder: string[]; codexAccountRotationThresholdPercentByAccount: Record<string, number> };
        };
        const rev = String(check.policy.revision ?? '');
        const order = check.policy.routeOrder as string[];
        const thresholds = check.policy.rotateAtPercent as Record<string, number>;
        const skipped = check.policy.skipped as string[];

        const keysMatch = JSON.stringify(cfg.llm.codexAccountOrder) === JSON.stringify(order)
          && JSON.stringify(cfg.llm.codexAccountRotationThresholdPercentByAccount) === JSON.stringify(thresholds);
        if (!keysMatch) tornCount++;

        if (rev === stateA.revision && skipped.includes('default') && skipped.length === 1) {
          if (JSON.stringify(order) !== JSON.stringify(stateA.routeOrder)
            || JSON.stringify(thresholds) !== JSON.stringify(stateA.rotateAtPercent)) {
            tornCount++;
          }
        }
        if (skipped.includes('beta') && !skipped.includes('default')) {
          if (rev !== stateB.revision
            || JSON.stringify(order) !== JSON.stringify(stateB.routeOrder)
            || JSON.stringify(thresholds) !== JSON.stringify(stateB.rotateAtPercent)) {
            tornCount++;
          }
        }
        concurrentSnapshots.push({ rev, order, thresholds, skipped });
        await Promise.resolve();
      }
    };

    await Promise.all([mutatorTask(), snapshotTask(8)]);
    assertEqualJson(tornCount, 0, 'concurrent snapshot tornCount must be 0');
    const postSettle = concurrentSnapshots.at(-1);
    assert(postSettle, 'at least one concurrent snapshot must be captured');
    assertEqualJson(postSettle.rev, stateB.revision, 'settled concurrent snapshot revision === stateB');
    assertEqualJson(postSettle.order, stateB.routeOrder, 'settled concurrent snapshot routeOrder === stateB');
    assertEqualJson(postSettle.thresholds, stateB.rotateAtPercent, 'settled concurrent snapshot rotateAtPercent === stateB');

    ctx.recorder.event('llm-policy-pod-snapshot-verified', {
      seed: ctx.seed,
      hostRevision,
      r2Revision,
      concurrentSnapshots: concurrentSnapshots.length,
      tornCount,
    });
    ctx.recorder.event('simkit.metric', {
      checks_passed: 6,
      concurrent_snapshots: concurrentSnapshots.length,
      torn_snapshots: tornCount,
    });
    return { ok: true };
  } finally {
    rmSync(join(ctx.universeRoot, 'host'), { recursive: true, force: true });
    rmSync(join(ctx.universeRoot, 'pod'), { recursive: true, force: true });
    rmSync(join(ctx.universeRoot, 'pod-restart'), { recursive: true, force: true });
    restoreDir();
    for (const [key, value] of savedEnv.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetAllCaches();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-POLICY-POD-SNAPSHOT',
    title: 'Pod snapshot envelope carries host decideLlmAccounts order/rotateAtPercent/skip-credits/revision and child rotation follows host demote/skip',
    devices: [],
    run,
  },
];
