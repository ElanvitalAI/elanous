import { parse as parseYaml } from 'yaml';

export const SUPPLY_WORK_KINDS = [
  'implement',
  'review',
  'judge',
  'sim',
  'immune',
  'pwa-build',
  'browser',
] as const;
export type SupplyWorkKind = typeof SUPPLY_WORK_KINDS[number];

export const SUPPLY_BODY_KINDS = [
  'capsule',
  'ta',
  'pod',
  'hand-tab',
  'child-harness',
  'subagent',
] as const;
export type SupplyBodyKind = typeof SUPPLY_BODY_KINDS[number];

export const SUPPLY_CODING_TIERS = ['basic', 'standard', 'high', 'frontier'] as const;
export type SupplyCodingTier = typeof SUPPLY_CODING_TIERS[number];

export const SUPPLY_TIERS = ['immune', 'supervisor', 'land', 'supply'] as const;
export type SupplyTier = typeof SUPPLY_TIERS[number];

export interface SupplyBodyRequest {
  readonly kinds: readonly SupplyBodyKind[];
  readonly resources: {
    readonly cpu: number;
    readonly memoryMb: number;
    readonly diskMb: number;
  };
  readonly workspace: {
    readonly repoRequired: boolean;
    readonly worktreeRequired: boolean;
  };
  readonly capabilities: {
    readonly network: boolean;
    readonly gpu: boolean;
    readonly isolatedUniverse: boolean;
  };
}

export interface SupplyBrainRequest {
  readonly capabilities: {
    readonly toolCalling: boolean;
    readonly longContext: boolean;
    readonly codingTier: SupplyCodingTier;
  };
  readonly forbid: readonly string[];
  readonly budgetCapUsd: number;
  readonly estimatedCalls: number;
  readonly estimatedTokens: number;
}

export interface SupplyScheduleRequest {
  readonly maxDurationMin: number;
  readonly deadlineAt?: string;
  readonly interruptible: boolean;
}

export interface SupplyRequisition {
  readonly schemaVersion: 'supply-requisition@1';
  readonly requisitionId: string;
  readonly requester: string;
  readonly purpose: string;
  readonly goalId: string;
  readonly cellId?: string;
  readonly workKind: SupplyWorkKind;
  readonly body: SupplyBodyRequest;
  readonly brain: SupplyBrainRequest;
  readonly credentials: readonly string[];
  readonly schedule: SupplyScheduleRequest;
  readonly concurrency: number;
  readonly tier: SupplyTier;
}

export type SupplyValidationResult =
  | { readonly ok: true; readonly value: SupplyRequisition }
  | {
      readonly ok: false;
      readonly missing: readonly string[];
      readonly errors: readonly string[];
      readonly refusal: string;
    };

const CREDENTIAL_NAME = /^[a-z][a-z0-9._-]{0,63}$/u;
const SECRET_LIKE = /(ghp_|github_pat_|sk-[A-Za-z0-9]|AKIA|BEGIN [A-Z]+ PRIVATE KEY|=)/u;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function nonEmptyText(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function finiteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function positiveNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function posInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1;
}

function isEnumValue<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v);
}

