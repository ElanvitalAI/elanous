/**
 * Host cleanup standby VM burst controller & receipt verifier.
 *
 * Composes existing federation kits:
 *  - src/res-graphs/cloud-vm-image.ts (golden image bake, pin, and 0-SHA-mismatch launch)
 *  - src/resource-ledger/vm-lifecycle-ledger.ts (durable start/stop lifecycle audit with restartCommand)
 *  - src/res-graphs/spend.ts (monthSpend + spendLine against graphs/policies/res-budget.yaml monthly cap)
 *
 * Receipt verification & failure-injection contracts:
 *  - Missing/unreadable READY or alloc-cost receipts -> status 'unverifiable' (확인 불가 기록).
 *  - Write failure on work-pass or stop receipts -> status 'failed' (실패 기록), fail-closed.
 *  - All 6 receipts verified (gcp+aws golden-image sanitized READY, >=1 work PASS, both stopped at
 *    cleanup-end or <=3h window, alloc cost within monthly cap) -> status 'pass'.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { appendVmLifecycleEvent, loadVmLifecycleLedgerPolicy } from '../resource-ledger/vm-lifecycle-ledger.js';
import type { Lease } from './burst.js';
import {
  createEmptyImageLedger,
  launchPinnedVm,
  loadCloudVmImagePolicy,
  reconcileRailDesiredSha,
  type CloudVmImageDevice,
} from './cloud-vm-image.js';
import { monthSpend, readResBudget, spendLine, type MonthSpend, type ResBudget } from './spend.js';

export type BurstCloudProvider = 'gcp' | 'aws';
export type BurstWorkKind = 'hand' | 'check' | 'pregate';
export type BurstStopReason = 'cleanup-ended' | 'window-expired';

export interface CleanupVmBurstPolicy {
  readonly schema: 1;
  readonly window: {
    readonly maxDurationMin: number;
  };
  readonly providers: {
    readonly required: readonly BurstCloudProvider[];
  };
  readonly work: {
    readonly minPasses: number;
  };
}

export const cleanupVmBurstPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'cleanup-vm-burst.yaml');

const positiveInt = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
    throw new Error(`cleanup-vm-burst policy: ${key} must be a positive integer`);
  }
  return v;
};

/** Parse + validate cleanup-vm-burst.yaml (pure; loud throw on missing/invalid values). */
export function parseCleanupVmBurstPolicy(text: string): CleanupVmBurstPolicy {
  const doc = (parseYaml(text) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  if (doc.schema !== (1 as unknown)) throw new Error('cleanup-vm-burst policy: schema must be 1');
  const rawProviders = doc.providers?.required;
  if (!Array.isArray(rawProviders) || rawProviders.length === 0) {
    throw new Error('cleanup-vm-burst policy: providers.required must be a non-empty list');
  }
  const required: BurstCloudProvider[] = [];
  for (const p of rawProviders) {
    if (p !== 'gcp' && p !== 'aws') throw new Error(`cleanup-vm-burst policy: unsupported provider ${String(p)}`);
    required.push(p);
  }
  return {
    schema: 1,
    window: { maxDurationMin: positiveInt(doc.window?.max_duration_min, 'window.max_duration_min') },
    providers: { required },
    work: { minPasses: positiveInt(doc.work?.min_passes, 'work.min_passes') },
  };
}

export function loadCleanupVmBurstPolicy(path = cleanupVmBurstPolicyPath()): CleanupVmBurstPolicy {
  if (!existsSync(path)) throw new Error(`cleanup-vm-burst policy missing: ${path}`);
  return parseCleanupVmBurstPolicy(readFileSync(path, 'utf8'));
}

export interface CleanupVmReadyReceipt {
  readonly schema: 'cleanup-vm-ready/v1';
  readonly provider: BurstCloudProvider;
  readonly vmId: string;
  readonly imageId: string;
  readonly buildSha: string;
  readonly sanitized: boolean;
  readonly redCount: number;
  readonly ready: boolean;
  readonly readyAt: string;
}

export interface CleanupVmWorkReceipt {
  readonly schema: 'cleanup-vm-work/v1';
  readonly passes: number;
  readonly passed: boolean;
  readonly runs: readonly {
    readonly vmId: string;
    readonly provider: BurstCloudProvider;
    readonly kind: BurstWorkKind;
    readonly workRef: string;
    readonly passed: boolean;
    readonly finishedAt: string;
    readonly detail: string;
  }[];
}

export interface CleanupVmStopReceipt {
  readonly schema: 'cleanup-vm-stop/v1';
  readonly provider: BurstCloudProvider;
  readonly vmId: string;
  readonly reason: BurstStopReason;
  readonly stoppedAt: string;
  readonly durationMin: number;
  readonly restartCommand: string;
  readonly diskPreserved: boolean;
}

export interface CleanupVmAllocReceipt {
  readonly schema: 'cleanup-vm-alloc/v1';
  readonly month: string;
  readonly estUsd: number;
  readonly estKrw: number;
  readonly capKrw: number | null;
  readonly withinCap: boolean;
  readonly line: string;
  readonly recordedAt: string;
  readonly spend: MonthSpend;
}

export interface CleanupVmBurstPaths {
  readonly dir: string;
  readonly ready: Readonly<Record<BurstCloudProvider, string>>;
  readonly work: string;
  readonly stop: Readonly<Record<BurstCloudProvider, string>>;
  readonly alloc: string;
  readonly verdictLedger: string;
  readonly lifecycleLedger: string;
}

export function cleanupVmBurstPaths(evidenceDir: string): CleanupVmBurstPaths {
  return {
    dir: evidenceDir,
    ready: {
      gcp: join(evidenceDir, 'ready-gcp.json'),
      aws: join(evidenceDir, 'ready-aws.json'),
    },
    work: join(evidenceDir, 'work-pass.json'),
    stop: {
      gcp: join(evidenceDir, 'stop-gcp.json'),
      aws: join(evidenceDir, 'stop-aws.json'),
    },
    alloc: join(evidenceDir, 'alloc-cost.json'),
    verdictLedger: join(evidenceDir, 'verdict.jsonl'),
    lifecycleLedger: join(evidenceDir, 'vm-lifecycle.jsonl'),
  };
}

export interface CleanupVmBurstIo {
  readReceipt(path: string): string;
  writeReceipt(path: string, content: string): void;
  appendAudit(path: string, line: string): void;
}

export function defaultCleanupVmBurstIo(): CleanupVmBurstIo {
  return {
    readReceipt(path) {
      return readFileSync(path, 'utf8');
    },
    writeReceipt(path, content) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, content, 'utf8');
      renameSync(tmp, path);
    },
    appendAudit(path, line) {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${line}\n`, 'utf8');
    },
  };
}

export interface CleanupVmBurstDevice extends CloudVmImageDevice {
  sanitizeVm(req: {
    readonly provider: BurstCloudProvider;
    readonly vmId: string;
    readonly imageId: string;
    readonly buildSha: string;
  }): Promise<{ readonly ok: boolean; readonly sanitized: boolean; readonly redCount: number; readonly error?: string }>;
  runWork(req: {
    readonly provider: BurstCloudProvider;
    readonly vmId: string;
    readonly kind: BurstWorkKind;
    readonly workRef: string;
  }): Promise<{ readonly ok: boolean; readonly passed: boolean; readonly detail: string }>;
  stopVm(req: {
    readonly provider: BurstCloudProvider;
    readonly vmId: string;
    readonly reason: BurstStopReason;
    readonly at: Date;
  }): Promise<{ readonly ok: boolean; readonly restartCommand: string; readonly diskPreserved: boolean; readonly error?: string }>;
}

export interface CleanupVmSpec {
  readonly provider: BurstCloudProvider;
  readonly vmId: string;
  readonly ratePerHourUsd: number;
}

export interface CleanupVmBurstInput {
  readonly evidenceDir: string;
  readonly desiredSha: string;
  readonly actor: string;
  readonly startedAt: Date;
  /** Optional cleanup completion timestamp; stop occurs at min(cleanupEndedAt, startedAt + maxDurationMin). */
  readonly cleanupEndedAt?: Date;
  readonly vms: readonly CleanupVmSpec[];
  readonly work: {
    readonly provider: BurstCloudProvider;
    readonly kind: BurstWorkKind;
    readonly workRef: string;
  };
  readonly policy?: CleanupVmBurstPolicy;
  readonly budget?: ResBudget | null;
}

export type CleanupVmBurstStatus = 'pass' | 'unverifiable' | 'failed';
export type CleanupVmBurstFailureKind =
  | 'golden-image-bake'
  | 'vm-launch'
  | 'vm-sanitize'
  | 'write-ready-receipt'
  | 'work-failed'
  | 'write-work-receipt'
  | 'vm-stop'
  | 'write-stop-receipt'
  | 'write-alloc-receipt'
  | 'read-ready-receipt'
  | 'read-alloc-receipt'
  | 'read-work-receipt'
  | 'read-stop-receipt'
  | 'verification-mismatch';

export interface CleanupVmBurstAuditEntry {
  readonly at: string;
  readonly status: CleanupVmBurstStatus;
  readonly label: 'PASS' | '확인 불가' | '실패';
  readonly failureKind?: CleanupVmBurstFailureKind;
  readonly detail: string;
}

export interface CleanupVmBurstVerdict {
  readonly status: CleanupVmBurstStatus;
  readonly label: 'PASS' | '확인 불가' | '실패';
  readonly failureKind?: CleanupVmBurstFailureKind;
  readonly detail: string;
  readonly paths: CleanupVmBurstPaths;
  readonly readyReceipts?: Readonly<Partial<Record<BurstCloudProvider, CleanupVmReadyReceipt>>>;
  readonly workReceipt?: CleanupVmWorkReceipt;
  readonly stopReceipts?: Readonly<Partial<Record<BurstCloudProvider, CleanupVmStopReceipt>>>;
  readonly allocReceipt?: CleanupVmAllocReceipt;
  readonly bundleText?: string;
}

function recordAudit(io: CleanupVmBurstIo, path: string, entry: CleanupVmBurstAuditEntry): void {
  try {
    io.appendAudit(path, JSON.stringify(entry));
  } catch {
    /* audit failure must not mask primary verdict */
  }
}

function failVerdict(
  io: CleanupVmBurstIo,
  paths: CleanupVmBurstPaths,
  at: Date,
  failureKind: CleanupVmBurstFailureKind,
  detail: string,
): CleanupVmBurstVerdict {
  const entry: CleanupVmBurstAuditEntry = { at: at.toISOString(), status: 'failed', label: '실패', failureKind, detail };
  recordAudit(io, paths.verdictLedger, entry);
  return { status: 'failed', label: '실패', failureKind, detail, paths };
}

function unverifiableVerdict(
  io: CleanupVmBurstIo,
  paths: CleanupVmBurstPaths,
  at: Date,
  failureKind: CleanupVmBurstFailureKind,
  detail: string,
): CleanupVmBurstVerdict {
  const entry: CleanupVmBurstAuditEntry = { at: at.toISOString(), status: 'unverifiable', label: '확인 불가', failureKind, detail };
  recordAudit(io, paths.verdictLedger, entry);
  return { status: 'unverifiable', label: '확인 불가', failureKind, detail, paths };
}

/** Verify READY, work-pass, stop, and alloc-cost receipts by reading them back through `io.readReceipt`. */
export function verifyCleanupVmBurstReceipts(
  paths: CleanupVmBurstPaths,
  policy: CleanupVmBurstPolicy = loadCleanupVmBurstPolicy(),
  io: CleanupVmBurstIo = defaultCleanupVmBurstIo(),
  now: Date = new Date(),
): CleanupVmBurstVerdict {
  const readyReceipts: Partial<Record<BurstCloudProvider, CleanupVmReadyReceipt>> = {};
  for (const provider of policy.providers.required) {
    try {
      const parsed = JSON.parse(io.readReceipt(paths.ready[provider])) as CleanupVmReadyReceipt;
      if (parsed?.schema !== 'cleanup-vm-ready/v1' || parsed.provider !== provider) {
        return unverifiableVerdict(io, paths, now, 'read-ready-receipt', `invalid READY receipt schema for ${provider}`);
      }
      readyReceipts[provider] = parsed;
    } catch (error) {
      return unverifiableVerdict(
        io,
        paths,
        now,
        'read-ready-receipt',
        `READY receipt unreadable (${provider}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  let allocReceipt: CleanupVmAllocReceipt;
  try {
    const parsed = JSON.parse(io.readReceipt(paths.alloc)) as CleanupVmAllocReceipt;
    if (parsed?.schema !== 'cleanup-vm-alloc/v1' || typeof parsed.estUsd !== 'number') {
      return unverifiableVerdict(io, paths, now, 'read-alloc-receipt', 'invalid alloc cost receipt schema');
    }
    allocReceipt = parsed;
  } catch (error) {
    return unverifiableVerdict(
      io,
      paths,
      now,
      'read-alloc-receipt',
      `alloc cost receipt unreadable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let workReceipt: CleanupVmWorkReceipt;
  try {
    const parsed = JSON.parse(io.readReceipt(paths.work)) as CleanupVmWorkReceipt;
    if (parsed?.schema !== 'cleanup-vm-work/v1') {
      return failVerdict(io, paths, now, 'read-work-receipt', 'invalid work receipt schema');
    }
    workReceipt = parsed;
  } catch (error) {
    return failVerdict(
      io,
      paths,
      now,
      'read-work-receipt',
      `work receipt unreadable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const stopReceipts: Partial<Record<BurstCloudProvider, CleanupVmStopReceipt>> = {};
  for (const provider of policy.providers.required) {
    try {
      const parsed = JSON.parse(io.readReceipt(paths.stop[provider])) as CleanupVmStopReceipt;
      if (parsed?.schema !== 'cleanup-vm-stop/v1' || parsed.provider !== provider) {
        return failVerdict(io, paths, now, 'read-stop-receipt', `invalid stop receipt schema for ${provider}`);
      }
      stopReceipts[provider] = parsed;
    } catch (error) {
      return failVerdict(
        io,
        paths,
        now,
        'read-stop-receipt',
        `stop receipt unreadable (${provider}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  for (const provider of policy.providers.required) {
    const r = readyReceipts[provider]!;
    if (!r.ready || !r.sanitized || r.redCount !== 0 || !r.imageId || !r.buildSha) {
      return failVerdict(io, paths, now, 'verification-mismatch', `${provider} VM not sanitized/READY (redCount=${r.redCount})`);
    }
    const s = stopReceipts[provider]!;
    if (!s.stoppedAt || s.durationMin > policy.window.maxDurationMin || !s.restartCommand || !s.diskPreserved) {
      return failVerdict(io, paths, now, 'verification-mismatch', `${provider} VM stop receipt violated window/restart contract`);
    }
  }

  if (!workReceipt.passed || workReceipt.passes < policy.work.minPasses) {
    return failVerdict(io, paths, now, 'verification-mismatch', `work passes ${workReceipt.passes} < ${policy.work.minPasses}`);
  }
  if (!allocReceipt.withinCap) {
    return failVerdict(io, paths, now, 'verification-mismatch', `alloc cost exceeded monthly cap: ${allocReceipt.line}`);
  }

  const bundleLines = [
    ...policy.providers.required.map(p => {
      const r = readyReceipts[p]!;
      return `READY[${p}] vm=${r.vmId} img=${r.imageId} sha=${r.buildSha.slice(0, 12)} sanitized=${r.sanitized} red=${r.redCount}`;
    }),
    `WORK passes=${workReceipt.passes} passed=${workReceipt.passed} refs=${workReceipt.runs.map(x => `${x.provider}:${x.kind}:${x.workRef}`).join(',')}`,
    ...policy.providers.required.map(p => {
      const s = stopReceipts[p]!;
      return `STOP[${p}] vm=${s.vmId} reason=${s.reason} durationMin=${s.durationMin} at=${s.stoppedAt}`;
    }),
    `ALLOC ${allocReceipt.line} withinCap=${allocReceipt.withinCap}`,
  ];
  const bundleText = bundleLines.join('\n');
  const detail = `verified ${policy.providers.required.join('+')} READY, ${workReceipt.passes} work PASS, stop receipts, and alloc cost`;
  recordAudit(io, paths.verdictLedger, { at: now.toISOString(), status: 'pass', label: 'PASS', detail });
  return {
    status: 'pass',
    label: 'PASS',
    detail,
    paths,
    readyReceipts,
    workReceipt,
    stopReceipts,
    allocReceipt,
    bundleText,
  };
}

/**
 * End-to-end cleanup standby VM burst execution + receipt verification (golden image -> sanitize ->
 * READY -> 1 real-work PASS -> stop at cleanup-end or <=3h -> alloc cost -> readback verdict).
 */
export async function runCleanupVmBurst(
  input: CleanupVmBurstInput,
  device: CleanupVmBurstDevice,
  io: CleanupVmBurstIo = defaultCleanupVmBurstIo(),
): Promise<CleanupVmBurstVerdict> {
  const policy = input.policy ?? loadCleanupVmBurstPolicy();
  const paths = cleanupVmBurstPaths(input.evidenceDir);
  const imagePolicy = loadCloudVmImagePolicy();
  const lifecyclePolicy = loadVmLifecycleLedgerPolicy();
  const budget = input.budget !== undefined ? input.budget : readResBudget();

  // 1. Bake & pin golden image via cloud-vm-image
  let imageLedger = createEmptyImageLedger(input.startedAt);
  const baked = await reconcileRailDesiredSha(imageLedger, input.desiredSha, device, imagePolicy, input.startedAt);
  if (baked.error || !baked.ledger.pinnedImageId || !baked.ledger.pinnedSha) {
    return failVerdict(io, paths, input.startedAt, 'golden-image-bake', baked.error ?? 'missing pinned golden image');
  }
  imageLedger = baked.ledger;
  const pinnedImageId = imageLedger.pinnedImageId!;
  const pinnedSha = imageLedger.pinnedSha!;

  // 2. Launch & sanitize each required provider VM (gcp 1 + aws 1) -> READY receipts
  const vmByProvider = new Map<BurstCloudProvider, CleanupVmSpec>();
  for (const vm of input.vms) vmByProvider.set(vm.provider, vm);

  const readyAt = new Date(input.startedAt.getTime() + 5 * 60_000);
  for (const provider of policy.providers.required) {
    const spec = vmByProvider.get(provider);
    if (!spec) {
      return failVerdict(io, paths, input.startedAt, 'vm-launch', `missing VM spec for required provider ${provider}`);
    }
    const launched = await launchPinnedVm(imageLedger, spec.vmId, device, imagePolicy, input.startedAt);
    if (launched.error || !launched.launched) {
      return failVerdict(io, paths, input.startedAt, 'vm-launch', `${provider}/${spec.vmId}: ${launched.error ?? 'launch failed'}`);
    }
    imageLedger = launched.ledger;

    appendVmLifecycleEvent(
      paths.lifecycleLedger,
      { vmId: spec.vmId, provider, action: 'start', actor: input.actor, reason: 'host-cleanup-burst', atMs: input.startedAt.getTime() },
      { policy: lifecyclePolicy },
    );

    const sanitized = await device.sanitizeVm({ provider, vmId: spec.vmId, imageId: pinnedImageId, buildSha: pinnedSha });
    if (!sanitized.ok || !sanitized.sanitized || sanitized.redCount !== 0) {
      return failVerdict(
        io,
        paths,
        readyAt,
        'vm-sanitize',
        `${provider}/${spec.vmId} sanitize failed: ${sanitized.error ?? `redCount=${sanitized.redCount}`}`,
      );
    }

    const readyReceipt: CleanupVmReadyReceipt = {
      schema: 'cleanup-vm-ready/v1',
      provider,
      vmId: spec.vmId,
      imageId: pinnedImageId,
      buildSha: pinnedSha,
      sanitized: true,
      redCount: 0,
      ready: true,
      readyAt: readyAt.toISOString(),
    };
    try {
      io.writeReceipt(paths.ready[provider], `${JSON.stringify(readyReceipt, null, 2)}\n`);
    } catch (error) {
      return failVerdict(
        io,
        paths,
        readyAt,
        'write-ready-receipt',
        `READY receipt write failed (${provider}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // 3. Execute real work (hand / check / pregate) -> work-pass receipt
  const workVm = vmByProvider.get(input.work.provider);
  if (!workVm) {
    return failVerdict(io, paths, readyAt, 'work-failed', `work target provider ${input.work.provider} not found`);
  }
  const workFinishedAt = new Date(readyAt.getTime() + 10 * 60_000);
  const workOut = await device.runWork({
    provider: input.work.provider,
    vmId: workVm.vmId,
    kind: input.work.kind,
    workRef: input.work.workRef,
  });
  const workReceipt: CleanupVmWorkReceipt = {
    schema: 'cleanup-vm-work/v1',
    passes: workOut.ok && workOut.passed ? 1 : 0,
    passed: workOut.ok && workOut.passed,
    runs: [
      {
        vmId: workVm.vmId,
        provider: input.work.provider,
        kind: input.work.kind,
        workRef: input.work.workRef,
        passed: workOut.ok && workOut.passed,
        finishedAt: workFinishedAt.toISOString(),
        detail: workOut.detail,
      },
    ],
  };
  try {
    io.writeReceipt(paths.work, `${JSON.stringify(workReceipt, null, 2)}\n`);
  } catch (error) {
    return failVerdict(
      io,
      paths,
      workFinishedAt,
      'write-work-receipt',
      `work receipt write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!workReceipt.passed) {
    return failVerdict(io, paths, workFinishedAt, 'work-failed', `burst work failed: ${workOut.detail}`);
  }

  // 4. Stop both VMs at cleanupEndedAt or maxDurationMin (3h), whichever comes first
  const deadlineMs = input.startedAt.getTime() + policy.window.maxDurationMin * 60_000;
  const cleanupMs = input.cleanupEndedAt ? input.cleanupEndedAt.getTime() : deadlineMs;
  const stopMs = Math.min(deadlineMs, Math.max(workFinishedAt.getTime(), cleanupMs));
  const stopAt = new Date(stopMs);
  const stopReason: BurstStopReason = input.cleanupEndedAt && cleanupMs <= deadlineMs ? 'cleanup-ended' : 'window-expired';
  const durationMin = Math.round((stopMs - input.startedAt.getTime()) / 60_000);

  const leases: Lease[] = [];
  for (const provider of policy.providers.required) {
    const spec = vmByProvider.get(provider)!;
    const stopped = await device.stopVm({ provider, vmId: spec.vmId, reason: stopReason, at: stopAt });
    if (!stopped.ok) {
      return failVerdict(io, paths, stopAt, 'vm-stop', `${provider}/${spec.vmId} stop failed: ${stopped.error ?? 'unknown'}`);
    }
    appendVmLifecycleEvent(
      paths.lifecycleLedger,
      {
        vmId: spec.vmId,
        provider,
        action: 'stop',
        actor: input.actor,
        reason: stopReason,
        atMs: stopAt.getTime(),
        restartCommand: stopped.restartCommand,
        diskPreserved: stopped.diskPreserved,
      },
      { policy: lifecyclePolicy },
    );
    const stopReceipt: CleanupVmStopReceipt = {
      schema: 'cleanup-vm-stop/v1',
      provider,
      vmId: spec.vmId,
      reason: stopReason,
      stoppedAt: stopAt.toISOString(),
      durationMin,
      restartCommand: stopped.restartCommand,
      diskPreserved: stopped.diskPreserved,
    };
    try {
      io.writeReceipt(paths.stop[provider], `${JSON.stringify(stopReceipt, null, 2)}\n`);
    } catch (error) {
      return failVerdict(
        io,
        paths,
        stopAt,
        'write-stop-receipt',
        `stop receipt write failed (${provider}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    leases.push({
      id: `cleanup-${provider}-${spec.vmId}`,
      host: spec.vmId,
      ttlMin: policy.window.maxDurationMin,
      budgetUsd: null,
      reason: 'host-cleanup-burst',
      requester: input.actor,
      state: 'stopped',
      requestedAt: input.startedAt.toISOString(),
      startedAt: input.startedAt.toISOString(),
      endsAt: new Date(deadlineMs).toISOString(),
      stoppedAt: stopAt.toISOString(),
      ratePerHourUsd: spec.ratePerHourUsd,
    });
  }

  // 5. Compute alloc cost receipt via spend.ts (res-budget.yaml monthly cap)
  const spend = monthSpend(leases, stopAt, budget);
  const withinCap = spend.capKrw !== null && spend.estKrw <= spend.capKrw;
  const allocReceipt: CleanupVmAllocReceipt = {
    schema: 'cleanup-vm-alloc/v1',
    month: spend.month,
    estUsd: spend.estUsd,
    estKrw: spend.estKrw,
    capKrw: spend.capKrw,
    withinCap,
    line: spendLine(spend),
    recordedAt: stopAt.toISOString(),
    spend,
  };
  try {
    io.writeReceipt(paths.alloc, `${JSON.stringify(allocReceipt, null, 2)}\n`);
  } catch (error) {
    return failVerdict(
      io,
      paths,
      stopAt,
      'write-alloc-receipt',
      `alloc cost receipt write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // 6. Read back and verify all receipts (cat <READY·작업·종료·alloc 영수>)
  return verifyCleanupVmBurstReceipts(paths, policy, io, stopAt);
}
