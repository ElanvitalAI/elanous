import { createHash } from 'node:crypto';
import type { UserConfig } from '../../user-config/types.js';
import type { DecidedPodAccountPolicy } from '../../kit/resource-facts/llm-decide.js';

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };
/** `host-resource-facts` / `host-read-error` — CODEX-CREDIT-ACCOUNTS: the host's effective credit list came from its
 *  resource facts (or failed closed), not from its config — the Pod has no policy file, so the value is carried here. */
type SnapshotSource = 'host-effective' | 'runtime' | 'host-resource-facts' | 'host-read-error';
type Allowlist = { readonly [key: string]: true | 'numeric-record' | Allowlist };

const ROLE = { provider: true, tier: true, model: true, effort: true } as const;
/** Adding a setting requires naming its path here. Arbitrary host config never reaches a Pod. */
const POD_CONFIG_ALLOWLIST = {
  llm: {
    provider: true, model: true, streamIdleTimeoutMs: true,
    codexAccountRotation: true, codexAccountOrder: true,
    codexAccountRotationThresholdPercent: true,
    codexAccountRotationThresholdPercentByAccount: 'numeric-record',
    codexQuotaPolicy: true, codexCreditReserve: true, codexCreditAccounts: true,
    grokWeeklyCapPct: true, fallbackChain: true,
    zaiCodingPlan: { overage: true, maxConcurrent: true },
    openrouter: { fallbackModel: true },
  },
  roleLlm: { implement: ROLE, review: ROLE, research: ROLE, planning: ROLE, audit: ROLE, classify: ROLE },
  harness: { worktreeAddTimeoutSec: true, knowhowChildInjection: true, authorGrade: true,
    exposeGate: true, difficultyRouter: true, failureOracle: true, windowAccounts: true, routerMix: true, substrate: true, authorOnPod: true },
  tools: { selfImplement: { childInstanceMode: true, observeOnly: true, fabricDecompose: true,
    autoOpenPr: true } },
  loops: { orchestrator: { enabled: true, mode: true, trafficMode: true, idleRequest: true,
    finishGate: true, handToTaskAgent: true, degradationSignal: true, maxDelegatePerTick: true,
    dispatch: { podTarget: true, localLane: true } } },
} as const satisfies Allowlist;

function scalar(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items = value.map(scalar);
    return items.every((item) => item !== undefined) ? items as JsonValue[] : undefined;
  }
  return undefined;
}

function numericRecord(value: unknown): JsonObject | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: JsonObject = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const num = (value as Record<string, unknown>)[key];
    if (typeof num === 'number' && Number.isFinite(num)) out[key] = num;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function allowed(value: unknown, schema: true | 'numeric-record' | Allowlist): JsonValue | undefined {
  if (schema === true) return scalar(value);
  if (schema === 'numeric-record') return numericRecord(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: JsonObject = {};
  for (const key of Object.keys(schema).sort()) {
    const item = allowed((value as Record<string, unknown>)[key], schema[key]!);
    if (item !== undefined) out[key] = item;
  }
  return out;
}

function objectAt(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: JsonObject = {};
    for (const key of Object.keys(value).sort()) {
      const item = canonical(value[key]!);
      if (typeof item !== 'object' || item === null || Array.isArray(item) || Object.keys(item).length > 0) out[key] = item;
    }
    return out;
  }
  return value;
}

function sourcesOf(value: JsonValue, path: string, sources: Record<string, SnapshotSource>): void {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of Object.keys(value).sort()) sourcesOf(value[key]!, path ? `${path}.${key}` : key, sources);
  } else sources[path] = 'host-effective';
}

/** A Pod receives only these effective, non-credential settings. The envelope is evidence;
 * configJson is the plain config consumed by the child. Neither contains host credentials. */
