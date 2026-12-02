/**
 * PLUGIN-READINESS-STATUS (0.4.12 P1) — Installed plugin readiness checklist & status evaluator.
 *
 * Produces a public, secret-free readiness table per plugin:
 *   installed · keysPresent (names only) · keyValidationPassed · quotaBalance ·
 *   creditsAvailable · keylessDegraded · status (ready | degraded | blocked) · remainingStep.
 *
 * Unmeasured signals are preserved as `null` (never fabricated as `false`).
 * Runtime signals are recorded atomically via `recordPluginReadinessSignal` (exposed on Nexus
 * `POST /v1/plugins/readiness/:name/signals`) and stale key-validation verdicts are invalidated
 * automatically whenever the plugin's credential file mtime changes.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { credentialStatus } from './plugin-credentials.js';
import { listInstalledPlugins, type InstalledPlugin } from './plugin-install.js';

export type PluginReadinessState = 'ready' | 'degraded' | 'blocked';

export interface PluginReadinessPolicy {
  readonly policyId: string;
  readonly neverExposeSecretValues: boolean;
  readonly allowKeylessDegraded: boolean;
  readonly allowCreditEditionFallback: boolean;
  readonly requireValidationForReadyWhenMeasured: boolean;
  readonly blockWhenQuotaExhaustedWithoutFallback: boolean;
  readonly statuses: readonly PluginReadinessState[];
}

export const PLUGIN_READINESS_POLICY_PATH = resolve(
  import.meta.dir,
  '../../..',
  'graphs/policies/plugin-readiness-status.yaml',
);

const DEFAULT_FALLBACK_POLICY: PluginReadinessPolicy = {
  policyId: 'plugin-readiness-status',
  neverExposeSecretValues: true,
  allowKeylessDegraded: true,
  allowCreditEditionFallback: true,
  requireValidationForReadyWhenMeasured: true,
  blockWhenQuotaExhaustedWithoutFallback: true,
  statuses: ['ready', 'degraded', 'blocked'],
};

let cachedDefaultPolicy: PluginReadinessPolicy | null = null;

function isReadinessState(value: unknown): value is PluginReadinessState {
  return value === 'ready' || value === 'degraded' || value === 'blocked';
}

export function loadPluginReadinessPolicy(
  policyPath = PLUGIN_READINESS_POLICY_PATH,
): PluginReadinessPolicy {
  const isDefaultPath = policyPath === PLUGIN_READINESS_POLICY_PATH;
  if (isDefaultPath && cachedDefaultPolicy) return cachedDefaultPolicy;
  if (!existsSync(policyPath)) {
    if (isDefaultPath) {
      cachedDefaultPolicy = DEFAULT_FALLBACK_POLICY;
      return DEFAULT_FALLBACK_POLICY;
    }
    throw new Error(`plugin-readiness-status policy missing: ${policyPath}`);
  }
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    policy_id?: unknown;
    rules?: Record<string, unknown>;
  } | null;
  if (!raw || typeof raw !== 'object' || !raw.rules || typeof raw.rules !== 'object') {
    throw new Error(`plugin-readiness-status policy invalid: ${policyPath}`);
  }
  const rules = raw.rules;
  const bool = (key: string): boolean => rules[key] === true;
  const parsedStatuses = Array.isArray(rules.statuses)
    ? rules.statuses.filter(isReadinessState)
    : [];
  const statuses: readonly PluginReadinessState[] = parsedStatuses.length > 0
    ? parsedStatuses
    : DEFAULT_FALLBACK_POLICY.statuses;
  const loaded: PluginReadinessPolicy = {
    policyId: typeof raw.policy_id === 'string' ? raw.policy_id : 'plugin-readiness-status',
    neverExposeSecretValues: bool('never_expose_secret_values'),
    allowKeylessDegraded: bool('allow_keyless_degraded'),
    allowCreditEditionFallback: bool('allow_credit_edition_fallback'),
    requireValidationForReadyWhenMeasured: bool('require_validation_for_ready_when_measured'),
    blockWhenQuotaExhaustedWithoutFallback: bool('block_when_quota_exhausted_without_fallback'),
    statuses,
  };
  if (isDefaultPath) cachedDefaultPolicy = loaded;
  return loaded;
}

export interface PluginQuotaBalance {
  readonly remainingPercent: number | null;
  readonly balanceLabel: string | null;
  /** `null` when quota has not been measured; never fabricated as `false`. */
  readonly exhausted: boolean | null;
}

