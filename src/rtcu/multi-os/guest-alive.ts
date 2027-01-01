import type { PrlRun } from '../../land-graph/win-scenario-prlctl-transport.js';

/** Read Windows restart indicators without changing update policy. Unknown is not clear. */
export function windowsRestartPending(run: PrlRun, vm: string): boolean | null {
  try {
    const script = "$ErrorActionPreference='Stop'; $cbs=Test-Path -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'; $wu=Test-Path -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'; $sm=Get-ItemProperty -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager'; if ($cbs -or $wu -or $sm.PendingFileRenameOperations) { 'pending' } else { 'clear' }";
    const result = run(['exec', vm, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 30_000);
    if (result.status !== 0 || result.timedOut) return null;
    const answer = result.stdout.trim();
    return answer === 'pending' ? true : answer === 'clear' ? false : null;
  } catch { return null; }
}

/** Observe Windows itself, not the carrier's clock or the VM's process lifetime. */
export function windowsBootTime(run: PrlRun, vm: string): string | null {
  try {
    const r = run(['exec', vm, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      "(Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToUniversalTime().ToString('o')"], 30_000);
    if (r.status !== 0 || r.timedOut) return null;
    const value = r.stdout.trim();
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value)) return null;
    const time = Date.parse(value);
    // Date.parse normalizes some impossible dates (for example February 30).
    // Such an answer is not evidence of either a restart or an unchanged boot.
    if (!Number.isFinite(time) || new Date(time).toISOString() !== `${value.slice(0, 23)}Z`) return null;
    return value;
  } catch { return null; }
}

/** Unknown observations are not proof that the guest is still on the same boot. */
export function checkWindowsBoot(run: PrlRun, vm: string, initial: string): string | null {
  const current = windowsBootTime(run, vm);
  if (!current) return 'Could not verify when Windows started. Ask a person before continuing.';
  if (current !== initial) return `Windows restarted at ${current}. Ask a person before continuing; unverified work may be lost.`;
  return null;
}
