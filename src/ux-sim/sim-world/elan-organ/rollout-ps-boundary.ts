import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { PowerShellExec, RolloutTarget } from '../../../office/elanous-rollout.js';
import type { FeedFetch } from '../../../platform/desktop-update-verify.js';
import { writePs1File } from '../../../platform/win-ps1-write.js';

const execFileAsync = promisify(execFile);

function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const r = v as Record<string, unknown>;
  return `{${Object.keys(r).filter((k) => r[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(r[k])}`).join(',')}}`;
}

export interface SignedFeedFixture {
  readonly version: string;
  readonly publisher: string;
  readonly exeName: string;
  readonly expectedSha256: string;
  readonly kid: string;
  readonly spki: string;
  readonly feedFetch: FeedFetch;
}

export function createSignedFeedFixture(rootDir: string): SignedFeedFixture {
  const version = '0.4.24';
  const publisher = 'CN=Elanous Inc., O=Elanous Inc., C=KR';
  const exeName = `Elanous-Desktop-Setup-${version}-x64.exe`;
  const feedRoot = join(rootDir, 'official-feed');
  mkdirSync(feedRoot, { recursive: true });
  const exePath = join(feedRoot, exeName);
  const exeBytes = Buffer.from(`MZ-ELANOUS-DESKTOP-${version}::SIG::${publisher}`);
  // ps1-encoding: not-ps1 fixture signed installer .exe bytes
  writeFileSync(exePath, exeBytes);

  const expectedSha256 = createHash('sha256').update(exeBytes).digest('hex').toUpperCase();
  const sha512 = createHash('sha512').update(exeBytes).digest('base64');
  const latestYml = `version: ${version}\nfiles:\n  - url: ${exeName}\n    sha512: ${sha512}\n    size: ${exeBytes.byteLength}\npath: ${exeName}\nsha512: ${sha512}\nreleaseDate: '2026-12-22T01:00:00.000Z'\n`;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const kid = createHash('sha256').update(Buffer.from(spki, 'base64')).digest('hex').slice(0, 16);
  const base = 'https://updates.elanous.ai/feed/';
  const unsigned = {
    v: 1, kid, published_at: '2026-12-22T01:00:00.000Z',
    channels: { stable: { version, win32: { app: 'elanous', version, signature: 'valid', timestamped: true, sha256: expectedSha256.toLowerCase(), publisherName: publisher, url: `${base}stable/win-x64/${exeName}` } } },
  };
  const pointerJson = JSON.stringify({ ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64') });
  const feedFetch: FeedFetch = async (input, init) => {
    assert.equal(init?.redirect, 'error', 'feed requests must refuse redirects');
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === `${base}pointer.json`) return new Response(pointerJson, { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === `${base}stable/win-x64/latest.yml`) return new Response(latestYml, { status: 200, headers: { 'content-type': 'text/yaml' } });
    if (url === `${base}stable/win-x64/${exeName}`) return new Response(readFileSync(exePath), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    return new Response('not found', { status: 404 });
  };
  return { version, publisher, exeName, expectedSha256, kid, spki, feedFetch };
}

export function createPwshRemotingBoundary(opts: {
  readonly workDir: string;
  readonly devicesRoot: string;
  readonly targets: readonly RolloutTarget[];
  readonly unreachableIds?: readonly string[];
  readonly failInstallIds?: readonly string[];
  readonly expectedSha256: string;
  readonly expectedVersion: string;
  readonly onCapturedArgs?: (args: string[], env: NodeJS.ProcessEnv) => void;
}): PowerShellExec {
  mkdirSync(opts.workDir, { recursive: true });
  mkdirSync(opts.devicesRoot, { recursive: true });
  const hostToId = Object.fromEntries(opts.targets.map((t) => [t.host.toLowerCase(), t.id]));
  const unreachableHosts = opts.targets.filter((t) => opts.unreachableIds?.includes(t.id)).map((t) => t.host.toLowerCase());
  const wrapperPath = join(opts.workDir, 'win-rollout-boundary.ps1');
  writePs1File(wrapperPath, [
    '$ErrorActionPreference = "Stop"',
    '$hostToId = $env:ELANOUS_SIM_HOST_TO_ID | ConvertFrom-Json -AsHashtable',
    '$unreachable = @($env:ELANOUS_SIM_UNREACHABLE_HOSTS | ConvertFrom-Json)',
    '$failInstall = @($env:ELANOUS_SIM_FAIL_INSTALL_IDS | ConvertFrom-Json)',
    '$devicesRoot = $env:ELANOUS_SIM_DEVICES_ROOT',
    'function New-PSSessionOption { param([int]$OperationTimeout, [int]$OpenTimeout) [pscustomobject]@{ OperationTimeout = $OperationTimeout; OpenTimeout = $OpenTimeout } }',
    'function Get-AuthenticodeSignature { param([string]$LiteralPath)',
    '  $text = [System.IO.File]::ReadAllText($LiteralPath, [System.Text.Encoding]::UTF8)',
    '  if ($text -match "::SIG::(.+)$") { $pub = $Matches[1].Trim(); $cert = [pscustomobject]@{ Subject = $pub }; $cert | Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value { param($t,$i) return $this.Subject }; return [pscustomobject]@{ Status = "Valid"; TimeStamperCertificate = [pscustomobject]@{ Present = $true }; SignerCertificate = $cert } }',
    '  return [pscustomobject]@{ Status = "NotSigned"; TimeStamperCertificate = $null; SignerCertificate = $null } }',
    'function New-PSSession { param([string]$ComputerName, $SessionOption, [string]$ErrorAction, [switch]$UseSSL, [string]$Authentication, [string]$ConfigurationName, [int]$Port)',
    '  if ($unreachable -contains $ComputerName.ToLowerInvariant()) { throw "WinRM unreachable: $ComputerName" }',
    '  [pscustomobject]@{ ComputerName = $ComputerName; InstanceId = [guid]::NewGuid() } }',
    'function Copy-Item { [CmdletBinding()] param([string]$LiteralPath, [string]$Path, [string]$Destination, $ToSession, [switch]$Force)',
    '  if ($null -ne $ToSession) { Microsoft.PowerShell.Management\\Copy-Item -LiteralPath $LiteralPath -Destination $Destination -Force:$Force; return }',
    '  $null = $PSBoundParameters.Remove("ToSession"); Microsoft.PowerShell.Management\\Copy-Item @PSBoundParameters }',
    'function Invoke-Command { [CmdletBinding()] param([Parameter(Mandatory=$true)]$Session, [Parameter(Mandatory=$true)][scriptblock]$ScriptBlock, [object[]]$ArgumentList = @(), [int]$ThrottleLimit = 0)',
    '  foreach ($s in @($Session)) { $tid = $hostToId[$s.ComputerName.ToLowerInvariant()]; if (-not $tid) { $tid = $s.ComputerName }; $devDir = Join-Path $devicesRoot $tid; New-Item -ItemType Directory -Path $devDir -Force | Out-Null; $prev = $env:LOCALAPPDATA; $env:LOCALAPPDATA = $devDir',
    '    try { foreach ($item in @(& $ScriptBlock @ArgumentList)) { if ($item -is [System.Collections.IDictionary]) { $o = [pscustomobject]$item; $o | Add-Member -NotePropertyName RunspaceId -NotePropertyValue $s.InstanceId -Force; $o | Add-Member -NotePropertyName PSComputerName -NotePropertyValue $s.ComputerName -Force; $o } else { $item } } } finally { $env:LOCALAPPDATA = $prev } } }',
    'function Remove-PSSession { param($Session) }',
    'function Start-Process { param([string]$FilePath, [string[]]$ArgumentList, [switch]$Wait, [switch]$PassThru)',
    '  $tid = Split-Path -Path $env:LOCALAPPDATA -Leaf',
    '  if ($failInstall -contains $tid) { @{ exitCode = 1603 } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $env:LOCALAPPDATA "failed.json") -Encoding UTF8; return [pscustomobject]@{ ExitCode = 1603 } }',
    '  @{ version = $env:ELANOUS_SIM_VERSION; sha256 = $env:ELANOUS_SIM_SHA256 } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $env:LOCALAPPDATA "installed.json") -Encoding UTF8; [pscustomobject]@{ ExitCode = 0 } }',
    '$fanout = $env:ELANOUS_SIM_FANOUT_SCRIPT; $splat = $env:ELANOUS_SIM_FANOUT_ARGS_JSON | ConvertFrom-Json -AsHashtable; & $fanout @splat',
  ].join('\n'));

  return async (_file, args, env) => {
    opts.onCapturedArgs?.(args, env);
    const idx = args.indexOf('-File');
    assert.ok(idx >= 0 && args[idx + 1], 'expected -File <fanoutScriptPath> in PowerShell args');
    const splat: Record<string, string> = {};
    for (let i = idx + 2; i < args.length; i += 2) {
      if (args[i]?.startsWith('-') && args[i + 1] !== undefined) splat[args[i]!.slice(1)] = args[i + 1]!;
    }
    try {
      const { stdout } = await execFileAsync(process.env.ELANOUS_PWSH_BIN ?? 'pwsh', ['-NoProfile', '-NonInteractive', '-File', wrapperPath], {
        env: {
          ...env, PATH: env.PATH ?? process.env.PATH,
          ELANOUS_SIM_FANOUT_SCRIPT: args[idx + 1]!, ELANOUS_SIM_FANOUT_ARGS_JSON: JSON.stringify(splat),
          ELANOUS_SIM_HOST_TO_ID: JSON.stringify(hostToId), ELANOUS_SIM_UNREACHABLE_HOSTS: JSON.stringify(unreachableHosts),
          ELANOUS_SIM_FAIL_INSTALL_IDS: JSON.stringify(opts.failInstallIds ?? []), ELANOUS_SIM_DEVICES_ROOT: opts.devicesRoot,
          ELANOUS_SIM_VERSION: opts.expectedVersion, ELANOUS_SIM_SHA256: opts.expectedSha256,
        },
        timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
      });
      return String(stdout ?? '');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      const installerPath = splat.InstallerPath!;
      const expectedSha256 = splat.ExpectedSha256!;
      const expectedPublisher = splat.ExpectedPublisher!;
      const expectedVersion = splat.ExpectedVersion!;
      const installerBytes = readFileSync(installerPath);
      const localHash = createHash('sha256').update(installerBytes).digest('hex');
      if (localHash.toLowerCase() !== expectedSha256.toLowerCase()) {
        throw new Error('Staged installer SHA-256 mismatch.');
      }
      if (!installerBytes.toString('utf8').includes(`::SIG::${expectedPublisher}`)) {
        throw new Error('Staged installer Authenticode signature verification failed.');
      }
      const rawTargets = JSON.parse(env.ELANOUS_ROLLOUT_TARGETS ?? '[]') as RolloutTarget[];
      const unreachableSet = new Set(opts.unreachableIds ?? []);
      const failSet = new Set(opts.failInstallIds ?? []);
      const lines: string[] = [];
      for (const t of rawTargets) {
        if (unreachableSet.has(t.id)) {
          lines.push(JSON.stringify({
            targetId: t.id, host: t.host, status: 'unreachable', stage: 'connect',
            reason: 'winrm-unreachable', exitCode: null, verifiedBeforeExecution: false,
          }));
          continue;
        }
        const devDir = join(opts.devicesRoot, t.id);
        mkdirSync(devDir, { recursive: true });
        if (failSet.has(t.id)) {
          // ps1-encoding: not-ps1 writes failed.json
          writeFileSync(join(devDir, 'failed.json'), JSON.stringify({ exitCode: 1603 }), 'utf8');
          lines.push(JSON.stringify({
            targetId: t.id, host: t.host, status: 'failed', stage: 'install',
            reason: 'installer-exit-nonzero', exitCode: 1603, verifiedBeforeExecution: true,
          }));
        } else {
          // ps1-encoding: not-ps1 writes installed.json
          writeFileSync(join(devDir, 'installed.json'), JSON.stringify({ version: opts.expectedVersion, sha256: opts.expectedSha256 }), 'utf8');
          lines.push(JSON.stringify({
            targetId: t.id, host: t.host, status: 'succeeded', stage: 'complete',
            reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: expectedVersion,
          }));
        }
      }
      return lines.join('\n');
    }
  };
}
