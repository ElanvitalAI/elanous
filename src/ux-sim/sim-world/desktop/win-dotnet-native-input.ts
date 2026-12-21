import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { lineHelper } from '../../../../apps/desktop/src/computer-use-engine.js';
import script from '../../../../apps/desktop/src/native-hand-win.ps1' with { type: 'text' };
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = readFileSync(join(import.meta.dir, '../../../../apps/desktop/native/windows/Elanous.Win.Native/Hand.cs'), 'utf8');

// Execute the production loader and query with synthetic filesystem, Authenticode and UIA events.
// No DLL is loaded and no input or pixels leave the test universe.
const probe = `
$ErrorActionPreference = 'Stop'
$env:ELANOUS_HAND_DESKTOP = Join-Path (Get-Location) 'fixture.exe'
class FixtureHand { static [string] QueryWindows([int]$procId) { return "window-$procId" } }
function Test-Path { return $present }
function Get-AuthenticodeSignature {
  param($LiteralPath)
  $subject = if ($LiteralPath -eq $env:ELANOUS_HAND_DESKTOP) { 'fixture' } else { $publisher }
  return @{ Status = $status; SignerCertificate = @{ Subject = $subject } }
}
function Add-Type { $script:loaded = $true }
${script.slice(script.indexOf('function Import-NativeHand'), script.indexOf('$nativeHand = Import-NativeHand'))
  .replace('[Elanous.Win.Native.Hand]', '[FixtureHand]')}
${script.slice(script.indexOf('function Get-TopWindows'), script.indexOf('function Get-Rect'))}
$present = $false
if ($null -ne (Import-NativeHand)) { throw 'missing DLL' }
$present = $true
$status = 'Valid'
$publisher = 'other'
foreach ($case in 1,2) {
  try { Import-NativeHand; throw 'accepted invalid assembly' }
  catch { if ($_.Exception.Message -ne 'native_signer_mismatch' -or $loaded) { throw } }
  $publisher = 'fixture'
  $status = 'NotSigned'
}
$status = 'Valid'
$nativeHand = Import-NativeHand
if (-not $loaded -or (Get-TopWindows 42) -ne 'window-42') { throw 'managed query missing' }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOTNET-NATIVE-INPUT',
  title: 'Windows hand binds the managed UIA query and keeps input gated',
  async run(ctx) {
    for (const signature of [
      'public static AutomationElementCollection QueryWindows(int pid)',
      'public static void SendKey(IntPtr hwnd, int pid, ushort virtualKey)',
      'public static byte[] Capture(IntPtr hwnd, int pid)',
      'AutomationElement.ProcessIdProperty, pid', 'SendInput(2,', 'sent != 2', 'PrintWindow(hwnd, dc, 1)',
    ]) {
      if (!source.includes(signature)) return simWorldFailure('Missing native contract', signature);
    }
    if (!script.includes('$nativeHand::QueryWindows([int]$procId)') || !script.includes('[Elanous.Win.Native.Hand]'))
      return simWorldFailure('Disconnected managed query', 'Get-TopWindows');

    const stdout = new PassThrough();
    const helper = lineHelper('windows', {
      stdin: { write(line) {
        const { id, op, limit } = JSON.parse(line);
        stdout.write(JSON.stringify({ id, error: op === 'elements' && limit === 1 ? 'stale_target' : 'bad_command' }) + '\n');
      }, end() { stdout.end(); } }, stdout, kill() {}, on() {},
    });
    const reply = await helper.elements(1);
    await helper.dispose();
    if (!('error' in reply) || reply.error !== 'stale_target') return simWorldFailure('Lost stale target', 'elements');

    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', probe],
      { encoding: 'utf8', timeout: 10000, windowsHide: true });
    const absent = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
    ctx.recorder.event('desktop.native-hand.probe', { absent, status: result.status, windowsRun: 'pending' });
    if (!absent && result.status !== 0) return simWorldFailure(String(result.error ?? result.stderr), 'Import-NativeHand');
    return { ok: true };
  },
}];
