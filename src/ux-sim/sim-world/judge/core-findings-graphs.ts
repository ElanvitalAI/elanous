// CORE-FINDINGS-GRAPHS — exercise the shipped doors using the existing isolated device worlds.
import { simWorldScenarios as receipts } from './JUDGE-RECEIPT-SKIPS-RATCHET.js';
import { csharpSources } from '../desktop/win-dotnet-install-verify.js';
import { runInstallVerify } from '../../../platform/win-install-verify.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { train } from '../land/unmeasured-does-not-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-GRAPHS',
  title: 'Core findings through shipped landing and verification paths',
  async run(ctx) {
    // Both landed receipts and the open-PR controls go through the real pregate runner.
    const receipt = await receipts[0]!.run(ctx);
    if (!receipt.ok) return simWorldFailure(`C1 receipt comparison: ${JSON.stringify(receipt)}`);
    // The pinned line was produced by the real C# collector against the harness registry.
    const fixture = JSON.parse(readFileSync(new URL('../desktop/win-dotnet-install-verify.harness.json', import.meta.url), 'utf8'));
    const hash = createHash('sha256').update(fixture.stdout).digest('hex');
    if (hash !== fixture.sha256 || JSON.stringify(csharpSources()) !== JSON.stringify(fixture.sources))
      return simWorldFailure('C2 collector fixture or source hash changed');
    const row = fixture.stdout.split('\n').find((line: string) => line.startsWith('uninstall:icon-mismatch\t'))?.split('\t')[1];
    if (!row) return simWorldFailure('C2 collector mismatch fixture missing');
    const answer = JSON.stringify({ engine: 'Elanous.Win.Verify', sha256: 'a'.repeat(64), signature: 'valid', timestamped: true,
      authenticode: { kind: 'authenticode', status: 'valid', signer: 'P', timestamped: true }, uninstall: JSON.parse(row) });
    const verdict = runInstallVerify(() => answer, { script: 'C:\\v.ps1', module: 'C:\\Elanous.Win.Verify.psd1', installer: 'C:\\i.exe', publisher: 'P', displayName: 'Elanous' }, {}, { SystemRoot: 'C:\\Windows' });
    if (verdict.ok || JSON.stringify(verdict.reasons) !== '["install-location-mismatch"]')
      return simWorldFailure(`C2 expected install-location-mismatch, observed ${JSON.stringify(verdict)}`);
    const landing = await train({ behind: 500, pretsc: () => ({ verdict: 'unmeasured', detail: 'pre-tsc@h rc=124' }), check: () => ({ verdict: 'green', detail: 'ok' }) }, ctx.universeRoot);
    if (landing.landed !== '1,2,3' || landing.receipt !== 'pre-tsc: timeout' || landing.what !== 'pre-tsc')
      return simWorldFailure(`C3 expected landed 1,2,3 with pre-tsc: timeout, observed ${JSON.stringify(landing)}`);
    ctx.recorder.event('core-findings', { receipt: 'checked', windows: 'checked', landing });
    return { ok: true };
  },
}];
