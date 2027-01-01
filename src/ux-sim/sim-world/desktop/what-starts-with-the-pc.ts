import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import type { SimWorldScenario } from '../types.js';

function runPowerShell(fixture: string, root: string, env: NodeJS.ProcessEnv, input: string) {
  const child = spawnSync('pwsh', ['-NoProfile', '-File', fixture], { env: { ...env, SIM_STARTUP_SCRIPT: join(root, 'scripts/win-actions/startup.ps1') }, input, encoding: 'utf8' });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr, error: child.error };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHAT-STARTS-WITH-THE-PC', title: 'Run entries and sign-in tasks show their state',
  async run(ctx) {
    const root = process.cwd(), output: string[] = [], errors: string[] = [];
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const oldMode = process.env.SIM_STARTUP_MODE;
    try {
      const fixture = join(ctx.universeRoot, 'registry.ps1');
      // Fake the Windows registry only; execute the shipped PowerShell script itself.
      writeFileSync(fixture, String.raw`
class FakeKey {
  [bool] $approved
  [bool] $machine
  FakeKey([bool] $approved, [bool] $machine) { $this.approved = $approved; $this.machine = $machine }
  [string[]] GetValueNames() {
    if ($env:SIM_STARTUP_MODE -eq 'empty') { return @() }
    if ($env:SIM_STARTUP_MODE -eq 'failure') { throw 'registry read denied' }
    if ($this.machine) { return @('Fir') }
    return @('Amber', 'Birch', 'Cedar', 'Dune', 'Elm')
  }
  [object] GetValue([string] $name, [object] $fallback) {
    if ($env:SIM_STARTUP_MODE -eq 'malformed' -and ($name -eq 'Amber' -or $name -eq 'Iris.lnk')) { return [byte[]]@(2) }
    if ($name -eq 'Fir' -or $name -eq 'Iris.lnk') { return [byte[]]@(3,0,0,0,0,0,0,0,0,0,0,0) }
    if ($name -eq 'Birch' -and $env:SIM_STARTUP_MODE -eq 'malformed') { return [byte[]]@(3) }
    if ($name -eq 'Birch') { return [byte[]]@(3,0,0,0,0,0,0,0,0,0,0,0) }
    return $null
  }
  [object] GetValue([string] $name, [object] $fallback, [string] $options) {
    if ($name -eq 'Elm') { return '"C:\Apps\Elm Helper.cmd" --open' }
    return "C:\Apps\$name.exe"
  }
}
function Get-ScheduledTask {
  if ($env:SIM_STARTUP_MODE -eq 'failure' -or $env:SIM_STARTUP_MODE -eq 'task-denied') { throw 'task read denied' }
  if ($env:SIM_STARTUP_MODE -eq 'empty') { return @() }
  return @(
    [pscustomobject]@{ TaskName = 'Grove'; TaskPath = '\Fictional\'; Actions = @(@{ Execute = 'C:\Apps\Birch.exe' }); Settings = @{ Enabled = $false }; Triggers = @(@{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } }) },
    [pscustomobject]@{ TaskName = 'Juniper'; TaskPath = '\Fictional\'; Author = 'Juniper Works'; Actions = @(); Settings = @{ Enabled = $true }; Triggers = @(@{ Enabled = $false; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } }) },
    [pscustomobject]@{ TaskName = 'Kite'; TaskPath = '\Fictional\'; Author = 'Kite Works'; Actions = @(); Settings = @{ Enabled = $true }; Triggers = @(@{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } }) },
    [pscustomobject]@{ TaskName = 'Daily'; TaskPath = '\'; Author = 'Other'; Settings = @{ Enabled = $true }; Triggers = @(@{ CimClass = @{ CimClassName = 'MSFT_TaskDailyTrigger' } }) }
  )
}
function Export-ScheduledTask {
  param([string] $TaskName, [string] $TaskPath)
  if ($TaskName -eq 'Grove' -and $env:SIM_STARTUP_MODE -ne 'definition-denied') { return '<Task xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Author>Grove Works</Author><Date>2026-03-04T05:06:07+00:00</Date></RegistrationInfo></Task>' }
  throw 'task definition unavailable'
}
function Get-ItemPropertyValue { param([string] $LiteralPath, [string] $Name) if ($Name -eq 'Startup') { return 'C:\UserStartup' } return 'C:\CommonStartup' }
function Get-ChildItem {
  param([string] $LiteralPath, [switch] $File, [switch] $Force)
  if ($env:SIM_STARTUP_MODE -eq 'empty') { return @() }
  if ($env:SIM_STARTUP_MODE -eq 'folder-failure' -and $LiteralPath -eq 'C:\UserStartup') { throw 'startup folder unavailable' }
  if ($LiteralPath -eq 'C:\UserStartup') { return [pscustomobject]@{ Name = 'Hazel.lnk'; FullName = 'C:\UserStartup\Hazel.lnk'; Extension = '.lnk'; CreationTimeUtc = [datetime]::Parse('2026-01-02T03:04:05Z').ToUniversalTime() } }
  if ($LiteralPath -eq 'C:\CommonStartup') { return [pscustomobject]@{ Name = 'Iris.lnk'; FullName = 'C:\CommonStartup\Iris.lnk'; Extension = '.lnk'; CreationTimeUtc = [datetime]::Parse('2026-02-03T04:05:06Z').ToUniversalTime() } }
  throw "unexpected folder $LiteralPath"
}
class FakeShell {
  [object] CreateShortcut([string] $path) {
    if ($path -eq 'C:\UserStartup\Hazel.lnk') { return @{ TargetPath = 'C:\Apps\Amber.exe' } }
    if ($path -eq 'C:\CommonStartup\Iris.lnk') { return @{ TargetPath = 'C:\Apps\Birch.exe' } }
    throw 'shortcut unavailable'
  }
}
function New-Object { param([string] $ComObject) return [FakeShell]::new() }
class FakeCertificate {
  [string] GetNameInfo([object] $type, [bool] $issuer) { return 'Dune Works' }
}
function Get-AuthenticodeSignature { param([string] $LiteralPath) return @{ Status = 'Valid'; SignerCertificate = [FakeCertificate]::new() } }
function Get-Item {
  param([string] $LiteralPath)
  if ($LiteralPath -eq 'C:\Apps\Dune.exe') { return [pscustomobject]@{ VersionInfo = @{ CompanyName = $null } } }
  if ($LiteralPath -eq 'C:\Apps\Amber.exe') { return [pscustomobject]@{ VersionInfo = @{ CompanyName = 'Amber Works' } } }
  if ($LiteralPath -eq 'C:\Apps\Elm Helper.cmd') { return [pscustomobject]@{ VersionInfo = @{ CompanyName = 'Elm Works' } } }
  if ($LiteralPath -eq 'C:\Apps\Birch.exe') { throw [System.Management.Automation.ItemNotFoundException]::new('file missing') }
  if ($LiteralPath -like 'C:\Apps\*') { throw [System.UnauthorizedAccessException]::new('access denied') }
  if ($env:SIM_STARTUP_MODE -eq 'key-denied' -and $LiteralPath -like 'HKCU:*CurrentVersion\Run') { throw [System.UnauthorizedAccessException]::new('registry key denied') }
  if ($env:SIM_STARTUP_MODE -eq 'approval-denied' -and $LiteralPath -like '*StartupApproved*') { throw [System.UnauthorizedAccessException]::new('approval key denied') }
  if ($env:SIM_STARTUP_MODE -eq 'approval-missing' -and $LiteralPath -like '*StartupApproved*') { throw [System.Management.Automation.ItemNotFoundException]::new('approval key missing') }
  return [FakeKey]::new(($LiteralPath -like '*StartupApproved*'), ($LiteralPath -like 'HKLM:*'))
}
. $env:SIM_STARTUP_SCRIPT
`);
      console.log = (...args) => output.push(args.join(' '));
      console.error = (...args) => errors.push(args.join(' '));
      const invoke = async (mode: string, request?: unknown) => {
        process.env.SIM_STARTUP_MODE = mode;
        output.length = 0; errors.length = 0; process.exitCode = 0;
        const program = new Command();
        registerWinDoCommands(program, { root, spawn: (_file, _args, env, input) => runPowerShell(fixture, root, env, input) });
        const args = ['node', 'eln', 'win', 'do', 'startup.list'];
        if (request !== undefined) {
          const inputFile = join(ctx.universeRoot, 'startup-input.json');
          writeFileSync(inputFile, JSON.stringify(request));
          args.push('--input', inputFile);
        }
        await program.parseAsync(args);
        return JSON.parse(output[0] ?? '{}');
      };
      const result = await invoke('normal');
      const entries = result.result?.result?.entries;
      const actual = entries?.map((e: { name: string; source: string; state: string }) => [e.name, e.source, e.state]);
      const expected = [['Amber', 'HKCU Run', 'enabled'], ['Birch', 'HKCU Run', 'disabled'], ['Cedar', 'HKCU Run', 'enabled'], ['Dune', 'HKCU Run', 'enabled'], ['Elm', 'HKCU Run', 'enabled'], ['Fir', 'HKLM Run', 'disabled'], ['Hazel.lnk', 'User startup folder', 'enabled'], ['Iris.lnk', 'All users startup folder', 'disabled'], ['Grove', 'Sign-in task', 'disabled'], ['Juniper', 'Sign-in task', 'disabled'], ['Kite', 'Sign-in task', 'enabled']];
      if (JSON.stringify(actual) !== JSON.stringify(expected) || result.result?.result?.complete !== false) throw Error(`expected partial user and machine Run inventory ${JSON.stringify(expected)}; observed ${JSON.stringify({ result, errors })}`);
      const expectedLocations: Record<string, string> = {
        Amber: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        Fir: 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        'Hazel.lnk': 'C:\\UserStartup\\Hazel.lnk',
        'Iris.lnk': 'C:\\CommonStartup\\Iris.lnk',
        Grove: '\\Fictional\\',
      };
      for (const [name, location] of Object.entries(expectedLocations)) {
        const entry = entries.find((e: { name: string }) => e.name === name);
        if (entry?.location !== location) throw Error(`expected ${name} location ${location}; observed ${JSON.stringify(entry?.location)}`);
      }
      const amber = entries.find((e: { name: string }) => e.name === 'Amber');
      const birch = entries.find((e: { name: string }) => e.name === 'Birch');
      const cedar = entries.find((e: { name: string }) => e.name === 'Cedar');
      const dune = entries.find((e: { name: string }) => e.name === 'Dune');
      const elm = entries.find((e: { name: string }) => e.name === 'Elm');
      if (elm?.maker !== 'Elm Works' || elm?.fileStatus !== 'present' || elm?.executable !== 'C:\\Apps\\Elm Helper.cmd') throw Error(`expected quoted Elm command target and maker; observed ${JSON.stringify(elm)}`);
      if (dune?.maker !== 'Dune Works' || dune?.fileStatus !== 'present') throw Error(`expected Dune maker from its valid signature; observed ${JSON.stringify(dune)}`);
      if (amber?.maker !== 'Amber Works' || amber?.fileStatus !== 'present' || amber?.added !== null || amber?.executable !== 'C:\\Apps\\Amber.exe') throw Error(`expected Amber file metadata and unknown added date; observed ${JSON.stringify(amber)}`);
      if (birch?.fileStatus !== 'missing' || birch?.maker !== null || birch?.added !== null) throw Error(`expected missing Birch file; observed ${JSON.stringify(birch)}`);
      if (cedar?.fileStatus !== 'unknown' || cedar?.maker !== null) throw Error(`expected inaccessible Cedar file unknown; observed ${JSON.stringify(cedar)}`);
      const hazel = entries.find((e: { name: string }) => e.name === 'Hazel.lnk');
      const iris = entries.find((e: { name: string }) => e.name === 'Iris.lnk');
      if (hazel?.maker !== 'Amber Works' || hazel?.fileStatus !== 'present' || hazel?.added !== '2026-01-02T03:04:05.0000000Z' || hazel?.addedSource !== 'startup file creation') throw Error(`expected Hazel target maker, present and creation date; observed ${JSON.stringify(hazel)}`);
      if (iris?.fileStatus !== 'missing' || iris?.executable !== 'C:\\Apps\\Birch.exe' || iris?.added !== '2026-02-03T04:05:06.0000000Z') throw Error(`expected missing Iris target and creation date; observed ${JSON.stringify(iris)}`);
      const grove = entries.find((e: { name: string }) => e.name === 'Grove');
      if (grove?.maker !== 'Grove Works' || grove?.taskPath !== '\\Fictional\\' || grove?.fileStatus !== 'missing' || grove?.executable !== 'C:\\Apps\\Birch.exe' || grove?.added !== '2026-03-04T05:06:07.0000000+00:00' || grove?.addedSource !== 'task registration') throw Error(`expected task maker and path; observed ${JSON.stringify(grove)}`);
      const repeated = await invoke('normal');
      const project = (items: typeof entries) => items?.map((e: { name: string; source: string; state: string }) => [e.name, e.source, e.state]);
      if (JSON.stringify(project(repeated.result?.result?.entries)) !== JSON.stringify(expected)) throw Error(`expected repeated inventory unchanged; observed ${JSON.stringify(repeated)}`);
      const empty = await invoke('empty');
      if (JSON.stringify(empty.result?.result?.entries) !== '[]' || empty.result?.result?.complete !== false) throw Error(`expected empty partial inventory; observed ${JSON.stringify(empty)}`);
      const malformed = await invoke('malformed');
      if (malformed.result?.result?.entries?.find((e: { name: string }) => e.name === 'Birch')?.state !== 'unknown') throw Error(`expected unknown malformed approval state; observed ${JSON.stringify(malformed)}`);
      for (const name of ['Amber', 'Iris.lnk']) {
        const entry = malformed.result?.result?.entries?.find((e: { name: string }) => e.name === name);
        if (entry?.state !== 'unknown') throw Error(`expected malformed approval for ${name} to have unknown state; observed ${JSON.stringify(entry)}`);
      }
      const missingApproval = await invoke('approval-missing');
      if (missingApproval.result?.result?.entries?.find((e: { name: string }) => e.name === 'Birch')?.state !== 'enabled') throw Error(`expected absent approval key to leave Birch enabled; observed ${JSON.stringify(missingApproval)}`);
      for (const mode of ['key-denied', 'approval-denied', 'task-denied']) {
        const denied = await invoke(mode);
        if (denied.ok !== false || denied.result?.error?.code !== 'startup-read-failed') throw Error(`expected ${mode} to fail the inventory; observed ${JSON.stringify(denied)}`);
      }
      const noDefinition = await invoke('definition-denied');
      const noDefinitionGrove = noDefinition.result?.result?.entries?.find((e: { name: string }) => e.name === 'Grove');
      if (!noDefinition.ok || noDefinitionGrove?.maker !== null || noDefinitionGrove?.added !== null || noDefinitionGrove?.state !== 'disabled') throw Error(`expected unavailable Grove registration metadata to remain unknown without changing its state; observed ${JSON.stringify(noDefinition)}`);
      const invalid = await invoke('normal', { unexpected: true });
      if (invalid.ok !== false || invalid.result?.error?.code !== 'startup-read-failed') throw Error(`expected unexpected list property to fail; observed ${JSON.stringify(invalid)}`);
      for (const input of ['null', '[]']) {
        const raw = spawnSync('pwsh', ['-NoProfile', '-File', join(root, 'scripts/win-actions/startup.ps1')], { input, encoding: 'utf8' });
        const parsed = JSON.parse(raw.stdout);
        if (parsed.ok !== false || parsed.error?.code !== 'startup-read-failed') throw Error(`expected non-object list input ${input} to fail; observed ${raw.stdout}`);
      }
      const failure = await invoke('failure');
      if (failure.ok !== false || failure.result?.error?.code !== 'startup-read-failed') throw Error(`expected registry read failure; observed ${JSON.stringify(failure)}`);
      const folderFailure = await invoke('folder-failure');
      if (folderFailure.ok !== false || folderFailure.result?.error?.code !== 'startup-read-failed') throw Error(`expected unavailable startup folder failure; observed ${JSON.stringify(folderFailure)}`);
      const recovered = await invoke('normal');
      if (JSON.stringify(project(recovered.result?.result?.entries)) !== JSON.stringify(expected)) throw Error(`expected inventory after failed read; observed ${JSON.stringify(recovered)}`);
      ctx.recorder.event('startup.partial-list', { ok: true });
      return { ok: false, diff: 'Expected confirmed disable and re-enable with restored bytes; observed switching is not implemented.' };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally {
      console.log = oldLog; console.error = oldError; process.exitCode = oldExit;
      if (oldMode === undefined) delete process.env.SIM_STARTUP_MODE; else process.env.SIM_STARTUP_MODE = oldMode;
    }
  },
}];
