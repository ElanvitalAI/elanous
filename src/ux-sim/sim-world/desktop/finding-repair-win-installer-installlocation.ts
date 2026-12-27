// Exercise the current collector's mismatch output through the shipped verification entry.
// The C# harness substitutes only the registry; its captured output is source-pinned below.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { csharpSources } from './win-dotnet-install-verify.js';
import { runInstallVerify } from '../../../platform/win-install-verify.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-WIN-INSTALLER-INSTALLLOCATION-EMPTY',
  title: 'A collected DisplayIcon mismatch reaches the installation verifier',
  async run(ctx) {
    const fixture = JSON.parse(readFileSync(new URL('./win-dotnet-install-verify.harness.json', import.meta.url), 'utf8'));
    const hash = createHash('sha256').update(fixture.stdout).digest('hex');
    if (hash !== fixture.sha256 || JSON.stringify(csharpSources()) !== JSON.stringify(fixture.sources))
      return simWorldFailure('expected collector fixture and source hashes to match; observed a mismatch');
    const row = fixture.stdout.split('\n').find((line: string) => line.startsWith('uninstall:icon-mismatch\t'))?.split('\t')[1];
    if (!row) return simWorldFailure('expected collector mismatch output; observed no mismatch row');
    const answer = JSON.stringify({ engine: 'Elanous.Win.Verify', sha256: 'a'.repeat(64), signature: 'valid', timestamped: true,
      authenticode: { kind: 'authenticode', status: 'valid', signer: 'P', timestamped: true }, uninstall: JSON.parse(row) });
    const verdict = runInstallVerify(() => answer, { script: 'C:\\v.ps1', module: 'C:\\Elanous.Win.Verify.psd1', installer: 'C:\\i.exe', publisher: 'P', displayName: 'Elanous' }, {}, { SystemRoot: 'C:\\Windows' });
    if (verdict.ok || JSON.stringify(verdict.reasons) !== '["install-location-mismatch"]')
      return simWorldFailure(`expected install-location-mismatch; observed ${JSON.stringify(verdict)}`);
    ctx.recorder.event('install-location.collector-mismatch', { verdict: verdict.reasons, collector: 'source-pinned C# harness fixture' });
    return { ok: true };
  },
}];
