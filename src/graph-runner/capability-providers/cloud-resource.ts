import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract,
  type GraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry,
} from '../capabilities.js';
import type { InProcessHandlerContext, InProcessHandlerResult } from '../in-process-registry.js';

export const CLOUD_RESOURCE_EXECUTE_CONTRACT_ID = 'cloud-resource.execute@1' as const;

export interface CloudResourcePolicy {
  readonly version: number;
  readonly allowedActions: readonly string[];
  readonly forbiddenActions: readonly string[];
  readonly supportedProviders: readonly string[];
  readonly defaultTtlStopMinutes: number;
  readonly maxTtlStopMinutes: number;
  readonly maxMonthlyUsdWithoutHitl: number;
}

export interface CloudResourceExecuteRequest {
  readonly provider: string;
  readonly action: string;
  readonly resourceId: string;
  readonly zone?: string;
  readonly estimatedMonthlyUsd?: number;
  readonly hitlApprovalId?: string;
  readonly ttlStopMinutes?: number;
  readonly dryRun?: boolean;
}

export interface CloudResourceActuatorResult {
  readonly ok: boolean;
  readonly operationId?: string;
  readonly state?: string;
  readonly errorCode?: string;
  readonly error?: string;
}

export type CloudResourceActuator = (
  request: Required<Pick<CloudResourceExecuteRequest, 'provider' | 'action' | 'resourceId' | 'ttlStopMinutes'>> & {
    readonly zone?: string;
    readonly hitlApprovalId?: string;
  },
) => Promise<CloudResourceActuatorResult> | CloudResourceActuatorResult;

export interface CloudResourceProviderOptions {
  readonly id?: string;
  readonly actuator?: CloudResourceActuator;
  readonly policy?: CloudResourcePolicy;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/cap-provider-cloud-resource.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asStringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`cap-provider-cloud-resource policy invalid ${field}`);
  }
  return Object.freeze(value.map((v) => v.trim().toLowerCase()));
}

export function parseCloudResourcePolicy(raw: unknown): CloudResourcePolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0
    || typeof doc.default_ttl_stop_minutes !== 'number' || !Number.isInteger(doc.default_ttl_stop_minutes) || doc.default_ttl_stop_minutes <= 0
    || typeof doc.max_ttl_stop_minutes !== 'number' || !Number.isInteger(doc.max_ttl_stop_minutes) || doc.max_ttl_stop_minutes < doc.default_ttl_stop_minutes
    || typeof doc.max_monthly_usd_without_hitl !== 'number' || !Number.isFinite(doc.max_monthly_usd_without_hitl) || doc.max_monthly_usd_without_hitl < 0
  ) {
    throw new Error('cap-provider-cloud-resource policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    allowedActions: asStringList(doc.allowed_actions, 'allowed_actions'),
    forbiddenActions: asStringList(doc.forbidden_actions, 'forbidden_actions'),
    supportedProviders: asStringList(doc.supported_providers, 'supported_providers'),
    defaultTtlStopMinutes: doc.default_ttl_stop_minutes,
    maxTtlStopMinutes: doc.max_ttl_stop_minutes,
    maxMonthlyUsdWithoutHitl: doc.max_monthly_usd_without_hitl,
  });
}

let cachedPolicy: CloudResourcePolicy | undefined;

export function loadCloudResourcePolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): CloudResourcePolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseCloudResourcePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

export const CLOUD_RESOURCE_EXECUTE_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
  input: {
    type: 'object',
    required: ['provider', 'action', 'resourceId'],
    properties: {
      provider: { type: 'string' },
      action: { type: 'string' },
      resourceId: { type: 'string' },
      zone: { type: 'string' },
      estimatedMonthlyUsd: { type: 'number' },
      hitlApprovalId: { type: 'string' },
      ttlStopMinutes: { type: 'number' },
      dryRun: { type: 'boolean' },
    },
  },
  output: {
    type: 'object',
    properties: {
      executed: { type: 'boolean' },
      dryRun: { type: 'boolean' },
      provider: { type: 'string' },
      action: { type: 'string' },
      resourceId: { type: 'string' },
      ttlStopMinutes: { type: 'number' },
      operationId: { type: 'string' },
      state: { type: 'string' },
      errorCode: { type: 'string' },
    },
  },
  guarantees: {
    sourceAttribution: true,
  },
});

export function registerCloudResourceExecuteContract(registry: GraphCapabilityRegistry): GraphCapabilityRegistry {
  return registerGraphCapabilityContract(registry, CLOUD_RESOURCE_EXECUTE_CONTRACT);
}

function failResult(code: string, message: string, source: string): InProcessHandlerResult {
  return {
    ok: false,
    outcome: 'failed',
    error: `${code}: ${message}`,
    result: { executed: false, errorCode: code },
    evidence: { source, errorCode: code },
  };
}

function extractRequest(context: InProcessHandlerContext): CloudResourceExecuteRequest {
  const nodeInput = asRecord(context.nodeInput) ?? {};
  const runInput = asRecord(context.input) ?? {};
  const merged = { ...runInput, ...nodeInput };
  return {
    provider: typeof merged.provider === 'string' ? merged.provider.trim().toLowerCase() : '',
    action: typeof merged.action === 'string' ? merged.action.trim().toLowerCase() : '',
    resourceId: typeof merged.resourceId === 'string' ? merged.resourceId.trim() : '',
    ...(typeof merged.zone === 'string' && merged.zone.trim() ? { zone: merged.zone.trim() } : {}),
    ...(typeof merged.estimatedMonthlyUsd === 'number' ? { estimatedMonthlyUsd: merged.estimatedMonthlyUsd } : {}),
    ...(typeof merged.hitlApprovalId === 'string' && merged.hitlApprovalId.trim() ? { hitlApprovalId: merged.hitlApprovalId.trim() } : {}),
    ...(typeof merged.ttlStopMinutes === 'number' ? { ttlStopMinutes: merged.ttlStopMinutes } : {}),
    ...(merged.dryRun === true ? { dryRun: true } : {}),
  };
}