export interface PluginReadinessSignals {
  /** Measured key validation verdict (true = verified, false = failed, null/undefined = not yet probed). */
  readonly keyValidationPassed?: boolean | null;
  /** Measured quota / balance reading. */
  readonly quotaBalance?: Partial<PluginQuotaBalance>;
  /** Whether Elanous credit-edition route is available (null/undefined = unmeasured). */
  readonly creditsAvailable?: boolean | null;
  /** Whether this plugin supports keyless degraded operation (null/undefined = unmeasured). */
  readonly keylessSupported?: boolean | null;
  /** ISO timestamp when this signal snapshot was recorded. */
  readonly updatedAt?: string;
  /** Credential file mtimeMs observed when this signal was recorded (invalidates stale keyValidationPassed on key change). */
  readonly credentialMtimeMs?: number | null;
}

export interface PluginReadinessEntry {
  readonly pluginName: string;
  readonly installed: boolean;
  /** Key names ONLY — values are never exposed. */
  readonly keysPresent: readonly string[];
  readonly missingKeys: readonly string[];
  readonly keyValidationPassed: boolean | null;
  readonly quotaBalance: PluginQuotaBalance;
  /** `null` when credit availability is unmeasured. */
  readonly creditsAvailable: boolean | null;
  readonly keylessDegraded: boolean;
  readonly status: PluginReadinessState;
  readonly remainingStep: string;
}

export interface PluginReadinessSummary {
  readonly ready: number;
  readonly degraded: number;
  readonly blocked: number;
  readonly total: number;
}

export interface PluginReadinessSnapshot {
  readonly policyId: string;
  readonly summary: PluginReadinessSummary;
  readonly plugins: readonly PluginReadinessEntry[];
}

export interface EvaluatePluginReadinessOptions {
  readonly root?: string;
  readonly signals?: PluginReadinessSignals;
  readonly policy?: PluginReadinessPolicy;
  /** Optional pre-fetched installed plugin map to avoid repeated directory scans. */
  readonly installedByName?: ReadonlyMap<string, InstalledPlugin>;
  /** Optional pre-loaded live signals file map (`<root>/plugins/readiness-signals.json`). */
  readonly liveSignalsByPlugin?: Readonly<Record<string, PluginReadinessSignals>>;
}

export function pluginReadinessSignalsPath(root = elanousStateRoot()): string {
  return join(root, 'plugins', 'readiness-signals.json');
}

function readCredentialMtimeMs(pluginName: string, root: string): number | null {
  const path = join(root, 'plugins', 'credentials', `${pluginName}.json`);
  if (!existsSync(path)) return null;
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** Read persisted runtime readiness signals (`<root>/plugins/readiness-signals.json`) when available. */
export function loadPersistedPluginReadinessSignals(
  root = elanousStateRoot(),
): Readonly<Record<string, PluginReadinessSignals>> {
  const path = pluginReadinessSignalsPath(root);
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw as Record<string, PluginReadinessSignals>;
  } catch {
    return {};
  }
}

/**
 * Atomically record measured readiness signals for `pluginName` into `<root>/plugins/readiness-signals.json`.
 * Captures the plugin's current credential file mtimeMs so subsequent credential updates automatically
 * invalidate stale `keyValidationPassed` readings.
 */
