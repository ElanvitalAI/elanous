import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type VmLifecycleAction = 'start' | 'stop' | 'restart';
export type VmCloudProvider = 'aws' | 'gcp' | 'local' | 'other';

export interface VmLifecycleLedgerPolicy {
  schema: number;
  requireActor: boolean;
  requireReason: boolean;
  requireRestartCommandOnStop: boolean;
  requireDiskPreservedFlagOnStop: boolean;
  allowedActions: VmLifecycleAction[];
  allowedProviders: VmCloudProvider[];
}

export interface VmLifecycleEventInput {
  vmId: string;
  provider: VmCloudProvider;
  action: VmLifecycleAction;
  actor: string;
  reason: string;
  atMs: number;
  restartCommand?: string | null;
  diskPreserved?: boolean | null;
  diskVolumeId?: string | null;
  zone?: string | null;
}

export interface VmLifecycleLedgerEntry {
  schema: number;
  entryId: string;
  vmId: string;
  provider: VmCloudProvider;
  action: VmLifecycleAction;
  actor: string;
  reason: string;
  atMs: number;
  restartCommand: string | null;
  diskPreserved: boolean | null;
  diskVolumeId: string | null;
  zone: string | null;
  canonicalDigest: string;
}

export interface VmLifecycleProjection {
  vmId: string;
  provider: VmCloudProvider;
  state: 'running' | 'stopped';
  lastAction: VmLifecycleAction;
  lastActor: string;
  lastReason: string;
  lastChangedAtMs: number;
  lastRestartCommand: string | null;
  diskPreserved: boolean | null;
  diskVolumeId: string | null;
  zone: string | null;
  startCount: number;
  stopCount: number;
  restartCount: number;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/vm-lifecycle-ledger.yaml',
);

export function loadVmLifecycleLedgerPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): VmLifecycleLedgerPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<VmLifecycleLedgerPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid vm-lifecycle-ledger policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    typeof parsed.requireActor !== 'boolean' ||
    typeof parsed.requireReason !== 'boolean' ||
    typeof parsed.requireRestartCommandOnStop !== 'boolean' ||
    typeof parsed.requireDiskPreservedFlagOnStop !== 'boolean' ||
    !Array.isArray(parsed.allowedActions) ||
    !Array.isArray(parsed.allowedProviders)
  ) {
    throw new Error(`Malformed vm-lifecycle-ledger policy at ${policyPath}`);
  }
  return parsed as VmLifecycleLedgerPolicy;
}

export function appendVmLifecycleEvent(
  ledgerPath: string,
  input: VmLifecycleEventInput,
  options?: { policy?: VmLifecycleLedgerPolicy },
): VmLifecycleLedgerEntry {
  const policy = options?.policy ?? loadVmLifecycleLedgerPolicy();
  const vmId = input.vmId.trim();
  if (!vmId) throw new Error('vmId must be a non-empty string');
  if (!policy.allowedProviders.includes(input.provider)) {
    throw new Error(`Unsupported VM provider "${String(input.provider)}"`);
  }
  if (!policy.allowedActions.includes(input.action)) {
    throw new Error(`Unsupported VM lifecycle action "${String(input.action)}"`);
  }
  const actor = input.actor.trim();
  if (policy.requireActor && !actor) {
    throw new Error('VM lifecycle ledger entry requires non-empty actor');
  }
  const reason = input.reason.trim();
  if (policy.requireReason && !reason) {
    throw new Error('VM lifecycle ledger entry requires non-empty reason');
  }
  if (typeof input.atMs !== 'number' || !Number.isFinite(input.atMs) || input.atMs < 0) {
    throw new Error('VM lifecycle ledger entry requires finite non-negative atMs');
  }

  const restartCommand = input.restartCommand?.trim() || null;
  const diskPreserved = typeof input.diskPreserved === 'boolean' ? input.diskPreserved : null;
  const diskVolumeId = input.diskVolumeId?.trim() || null;
  const zone = input.zone?.trim() || null;

  if (input.action === 'stop') {
    if (policy.requireRestartCommandOnStop && !restartCommand) {
      throw new Error(`VM stop for "${vmId}" requires a non-empty restartCommand`);
    }
    if (policy.requireDiskPreservedFlagOnStop && diskPreserved === null) {
      throw new Error(`VM stop for "${vmId}" requires explicit boolean diskPreserved`);
    }
  }

  const base = {
    schema: policy.schema,
    vmId,
    provider: input.provider,
    action: input.action,
    actor,
    reason,
    atMs: input.atMs,
    restartCommand,
    diskPreserved,
    diskVolumeId,
    zone,
  };
  const canonicalDigest = createHash('sha256').update(JSON.stringify(base)).digest('hex');
  const entry: VmLifecycleLedgerEntry = {
    ...base,
    entryId: `vml_${canonicalDigest.slice(0, 16)}`,
    canonicalDigest,
  };

  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
  return entry;
}

export function readVmLifecycleEvents(ledgerPath: string): VmLifecycleLedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as VmLifecycleLedgerEntry);
}

export function projectVmLifecycleStates(
  events: readonly VmLifecycleLedgerEntry[],
): VmLifecycleProjection[] {
  const ordered = [...events].sort(
    (a, b) => a.atMs - b.atMs || a.entryId.localeCompare(b.entryId),
  );
  const byVm = new Map<string, VmLifecycleProjection>();

  for (const ev of ordered) {
    const prev = byVm.get(ev.vmId);
    const state: 'running' | 'stopped' = ev.action === 'stop' ? 'stopped' : 'running';
    byVm.set(ev.vmId, {
      vmId: ev.vmId,
      provider: ev.provider,
      state,
      lastAction: ev.action,
      lastActor: ev.actor,
      lastReason: ev.reason,
      lastChangedAtMs: ev.atMs,
      lastRestartCommand: ev.restartCommand ?? prev?.lastRestartCommand ?? null,
      diskPreserved: ev.diskPreserved ?? prev?.diskPreserved ?? null,
      diskVolumeId: ev.diskVolumeId ?? prev?.diskVolumeId ?? null,
      zone: ev.zone ?? prev?.zone ?? null,
      startCount: (prev?.startCount ?? 0) + (ev.action === 'start' ? 1 : 0),
      stopCount: (prev?.stopCount ?? 0) + (ev.action === 'stop' ? 1 : 0),
      restartCount: (prev?.restartCount ?? 0) + (ev.action === 'restart' ? 1 : 0),
    });
  }

  return [...byVm.values()].sort((a, b) => a.vmId.localeCompare(b.vmId));
}

export function renderVmLifecycleMarkdown(events: readonly VmLifecycleLedgerEntry[]): string {
  const rows = projectVmLifecycleStates(events);
  const lines = [
    '| vm_id | provider | state | last_actor | last_reason | disk_preserved | restart_command |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of rows) {
    const disk =
      r.diskPreserved === null ? '-' : r.diskPreserved ? 'YES' : 'NO';
    const cmd = r.lastRestartCommand ? `\`${r.lastRestartCommand}\`` : '-';
    lines.push(
      `| ${r.vmId} | ${r.provider} | ${r.state} | ${r.lastActor} | ${r.lastReason} | ${disk} | ${cmd} |`,
    );
  }
  const stoppedCount = rows.filter((r) => r.state === 'stopped').length;
  const runningCount = rows.filter((r) => r.state === 'running').length;
  lines.push(
    '',
    `Summary: total=${rows.length} · running=${runningCount} · stopped=${stoppedCount} · events=${events.length}`,
  );
  return lines.join('\n');
}
