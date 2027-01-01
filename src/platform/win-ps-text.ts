import { spawnSync, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncReturns } from 'node:child_process';
import { spawnWindowsPowerShell } from './win-powershell-child.cjs';

/** Run a script without relying on the Windows command-line code page. */
export function runPowerShellText(
  script: string, input: string, version: string | null, file: string,
  run: (file: string, args: readonly string[], options: SpawnSyncOptionsWithBufferEncoding) => SpawnSyncReturns<Buffer> = spawnSync,
): { status: number | null; stdout: string; stderr: string; error?: Error } {
  const encoded = Buffer.from(wrapForPowerShell(script, version), 'utf16le').toString('base64');
  const result = spawnWindowsPowerShell((exe, args, env) => run(exe, args, {
    env, windowsHide: true, input: Buffer.from(input, 'utf8'),
  }), ['-NonInteractive', '-STA', '-EncodedCommand', encoded], process.env, file);
  return { status: result.status, stdout: decodePowerShell(result.stdout ?? Buffer.alloc(0)),
    stderr: decodePowerShell(result.stderr ?? Buffer.alloc(0)), error: result.error };
}

/** Prepare redirected PowerShell streams without changing the machine's code page. */
export function wrapForPowerShell(script: string, version: string | null): string {
  const defaults = !version || /^5(?:\.|$)/.test(version)
    ? "$PSDefaultParameterValues['*:Encoding'] = 'utf8'\n" : '';
  return `$utf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
${defaults}${script}`;
}

/** Select the encoding independently for each line; invalid bytes become U+FFFD. */
export function decodePowerShell(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const korean = new TextDecoder('euc-kr', { fatal: true });
  const unknown = new TextDecoder('euc-kr');
  const decode = (line: Uint8Array) => {
    try { return utf8.decode(line); } catch {
      try { return korean.decode(line); } catch { return unknown.decode(line); }
    }
  };
  let start = 0;
  let result = '';
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 10) {
      result += decode(bytes.subarray(start, i + 1));
      start = i + 1;
    }
  }
  return result + decode(bytes.subarray(start));
}
