# Run from a Windows checkout with dependencies installed. Only fixed verdicts
# cross the PS 5.1 pipe. Bun reads ConPTY bytes before any pipe transcoding.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$failed = $false
$driver = @'
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { existsSync, writeFileSync } from 'node:fs';
const load = file => import(pathToFileURL(join(process.env.PROBE_REPO, file)).href);
const { startPty, onPtyEvent, unregisterPty } = await load('src/pty-shell/registry.ts');
const { userShell, scriptShell, shellArgsFor } = await load('src/platform/default-shell.ts');
const { loadSideShellPolicy } = await load('src/els/side-shell-policy.ts');
const { waitMaxMs } = loadSideShellPolicy();
const row = process.argv[2];
function skip() { console.log('SKIP (not found)'); process.exit(0); }
function fail(stage) { console.log('FAIL (' + stage + ')'); process.exit(1); }
const interactive = row === 'PS5.1';
let opts;
let result = /TTY100:\uD55C\uAE00/;
writeFileSync('tty.ts', String.raw`
  if (!process.stdout.isTTY || process.stdout.columns !== 100) process.exit(1);
  console.log('TTY100:\uD55C\uAE00');
`);
if (interactive || row === 'pwsh') {
  let exe = Bun.which(interactive ? 'powershell.exe' : 'pwsh.exe');
  if (!exe && interactive && process.env.SystemRoot) {
    const fallback = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(fallback)) exe = fallback;
  }
  if (!exe) skip();
  const shell = userShell({ shellPath: exe });
  if (shell.kind !== (interactive ? 'powershell' : 'pwsh') || shell.path !== exe) fail('shell selection');
  const args = interactive
    ? [...shell.args, '-NoExit', '-Command', "Write-Output ('PTY'+'READY')"]
    : shellArgsFor(shell.kind, 'bun.exe tty.ts; exit $LASTEXITCODE');
  opts = { cmd: shell.path, args: ['-NoProfile', ...args] };
} else if (row === 'cmd') {
  if (!process.env.ComSpec || !existsSync(process.env.ComSpec)) skip();
  opts = { cmd: process.env.ComSpec, args: ['/d', '/c', 'bun.exe tty.ts'] };
} else if (row === 'Git-Bash') {
  const bash = scriptShell();
  if (!bash.found || !/[/\\]bash\.exe$/i.test(bash.path)) skip();
  opts = { shell: bash.path, cmd: 'echo hi && bun.exe tty.ts' };
} else if (row === 'codex.cmd') {
  const cmd = Bun.which('codex.cmd');
  if (!cmd || !/\.cmd$/i.test(cmd)) skip();
  opts = { cmd, args: ['--version'] };
  result = /codex-cli\s+\d+\.\d+\.\d+/;
} else process.exit(1);

const pty = startPty({ ...opts, cols: 100, rows: 31, workdir: process.cwd(),
  exactEnv: true, env: { ...process.env } });
let sent = false;
const stop = onPtyEvent(event => {
  if (!interactive || sent || event.id !== pty.id || event.type !== 'output') return;
  if (!pty.snapshot().includes('PTYREADY')) return;
  sent = true;
  pty.write('bun.exe tty.ts; Write-Output ("REG=" + (6*7)); exit $LASTEXITCODE\r');
});
const timer = setTimeout(() => { pty.kill('SIGKILL'); fail('timeout'); }, waitMaxMs);
await new Promise(resolve => pty.onExit(resolve));
clearTimeout(timer);
stop();
const text = pty.snapshot().replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const ok = pty.exitCode === 0 && result.test(text)
  && (!interactive || (sent && text.includes('REG=42')))
  && (row !== 'Git-Bash' || /\bhi\b/.test(text));
unregisterPty(pty.id);
if (pty.exitCode !== 0) fail('pty exit ' + (pty.exitCode ?? 'unknown'));
if (!ok) fail('output check');
console.log('PASS');
process.exit(0);
'@
New-Item -ItemType Directory -Path $root | Out-Null
try {
    Set-Content -LiteralPath (Join-Path $root 'probe.ts') -Value $driver -Encoding UTF8
    foreach ($row in 'PS5.1', 'pwsh', 'cmd', 'Git-Bash', 'codex.cmd') {
        $verdict = "FAIL $row (driver start)"
        $child = New-Object System.Diagnostics.Process
        try {
            $info = $child.StartInfo
            $info.FileName = (Get-Command bun.exe -CommandType Application | Select-Object -First 1).Source
            $info.Arguments = "probe.ts $row"
            $info.WorkingDirectory = $root
            $info.UseShellExecute = $false
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $info.EnvironmentVariables.Clear()
            foreach ($key in 'SystemRoot', 'ComSpec', 'ProgramFiles', 'PATHEXT', 'WINDIR') {
                $info.EnvironmentVariables[$key] = [Environment]::GetEnvironmentVariable($key)
            }
            $info.EnvironmentVariables['PATH'] = (Split-Path $info.FileName) + ';' + $env:PATH
            foreach ($key in 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
                              'ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR', 'CODEX_HOME') {
                $info.EnvironmentVariables[$key] = $root
            }
            $info.EnvironmentVariables['NODE_ENV'] = 'test'
            $info.EnvironmentVariables['PROBE_REPO'] = $repo
            [void]$child.Start()
            $stdout = $child.StandardOutput.ReadToEndAsync()
            $stderr = $child.StandardError.ReadToEndAsync()
            $child.WaitForExit()
            $code = $child.ExitCode
            $result = $stdout.Result.Trim()
            $verdict = "FAIL $row (driver exit $code)"
            if ($code -eq 0 -and $result -ceq 'PASS') {
                $verdict = "PASS $row"
            } elseif ($code -eq 0 -and $result -ceq 'SKIP (not found)') {
                $verdict = "SKIP $row (not found)"
            } elseif ($code -eq 1 -and $result -cmatch '^FAIL \((shell selection|timeout|output check|pty exit (-?[0-9]+|unknown))\)$') {
                $verdict = "FAIL $row ($($Matches[1]))"
            }
        } catch { $verdict = "FAIL $row (driver start)" } finally { $child.Dispose() }
        $verdict
        if ($verdict -like 'FAIL *') { $failed = $true }
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { exit 1 }
