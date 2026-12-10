import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  SUPPLY_BODY_KINDS,
  SUPPLY_CODING_TIERS,
  SUPPLY_WORK_KINDS,
  type SupplyBodyKind,
  type SupplyCodingTier,
  type SupplyWorkKind,
} from './schema.js';

export interface WorkKindContract {
  readonly preferredBodies: readonly SupplyBodyKind[];
  readonly defaultCodingTier: SupplyCodingTier;
  readonly toolCalling: boolean;
  readonly longContext: boolean;
  readonly repoRequired: boolean;
  readonly worktreeRequired: boolean;
  readonly network: boolean;
  readonly isolatedUniverse: boolean;
  readonly defaultCpu: number;
  readonly defaultMemoryMb: number;
  readonly defaultDiskMb: number;
  readonly defaultCalls: number;
  readonly defaultTokens: number;
  readonly defaultDurationMin: number;
}

export interface BodyContract {
  readonly id: SupplyBodyKind;
  readonly maxCpu: number;
  readonly maxMemoryMb: number;
  readonly maxDiskMb: number;
  readonly supportsRepo: boolean;
  readonly supportsWorktree: boolean;
  readonly supportsNetwork: boolean;
  readonly supportsGpu: boolean;
  readonly supportsIsolatedUniverse: boolean;
  readonly spotInterruptible: boolean;
  readonly costUsdPerMin: number;
}

export interface BrainContract {
  readonly id: string;
  readonly provider: string;
  readonly tier: SupplyCodingTier;
  readonly toolCalling: boolean;
  readonly longContext: boolean;
  readonly costPerCallUsd: number;
  readonly costPer1kTokensUsd: number;
}

export interface SupplyContracts {
  readonly version: number;
  readonly contractVersion: string;
  readonly owner: string;
  readonly tierOrder: readonly SupplyCodingTier[];
  readonly workKinds: Readonly<Record<SupplyWorkKind, WorkKindContract>>;
  readonly bodies: Readonly<Record<SupplyBodyKind, BodyContract>>;
  readonly brains: readonly BrainContract[];
  readonly calibration: {
    readonly minSamples: number;
    readonly minFactor: number;
    readonly maxFactor: number;
  };
}

export const SUPPLY_CONTRACTS_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'graphs',
  'policies',
  'supply-contracts.yaml',
);

const rec = (v: unknown, label: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new Error(`supply-contracts: ${label} must be an object`);
  }
  return v as Record<string, unknown>;
};

const num = (v: unknown, label: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`supply-contracts: ${label} must be a finite number`);
  }
  return v;
};

const bool = (v: unknown, label: string): boolean => {
  if (typeof v !== 'boolean') {
    throw new Error(`supply-contracts: ${label} must be a boolean`);
  }
  return v;
};

const str = (v: unknown, label: string): string => {
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`supply-contracts: ${label} must be a non-empty string`);
  }
  return v.trim();
};