export function recordPluginReadinessSignal(
  pluginName: string,
  signal: Omit<PluginReadinessSignals, 'updatedAt' | 'credentialMtimeMs'>,
  root = elanousStateRoot(),
): PluginReadinessSignals {
  const path = pluginReadinessSignalsPath(root);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const existing = { ...loadPersistedPluginReadinessSignals(root) };
  const prior = existing[pluginName];
  const merged: PluginReadinessSignals = {
    ...(prior ?? {}),
    ...signal,
    ...(prior?.quotaBalance || signal.quotaBalance
      ? { quotaBalance: { ...(prior?.quotaBalance ?? {}), ...(signal.quotaBalance ?? {}) } }
      : {}),
    updatedAt: new Date().toISOString(),
    credentialMtimeMs: readCredentialMtimeMs(pluginName, root),
  };
  existing[pluginName] = merged;
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(existing, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
  return merged;
}

function readManifestReadinessHints(pluginDir: string): Pick<PluginReadinessSignals, 'keylessSupported'> {
  const manifestPath = join(pluginDir, 'plugin.json');
  if (!existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      extensions?: Record<string, Record<string, unknown>>;
    };
    const ext = parsed.extensions?.['ai.elanous'];
    if (!ext || typeof ext !== 'object') return {};
    // Only structural keyless capability comes from manifest; credit availability must be measured at runtime.
    return {
      ...(typeof ext.keylessSupported === 'boolean' ? { keylessSupported: ext.keylessSupported } : {}),
    };
  } catch {
    return {};
  }
}

function normalizeQuota(input?: Partial<PluginQuotaBalance>): PluginQuotaBalance {
  const pct = typeof input?.remainingPercent === 'number' && Number.isFinite(input.remainingPercent)
    ? input.remainingPercent
    : null;
  const label = typeof input?.balanceLabel === 'string' && input.balanceLabel.trim()
    ? input.balanceLabel.trim()
    : null;
  const exhausted: boolean | null = typeof input?.exhausted === 'boolean'
    ? input.exhausted
    : pct !== null
      ? pct <= 0
      : null;
  return { remainingPercent: pct, balanceLabel: label, exhausted };
}

function clampAllowedStatus(
  candidate: PluginReadinessState,
  policy: PluginReadinessPolicy,
): PluginReadinessState {
  if (policy.statuses.includes(candidate)) return candidate;
  return 'blocked';
}

