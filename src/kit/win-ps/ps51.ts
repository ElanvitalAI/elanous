// WIN-PS51-OVER-SSH (12-17 · Skydive 0.4.18 전 확인 ①④) — the one way to run PowerShell on a Windows host over OpenSSH.
//
// S: the scenario runner ran `ssh <host> pwsh …` and the guardian's lease probe ran a POSIX script; a stock Windows host has
//    neither pwsh 7 nor sh, and elangram's ssh PATH does not even hold the WindowsPowerShell folder (`powershell` «not recognized»).
// C: every Windows step failed at its first line (12-17 06:05 run1 install FAIL · elangram registry down since 12-16 05:14Z).
// A: `cmd /c %SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -EncodedCommand <utf16le b64>` — PowerShell 5.1 ships with
//    every Windows 10/11 · `cmd /c` expands %SystemRoot% whether the OpenSSH default shell is cmd or PowerShell · the body crosses as
//    base64 (no quoting through two shells). No host literal, no OS branch on the caller — a non-Windows host just fails the call.
const PS51 = ['cmd', '/c', '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'] as const;

/** The remote argv tail for `ssh … <host> <argv>`: PowerShell 5.1 runs `body` (progress records off — they leak CLIXML). */
export function ps51Argv(body: string): string[] {
  return [...PS51, '-EncodedCommand', Buffer.from("$ProgressPreference='SilentlyContinue';" + body, 'utf16le').toString('base64')];
}

export function decodeProbeOutput(bytes: Buffer): string | null {
  for (const encoding of ['utf-8', 'euc-kr']) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes).trim(); }
    catch { /* Windows cmd may use CP949. Keep undecodable bytes for diagnosis. */ }
  }
  return null;
}
