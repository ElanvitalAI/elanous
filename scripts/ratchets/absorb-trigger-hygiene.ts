/**
 * OPS-HYGIENE-AFTER-ABSORB ratchet:
 *   1. Enforces that any absorption PR (`absorbs:` / `replaces:`) leaves zero residual legacy
 *      triggers across `launchd`, `cron`, and `schedule` AND carries an exit-code 0 retirement
 *      receipt for every legacy trigger kind retired.
 *   2. Enforces the `op-cron-fire` 1 threshold update (stale 20/h → 10/h), banned prompt tokens
 *      (`20/h`, `gh pr list`, `직권 서브`), and `stopped_vm_is_red: false` false-red hygiene.
 *   3. Fail-closed on any input/policy read failure — NEVER returns PASS when inputs cannot be read.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export const OPS_HYGIENE_POLICY_PATH = 'graphs/policies/ops-hygiene-after-absorb.yaml';
export const TRIGGER_KINDS = ['launchd', 'cron', 'schedule'] as const;
export type LegacyTriggerKind = (typeof TRIGGER_KINDS)[number];

export interface OpsHygienePolicy {
  readonly schema: number;
  readonly template_path: string;
  readonly required_trigger_kinds: readonly LegacyTriggerKind[];
  readonly op_cron_fire_1: {
    readonly lands_per_hour_target: number;
    readonly greens_per_hour_target: number;
    readonly previous_stale_target: number;
    readonly forbid_prompt_tokens: readonly string[];
    readonly stopped_vm_is_red: boolean;
  };
}

export interface LegacyTriggerEntry {
  readonly kind: LegacyTriggerKind;
  readonly target: string;
  readonly active: boolean;
}

export interface TriggerRetireReceipt {
  readonly kind: LegacyTriggerKind;
  readonly target: string;
  readonly command: string;
  readonly rc: number;
}

export interface OpCronFireSample {
  readonly promptText: string;
  readonly observedLandsPerHour: number;
  readonly vmStates?: ReadonlyArray<{ readonly name: string; readonly state: 'running' | 'stopped' | 'error' }>;
}

export interface AbsorbHygieneInput {
  readonly repoRoot: string;
  readonly absorbedIds: readonly string[];
  readonly readText?: (absPath: string) => string;
  /** Optional injected inventory reader (if omitted, uses `activeTriggers`). */
  readonly readInventory?: () => readonly LegacyTriggerEntry[];
  readonly activeTriggers?: readonly LegacyTriggerEntry[];
  readonly retireReceipts?: readonly TriggerRetireReceipt[];
  readonly opCronFire1?: OpCronFireSample;
}

export interface OpCronFireVerdict {
  readonly ok: boolean;
  readonly landsTarget: number;
  readonly observedLandsPerHour: number;
  readonly status: 'green' | 'red';
  readonly falseRedResolved: boolean;
  readonly stoppedVmFalseReds: number;
  readonly promptViolations: readonly string[];
}

export interface AbsorbHygieneReceipt {
  readonly ok: boolean;
  readonly verdict: 'PASS' | 'FAIL';
  readonly absorbedIds: readonly string[];
  readonly residuals: readonly LegacyTriggerEntry[];
  readonly missingReceipts: readonly string[];
  readonly opCronFire1: OpCronFireVerdict | null;
  readonly failures: readonly string[];
}

export function loadOpsHygienePolicy(
  repoRoot: string,
  readText: (absPath: string) => string = (p) => readFileSync(p, 'utf8'),
): OpsHygienePolicy {
  const raw = readText(join(resolve(repoRoot), OPS_HYGIENE_POLICY_PATH));
  const parsed = parse(raw) as Partial<OpsHygienePolicy> | null;
  if (!parsed || parsed.schema !== 1 || !parsed.op_cron_fire_1 || !Array.isArray(parsed.required_trigger_kinds)) {
    throw new Error(`OPS_HYGIENE_POLICY_INVALID: ${OPS_HYGIENE_POLICY_PATH}`);
  }
  return parsed as OpsHygienePolicy;
}

export function evaluateOpCronFire1(
  sample: OpCronFireSample,
  policy: OpsHygienePolicy['op_cron_fire_1'],
): OpCronFireVerdict {
  const promptViolations: string[] = [];
  for (const token of policy.forbid_prompt_tokens) {
    if (sample.promptText.includes(token)) {
      promptViolations.push(`forbidden-prompt-token:${token}`);
    }
  }
  if (!sample.promptText.includes(`${policy.lands_per_hour_target}/h`)) {
    promptViolations.push(`missing-target-token:${policy.lands_per_hour_target}/h`);
  }

  const landsTarget = policy.lands_per_hour_target;
  const status: 'green' | 'red' = sample.observedLandsPerHour >= landsTarget ? 'green' : 'red';
  // False red under stale 20/h is resolved when observed >= 10/h and < 20/h now evaluates green.
  const falseRedResolved =
    sample.observedLandsPerHour >= landsTarget &&
    sample.observedLandsPerHour < policy.previous_stale_target &&
    status === 'green';

  let stoppedVmFalseReds = 0;
  for (const vm of sample.vmStates ?? []) {
    if (vm.state === 'stopped' && policy.stopped_vm_is_red) {
      stoppedVmFalseReds += 1;
    }
  }

  return {
    ok: promptViolations.length === 0 && stoppedVmFalseReds === 0,
    landsTarget,
    observedLandsPerHour: sample.observedLandsPerHour,
    status,
    falseRedResolved,
    stoppedVmFalseReds,
    promptViolations,
  };
}

