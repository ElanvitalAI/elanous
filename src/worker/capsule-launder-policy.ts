/**
 * Strict YAML-first policy loader for CAPSULE-REUSE-LAUNDER (`graphs/policies/capsule-launder.yaml`).
 * Every limit, ceiling, timeout, and profile lives in YAML; missing or malformed files fail loudly.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const CAPSULE_KINDS = ['subagent', 'child-harness', 'hand-tab', 'elanous-organ'] as const;
export type CapsuleKind = (typeof CAPSULE_KINDS)[number];

export const REUSE_TRANSITION_MODES = ['reuse-warm', 'destroy', 'dormant'] as const;
export type ReuseTransitionMode = (typeof REUSE_TRANSITION_MODES)[number];

export const RESIDUE_CLASSES = [
  'context-memo',
  'process',
  'worktree',
  'temp-cache-port-socket',
  'env-secret-lease',
  'browser-mcp-session',
  'registry-claim',
] as const;
export type ResidueClass = (typeof RESIDUE_CLASSES)[number];

export interface SingleMachine16GbProfile {
  readonly machineRamMb: number;
  readonly capsuleSoftRssMb: number;
  readonly capsuleHardRssMb: number;
  readonly maxWarmCapsules: number;
  readonly maxWarmReuses: number;
  readonly processStopGraceMs: number;
  readonly processStopPollMs: number;
  readonly portProbeTimeoutMs: number;
  readonly salvageDirName: string;
}

export interface CapsuleLaunderPolicy {
  readonly version: number;
  readonly capsuleKinds: readonly CapsuleKind[];
  readonly modes: readonly ReuseTransitionMode[];
  readonly residueClasses: readonly ResidueClass[];
  readonly scanFailAction: 'downgrade-to-destroy';
  readonly dormancy: {
    readonly requireZeroResidue: boolean;
    readonly unifiedWithCleanup: boolean;
  };
  readonly singleMachine16gb: SingleMachine16GbProfile;
}

export function defaultCapsuleLaunderPolicyFile(): string {
  return join(import.meta.dir, '../../graphs/policies/capsule-launder.yaml');
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`capsule-launder.yaml: ${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function positiveInt(obj: Record<string, unknown>, key: string, ctx: string): number {
  const val = obj[key];
  if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
    throw new Error(`capsule-launder.yaml: ${ctx}.${key} must be a positive integer`);
  }
  return val;
}

function nonEmptyString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`capsule-launder.yaml: ${ctx}.${key} must be a non-empty string`);
  }
  return val.trim();
}

function assertExactStringList<T extends string>(
  raw: unknown,
  expected: readonly T[],
  key: string,
): readonly T[] {
  if (!Array.isArray(raw) || raw.length !== expected.length) {
    throw new Error(`capsule-launder.yaml: ${key} must match canonical list (${expected.join(', ')})`);
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (raw[i] !== expected[i]) {
      throw new Error(`capsule-launder.yaml: ${key}[${i}] must be '${expected[i]}'`);
    }
  }
  return expected;
}

/** Load and strictly validate the capsule launder policy pack (fail-closed, zero silent defaults). */
export function readCapsuleLaunderPolicy(
  file: string = defaultCapsuleLaunderPolicyFile(),
): CapsuleLaunderPolicy {
  const doc = asObject(parseYaml(readFileSync(file, 'utf8')), 'root');
  if (doc.version !== 1) {
    throw new Error(`capsule-launder.yaml: unsupported version ${String(doc.version)}`);
  }
  const capsuleKinds = assertExactStringList(doc.capsule_kinds, CAPSULE_KINDS, 'capsule_kinds');
  const modes = assertExactStringList(doc.modes, REUSE_TRANSITION_MODES, 'modes');
  const residueClasses = assertExactStringList(doc.residue_classes, RESIDUE_CLASSES, 'residue_classes');

  if (doc.scan_fail_action !== 'downgrade-to-destroy') {
    throw new Error("capsule-launder.yaml: scan_fail_action must be 'downgrade-to-destroy'");
  }

  const dormancyObj = asObject(doc.dormancy, 'dormancy');
  if (dormancyObj.require_zero_residue !== true) {
    throw new Error('capsule-launder.yaml: dormancy.require_zero_residue must be true');
  }
  if (dormancyObj.unified_with_cleanup !== true) {
    throw new Error('capsule-launder.yaml: dormancy.unified_with_cleanup must be true');
  }

  const profiles = asObject(doc.profiles, 'profiles');
  const p16 = asObject(profiles['single-machine-16gb'], 'profiles.single-machine-16gb');

  const softRss = positiveInt(p16, 'capsule_soft_rss_mb', 'profiles.single-machine-16gb');
  const hardRss = positiveInt(p16, 'capsule_hard_rss_mb', 'profiles.single-machine-16gb');
  if (softRss > hardRss) {
    throw new Error('capsule-launder.yaml: capsule_soft_rss_mb must be <= capsule_hard_rss_mb');
  }

  return {
    version: 1,
    capsuleKinds,
    modes,
    residueClasses,
    scanFailAction: 'downgrade-to-destroy',
    dormancy: {
      requireZeroResidue: true,
      unifiedWithCleanup: true,
    },
    singleMachine16gb: {
      machineRamMb: positiveInt(p16, 'machine_ram_mb', 'profiles.single-machine-16gb'),
      capsuleSoftRssMb: softRss,
      capsuleHardRssMb: hardRss,
      maxWarmCapsules: positiveInt(p16, 'max_warm_capsules', 'profiles.single-machine-16gb'),
      maxWarmReuses: positiveInt(p16, 'max_warm_reuses', 'profiles.single-machine-16gb'),
      processStopGraceMs: positiveInt(p16, 'process_stop_grace_ms', 'profiles.single-machine-16gb'),
      processStopPollMs: positiveInt(p16, 'process_stop_poll_ms', 'profiles.single-machine-16gb'),
      portProbeTimeoutMs: positiveInt(p16, 'port_probe_timeout_ms', 'profiles.single-machine-16gb'),
      salvageDirName: nonEmptyString(p16, 'salvage_dir_name', 'profiles.single-machine-16gb'),
    },
  };
}