/** Evaluate readiness status for a single plugin without ever reading or exposing secret values. */
export function evaluatePluginReadiness(
  pluginName: string,
  opts: EvaluatePluginReadinessOptions = {},
): PluginReadinessEntry {
  const policy = opts.policy ?? loadPluginReadinessPolicy();
  if (!policy.neverExposeSecretValues) {
    throw new Error('plugin-readiness-status policy must keep never_expose_secret_values=true');
  }
  const root = opts.root ?? elanousStateRoot();
  const installed = opts.installedByName
    ? opts.installedByName.get(pluginName)
    : listInstalledPlugins(root).find((p) => p.name === pluginName);
  const rawPersisted = (opts.liveSignalsByPlugin ?? loadPersistedPluginReadinessSignals(root))[pluginName];
  const currentCredMtime = readCredentialMtimeMs(pluginName, root);
  const persistedStale = rawPersisted !== undefined
    && rawPersisted.credentialMtimeMs !== undefined
    && rawPersisted.credentialMtimeMs !== currentCredMtime;
  const persisted = rawPersisted && persistedStale
    ? { ...rawPersisted, keyValidationPassed: null }
    : rawPersisted;
  const manifestHints = installed ? readManifestReadinessHints(installed.path) : {};
  const signals: PluginReadinessSignals = {
    ...manifestHints,
    ...(persisted ?? {}),
    ...(opts.signals ?? {}),
    ...(persisted?.quotaBalance || opts.signals?.quotaBalance
      ? { quotaBalance: { ...(persisted?.quotaBalance ?? {}), ...(opts.signals?.quotaBalance ?? {}) } }
      : {}),
  };

  const quotaBalance = normalizeQuota(signals.quotaBalance);
  const creditsAvailable: boolean | null = typeof signals.creditsAvailable === 'boolean'
    ? signals.creditsAvailable
    : null;
  const keylessSupported = signals.keylessSupported === true;

  if (!installed) {
    return {
      pluginName,
      installed: false,
      keysPresent: [],
      missingKeys: [],
      keyValidationPassed: null,
      quotaBalance,
      creditsAvailable,
      keylessDegraded: false,
      status: clampAllowedStatus('blocked', policy),
      remainingStep: `Install plugin ${pluginName} before configuring keys`,
    };
  }

  const cred = credentialStatus(pluginName, root);
  const keysPresent = cred.fields.filter((f) => f.set).map((f) => f.name);
  const missingKeys = cred.fields.filter((f) => !f.set).map((f) => f.name);
  const keyValidationPassed = signals.keyValidationPassed === undefined ? null : signals.keyValidationPassed;

  const validationFailed = policy.requireValidationForReadyWhenMeasured && keyValidationPassed === false;
  const quotaBlocked = policy.blockWhenQuotaExhaustedWithoutFallback && quotaBalance.exhausted === true;
  const keysReady = missingKeys.length === 0 && !validationFailed && !quotaBlocked;

  if (keysReady) {
    return {
      pluginName,
      installed: true,
      keysPresent,
      missingKeys,
      keyValidationPassed,
      quotaBalance,
      creditsAvailable,
      keylessDegraded: false,
      status: clampAllowedStatus('ready', policy),
      remainingStep: 'Ready to run',
    };
  }

  if (policy.allowCreditEditionFallback && creditsAvailable === true) {
    return {
      pluginName,
      installed: true,
      keysPresent,
      missingKeys,
      keyValidationPassed,
      quotaBalance,
      creditsAvailable: true,
      keylessDegraded: false,
      status: clampAllowedStatus('ready', policy),
      remainingStep: 'Ready via credit edition (optional BYOK key not required)',
    };
  }

  const blocker = validationFailed
    ? `Re-validate invalid key for ${pluginName}`
    : quotaBlocked
      ? `Top up quota or enable credits for ${pluginName}`
      : `Configure missing key(s): ${missingKeys.join(', ')}`;

  if (policy.allowKeylessDegraded && keylessSupported) {
    return {
      pluginName,
      installed: true,
      keysPresent,
      missingKeys,
      keyValidationPassed,
      quotaBalance,
      creditsAvailable,
      keylessDegraded: true,
      status: clampAllowedStatus('degraded', policy),
      remainingStep: `Running in keyless degraded mode — ${blocker}`,
    };
  }

  return {
    pluginName,
    installed: true,
    keysPresent,
    missingKeys,
    keyValidationPassed,
    quotaBalance,
    creditsAvailable,
    keylessDegraded: false,
    status: clampAllowedStatus('blocked', policy),
    remainingStep: blocker,
  };
}

/** Build the complete readiness snapshot across installed (and optional extra) plugins. */
export function listPluginReadinessStatuses(opts: {
  readonly root?: string;
  readonly extraPluginNames?: readonly string[];
  readonly signalsByPlugin?: Readonly<Record<string, PluginReadinessSignals>>;
  readonly policy?: PluginReadinessPolicy;
} = {}): PluginReadinessSnapshot {
  const policy = opts.policy ?? loadPluginReadinessPolicy();
  const root = opts.root ?? elanousStateRoot();
  const installedList = listInstalledPlugins(root);
  const installedByName = new Map<string, InstalledPlugin>(installedList.map((p) => [p.name, p]));
  const liveSignalsByPlugin = loadPersistedPluginReadinessSignals(root);
  const names = new Set<string>(installedByName.keys());
  for (const extra of opts.extraPluginNames ?? []) {
    if (extra.trim()) names.add(extra.trim());
  }
  const plugins = [...names]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => evaluatePluginReadiness(name, {
      root,
      policy,
      installedByName,
      liveSignalsByPlugin,
      signals: opts.signalsByPlugin?.[name],
    }));

  const summary: PluginReadinessSummary = {
    ready: plugins.filter((p) => p.status === 'ready').length,
    degraded: plugins.filter((p) => p.status === 'degraded').length,
    blocked: plugins.filter((p) => p.status === 'blocked').length,
    total: plugins.length,
  };
  return {
    policyId: policy.policyId,
    summary,
    plugins,
  };
}
