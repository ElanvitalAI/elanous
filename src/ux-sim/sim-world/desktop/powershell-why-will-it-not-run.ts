import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERSHELL-WHY-WILL-IT-NOT-RUN', title: 'Inspect a script signature without changing trust',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'script-inspect-'));
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const path = join(root, 'user file ü.ps1'), wrapper = join(root, 'fake-windows.ps1');
    let output: string[] = [], errors: string[] = [], argumentsSeen: string[] = [], status = 'HashMismatch', policy = 'AllSigned', scope = 'LocalMachine', zone = '', event = '';
    try {
      writeFileSync(path, 'example');
      // The PowerShell command is fake Windows; the script under test is the shipped file.
      writeFileSync(wrapper, `function Get-AuthenticodeSignature { param($LiteralPath) [pscustomobject]@{ Status = $env:FAKE_STATUS; SignerCertificate = [pscustomobject]@{ Subject = 'CN=Example' } } }
function Get-ExecutionPolicy { param([switch]$List) [pscustomobject]@{ Scope = $env:FAKE_SCOPE; ExecutionPolicy = $env:FAKE_POLICY } }
function Get-Item { param($LiteralPath, $Stream, [switch]$Force) if ($Stream) { if ($env:FAKE_ZONE) { return 'zone' }; return }; Microsoft.PowerShell.Management\\Get-Item -LiteralPath $LiteralPath -Force:$Force }
function Get-Content { param($LiteralPath, $Stream) "ZoneId=$env:FAKE_ZONE", 'HostUrl=https://example.test/script.ps1' }
function Get-WinEvent { param($FilterHashtable) if ($env:FAKE_EVENT -and $FilterHashtable.LogName -like '*AppLocker*') { $escaped = [System.Security.SecurityElement]::Escape($env:FAKE_EVENT); [pscustomobject]@{ Id = 8004; TimeCreated = [DateTime]::UtcNow; ToXml = $null } | Add-Member -MemberType ScriptMethod -Name ToXml -Value { "<Event><EventData><Data>$env:FAKE_EVENT</Data></EventData></Event>" } -PassThru -Force } }
. $env:SHIPPED_SCRIPT
`);
      console.log = (...v) => output.push(v.join(' ')); console.error = (...v) => errors.push(v.join(' '));
      const invoke = async (input: object) => {
        output = []; errors = []; process.exitCode = 0;
        const inputFile = join(root, 'input.json'); writeFileSync(inputFile, JSON.stringify(input));
        const program = new Command();
        registerWinDoCommands(program, { root: process.cwd(), spawn: (_file, args, env, data) => {
          argumentsSeen = args;
          const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', wrapper], { input: data, encoding: 'utf8', env: { ...env, FAKE_STATUS: status, FAKE_POLICY: policy, FAKE_SCOPE: scope, FAKE_ZONE: zone, FAKE_EVENT: event, SHIPPED_SCRIPT: join(process.cwd(), 'scripts/win-actions/script-why.ps1') } });
          return { status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error };
        } });
        await program.parseAsync(['node', 'cli', 'win', 'do', 'script.why', '--input', inputFile]);
        return output[0] ? JSON.parse(output[0]) : { errors };
      };
      const check = (condition: boolean, expected: string, observed: unknown) => { if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
      const reason = (result: any) => result.result?.result?.reasons?.map((r: any) => r.code);
      let result = await invoke({ path });
      check(result.ok && reason(result)?.join(',') === 'altered_signature' && result.result?.result?.signer === 'CN=Example', 'altered_signature and signer', result);
      check(!argumentsSeen.some(arg => arg.includes(path)), 'no user path in PowerShell arguments', argumentsSeen);
      status = 'NotTrusted'; result = await invoke({ path });
      check(reason(result)?.join(',') === 'untrusted_signer', 'untrusted_signer', result);
      status = 'NotSigned'; policy = 'RemoteSigned'; zone = '3'; result = await invoke({ path });
      check(reason(result)?.join(',') === 'downloaded_file' && result.result.result.origin === 'https://example.test/script.ps1', 'downloaded_file with origin', result);
      policy = 'Restricted'; scope = 'MachinePolicy'; result = await invoke({ path });
      check(reason(result)?.join(',') === 'company_restriction', 'company_restriction', result);
      policy = 'Bypass'; scope = 'Process'; zone = ''; status = 'Valid'; result = await invoke({ path });
      check(reason(result)?.join(',') === 'no_detected_restriction', 'no_detected_restriction', result);
      policy = 'AllSigned'; status = 'HashMismatch'; event = path; result = await invoke({ path });
      check(reason(result)?.join(',') === 'application_control,altered_signature', 'application control before altered signature', result);
      result = await invoke({ path: '' });
      check(!result.ok && result.result?.error?.code === 'inspection_failed', 'empty path fails closed', result);
      ctx.recorder.event('script.signature.inspect', { ok: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { console.log = oldLog; console.error = oldError; process.exitCode = oldExit; rmSync(root, { recursive: true, force: true }); }
  },
}];
