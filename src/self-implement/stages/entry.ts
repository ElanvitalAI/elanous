import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { podChildProviderRefusal } from '../../task-orchestrator/surfaces/pod-child-providers.js';
import type { Stage, StageExit, StageInput, StageOutput } from './envelope.js';

export type EntrySubstrate = 'local' | 'pod';

export interface SiStageEntryPolicy {
  readonly version: number;
  readonly allowedSubstrates: readonly EntrySubstrate[];
  readonly podClusterEnvVars: readonly string[];
  readonly podProviderEnvVars: readonly string[];
  readonly missingPodCredentialsExit: StageExit;
  readonly unsupportedPodProviderExit: StageExit;
}

export interface EntryStageAsk {
  readonly goal: string;
  readonly substrate?: EntrySubstrate;
  readonly podPool?: string | null;
  readonly childLlmProvider?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Test/runtime seam indicating whether Kubernetes/Pod cluster credentials are present. */
  readonly hasClusterAuth?: boolean;
  /** Test/runtime seam indicating whether a child LLM provider credential is present for Pod execution. */
  readonly hasProviderCredential?: boolean;
  readonly policy?: SiStageEntryPolicy;
}

export type EntryStageReasonCode =
  | 'ready-local'
  | 'ready-pod'
  | 'empty-goal'
  | 'invalid-substrate'
  | 'pod-credentials-missing'
  | 'pod-provider-unsupported';

export interface EntryStageResult {
  readonly accepted: boolean;
  readonly substrate: EntrySubstrate;
  readonly pool: string | null;
  readonly reasonCode: EntryStageReasonCode;
  readonly message: string;
  readonly missingRequirements: readonly string[];
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/si-stage-entry.yaml',
);

const VALID_EXITS: ReadonlySet<string> = new Set(['done', 'rework', 'needs-human', 'failed']);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyStrings(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`si-stage-entry policy invalid ${field}`);
  }
  return Object.freeze(value.map((v) => v.trim()));
}

export function parseSiStageEntryPolicy(raw: unknown): SiStageEntryPolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0
    || typeof doc.missing_pod_credentials_exit !== 'string' || !VALID_EXITS.has(doc.missing_pod_credentials_exit)
    || typeof doc.unsupported_pod_provider_exit !== 'string' || !VALID_EXITS.has(doc.unsupported_pod_provider_exit)
  ) {
    throw new Error('si-stage-entry policy invalid');
  }
  const substrates = asNonEmptyStrings(doc.allowed_substrates, 'allowed_substrates');
  for (const s of substrates) {
    if (s !== 'local' && s !== 'pod') {
      throw new Error(`si-stage-entry policy unsupported substrate: ${s}`);
    }
  }
  return Object.freeze({
    version: doc.version,
    allowedSubstrates: Object.freeze(substrates as readonly EntrySubstrate[]),
    podClusterEnvVars: asNonEmptyStrings(doc.pod_cluster_env_vars, 'pod_cluster_env_vars'),
    podProviderEnvVars: asNonEmptyStrings(doc.pod_provider_env_vars, 'pod_provider_env_vars'),
    missingPodCredentialsExit: doc.missing_pod_credentials_exit as StageExit,
    unsupportedPodProviderExit: doc.unsupported_pod_provider_exit as StageExit,
  });
}

let cachedPolicy: SiStageEntryPolicy | undefined;

export function loadSiStageEntryPolicy(policyPath: string = DEFAULT_POLICY_PATH): SiStageEntryPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseSiStageEntryPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

function hasAnyEnv(
  env: Readonly<Record<string, string | undefined>>,
  keys: readonly string[],
): boolean {
  return keys.some((key) => typeof env[key] === 'string' && env[key]!.trim().length > 0);
}

/**
 * W4 4a entry stage (`SI-STAGE-ENTRY`):
 * Validates goal presence, substrate selection, Pod provider compatibility, and
 * Pod credentials before launching the pipeline. `--substrate pod` without valid
 * credentials or with an unsupported provider fails closed to `needs-human`.
 */