export function createCloudResourceExecuteProviderDeclaration(
  options: CloudResourceProviderOptions = {},
): GraphCapabilityProviderDeclaration {
  const policy = options.policy ?? loadCloudResourcePolicy();
  const id = options.id ?? 'cloud-resource-executor';

  return {
    id,
    provides: [CLOUD_RESOURCE_EXECUTE_CONTRACT_ID],
    tier: 'byok',
    guarantees: {
      sourceAttribution: true,
    },
    preserveFailureCodes: [
      'ACTION_FORBIDDEN',
      'APPROVAL_REQUIRED',
      'COST_UNKNOWN',
      'TTL_EXCEEDED',
      'PROVIDER_UNAVAILABLE',
      'EXECUTION_FAILED',
    ],
    invoke: async (context: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
      const req = extractRequest(context);
      const source = `cloud-resource:${req.provider || 'unspecified'}`;

      if (!req.provider || !policy.supportedProviders.includes(req.provider)) {
        return failResult('PROVIDER_UNAVAILABLE', `unsupported cloud provider '${req.provider}'`, source);
      }
      if (!req.resourceId) {
        return failResult('EXECUTION_FAILED', 'resourceId is required', source);
      }
      if (!req.action || policy.forbiddenActions.includes(req.action) || !policy.allowedActions.includes(req.action)) {
        return failResult('ACTION_FORBIDDEN', `cloud action '${req.action}' is forbidden or unsupported`, source);
      }

      const ttlStopMinutes = req.ttlStopMinutes ?? policy.defaultTtlStopMinutes;
      if (!Number.isInteger(ttlStopMinutes) || ttlStopMinutes <= 0 || ttlStopMinutes > policy.maxTtlStopMinutes) {
        return failResult(
          'TTL_EXCEEDED',
          `ttlStopMinutes ${String(ttlStopMinutes)} exceeds policy cap ${policy.maxTtlStopMinutes}`,
          source,
        );
      }

      if (req.estimatedMonthlyUsd === undefined || !Number.isFinite(req.estimatedMonthlyUsd) || req.estimatedMonthlyUsd < 0) {
        return failResult('COST_UNKNOWN', 'estimatedMonthlyUsd must be a known non-negative finite number', source);
      }

      if (req.estimatedMonthlyUsd > policy.maxMonthlyUsdWithoutHitl && !req.hitlApprovalId) {
        return failResult(
          'APPROVAL_REQUIRED',
          `estimatedMonthlyUsd ${req.estimatedMonthlyUsd} requires an explicit hitlApprovalId`,
          source,
        );
      }

      if (req.dryRun) {
        return {
          ok: true,
          outcome: 'done',
          result: {
            executed: false,
            dryRun: true,
            provider: req.provider,
            action: req.action,
            resourceId: req.resourceId,
            ttlStopMinutes,
          },
          evidence: {
            source: `${source}:dry-run`,
            action: req.action,
            resourceId: req.resourceId,
            ttlStopMinutes,
          },
        };
      }

      if (!options.actuator) {
        return failResult('PROVIDER_UNAVAILABLE', 'no cloud resource actuator configured', source);
      }

      let outcome: CloudResourceActuatorResult;
      try {
        outcome = await options.actuator({
          provider: req.provider,
          action: req.action,
          resourceId: req.resourceId,
          ttlStopMinutes,
          ...(req.zone ? { zone: req.zone } : {}),
          ...(req.hitlApprovalId ? { hitlApprovalId: req.hitlApprovalId } : {}),
        });
      } catch (err) {
        return failResult('EXECUTION_FAILED', err instanceof Error ? err.message : String(err), source);
      }

      if (!outcome.ok) {
        return failResult(
          outcome.errorCode && /^[A-Z][A-Z0-9_]{2,63}$/.test(outcome.errorCode) ? outcome.errorCode : 'EXECUTION_FAILED',
          outcome.error ?? 'actuator execution failed',
          source,
        );
      }

      return {
        ok: true,
        outcome: 'done',
        result: {
          executed: true,
          provider: req.provider,
          action: req.action,
          resourceId: req.resourceId,
          ttlStopMinutes,
          ...(outcome.operationId ? { operationId: outcome.operationId } : {}),
          ...(outcome.state ? { state: outcome.state } : {}),
        },
        evidence: {
          source,
          action: req.action,
          resourceId: req.resourceId,
          ttlStopMinutes,
          ...(outcome.operationId ? { operationId: outcome.operationId } : {}),
          ...(req.hitlApprovalId ? { hitlApprovalId: req.hitlApprovalId } : {}),
        },
      };
    },
  };
}

export function registerCloudResourceExecuteProvider(
  registry: GraphCapabilityRegistry,
  options: CloudResourceProviderOptions = {},
): GraphCapabilityRegistry {
  const withContract = registry.contracts[CLOUD_RESOURCE_EXECUTE_CONTRACT_ID]
    ? registry
    : registerCloudResourceExecuteContract(registry);
  return registerGraphCapabilityProviderDeclaration(
    withContract,
    createCloudResourceExecuteProviderDeclaration(options),
  );
}

export function createCloudResourceExecuteRegistry(
  options: CloudResourceProviderOptions = {},
): GraphCapabilityRegistry {
  return registerCloudResourceExecuteProvider(emptyGraphCapabilityRegistry(), options);
}
