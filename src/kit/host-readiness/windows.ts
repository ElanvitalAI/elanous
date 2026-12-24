import { bundledGitPolicy } from '../../platform/default-shell.js';
import type { ReadinessPolicy } from './index.js';
import { ps51Argv } from '../win-ps/ps51.js';

export const isWindowsHost = (tags: readonly string[] = []): boolean => tags.some(t => t === 'os:windows' || t === 'platform:windows');
const prefix = ps51Argv('').slice(0, -1).join(' ') + ' ';
/** The gateway executes argv directly; never wrap a Windows probe in bash. */
export const readinessArgv = (script: string): string[] => script.startsWith(prefix) ? script.split(' ') : ['bash', '-c', script];

/** Read-only PS5.1 probe. Only validated HOME-relative policy paths enter the body. */
export function windowsProbe(p: ReadinessPolicy): string {
  if (p.repoPaths.some(path => !/^[A-Za-z0-9][A-Za-z0-9._/@+-]*$/u.test(path) || path.includes('..'))) throw new Error('Invalid checkout paths');
  const git = bundledGitPolicy();
  const paths = p.repoPaths.map(path => `'${path}'`).join(',');
  return ps51Argv(`
$ErrorActionPreference='SilentlyContinue'
[Threading.Thread]::CurrentThread.CurrentCulture=[Globalization.CultureInfo]::InvariantCulture
function Emit($k,$v) { [Console]::WriteLine($k+'='+[Convert]::ToString($v,[Globalization.CultureInfo]::InvariantCulture)) }
function Tool($name) { $c=Get-Command $name -ErrorAction SilentlyContinue; if($c){$c.Source} }
Emit os Windows
Emit arch $env:PROCESSOR_ARCHITECTURE
$env:PATH=(Join-Path $env:USERPROFILE '.bun/bin')+';'+$env:PATH
foreach($name in @('bun','node')) { $c=Tool $name; $v=''; if($c){$v=(& $c --version | Select-Object -First 1)}; Emit $name $v }
$git=Tool git
if(!$git -and $env:${git.root}){ $c=Join-Path $env:${git.root} '${git.git_rel}'; if(Test-Path $c){$git=$c} }
$v=''; if($git){$v=(& $git --version | Select-Object -First 1)}; Emit git $v
foreach($name in @('codex','claude','agy')) { $v='missing'; if(Tool $name){$v='ok'}; Emit $name $v }
$r=''; foreach($rel in @(${paths})){ $d=Join-Path $env:USERPROFILE $rel; if(Test-Path (Join-Path $d '.git')){ $r=$d; break } }
Emit repo $r
if($r -and $git){Emit head_epoch (& $git -C $r show -s --format=%ct HEAD)}
$pty='failed'
$node=Tool node
if($r -and $node){
  Push-Location $r
  try {
    & $node -e 'try { require("node-pty").spawn("cmd.exe", ["/c", "exit 0"]).onExit(e => process.exit(e.signal ? 1 : e.exitCode)); } catch (_) { process.exit(1); }' 2>$null
    if($LASTEXITCODE -eq 0){$pty='ok'}
  } finally { Pop-Location }
}
Emit pty_spawn $pty
$drive=Get-PSDrive ($env:USERPROFILE.Substring(0,1))
Emit disk_free_kb ([math]::Floor($drive.Free/1024))
Emit mem_total_kb (Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize
Emit epoch ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
$defender='unknown'
try {
  $status=Get-MpComputerStatus -ErrorAction Stop
  $prefs=Get-MpPreference -ErrorAction Stop
  $defender='scan-enabled'
  if(!$status.RealTimeProtectionEnabled){$defender='ok'}
  elseif($r){
    $root=[IO.Path]::GetFullPath($r).TrimEnd('\\')
    foreach($path in $prefs.ExclusionPath){
      $path=[Environment]::ExpandEnvironmentVariables($path)
      if($path -and $path -notmatch '[*?]'){
        $excluded=[IO.Path]::GetFullPath($path).TrimEnd('\\')
        if($root.Equals($excluded,[StringComparison]::OrdinalIgnoreCase) -or $root.StartsWith($excluded+'\\',[StringComparison]::OrdinalIgnoreCase)){$defender='ok'}
      }
    }
  }
} catch { $defender='unknown' }
Emit defender $defender
$long=(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name LongPathsEnabled).LongPathsEnabled
$v='disabled'; if($long -eq 1){$v='ok'}; Emit long_paths $v
`).join(' ');
}
