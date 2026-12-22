/// <reference path="./powershell-text.d.ts" />
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { spawnWindowsPowerShell } from '../../../src/platform/win-powershell-child.cjs';
import kit from '../../../scripts/windows-setup.ps1' with { type: 'text' };
import command from './win-setup-task.ps1' with { type: 'text' };
import { firstRunPolicy } from './first-run-setup.js';

/** A fixed action from a trusted, installation-controlled policy, never from a caller. */
export interface ScheduledTaskAction {
  readonly fingerprint: string;
  readonly arguments: readonly string[];
}

export type ScheduledTaskAuthorization = 'allowed' | 'unknown-task' | 'arguments-mismatch' | 'signer-mismatch';

/**
 * Check an action before registration or execution. This is only an authorization
 * primitive: callers must independently establish the executable's Authenticode
 * signer and protect the registered task and executable from unprivileged writes.
 * No Windows scheduling or elevation is performed here.
 */
export function authorizeScheduledTask(
  policy: Readonly<Record<string, ScheduledTaskAction>>,
  name: string,
  args: readonly string[],
  verifiedFingerprint: string | null,
): ScheduledTaskAuthorization {
  if (!Object.hasOwn(policy, name)) return 'unknown-task';
  const action = policy[name];
  if (!action || !Array.isArray(action.arguments) || action.arguments.length !== args.length
    || action.arguments.some((arg, i) => arg !== args[i])) return 'arguments-mismatch';
  if (!action.fingerprint || !verifiedFingerprint || action.fingerprint !== verifiedFingerprint) return 'signer-mismatch';
  return 'allowed';
}

// Only the admin-provisioned, argument-free setup action can be requested.
// The executable is fixed to signed system PowerShell. Pin the script bytes
// independently so a different script under the same signer cannot qualify.
export const setupTaskName = 'ElanousWindowsSetup';
const fingerprint = createHash('sha256').update(kit).digest('hex').toUpperCase();
const policy = { [setupTaskName]: { fingerprint, arguments: [] } };
export type SchedulerProcess = (mode: 'inspect' | 'run', name: string) => Promise<string>;

const schedulerProcess: SchedulerProcess = async (mode, name) => {
  const { windowsKit, restart } = firstRunPolicy();
  const root = process.env.SystemRoot;
  if (!root || process.platform !== 'win32') return 'absent';
  // 대표 12-16 PowerShell = 7: inspecting/starting the task is not bootstrap, so the shared adapter picks the verified 7
  // (private runtime → system 7) and falls back to an isolated 5.1 only when no 7 exists. The registered task ACTION
  // stays the signed System32 5.1 (win-setup-task.ps1 checks Path + Authenticode) — that is the UAC elevation entry.
  return new Promise(resolve => {
    spawnWindowsPowerShell((file, args, env) => execFile(file, args, {
      windowsHide: true, timeout: mode === 'run' ? windowsKit.timeoutMs : restart.timeoutMs, env,
    }, (error, stdout) => resolve(error ? 'failed' : String(stdout).trim())), ['-NoProfile', '-NonInteractive', '-Command', command],
    { ...process.env, ELANOUS_TASK_NAME: name, ELANOUS_TASK_MODE: mode,
      ELANOUS_TASK_HASH: fingerprint, ELANOUS_TASK_POLL: String(windowsKit.pollMs) });
  });
};

export async function inspectSetupTask(scheduler: SchedulerProcess = schedulerProcess) {
  const observed = await scheduler('inspect', setupTaskName);
  if (observed === 'absent') return 'absent';
  return authorizeScheduledTask(policy, setupTaskName, [], observed) === 'allowed'
    ? 'registered' : 'fingerprint-mismatch';
}

export async function runAdminTask(name: string, args: readonly string[], scheduler: SchedulerProcess = schedulerProcess) {
  if (!Object.hasOwn(policy, name) || args.length) return 'denied';
  if (await inspectSetupTask(scheduler) !== 'registered') return 'uac';
  const outcome = await scheduler('run', name);
  // Only explicit pre-launch failures are safe to retry through UAC.
  if (outcome === 'absent' || outcome === 'mismatch') return 'uac';
  // A lost acknowledgement can mean the kit already started. Never launch twice.
  return outcome === 'completed' ? 'completed' : 'failed';
}
