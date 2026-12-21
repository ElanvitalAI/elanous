import { join } from 'node:path';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { probeMacSigning } from '../../../../scripts/release-loop/desktop-mac-sign.js';
import type { CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAC-SIGN-KEYCHAIN-PROBE-0421',
  title: 'Distinguish a rejected Developer ID from an absent identity without signing or exposing keychain data',
  async run(ctx) {
    const keychainPath = join(ctx.universeRoot, 'release.keychain-db');
    const signing = { keychainPath, identity: 'Developer ID Application: Scene (SIM0000001)', keychainPassword: 'fixture', notaryProfile: 'scene' };
    const entry = '  1) ABCD "Developer ID Application: Scene (SIM0000001)"';
    const policy = desktopReleasePolicy().mac_sign;
    for (const [name, listing, expected] of [
      ['untrusted', '  1) AAAA "Other" (CSSMERR_TP_CERT_EXPIRED)\n' + entry + ' (CSSMERR_TP_NOT_TRUSTED)\nprivate detail',
        'Mac signing probe failed: identity present but not valid for codesigning (CSSMERR_TP_NOT_TRUSTED) — check ELANOUS_MAC_SIGN_KEYCHAIN'],
      ['absent', '  1) AAAA "Other" (CSSMERR_TP_CERT_EXPIRED)',
        'Mac signing probe failed: the identity is not in the signing keychain — check ELANOUS_MAC_SIGN_KEYCHAIN'],
      ['valid', entry, ''],
    ] as const) {
      const calls: string[] = [];
      const run: CommandRunner = (command, args) => {
        if (command === 'security' && args.at(-1) === keychainPath) {
          calls.push(args.slice(0, -1).join(' '));
          const validOnly = args.includes('-v');
          return { status: 0, stdout: validOnly && name !== 'valid' ? '0 valid identities found' : listing, stderr: '' };
        }
        calls.push(command);
        return { status: 0, stdout: '', stderr: '' };
      };
      let error = '';
      try { probeMacSigning(signing, policy, run, ctx.universeRoot, 1000); }
      catch (e) { error = (e as Error).message; }
      ctx.recorder.event('mac.sign.probe', { name, calls, error });
      const expectedCalls = name === 'valid' ? 'find-identity -v -p codesigning,codesign'
        : 'find-identity -v -p codesigning,find-identity -p codesigning';
      if (error !== expected || calls.join(',') !== expectedCalls) return { ok: false, diff: name + ': ' + error + ' / ' + calls.join(',') };
    }
    return { ok: true };
  },
}];
