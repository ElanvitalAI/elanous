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
    const policy = { ...desktopReleasePolicy().mac_sign, identity_rereads: 2, identity_reread_wait_ms: 0 };
    for (const [name, listing, expected] of [
      ['untrusted', '  1) AAAA "Other" (CSSMERR_TP_CERT_EXPIRED)\n' + entry + ' (CSSMERR_TP_NOT_TRUSTED)\nprivate detail',
        'Mac signing probe failed: identity present but not valid for codesigning (CSSMERR_TP_NOT_TRUSTED) in session «Aqua» — check ELANOUS_MAC_SIGN_KEYCHAIN'],
      ['absent', '  1) AAAA "Other" (CSSMERR_TP_CERT_EXPIRED)',
        'Mac signing probe failed: the identity is not in the signing keychain — check ELANOUS_MAC_SIGN_KEYCHAIN'],
      ['valid', entry, ''],
      // 0.4.23: the first read misses it, the full list names no fault. A later read finds it, or the probe still stops.
      ['late', entry, ''],
      ['never', entry, 'Mac signing probe failed: identity present but not valid for codesigning (no reason given) in session «Aqua» — check ELANOUS_MAC_SIGN_KEYCHAIN'],
    ] as const) {
      const calls: string[] = [];
      const run: CommandRunner = (command, args) => {
        if (command === 'launchctl' && args.join(' ') === 'managername') {
          calls.push('launchctl managername');
          return { status: 0, stdout: 'Aqua', stderr: '' };
        }
        if (command === 'security' && args[0] === 'find-certificate' && args.at(-1) === keychainPath) {
          calls.push('find-certificate');
          return { status: 1, stdout: '', stderr: '' };
        }
        if (command === 'security' && args.at(-1) === keychainPath) {
          calls.push(args.slice(0, -1).join(' '));
          const validOnly = args.includes('-v');
          const reads = calls.filter(call => call.includes('-v')).length;
          return { status: 0, stdout: validOnly && name !== 'valid' && !(name === 'late' && reads > 2) ? '0 valid identities found' : listing, stderr: '' };
        }
        calls.push(command);
        return { status: 0, stdout: '', stderr: '' };
      };
      let error = '';
      try { probeMacSigning(signing, policy, run, ctx.universeRoot, 1000); }
      catch (e) { error = (e as Error).message; }
      ctx.recorder.event('mac.sign.probe', { name, calls, error });
      const [valid, all] = ['find-identity -v -p codesigning', 'find-identity -p codesigning'];
      const expectedCalls = { valid: [valid, 'codesign'], late: [valid, all, valid, valid, 'codesign'],
        never: [valid, all, valid, valid, 'find-certificate', 'launchctl managername'],
        untrusted: [valid, all, 'launchctl managername'], absent: [valid, all] }[name].join(',');
      if (error !== expected || calls.join(',') !== expectedCalls) return { ok: false, diff: name + ': ' + error + ' / ' + calls.join(',') };
    }
    return { ok: true };
  },
}];
