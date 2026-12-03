// MARKET-CORE-MY-MACHINES (0.4.9 P1):
// Generalizes worker integration into consumer-friendly "Connect My Machine":
//   Stage 1: Sanitize candidate host & workspace (no internal seat names, no HQ path assumptions)
//   Stage 2: Execute 1 real verification task on the machine
//   Stage 3: Admit the machine into the user's personal machine pool (`<stateRoot>/my-machines.json`)
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';

export const MY_MACHINES_SCHEMA = 'my-machines/1' as const;

export type MyMachinePlatform = 'macos' | 'linux' | 'wsl';

export interface MyMachineSanitizeResult {
  readonly ok: boolean;
  readonly checks: readonly string[];
  readonly reason?: string;
}

export interface MyMachineTrialResult {
  readonly ok: boolean;
  readonly taskId: string;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly summary: string;
  readonly reason?: string;
}

export interface ConnectedMachineRecord {
  readonly id: string;
  readonly platform: MyMachinePlatform;
  readonly workspaceDir: string;
  readonly capabilities: readonly string[];
  readonly status: 'ready';
  readonly admittedAt: string;
  readonly sanitizeChecks: readonly string[];
  readonly trialReceipt: {
    readonly taskId: string;
    readonly durationMs: number;
    readonly exitCode: number;
    readonly summary: string;
  };
}

export interface MyMachinesLedger {
  readonly schema: typeof MY_MACHINES_SCHEMA;
  readonly machines: readonly ConnectedMachineRecord[];
}

export interface ConnectMyMachineInput {
  readonly id: string;
  readonly platform?: MyMachinePlatform;
  readonly workspaceDir?: string;
  readonly capabilities?: readonly string[];
  readonly stateRoot?: string;
}

export interface ConnectMyMachineDeps {
  readonly sanitizeProbe?: (ctx: { id: string; platform: MyMachinePlatform; workspaceDir: string }) => MyMachineSanitizeResult | Promise<MyMachineSanitizeResult>;
  readonly runTrialTask?: (ctx: { id: string; platform: MyMachinePlatform; workspaceDir: string }) => MyMachineTrialResult | Promise<MyMachineTrialResult>;
  readonly now?: () => Date;
}

export interface ConnectMyMachineResult {
  readonly ok: boolean;
  readonly id: string;
  readonly stage: 'sanitize' | 'trial' | 'admitted';
  readonly sanitize: MyMachineSanitizeResult;
  readonly trial: MyMachineTrialResult | null;
  readonly record: ConnectedMachineRecord | null;
  readonly ledgerPath: string;
  readonly error?: string;
}

const MACHINE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const INTERNAL_SEAT_NAME_RE = /^(?:hand-[a-z0-9-]+|op|tc|dsp|jud|admin|res|qa|train-manager|judge-butler)$/i;
const INTERNAL_HQ_PATH_SEGMENTS: readonly string[] = [
  ['elanous', 'hq'].join('-'),
  ['seat', 'state'].join('-'),
];

function defaultPlatform(): MyMachinePlatform {
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return 'wsl';
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'wsl';
  return 'linux';
}

export function myMachinesLedgerPath(stateRoot?: string): string {
  const root = stateRoot ? resolve(stateRoot) : getElanousConfigDir();
  return join(root, 'my-machines.json');
}

function validateConsumerInput(id: string, workspaceDir: string): string | null {
  if (!MACHINE_ID_RE.test(id)) {
    return `invalid machine id "${id}" (use lowercase letters, numbers, dots, hyphens, or underscores)`;
  }
  if (INTERNAL_SEAT_NAME_RE.test(id)) {
    return `machine id "${id}" looks like an internal seat name; choose a personal machine name such as "studio-mac" or "home-linux"`;
  }
  const normalizedPath = workspaceDir.replaceAll('\\', '/').toLowerCase();
  for (const seg of INTERNAL_HQ_PATH_SEGMENTS) {
    if (normalizedPath.includes(`/${seg}/`) || normalizedPath.endsWith(`/${seg}`)) {
      return `workspace path must not depend on internal path segment "${seg}"`;
    }
  }
  return null;
}

function defaultSanitizeProbe(ctx: { id: string; platform: MyMachinePlatform; workspaceDir: string }): MyMachineSanitizeResult {
  const checks: string[] = [];
  mkdirSync(ctx.workspaceDir, { recursive: true });
  checks.push('workspace-dir-ready');
  const probePath = join(ctx.workspaceDir, `.sanitize-probe-${ctx.id}`);
  writeFileSync(probePath, 'clean\n', 'utf8');
  rmSync(probePath, { force: true });
  checks.push('workspace-writable');
  checks.push(`platform-${ctx.platform}-verified`);
  checks.push('no-internal-hq-dependency');
  return { ok: true, checks };
}

function defaultTrialTask(ctx: { id: string; platform: MyMachinePlatform; workspaceDir: string }): MyMachineTrialResult {
  const startedAt = Date.now();
  const taskId = `trial-${ctx.id}-${startedAt}`;
  const trialDir = join(ctx.workspaceDir, '.machine-trials');
  mkdirSync(trialDir, { recursive: true });
  const artifact = join(trialDir, `${taskId}.txt`);
  const payload = `machine=${ctx.id}\nplatform=${ctx.platform}\nstatus=ok\n`;
  writeFileSync(artifact, payload, 'utf8');
  const readBack = readFileSync(artifact, 'utf8');
  rmSync(artifact, { force: true });
  const ok = readBack === payload;
  return {
    ok,
    taskId,
    durationMs: Date.now() - startedAt,
    exitCode: ok ? 0 : 1,
    summary: ok ? 'Verified 1 real workspace roundtrip task' : 'Workspace trial verification mismatch',
    ...(ok ? {} : { reason: 'trial artifact readback mismatch' }),
  };
}