/** Validate a parsed requisition document, reporting every missing or malformed field in a single-line refusal. */
export function validateSupplyRequisition(raw: unknown): SupplyValidationResult {
  const missing: string[] = [];
  const errors: string[] = [];

  if (!isRecord(raw)) {
    return {
      ok: false,
      missing: ['requisition'],
      errors: ['requisition must be an object'],
      refusal: 'refused: missing or invalid requisition object',
    };
  }

  const requireField = (key: string, cond: boolean, errMsg: string): void => {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') {
      missing.push(key);
    } else if (!cond) {
      errors.push(`${key}: ${errMsg}`);
    }
  };

  requireField('schemaVersion', raw.schemaVersion === 'supply-requisition@1', 'expected supply-requisition@1');
  requireField('requisitionId', nonEmptyText(raw.requisitionId), 'must be non-empty string');
  requireField('requester', nonEmptyText(raw.requester), 'role address required');
  requireField('purpose', nonEmptyText(raw.purpose), 'must be non-empty string');
  requireField('goalId', nonEmptyText(raw.goalId), 'must be non-empty goal or cell id');
  if (raw.cellId !== undefined && !nonEmptyText(raw.cellId)) {
    errors.push('cellId: must be non-empty string when set');
  }
  requireField('workKind', isEnumValue(raw.workKind, SUPPLY_WORK_KINDS), `must be one of ${SUPPLY_WORK_KINDS.join('|')}`);
  requireField('concurrency', posInt(raw.concurrency), 'must be integer >= 1');
  requireField('tier', isEnumValue(raw.tier, SUPPLY_TIERS), `must be one of ${SUPPLY_TIERS.join('|')}`);

  if (raw.credentials === undefined) {
    missing.push('credentials');
  } else if (!Array.isArray(raw.credentials)) {
    errors.push('credentials: must be a list of credential names');
  } else {
    for (const c of raw.credentials) {
      if (typeof c !== 'string' || SECRET_LIKE.test(c) || !CREDENTIAL_NAME.test(c)) {
        errors.push(`credentials: must name credentials only, got invalid entry «${String(c)}»`);
      }
    }
  }

  if (!isRecord(raw.body)) {
    if (raw.body === undefined) missing.push('body');
    else errors.push('body: must be an object');
  } else {
    const b = raw.body;
    if (b.kinds === undefined) {
      missing.push('body.kinds');
    } else if (!Array.isArray(b.kinds) || b.kinds.length === 0 || !b.kinds.every((k) => isEnumValue(k, SUPPLY_BODY_KINDS))) {
      errors.push(`body.kinds: must contain >=1 of ${SUPPLY_BODY_KINDS.join('|')}`);
    }

    if (!isRecord(b.resources)) {
      if (b.resources === undefined) missing.push('body.resources');
      else errors.push('body.resources: must be an object');
    } else {
      if (b.resources.cpu === undefined) missing.push('body.resources.cpu');
      else if (!positiveNum(b.resources.cpu)) errors.push('body.resources.cpu: must be > 0');
      if (b.resources.memoryMb === undefined) missing.push('body.resources.memoryMb');
      else if (!finiteNonNeg(b.resources.memoryMb)) errors.push('body.resources.memoryMb: must be >= 0');
      if (b.resources.diskMb === undefined) missing.push('body.resources.diskMb');
      else if (!finiteNonNeg(b.resources.diskMb)) errors.push('body.resources.diskMb: must be >= 0');
    }

    if (!isRecord(b.workspace)) {
      if (b.workspace === undefined) missing.push('body.workspace');
      else errors.push('body.workspace: must be an object');
    } else {
      if (b.workspace.repoRequired === undefined) missing.push('body.workspace.repoRequired');
      else if (typeof b.workspace.repoRequired !== 'boolean') errors.push('body.workspace.repoRequired: boolean');
      if (b.workspace.worktreeRequired === undefined) missing.push('body.workspace.worktreeRequired');
      else if (typeof b.workspace.worktreeRequired !== 'boolean') errors.push('body.workspace.worktreeRequired: boolean');
    }

    if (!isRecord(b.capabilities)) {
      if (b.capabilities === undefined) missing.push('body.capabilities');
      else errors.push('body.capabilities: must be an object');
    } else {
      for (const k of ['network', 'gpu', 'isolatedUniverse'] as const) {
        if (b.capabilities[k] === undefined) missing.push(`body.capabilities.${k}`);
        else if (typeof b.capabilities[k] !== 'boolean') errors.push(`body.capabilities.${k}: boolean`);
      }
    }
  }

  if (!isRecord(raw.brain)) {
    if (raw.brain === undefined) missing.push('brain');
    else errors.push('brain: must be an object');
  } else {
    const br = raw.brain;
    if (!isRecord(br.capabilities)) {
      if (br.capabilities === undefined) missing.push('brain.capabilities');
      else errors.push('brain.capabilities: must be an object');
    } else {
      if (br.capabilities.toolCalling === undefined) missing.push('brain.capabilities.toolCalling');
      else if (typeof br.capabilities.toolCalling !== 'boolean') errors.push('brain.capabilities.toolCalling: boolean');
      if (br.capabilities.longContext === undefined) missing.push('brain.capabilities.longContext');
      else if (typeof br.capabilities.longContext !== 'boolean') errors.push('brain.capabilities.longContext: boolean');
      if (br.capabilities.codingTier === undefined) missing.push('brain.capabilities.codingTier');
      else if (!isEnumValue(br.capabilities.codingTier, SUPPLY_CODING_TIERS)) {
        errors.push(`brain.capabilities.codingTier: must be one of ${SUPPLY_CODING_TIERS.join('|')}`);
      }
    }
    if (br.forbid === undefined) missing.push('brain.forbid');
    else if (!Array.isArray(br.forbid) || !br.forbid.every(nonEmptyText)) errors.push('brain.forbid: string[]');
    if (br.budgetCapUsd === undefined) missing.push('brain.budgetCapUsd');
    else if (!finiteNonNeg(br.budgetCapUsd)) errors.push('brain.budgetCapUsd: must be >= 0');
    if (br.estimatedCalls === undefined) missing.push('brain.estimatedCalls');
    else if (!posInt(br.estimatedCalls)) errors.push('brain.estimatedCalls: must be integer >= 1');
    if (br.estimatedTokens === undefined) missing.push('brain.estimatedTokens');
    else if (!posInt(br.estimatedTokens)) errors.push('brain.estimatedTokens: must be integer >= 1');
  }

  if (!isRecord(raw.schedule)) {
    if (raw.schedule === undefined) missing.push('schedule');
    else errors.push('schedule: must be an object');
  } else {
    const sc = raw.schedule;
    if (sc.maxDurationMin === undefined) missing.push('schedule.maxDurationMin');
    else if (!positiveNum(sc.maxDurationMin)) errors.push('schedule.maxDurationMin: must be > 0');
    if (sc.interruptible === undefined) missing.push('schedule.interruptible');
    else if (typeof sc.interruptible !== 'boolean') errors.push('schedule.interruptible: boolean');
    if (sc.deadlineAt !== undefined && (!nonEmptyText(sc.deadlineAt) || !Number.isFinite(Date.parse(sc.deadlineAt)))) {
      errors.push('schedule.deadlineAt: invalid ISO timestamp');
    }
  }

  if (missing.length > 0 || errors.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing [${missing.join(', ')}]`);
    if (errors.length > 0) parts.push(`invalid [${errors.join('; ')}]`);
    return {
      ok: false,
      missing,
      errors,
      refusal: `refused supply requisition: ${parts.join(' · ')}`,
    };
  }

  return { ok: true, value: raw as unknown as SupplyRequisition };
}

/** Parse YAML/JSON requisition text or raw object and validate it against supply-requisition@1. */
export function parseSupplyRequisition(input: string | Record<string, unknown> | SupplyRequisition): SupplyValidationResult {
  if (typeof input === 'string') {
    try {
      const parsed = parseYaml(input) as unknown;
      return validateSupplyRequisition(parsed);
    } catch (error) {
      return {
        ok: false,
        missing: [],
        errors: [`parse: ${error instanceof Error ? error.message : String(error)}`],
        refusal: `refused supply requisition: invalid YAML/JSON (${error instanceof Error ? error.message : String(error)})`,
      };
    }
  }
  return validateSupplyRequisition(input);
}
