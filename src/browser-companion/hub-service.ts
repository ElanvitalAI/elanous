// Service definitions for the companion hub. No shell is involved in launching the hub.
import policy from '../../graphs/policies/browser-companion.yaml';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { effectiveStateRoot } from '../instance/resolve.js';

const xml = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
// systemd ExecStart has its own quoting rules; percent signs are specifiers even inside quotes.
const unitArg = (value: string): string => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('\n', '\\n')}"`;

export function serviceIdentity(): { name: string; restartDelaySeconds: number } {
  const service = policy.service;
  if (!service || typeof service.name !== 'string' || !/^[a-zA-Z0-9.-]+$/.test(service.name) || !Number.isInteger(service.restart_delay_seconds) || service.restart_delay_seconds < 1) throw new Error('invalid companion service policy');
  return { name: service.name, restartDelaySeconds: service.restart_delay_seconds };
}

export function renderLaunchdService(executable: string, args: string[], logPath: string): string {
  const { name, restartDelaySeconds } = serviceIdentity();
  const argv = [executable, ...args].map(arg => `    <string>${xml(arg)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n  <key>Label</key><string>${xml(name)}</string>\n  <key>ProgramArguments</key><array>\n${argv}\n  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>ThrottleInterval</key><integer>${restartDelaySeconds}</integer>\n  <key>StandardOutPath</key><string>${xml(logPath)}</string>\n  <key>StandardErrorPath</key><string>${xml(logPath)}</string>\n</dict></plist>\n`;
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.stderr.trim() ?? `exit ${result.status}`}`);
}

/** Register and start, or stop/restart the per-user service. */
export function controlHubService(action: 'install' | 'stop' | 'restart', executable: string, args: string[], platform = process.platform, home = homedir()): string {
  const { name } = serviceIdentity();
  if (platform === 'darwin') {
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error('Cannot identify the current user for launchd');
    const domain = `gui/${uid}`;
    const path = join(home, 'Library', 'LaunchAgents', `${name}.plist`);
    const logPath = join(effectiveStateRoot(), 'logs', 'browser-companion.log');
    if (action === 'install') {
      mkdirSync(dirname(path), { recursive: true });
      mkdirSync(dirname(logPath), { recursive: true });
      writeFileSync(path, renderLaunchdService(executable, args, logPath), { mode: 0o600 });
      run('launchctl', ['bootstrap', domain, path]);
    } else if (action === 'stop') {
      run('launchctl', ['bootout', `${domain}/${name}`]);
      unlinkSync(path);
    } else run('launchctl', ['kickstart', '-k', `${domain}/${name}`]);
    return `Companion service ${action === 'install' ? 'installed' : action === 'stop' ? 'stopped' : 'restarted'}. Logs: ${logPath}`;
  }
  if (platform === 'linux') {
    const unit = `${name}.service`;
    const path = join(home, '.config', 'systemd', 'user', unit);
    if (action === 'install') {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, renderSystemdService(executable, args), { mode: 0o600 });
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', '--now', unit]);
    } else if (action === 'stop') run('systemctl', ['--user', 'disable', '--now', unit]);
    else run('systemctl', ['--user', 'restart', unit]);
    return `Companion service ${action === 'install' ? 'installed' : action === 'stop' ? 'stopped' : 'restarted'}. Logs: journalctl --user -u ${unit}`;
  }
  if (platform === 'win32') {
    // Per-user Task Scheduler task: no elevation, starts at logon, restarts on failure after the policy delay.
    const xmlPath = join(effectiveStateRoot(), 'companion', `${name}.task.xml`);
    if (action === 'install') {
      mkdirSync(dirname(xmlPath), { recursive: true });
      // schtasks refuses an XML file that says UTF-16 and is not; any other encoding also loses a Korean account folder.
      writeFileSync(xmlPath, Buffer.from(`\uFEFF${renderWindowsService(executable, args)}`, 'utf16le'), { mode: 0o600 });
      run('schtasks', ['/Create', '/TN', name, '/XML', xmlPath, '/F']);
    } else if (action === 'stop') {
      run('schtasks', ['/End', '/TN', name]);
      run('schtasks', ['/Delete', '/TN', name, '/F']);
      unlinkSync(xmlPath);
    } else run('schtasks', ['/Run', '/TN', name]);
    return `Companion service ${action === 'install' ? 'installed' : action === 'stop' ? 'stopped' : 'restarted'}. Task: ${name}`;
  }
  throw new Error(`Companion service is not yet supported on ${platform}`);
}

export function renderSystemdService(executable: string, args: string[]): string {
  const { restartDelaySeconds } = serviceIdentity();
  return `[Unit]\nDescription=Elanous browser companion hub\n\n[Service]\nType=simple\nExecStart=${[executable, ...args].map(unitArg).join(' ')}\nRestart=always\nRestartSec=${restartDelaySeconds}\n\n[Install]\nWantedBy=default.target\n`;
}

/** Per-user Task Scheduler XML: logon trigger, the hub command, and a restart-on-failure after the policy delay (at least a minute). */
export function renderWindowsService(executable: string, args: string[]): string {
  const { name, restartDelaySeconds } = serviceIdentity();
  // Task Scheduler refuses a restart interval under one minute («Interval:PT5S» on a real PC).
  const interval = Math.max(60, restartDelaySeconds);
  return `<?xml version="1.0" encoding="UTF-16"?>\n<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\n  <RegistrationInfo>\n    <URI>\\${name}</URI>\n  </RegistrationInfo>\n  <Triggers>\n    <LogonTrigger>\n      <Enabled>true</Enabled>\n    </LogonTrigger>\n  </Triggers>\n  <Settings>\n    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\n    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\n    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\n    <RestartOnFailure>\n      <Interval>PT${interval}S</Interval>\n      <Count>3</Count>\n    </RestartOnFailure>\n    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\n    <AllowHardTerminate>true</AllowHardTerminate>\n    <StartWhenAvailable>true</StartWhenAvailable>\n  </Settings>\n  <Actions Context="LeastPrivilege">\n    <Exec>\n      <Command>${xml(executable)}</Command>\n      <Arguments>${xml(args.join(' '))}</Arguments>\n    </Exec>\n  </Actions>\n</Task>\n`;
}
