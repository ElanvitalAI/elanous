import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Use the actual PS client and .NET server on a private pipe. Substitute only
// the uiAccess host observations and, for a future broker, its reply frame.
const exercise = String.raw`
$ErrorActionPreference = 'Stop'
Import-Module ./scripts/win-scenario/ps/Elanous.Win.Uia.psm1
$source = Get-Content -Raw ./native/win/elanous-input-broker/PipeProtocolV1.cs
Add-Type -TypeDefinition ($source + @'
public sealed class Fixture : PipeProtocolV1
{
    public string Mode;
    private readonly string signer;
    public Fixture(string window, string element, string action, string pin)
        : base(new[] { new Intent(window, element, action) }, pin) { signer = pin; }

    protected override Observation Observe(NamedPipeServerStream peer, Intent intent) =>
        new Observation(Mode == "secure", Mode != "alone", Mode == "unsigned" ? new string('0', 64) : signer);

    public async Task FutureAsync(string name, CancellationToken token)
    {
        using var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await pipe.WaitForConnectionAsync(token).ConfigureAwait(false);
        await new StreamReader(pipe).ReadLineAsync(token).ConfigureAwait(false);
        await pipe.WriteAsync(Encoding.ASCII.GetBytes("v2:plan\n"), token).ConfigureAwait(false);
    }
}
'@)
$f = $env:BRIDGE_FIXTURE | ConvertFrom-Json
$hostFixture = [Elanous.InputBroker.Fixture]::new($f.window, $f.element, $f.action, $f.signer)
$rows = [Collections.Generic.List[object]]::new()
$deadline = [Threading.CancellationTokenSource]::new(10000)
$name = [guid]::NewGuid().ToString('N')
foreach ($mode in 'allowed','outside','element','action','alone','unsigned','secure','future','missing') {
    $hostFixture.Mode = $mode
    $server = switch ($mode) {
        'missing' { $null }
        'future' { $hostFixture.FutureAsync($name, $deadline.Token) }
        default { $hostFixture.ServeOnceAsync($name, $deadline.Token) }
    }
    $window = if ($mode -eq 'outside') { $f.window + ' copy' } else { $f.window }
    $element = if ($mode -eq 'element') { $f.element + ' copy' } else { $f.element }
    $action = if ($mode -eq 'action') { 'Focus' } else { $f.action }
    Request-ElanousUiaPlan -PipeName $name -Window $window -Element $element -Action $action -Ledger $rows | Out-Null
    if ($server) { $server.GetAwaiter().GetResult() | Out-Null }
}
$raw = foreach ($mode in 'old','extra') {
    $server = $hostFixture.ServeOnceAsync($name, $deadline.Token)
    $client = [IO.Pipes.NamedPipeClientStream]::new('.', $name, 'InOut')
    try {
        $client.Connect(500)
        $request = @{} + $rows[0].intent
        if ($mode -eq 'old') { $request.version = 0 } else { $request.supervised = $true }
        $writer = [IO.StreamWriter]::new($client)
        $writer.WriteLine(($request | ConvertTo-Json -Compress))
        $writer.Flush()
        [IO.StreamReader]::new($client).ReadLine()
        $server.GetAwaiter().GetResult() | Out-Null
    } finally { $client.Dispose() }
}
@{ rows = $rows; raw = $raw } | ConvertTo-Json -Depth 5 -Compress
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PS-BROKER-BRIDGE',
  title: 'Elevated UI intents produce only supervised dry-run plans or refusals',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const { fixture } = parse(readFileSync(resolve(root, 'src/ux-sim/worlds/packs/desktop/win-ps-broker-bridge.yaml'), 'utf8'));
    const { stdout } = await promisify(execFile)(process.env.ELANOUS_TEST_PWSH_PATH || 'pwsh',
      ['-NoProfile', '-NonInteractive', '-Command', exercise], {
        cwd: root, timeout: 20000, env: { ...process.env, BRIDGE_FIXTURE: JSON.stringify(fixture),
          POWERSHELL_TELEMETRY_OPTOUT: '1' },
      });
    const { rows, raw } = JSON.parse(stdout);
    assert.deepEqual(raw, ['v1:update-version', 'v1:invalid']);
    const expected = [
      ['plan', 'allowed'], ['refused', 'outside-allowlist'],
      ['refused', 'outside-allowlist'], ['refused', 'outside-allowlist'], ['refused', 'unsupervised'],
      ['refused', 'signature'], ['needs-human', 'secure-desktop'], ['refused', 'version'],
      ['needs-broker', 'unavailable'],
    ];
    assert.equal(rows.length, expected.length);
    for (const [index, pair] of expected.entries()) {
      const row = rows[index];
      ctx.recorder.event('broker.decision', row);
      if (row.status !== pair[0] || row.reason !== pair[1]) {
        return simWorldFailure(`Row ${index}: expected ${pair.join('/')}, got ${row.status}/${row.reason}`);
      }
      assert.equal(row.dryRun, true);
      assert.deepEqual(row.intent, { version: 1, window: fixture.window + (index === 1 ? ' copy' : ''),
        element: fixture.element + (index === 2 ? ' copy' : ''), action: index === 3 ? 'Focus' : fixture.action });
      if (['signature', 'version'].includes(row.reason)) assert.match(row.hint, /^Update /);
    }
    return { ok: true };
  },
}];