/** Strictly parse supply-contracts.yaml text into typed contract tables. */
export function parseSupplyContracts(yamlText: string): SupplyContracts {
  const root = rec(parseYaml(yamlText), 'root');
  const tierOrderRaw = root.tier_order;
  if (
    !Array.isArray(tierOrderRaw) ||
    tierOrderRaw.length !== SUPPLY_CODING_TIERS.length ||
    !tierOrderRaw.every((t) => typeof t === 'string' && (SUPPLY_CODING_TIERS as readonly string[]).includes(t))
  ) {
    throw new Error('supply-contracts: invalid tier_order');
  }

  const rawWork = rec(root.work_kinds, 'work_kinds');
  const workKinds = {} as Record<SupplyWorkKind, WorkKindContract>;
  for (const wk of SUPPLY_WORK_KINDS) {
    const w = rec(rawWork[wk], `work_kinds.${wk}`);
    if (
      !Array.isArray(w.preferred_bodies) ||
      w.preferred_bodies.length === 0 ||
      !w.preferred_bodies.every((b) => typeof b === 'string' && (SUPPLY_BODY_KINDS as readonly string[]).includes(b))
    ) {
      throw new Error(`supply-contracts: work_kinds.${wk}.preferred_bodies invalid`);
    }
    const defaultTier = str(w.default_coding_tier, `work_kinds.${wk}.default_coding_tier`);
    if (!(SUPPLY_CODING_TIERS as readonly string[]).includes(defaultTier)) {
      throw new Error(`supply-contracts: work_kinds.${wk}.default_coding_tier unknown: ${defaultTier}`);
    }
    workKinds[wk] = {
      preferredBodies: w.preferred_bodies as SupplyBodyKind[],
      defaultCodingTier: defaultTier as SupplyCodingTier,
      toolCalling: bool(w.tool_calling, `work_kinds.${wk}.tool_calling`),
      longContext: bool(w.long_context, `work_kinds.${wk}.long_context`),
      repoRequired: bool(w.repo_required, `work_kinds.${wk}.repo_required`),
      worktreeRequired: bool(w.worktree_required, `work_kinds.${wk}.worktree_required`),
      network: bool(w.network, `work_kinds.${wk}.network`),
      isolatedUniverse: bool(w.isolated_universe, `work_kinds.${wk}.isolated_universe`),
      defaultCpu: num(w.default_cpu, `work_kinds.${wk}.default_cpu`),
      defaultMemoryMb: num(w.default_memory_mb, `work_kinds.${wk}.default_memory_mb`),
      defaultDiskMb: num(w.default_disk_mb, `work_kinds.${wk}.default_disk_mb`),
      defaultCalls: num(w.default_calls, `work_kinds.${wk}.default_calls`),
      defaultTokens: num(w.default_tokens, `work_kinds.${wk}.default_tokens`),
      defaultDurationMin: num(w.default_duration_min, `work_kinds.${wk}.default_duration_min`),
    };
  }

  const rawBodies = rec(root.bodies, 'bodies');
  const bodies = {} as Record<SupplyBodyKind, BodyContract>;
  for (const bk of SUPPLY_BODY_KINDS) {
    const b = rec(rawBodies[bk], `bodies.${bk}`);
    bodies[bk] = {
      id: bk,
      maxCpu: num(b.max_cpu, `bodies.${bk}.max_cpu`),
      maxMemoryMb: num(b.max_memory_mb, `bodies.${bk}.max_memory_mb`),
      maxDiskMb: num(b.max_disk_mb, `bodies.${bk}.max_disk_mb`),
      supportsRepo: bool(b.supports_repo, `bodies.${bk}.supports_repo`),
      supportsWorktree: bool(b.supports_worktree, `bodies.${bk}.supports_worktree`),
      supportsNetwork: bool(b.supports_network, `bodies.${bk}.supports_network`),
      supportsGpu: bool(b.supports_gpu, `bodies.${bk}.supports_gpu`),
      supportsIsolatedUniverse: bool(b.supports_isolated_universe, `bodies.${bk}.supports_isolated_universe`),
      spotInterruptible: bool(b.spot_interruptible, `bodies.${bk}.spot_interruptible`),
      costUsdPerMin: num(b.cost_usd_per_min, `bodies.${bk}.cost_usd_per_min`),
    };
  }

  const rawBrains = rec(root.brains, 'brains');
  const brains: BrainContract[] = [];
  for (const [id, v] of Object.entries(rawBrains)) {
    const br = rec(v, `brains.${id}`);
    const tier = str(br.tier, `brains.${id}.tier`);
    if (!(SUPPLY_CODING_TIERS as readonly string[]).includes(tier)) {
      throw new Error(`supply-contracts: brains.${id}.tier unknown: ${tier}`);
    }
    brains.push({
      id,
      provider: str(br.provider, `brains.${id}.provider`),
      tier: tier as SupplyCodingTier,
      toolCalling: bool(br.tool_calling, `brains.${id}.tool_calling`),
      longContext: bool(br.long_context, `brains.${id}.long_context`),
      costPerCallUsd: num(br.cost_per_call_usd, `brains.${id}.cost_per_call_usd`),
      costPer1kTokensUsd: num(br.cost_per_1k_tokens_usd, `brains.${id}.cost_per_1k_tokens_usd`),
    });
  }
  if (brains.length === 0) {
    throw new Error('supply-contracts: brains must declare at least one brain');
  }

  const cal = rec(root.calibration ?? {}, 'calibration');
  return {
    version: num(root.version, 'version'),
    contractVersion: str(root.contract_version, 'contract_version'),
    owner: str(root.owner, 'owner'),
    tierOrder: tierOrderRaw as SupplyCodingTier[],
    workKinds,
    bodies,
    brains,
    calibration: {
      minSamples: cal.min_samples === undefined ? 1 : num(cal.min_samples, 'calibration.min_samples'),
      minFactor: cal.min_factor === undefined ? 0.5 : num(cal.min_factor, 'calibration.min_factor'),
      maxFactor: cal.max_factor === undefined ? 3 : num(cal.max_factor, 'calibration.max_factor'),
    },
  };
}

/** Load and parse supply-contracts.yaml from disk. */
export function loadSupplyContracts(path = SUPPLY_CONTRACTS_PATH): SupplyContracts {
  return parseSupplyContracts(readFileSync(path, 'utf8'));
}
