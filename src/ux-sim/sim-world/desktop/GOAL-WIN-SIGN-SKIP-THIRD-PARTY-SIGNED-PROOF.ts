import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { win32 } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseVerifiedEvidence } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { signingFixture } from './atelier-win-signed.js';
import type { SimWorldScenario } from '../types.js';

const desktop = createRequire(new URL('../../../../apps/desktop/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-SIGN-SKIP-THIRD-PARTY-SIGNED-PROOF',
  title: 'Keep valid third-party resource signatures and report their signers',
  async run(ctx) {
    const env = signingFixture(ctx.seed);
    const publisher = env.ELANOUS_WINDOWS_SIGNING_PUBLISHER;
    const base = desktop('./electron-builder.config.cjs');
    const build = desktop('./build/windows-signing.cjs');
    const lock = desktop('../../graphs/policies/win-pwsh-runtime.lock.yaml');
    const vendor = lock.signer.replace(/^CN=/, '');
    const appOutDir = win32.join('C:\\build', String(ctx.seed), 'win-unpacked');
    const resource = (name: string) => win32.join(appOutDir, 'resources', name);
    const pwsh = resource(win32.join(lock.dir, 'pwsh.exe'));
    const second = resource('vendor/helper.exe');
    const unsigned = resource('mingit/git.exe');
    const expired = resource('expired.exe');
    const own = resource('own.exe');
    const empty = resource('missing-signer.exe');
    const app = win32.join(appOutDir, 'App.exe');
    const sibling = win32.join(appOutDir, 'resources-old', 'pwsh.exe');
    const installer = 'App-windows-x64-setup.exe';
    const signatures = new Map([
      [pwsh, { status: 'Valid', signer: vendor }],
      [second, { status: 'Valid', signer: vendor }],
      [unsigned, { status: 'NotSigned', signer: '' }],
      [expired, { status: 'NotTrusted', signer: vendor }],
      [own, { status: 'Valid', signer: publisher }],
      [empty, { status: 'Valid', signer: ' ' }],
    ]);
    const azure: string[] = [];
    const packager = { async signIf(file: string) { azure.push(file); return true; } };
    let prepared = false;
    let receipt = '';
    const config = build(env, 'win32',
      () => ({ signature: 'valid', timestamped: true, sha256: 'a'.repeat(64) }),
      () => JSON.stringify({ dpapi: true, next: 'continue', logonType: 'Interactive' }),
      { ...base, beforePack() { prepared = true; } },
      (file: string) => {
        assert.ok(prepared && signatures.has(file), 'Only inspect copied resources');
        return signatures.get(file);
      }, (line: string) => { receipt = line; });
    await config.beforePack({ packager, appOutDir, electronPlatformName: 'win32' });
    const candidates = [...signatures.keys(), app, sibling, installer];
    for (const file of ctx.seed % 2 ? candidates : candidates.reverse()) await packager.signIf(file);
    const expected = candidates.filter(file => file !== pwsh && file !== second);
    if (!isDeepStrictEqual(azure, expected)) {
      return { ok: false, diff: `Unexpected Azure signing calls: ${azure.map(file => win32.basename(file)).join(', ')}` };
    }
    config.afterAllArtifactBuild({ artifactPaths: [installer] });
    const proof = parseVerifiedEvidence(receipt, publisher);
    assert.ok(proof);
    assert.deepEqual(proof.evidence.skippedResourceSigners, [vendor]);
    ctx.recorder.event('desktop.windows.signing', { signed: azure.length, skippedResourceSigners: proof.evidence.skippedResourceSigners });
    return { ok: true };
  },
}];