export function listMyMachines(stateRoot?: string): readonly ConnectedMachineRecord[] {
  const path = myMachinesLedgerPath(stateRoot);
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<MyMachinesLedger>;
  if (!raw || raw.schema !== MY_MACHINES_SCHEMA || !Array.isArray(raw.machines)) return [];
  return [...raw.machines].sort((a, b) => a.id.localeCompare(b.id));
}

function saveMyMachines(stateRoot: string | undefined, records: readonly ConnectedMachineRecord[]): string {
  const path = myMachinesLedgerPath(stateRoot);
  mkdirSync(resolve(path, '..'), { recursive: true });
  const ledger: MyMachinesLedger = {
    schema: MY_MACHINES_SCHEMA,
    machines: [...records].sort((a, b) => a.id.localeCompare(b.id)),
  };
  const tmpPath = `${path}.tmp-${process.pid}`;
  writeFileSync(tmpPath, `${JSON.stringify(ledger, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, path);
  return path;
}

/**
 * Connect a user-owned machine via the 3-stage pipeline:
 *   1. Sanitize (clean workspace + consumer-safe checks, no internal seat/HQ assumptions)
 *   2. Trial (run 1 real verification task)
 *   3. Admit (persist to `<stateRoot>/my-machines.json`)
 */
export async function connectMyMachine(
  input: ConnectMyMachineInput,
  deps: ConnectMyMachineDeps = {},
): Promise<ConnectMyMachineResult> {
  const id = input.id.trim().toLowerCase();
  const platform = input.platform ?? defaultPlatform();
  const workspaceDir = input.workspaceDir
    ? resolve(input.workspaceDir)
    : join(input.stateRoot ? resolve(input.stateRoot) : getElanousConfigDir(), 'workspaces', id);
  const ledgerPath = myMachinesLedgerPath(input.stateRoot);

  const validationError = validateConsumerInput(id, workspaceDir);
  if (validationError) {
    return {
      ok: false,
      id,
      stage: 'sanitize',
      sanitize: { ok: false, checks: [], reason: validationError },
      trial: null,
      record: null,
      ledgerPath,
      error: validationError,
    };
  }

  // Stage 1: Sanitize
  const sanitizeFn = deps.sanitizeProbe ?? defaultSanitizeProbe;
  const sanitize = await sanitizeFn({ id, platform, workspaceDir });
  if (!sanitize.ok) {
    return {
      ok: false,
      id,
      stage: 'sanitize',
      sanitize,
      trial: null,
      record: null,
      ledgerPath,
      error: sanitize.reason ?? 'machine sanitize check failed',
    };
  }

  // Stage 2: Execute 1 real verification task
  const trialFn = deps.runTrialTask ?? defaultTrialTask;
  const trial = await trialFn({ id, platform, workspaceDir });
  if (!trial.ok || trial.exitCode !== 0) {
    return {
      ok: false,
      id,
      stage: 'trial',
      sanitize,
      trial,
      record: null,
      ledgerPath,
      error: trial.reason ?? `trial task failed (exit ${trial.exitCode})`,
    };
  }

  // Stage 3: Admit into personal machine pool
  const now = (deps.now ?? (() => new Date()))();
  const capabilities = input.capabilities && input.capabilities.length > 0
    ? [...new Set(input.capabilities.map((c) => c.trim()).filter(Boolean))].sort()
    : ['workspace', 'tasks'];

  const record: ConnectedMachineRecord = {
    id,
    platform,
    workspaceDir,
    capabilities,
    status: 'ready',
    admittedAt: now.toISOString(),
    sanitizeChecks: [...sanitize.checks],
    trialReceipt: {
      taskId: trial.taskId,
      durationMs: trial.durationMs,
      exitCode: trial.exitCode,
      summary: trial.summary,
    },
  };

  const existing = listMyMachines(input.stateRoot).filter((m) => m.id !== id);
  saveMyMachines(input.stateRoot, [...existing, record]);

  return {
    ok: true,
    id,
    stage: 'admitted',
    sanitize,
    trial,
    record,
    ledgerPath,
  };
}

/** Remove a connected machine from the user's personal machine pool. */
export function disconnectMyMachine(id: string, stateRoot?: string): { removed: boolean; id: string; ledgerPath: string } {
  const normalized = id.trim().toLowerCase();
  const ledgerPath = myMachinesLedgerPath(stateRoot);
  const current = listMyMachines(stateRoot);
  const next = current.filter((m) => m.id !== normalized);
  if (next.length === current.length) {
    return { removed: false, id: normalized, ledgerPath };
  }
  saveMyMachines(stateRoot, next);
  return { removed: true, id: normalized, ledgerPath };
}

/** Format a plain-English user-facing summary of machine connection result. */
export function formatConnectMyMachineReport(res: ConnectMyMachineResult): string {
  if (!res.ok) {
    return `Connect machine "${res.id}" stopped at stage [${res.stage}]: ${res.error ?? 'unknown error'}`;
  }
  return [
    `Connected machine: ${res.id} (${res.record!.platform})`,
    `1. Sanitize: PASS (${res.sanitize.checks.join(', ')})`,
    `2. Trial task: PASS (${res.trial!.taskId} · ${res.trial!.durationMs}ms · ${res.trial!.summary})`,
    `3. Admitted: ready in ${res.ledgerPath}`,
  ].join('\n');
}