/**
 * Fail-closed rules ratchet evaluating an absorption PR's legacy triggers, retirement receipts,
 * and `op-cron-fire` 1 threshold / false-red hygiene.
 */
export function checkAbsorbTriggerHygiene(input: AbsorbHygieneInput): AbsorbHygieneReceipt {
  const failures: string[] = [];
  const residuals: LegacyTriggerEntry[] = [];
  const missingReceipts: string[] = [];
  const readText = input.readText ?? ((p: string) => readFileSync(p, 'utf8'));

  let policy: OpsHygienePolicy;
  try {
    policy = loadOpsHygienePolicy(input.repoRoot, readText);
  } catch (error) {
    failures.push(`input-read-failed:policy:${error instanceof Error ? error.message : String(error)}`);
    return {
      ok: false,
      verdict: 'FAIL',
      absorbedIds: input.absorbedIds,
      residuals,
      missingReceipts,
      opCronFire1: null,
      failures,
    };
  }

  let inventory: readonly LegacyTriggerEntry[];
  try {
    inventory = input.readInventory ? input.readInventory() : (input.activeTriggers ?? []);
  } catch (error) {
    failures.push(`input-read-failed:inventory:${error instanceof Error ? error.message : String(error)}`);
    return {
      ok: false,
      verdict: 'FAIL',
      absorbedIds: input.absorbedIds,
      residuals,
      missingReceipts,
      opCronFire1: null,
      failures,
    };
  }

  const absorbedSet = new Set(input.absorbedIds.map((id) => id.trim()).filter(Boolean));
  const receipts = input.retireReceipts ?? [];

  for (const entry of inventory) {
    if (!entry.active) continue;
    const matchesAbsorbed = [...absorbedSet].some((id) => entry.target === id || entry.target.includes(id));
    if (matchesAbsorbed) {
      residuals.push(entry);
      failures.push(`residual-trigger:${entry.kind}:${entry.target}`);
    }
  }

  // Every absorbed target requires an rc=0 retirement receipt for each required legacy trigger kind.
  for (const id of absorbedSet) {
    for (const kind of policy.required_trigger_kinds) {
      const matching = receipts.filter((r) => r.kind === kind && (r.target === id || r.target.includes(id)));
      if (matching.length === 0) {
        missingReceipts.push(`${kind}:${id}`);
        failures.push(`missing-retire-receipt:${kind}:${id}`);
      } else if (!matching.some((r) => r.rc === 0 && r.command.trim().length > 0)) {
        missingReceipts.push(`${kind}:${id}:nonzero-rc`);
        failures.push(`retire-receipt-nonzero-rc:${kind}:${id}`);
      }
    }
  }

  let opCronVerdict: OpCronFireVerdict | null = null;
  if (input.opCronFire1) {
    opCronVerdict = evaluateOpCronFire1(input.opCronFire1, policy.op_cron_fire_1);
    for (const violation of opCronVerdict.promptViolations) {
      failures.push(`op-cron-fire-1:${violation}`);
    }
    if (opCronVerdict.stoppedVmFalseReds > 0) {
      failures.push(`op-cron-fire-1:stopped-vm-false-red:${opCronVerdict.stoppedVmFalseReds}`);
    }
  }

  return {
    ok: failures.length === 0,
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    absorbedIds: [...absorbedSet],
    residuals,
    missingReceipts,
    opCronFire1: opCronVerdict,
    failures,
  };
}

/**
 * Verify the real repository's policy YAML and absorption PR checklist template.
 */
export function checkRealRepoAbsorbHygiene(
  repoRoot: string,
  readText: (absPath: string) => string = (p) => readFileSync(p, 'utf8'),
): { readonly ok: boolean; readonly failures: readonly string[] } {
  const failures: string[] = [];
  let policy: OpsHygienePolicy;
  try {
    policy = loadOpsHygienePolicy(repoRoot, readText);
  } catch (error) {
    return { ok: false, failures: [`policy-read-failed:${error instanceof Error ? error.message : String(error)}`] };
  }

  if (policy.op_cron_fire_1.lands_per_hour_target !== 10) {
    failures.push(`expected-lands-target-10:got-${policy.op_cron_fire_1.lands_per_hour_target}`);
  }
  if (policy.op_cron_fire_1.stopped_vm_is_red !== false) {
    failures.push('expected-stopped-vm-not-red');
  }
  for (const kind of TRIGGER_KINDS) {
    if (!policy.required_trigger_kinds.includes(kind)) {
      failures.push(`policy-missing-trigger-kind:${kind}`);
    }
  }

  try {
    const template = readText(join(resolve(repoRoot), policy.template_path));
    for (const kind of TRIGGER_KINDS) {
      if (!template.includes(kind)) failures.push(`template-missing-trigger-kind:${kind}`);
    }
    if (!template.includes('rc=0')) failures.push('template-missing-rc0-receipt');
    if (!template.includes('10/h')) failures.push('template-missing-10h-target');
  } catch (error) {
    failures.push(`template-read-failed:${error instanceof Error ? error.message : String(error)}`);
  }

  return { ok: failures.length === 0, failures };
}