export const runEntryStage: Stage<EntryStageAsk, EntryStageResult> = async (
  input: StageInput<EntryStageAsk>,
): Promise<StageOutput<EntryStageResult>> => {
  const { ask } = input;
  const policy = ask.policy ?? loadSiStageEntryPolicy();
  const substrate: EntrySubstrate = ask.substrate ?? 'local';
  const pool = ask.podPool?.trim() || null;

  if (!policy.allowedSubstrates.includes(substrate)) {
    const result: EntryStageResult = {
      accepted: false,
      substrate: 'local',
      pool,
      reasonCode: 'invalid-substrate',
      message: `unsupported substrate '${String(ask.substrate)}'`,
      missingRequirements: ['substrate'],
    };
    debug.log('si.stage.entry', 'invalid-substrate', { substrate: ask.substrate });
    return { exit: 'failed', outcome: 'invalid-substrate', result, evidence: { reasonCode: result.reasonCode }, patch: [] };
  }

  if (!ask.goal || !ask.goal.trim()) {
    const result: EntryStageResult = {
      accepted: false,
      substrate,
      pool,
      reasonCode: 'empty-goal',
      message: 'entry stage requires a non-empty goal',
      missingRequirements: ['goal'],
    };
    debug.log('si.stage.entry', 'empty-goal', { substrate });
    return { exit: 'failed', outcome: 'empty-goal', result, evidence: { reasonCode: result.reasonCode }, patch: [] };
  }

  if (substrate === 'pod') {
    const providerRefusal = podChildProviderRefusal(ask.childLlmProvider);
    if (providerRefusal) {
      const result: EntryStageResult = {
        accepted: false,
        substrate,
        pool,
        reasonCode: 'pod-provider-unsupported',
        message: providerRefusal,
        missingRequirements: ['pod-supported-provider'],
      };
      debug.log('si.stage.entry', 'pod-provider-unsupported', {
        substrate,
        provider: ask.childLlmProvider ?? null,
      });
      return {
        exit: policy.unsupportedPodProviderExit,
        outcome: 'pod-provider-unsupported',
        result,
        evidence: { reasonCode: result.reasonCode, provider: ask.childLlmProvider ?? null },
        patch: [],
      };
    }

    const env = ask.env ?? {};
    const clusterOk = ask.hasClusterAuth ?? hasAnyEnv(env, policy.podClusterEnvVars);
    const providerCredOk = ask.hasProviderCredential ?? hasAnyEnv(env, policy.podProviderEnvVars);
    const missing: string[] = [];
    if (!clusterOk) missing.push(`cluster-auth(${policy.podClusterEnvVars.join('|')})`);
    if (!providerCredOk) missing.push(`provider-credential(${policy.podProviderEnvVars.join('|')})`);

    if (missing.length > 0) {
      const result: EntryStageResult = {
        accepted: false,
        substrate,
        pool,
        reasonCode: 'pod-credentials-missing',
        message: `--substrate pod requires credentials before launch: missing ${missing.join(', ')}`,
        missingRequirements: Object.freeze(missing),
      };
      debug.log('si.stage.entry', 'pod-credentials-missing', {
        substrate,
        pool,
        missingRequirements: missing,
      });
      return {
        exit: policy.missingPodCredentialsExit,
        outcome: 'pod-credentials-missing',
        result,
        evidence: { reasonCode: result.reasonCode, missingRequirements: missing },
        patch: [],
      };
    }

    const result: EntryStageResult = {
      accepted: true,
      substrate,
      pool,
      reasonCode: 'ready-pod',
      message: `pod entry ready${pool ? ` (pool=${pool})` : ''}`,
      missingRequirements: [],
    };
    debug.log('si.stage.entry', 'ready-pod', { substrate, pool });
    return {
      exit: 'done',
      outcome: 'ready-pod',
      result,
      evidence: { reasonCode: result.reasonCode, substrate, pool },
      patch: [],
    };
  }

  const result: EntryStageResult = {
    accepted: true,
    substrate: 'local',
    pool: null,
    reasonCode: 'ready-local',
    message: 'local entry ready',
    missingRequirements: [],
  };
  debug.log('si.stage.entry', 'ready-local', { substrate: 'local' });
  return {
    exit: 'done',
    outcome: 'ready-local',
    result,
    evidence: { reasonCode: result.reasonCode, substrate: 'local' },
    patch: [],
  };
};
