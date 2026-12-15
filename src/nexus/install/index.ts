// NEXUS · OS-resident daemon installer dispatcher (launchd · systemd --user · Windows logon task)
// Keeps darwin (launchd.ts) and linux (systemd.ts) paths unchanged while adding the win32 branch.

import {
  installLaunchd,
  statusLaunchd,
  uninstallLaunchd,
  type InstallOutcome as LaunchdInstallOutcome,
  type LaunchdOpts,
  type StatusOutcome as LaunchdStatusOutcome,
  type UninstallOutcome as LaunchdUninstallOutcome,
} from './launchd.js';
import {
  installSystemd,
  statusSystemd,
  uninstallSystemd,
  type InstallSystemdOutcome,
  type StatusSystemdOutcome,
  type SystemdOpts,
  type UninstallSystemdOutcome,
} from './systemd.js';
import {
  installWindowsLogonTask,
  statusWindowsLogonTask,
  uninstallWindowsLogonTask,
  type InstallWindowsLogonOutcome,
  type StatusWindowsLogonOutcome,
  type UninstallWindowsLogonOutcome,
  type WindowsLogonOpts,
} from './windows-logon.js';

export type ResidentBackend = 'launchd' | 'systemd' | 'windows-logon' | 'unsupported';

export function selectResidentBackend(platform: NodeJS.Platform = process.platform): ResidentBackend {
  if (platform === 'darwin') return 'launchd';
  if (platform === 'linux') return 'systemd';
  if (platform === 'win32') return 'windows-logon';
  return 'unsupported';
}

export interface ResidentDaemonOpts {
  platformOverride?: NodeJS.Platform;
  /** Optional world-ledger path injected via deps (never defaults to the production ledger here). */
  ledgerPath?: string;
  launchd?: LaunchdOpts;
  systemd?: SystemdOpts;
  // windowsLogon.ledgerPath overrides the top-level ledgerPath for Windows dispatch.
  windowsLogon?: WindowsLogonOpts;
}

export type InstallResidentOutcome =
  | { backend: 'launchd'; result: LaunchdInstallOutcome }
  | { backend: 'systemd'; result: InstallSystemdOutcome }
  | { backend: 'windows-logon'; result: InstallWindowsLogonOutcome }
  | { backend: 'unsupported'; result: { outcome: 'not-supported'; reason: string } };

export async function installResidentDaemon(opts: ResidentDaemonOpts = {}): Promise<InstallResidentOutcome> {
  const platform = opts.platformOverride ?? process.platform;
  const backend = selectResidentBackend(platform);
  if (backend === 'launchd') return { backend, result: await installLaunchd({ platformOverride: platform, ...opts.launchd }) };
  if (backend === 'systemd') return { backend, result: await installSystemd({ platformOverride: platform, ...opts.systemd }) };
  if (backend === 'windows-logon') {
    return {
      backend,
      result: await installWindowsLogonTask({
        platformOverride: platform,
        ...(opts.ledgerPath !== undefined ? { ledgerPath: opts.ledgerPath } : {}),
        ...opts.windowsLogon,
      }),
    };
  }
  return { backend: 'unsupported', result: { outcome: 'not-supported', reason: `resident daemon install is not supported on ${platform}` } };
}

export type UninstallResidentOutcome =
  | { backend: 'launchd'; result: LaunchdUninstallOutcome }
  | { backend: 'systemd'; result: UninstallSystemdOutcome }
  | { backend: 'windows-logon'; result: UninstallWindowsLogonOutcome }
  | { backend: 'unsupported'; result: { outcome: 'not-supported'; reason: string } };

export async function uninstallResidentDaemon(opts: ResidentDaemonOpts = {}): Promise<UninstallResidentOutcome> {
  const platform = opts.platformOverride ?? process.platform;
  const backend = selectResidentBackend(platform);
  if (backend === 'launchd') return { backend, result: await uninstallLaunchd({ platformOverride: platform, ...opts.launchd }) };
  if (backend === 'systemd') return { backend, result: await uninstallSystemd({ platformOverride: platform, ...opts.systemd }) };
  if (backend === 'windows-logon') {
    return {
      backend,
      result: await uninstallWindowsLogonTask({
        platformOverride: platform,
        ...(opts.ledgerPath !== undefined ? { ledgerPath: opts.ledgerPath } : {}),
        ...opts.windowsLogon,
      }),
    };
  }
  return { backend: 'unsupported', result: { outcome: 'not-supported', reason: `resident daemon uninstall is not supported on ${platform}` } };
}

export type StatusResidentOutcome =
  | { backend: 'launchd'; result: LaunchdStatusOutcome }
  | { backend: 'systemd'; result: StatusSystemdOutcome }
  | { backend: 'windows-logon'; result: StatusWindowsLogonOutcome }
  | { backend: 'unsupported'; result: { outcome: 'not-supported'; reason: string } };

export async function statusResidentDaemon(opts: ResidentDaemonOpts = {}): Promise<StatusResidentOutcome> {
  const platform = opts.platformOverride ?? process.platform;
  const backend = selectResidentBackend(platform);
  if (backend === 'launchd') return { backend, result: await statusLaunchd({ platformOverride: platform, ...opts.launchd }) };
  if (backend === 'systemd') return { backend, result: await statusSystemd({ platformOverride: platform, ...opts.systemd }) };
  if (backend === 'windows-logon') {
    return {
      backend,
      result: await statusWindowsLogonTask({
        platformOverride: platform,
        ...(opts.ledgerPath !== undefined ? { ledgerPath: opts.ledgerPath } : {}),
        ...opts.windowsLogon,
      }),
    };
  }
  return { backend: 'unsupported', result: { outcome: 'not-supported', reason: `resident daemon status is not supported on ${platform}` } };
}

export {
  installLaunchd,
  statusLaunchd,
  uninstallLaunchd,
  installSystemd,
  statusSystemd,
  uninstallSystemd,
  installWindowsLogonTask,
  statusWindowsLogonTask,
  uninstallWindowsLogonTask,
};