export function buildPodConfigSnapshot(config: UserConfig, runtime: {
  steps: readonly string[];
  overage: 'stop' | 'balance' | 'openrouter';
  worktreeAddTimeoutSec: number;
  /** CODEX-CREDIT-ACCOUNTS — the host's EFFECTIVE credit allow list (resource facts ⊕ config · fail-closed on read error).
   *  When given it replaces the config value, so the child applies the same list as the host. */
  creditAccounts?: { readonly names: readonly string[] | undefined; readonly source: 'policy-pack' | 'resource-facts' | 'config' | 'absent' | 'read-error' };
  /** LLM-ACCOUNT-POLICY-YAML — the policy revision and phase the host decided with (evidence in the envelope; the Pod
   *  applies the effective values carried in `keys`, never a pack of its own). */
  policyStamp?: { readonly revision: string | null; readonly phase: string };
  /** LLM-POLICY-POD-SNAPSHOT — full decided host account policy (route order · rotateAtPercent · skipped · credits ·
   *  quotaPolicy + revision/phase). Applied directly into `keys.llm` and stamped into the envelope's `policy` section. */
  accountPolicy?: DecidedPodAccountPolicy;
}): {
  version: 1;
  keys: JsonObject & { llm: JsonObject; harness: JsonObject };
  sources: Record<string, SnapshotSource>;
  policy?: JsonObject;
  hash: string;
  envelopeJson: string;
  configJson: string;
  keyCount: number;
} {
  const host = config as unknown as Record<string, unknown>;
  const selected = objectAt(allowed(host, POD_CONFIG_ALLOWLIST));
  const tools = objectAt(selected.tools);
  const loops = objectAt(selected.loops);
  const keys = {
    harness: objectAt(selected.harness),
    llm: objectAt(selected.llm),
    loops: { orchestrator: objectAt(loops.orchestrator) },
    roleLlm: objectAt(selected.roleLlm),
    tools: { selfImplement: objectAt(tools.selfImplement) },
  };
  const rawDefault = objectAt(host.tools).selfImplement;
  const preference = objectAt(rawDefault).podChildDefault;
  if (preference === 'off' || preference === false) keys.tools.selfImplement.podChildDefault = 'off';
  else if (preference && typeof preference === 'object' && !Array.isArray(preference)) {
    const raw = preference as Record<string, unknown>;
    const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
    const model = typeof raw.model === 'string' ? raw.model.trim() : '';
    if (provider) keys.tools.selfImplement.podChildDefault = { provider, ...(model ? { model } : {}) };
  }
  keys.llm.fallbackChain = [...runtime.steps];
  const zai = objectAt(keys.llm.zaiCodingPlan);
  zai.overage = runtime.overage;
  keys.llm.zaiCodingPlan = zai;
  keys.harness.worktreeAddTimeoutSec = runtime.worktreeAddTimeoutSec;
  if (runtime.creditAccounts) {
    if (runtime.creditAccounts.names === undefined) delete keys.llm.codexCreditAccounts;
    else keys.llm.codexCreditAccounts = [...runtime.creditAccounts.names];
  }
  const ap = runtime.accountPolicy;
  let sortedThresholds: JsonObject | undefined;
  if (ap) {
    keys.llm.codexAccountOrder = [...ap.routeOrder];
    sortedThresholds = {};
    for (const acct of Object.keys(ap.rotateAtPercent).sort()) {
      const pct = ap.rotateAtPercent[acct];
      if (typeof pct === 'number' && Number.isFinite(pct)) sortedThresholds[acct] = pct;
    }
    if (Object.keys(sortedThresholds).length > 0) {
      keys.llm.codexAccountRotationThresholdPercentByAccount = sortedThresholds;
    }
    keys.llm.codexQuotaPolicy = ap.quotaPolicy;
    if (!runtime.creditAccounts || runtime.creditAccounts.source !== 'read-error') {
      keys.llm.codexCreditAccounts = [...ap.creditAccounts];
    }
  }
  const canonicalKeys = canonical(keys) as JsonObject & { llm: JsonObject; harness: JsonObject };
  const sources: Record<string, SnapshotSource> = {};
  sourcesOf(canonicalKeys, '', sources);
  sources['llm.fallbackChain'] = 'runtime';
  sources['llm.zaiCodingPlan.overage'] = 'runtime';
  sources['harness.worktreeAddTimeoutSec'] = 'runtime';
  if (runtime.creditAccounts?.names !== undefined) {
    sources['llm.codexCreditAccounts'] = runtime.creditAccounts.source === 'resource-facts' || runtime.creditAccounts.source === 'policy-pack' ? 'host-resource-facts'
      : runtime.creditAccounts.source === 'read-error' ? 'host-read-error' : 'host-effective';
  }
  if (ap) {
    sources['llm.codexAccountOrder'] = 'host-resource-facts';
    sources['llm.codexQuotaPolicy'] = 'host-resource-facts';
    if (!runtime.creditAccounts || runtime.creditAccounts.source !== 'read-error') {
      sources['llm.codexCreditAccounts'] = 'host-resource-facts';
    }
    if (sortedThresholds) {
      for (const acct of Object.keys(sortedThresholds)) {
        sources[`llm.codexAccountRotationThresholdPercentByAccount.${acct}`] = 'host-resource-facts';
      }
    }
  }
  const version = 1 as const;
  const policyBlock: JsonObject | undefined = ap
    ? {
      pack: 'llm-accounts',
      revision: ap.revision,
      phase: ap.phase,
      routeOrder: [...ap.routeOrder],
      rotateAtPercent: sortedThresholds ?? {},
      skipped: [...ap.skipped],
      creditAccounts: [...ap.creditAccounts],
      quotaPolicy: ap.quotaPolicy,
    }
    : runtime.policyStamp
      ? { pack: 'llm-accounts', revision: runtime.policyStamp.revision, phase: runtime.policyStamp.phase }
      : undefined;
  const body = { version, keys: canonicalKeys, sources, ...(policyBlock ? { policy: policyBlock } : {}) };
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  return { ...body, hash, envelopeJson: JSON.stringify({ ...body, hash }), configJson: JSON.stringify(canonicalKeys), keyCount: Object.keys(sources).length };
}

/** Verify a Pod config snapshot envelope's SHA-256 digest and parity with `llm-fallback-config.json`. */
export function verifyPodConfigSnapshotEnvelope(
  envelopeJson: string,
  configJson: string,
): { readonly ok: boolean; readonly reason?: string; readonly policy?: JsonObject } {
  try {
    const e = JSON.parse(envelopeJson) as { version?: unknown; keys?: unknown; sources?: unknown; policy?: JsonObject; hash?: unknown };
    const c = JSON.parse(configJson) as unknown;
    const body = { version: e.version, keys: e.keys, sources: e.sources, ...(e.policy ? { policy: e.policy } : {}) };
    const computed = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    if (computed !== e.hash) return { ok: false, reason: 'snapshot-hash-mismatch' };
    if (JSON.stringify(c) !== JSON.stringify(e.keys)) return { ok: false, reason: 'snapshot-config-keys-mismatch' };
    return { ok: true, ...(e.policy ? { policy: e.policy } : {}) };
  } catch (err) {
    return { ok: false, reason: `snapshot-parse-error:${String(err)}` };
  }
}
