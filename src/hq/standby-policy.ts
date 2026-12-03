// HQ-STANDBY-MSB1 — single typed reader for graphs/policies/hq-standby.yaml.
// Every failover threshold and authorization toggle lives in YAML; TS validates fail-closed.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export type HqFailoverTier = 'warm-standby' | 'cloud-vm';

export interface HqStandbyPolicy {
  readonly version: 1;
  readonly silenceThresholdSec: number;
  readonly rpoTargetSec: number;
  readonly rtoTargetSec: number;
  readonly autoPromote: {
    readonly enabled: boolean;
    readonly requireApprovalFrom: readonly string[];
    readonly approvalTtlSec: number;
    readonly tier2AutoPromote: boolean;
  };
  readonly replication: {
    readonly artifacts: readonly string[];
    readonly secretsMirrorMode: 'keykeeper-host-to-host';
    readonly sameBuildRequired: boolean;
    readonly standbyServices: readonly string[];
  };
  readonly tiers: {
    readonly tier1WarmStandby: {
      readonly kind: 'warm-standby';
      readonly verifyBeforePromote: boolean;
    };
    readonly tier2CloudVm: {
      readonly kind: 'cloud-vm';
      readonly requireGoldenImagePin: boolean;
      readonly sameProcedure: boolean;
    };
  };
  readonly failback: {
    readonly reverseReplicateBeforeCutover: boolean;
    readonly fenceDemotedHost: boolean;
    readonly verifyZeroLoss: boolean;
  };
  readonly remoteHands: {
    readonly hqAddressSource: 'federation.yaml';
    readonly autoReconnect: boolean;
    readonly reconnectBackoffSec: number;
  };
  /** CLOUD-HQ-FORMAL: which federation.yaml hq.standby slot is the standby, first declared wins (empty = none stated). */
  readonly standbyOrder: readonly HqStandbySlot[];
}

export const HQ_STANDBY_SLOTS = ['cloud', 'warm'] as const;
export type HqStandbySlot = typeof HQ_STANDBY_SLOTS[number];

type RawRecord = Record<string, unknown>;
const isRecord = (v: unknown): v is RawRecord => !!v && typeof v === 'object' && !Array.isArray(v);

function requirePositiveNumber(obj: RawRecord, key: string, ctx: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`hq-standby policy: ${ctx}.${key} must be a positive number`);
  }
  return v;
}

function requireBoolean(obj: RawRecord, key: string, ctx: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') {
    throw new Error(`hq-standby policy: ${ctx}.${key} must be a boolean`);
  }
  return v;
}

function requireStringList(obj: RawRecord, key: string, ctx: string): string[] {
  const v = obj[key];
  if (!Array.isArray(v) || v.length === 0 || !v.every(item => typeof item === 'string' && item.trim().length > 0)) {
    throw new Error(`hq-standby policy: ${ctx}.${key} must be a non-empty list of strings`);
  }
  return v.map(item => item.trim());
}

function requireSection(obj: RawRecord, key: string): RawRecord {
  const v = obj[key];
  if (!isRecord(v)) throw new Error(`hq-standby policy: ${key} must be an object`);
  return v;
}

export function parseHqStandbyPolicy(text: string): HqStandbyPolicy {
  const raw = parse(text) as unknown;
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error('hq-standby policy: version must be 1');
  }
  const autoPromote = requireSection(raw, 'auto_promote');
  const replication = requireSection(raw, 'replication');
  const tiers = requireSection(raw, 'tiers');
  const tier1 = requireSection(tiers, 'tier1_warm_standby');
  const tier2 = requireSection(tiers, 'tier2_cloud_vm');
  const failback = requireSection(raw, 'failback');
  const remoteHands = requireSection(raw, 'remote_hands');

  if (replication.secrets_mirror_mode !== 'keykeeper-host-to-host') {
    throw new Error('hq-standby policy: replication.secrets_mirror_mode must be keykeeper-host-to-host');
  }
  if (tier1.kind !== 'warm-standby') {
    throw new Error('hq-standby policy: tiers.tier1_warm_standby.kind must be warm-standby');
  }
  if (tier2.kind !== 'cloud-vm') {
    throw new Error('hq-standby policy: tiers.tier2_cloud_vm.kind must be cloud-vm');
  }
  if (remoteHands.hq_address_source !== 'federation.yaml') {
    throw new Error('hq-standby policy: remote_hands.hq_address_source must be federation.yaml');
  }

  const rawOrder = raw.standby_order;
  if (rawOrder !== undefined && (!Array.isArray(rawOrder) || !rawOrder.every(x => (HQ_STANDBY_SLOTS as readonly unknown[]).includes(x)))) {
    throw new Error(`hq-standby policy: standby_order must list slots of ${HQ_STANDBY_SLOTS.join('|')}`);
  }

  return {
    version: 1,
    standbyOrder: (rawOrder ?? []) as HqStandbySlot[],
    silenceThresholdSec: requirePositiveNumber(raw, 'silence_threshold_sec', 'root'),
    rpoTargetSec: requirePositiveNumber(raw, 'rpo_target_sec', 'root'),
    rtoTargetSec: requirePositiveNumber(raw, 'rto_target_sec', 'root'),
    autoPromote: {
      enabled: requireBoolean(autoPromote, 'enabled', 'auto_promote'),
      requireApprovalFrom: requireStringList(autoPromote, 'require_approval_from', 'auto_promote').map(s => s.toUpperCase()),
      approvalTtlSec: requirePositiveNumber(autoPromote, 'approval_ttl_sec', 'auto_promote'),
      tier2AutoPromote: requireBoolean(autoPromote, 'tier2_auto_promote', 'auto_promote'),
    },
    replication: {
      artifacts: requireStringList(replication, 'artifacts', 'replication'),
      secretsMirrorMode: 'keykeeper-host-to-host',
      sameBuildRequired: requireBoolean(replication, 'same_build_required', 'replication'),
      standbyServices: requireStringList(replication, 'standby_services', 'replication'),
    },
    tiers: {
      tier1WarmStandby: {
        kind: 'warm-standby',
        verifyBeforePromote: requireBoolean(tier1, 'verify_before_promote', 'tiers.tier1_warm_standby'),
      },
      tier2CloudVm: {
        kind: 'cloud-vm',
        requireGoldenImagePin: requireBoolean(tier2, 'require_golden_image_pin', 'tiers.tier2_cloud_vm'),
        sameProcedure: requireBoolean(tier2, 'same_procedure', 'tiers.tier2_cloud_vm'),
      },
    },
    failback: {
      reverseReplicateBeforeCutover: requireBoolean(failback, 'reverse_replicate_before_cutover', 'failback'),
      fenceDemotedHost: requireBoolean(failback, 'fence_demoted_host', 'failback'),
      verifyZeroLoss: requireBoolean(failback, 'verify_zero_loss', 'failback'),
    },
    remoteHands: {
      hqAddressSource: 'federation.yaml',
      autoReconnect: requireBoolean(remoteHands, 'auto_reconnect', 'remote_hands'),
      reconnectBackoffSec: requirePositiveNumber(remoteHands, 'reconnect_backoff_sec', 'remote_hands'),
    },
  };
}

export function hqStandbyPolicyPath(repoRoot = resolve(import.meta.dir, '../..')): string {
  return join(repoRoot, 'graphs', 'policies', 'hq-standby.yaml');
}

export function loadHqStandbyPolicy(repoRoot?: string): HqStandbyPolicy {
  return parseHqStandbyPolicy(readFileSync(hqStandbyPolicyPath(repoRoot), 'utf8'));
}
