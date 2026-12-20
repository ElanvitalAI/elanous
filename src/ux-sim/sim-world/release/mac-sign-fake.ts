// MAC-SIGN-NOTARIZE-DESKTOP — the synthetic signing seam shared by release scenes: a fake `eln secret env` store, fake
// codesign / stapler / spctl receipts and a stdin runner for the keychain unlock. Real code under test: desktop-build-node.ts
// and desktop-mac-sign.ts. Every fake value is a scene literal; the scene asserts none of them reaches argv logs or output.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CommandResult } from '../../../../scripts/release-loop/node-verdict.js';
import type { InputRunner, MacSignPolicy } from '../../../../scripts/release-loop/desktop-mac-sign.js';

export const FAKE_KEYCHAIN_PASSWORD = 'scene-keychain-password-not-real';

export interface FakeMacSigning {
  /** Handles a mac-signing command or returns null for the scene's own runner. */
  readonly handle: (program: string, args: string[]) => CommandResult | null;
  /** Called by the scene when its fake electron-builder makes the mac output (creates the app bundle). */
  readonly makeApp: (output: string) => void;
  readonly runInput: InputRunner;
  readonly argv: string[][];
  readonly unlocks: string[];
}

export function fakeMacSigning(policy: MacSignPolicy, options: { missing?: string; gatekeeperSource?: string; unlockStatus?: number; keychainPath?: string } = {}): FakeMacSigning {
  const values: Record<string, string> = {
    [policy.identity_secret]: `${policy.identity_prefix} Scene Signer (SCENE00001)`,
    [policy.keychain_secret]: options.keychainPath ?? '/scene/keychains/signing.keychain-db',
    [policy.notary_profile_secret]: 'scene-notary',
    [policy.keychain_password_secret]: FAKE_KEYCHAIN_PASSWORD,
  };
  if (options.missing) delete values[options.missing];
  const argv: string[][] = [];
  const unlocks: string[] = [];
  const ok = (stdout = '', stderr = ''): CommandResult => ({ status: 0, stdout, stderr });
  return {
    argv, unlocks,
    handle(program, args) {
      if (program === 'security' && args[0] === 'find-identity') {
        argv.push([program, ...args]);
        const identity = values[policy.identity_secret];
        const keychain = args.at(-1);
        // The dedicated keychain lists the identity. Any other file, including the login keychain, does not.
        if (identity && keychain === values[policy.keychain_secret] && !/login\.keychain/u.test(keychain)) {
          return ok(`  1) DEADBEEF "${identity}"\n     1 valid identities found\n`);
        }
        return ok('     0 valid identities found\n');
      }
      if (!['eln', 'codesign', 'xcrun', 'spctl'].includes(program)) return null;
      argv.push([program, ...args]);
      if (program === 'eln') {
        if (args[0] !== 'secret' || args[1] !== 'env') throw new Error(`unexpected eln ${args.join(' ')}`);
        const names = args[3]!.split(',');
        return ok(names.filter(name => name in values).map(name => `export ${name}='${values[name]}'`).join('\n'));
      }
      if (program === 'spctl') return ok('', `${args.at(-1)}: accepted\nsource=${options.gatekeeperSource ?? policy.notarized_source}\n`);
      return ok();
    },
    makeApp(output) { mkdirSync(join(output, 'mac-arm64', policy.app_bundle), { recursive: true }); },
    runInput(command, args, input) {
      if (command !== 'security' || args[0] !== '-i') throw new Error('unexpected stdin command');
      unlocks.push(input);
      return { status: options.unlockStatus ?? 0 };
    },
  };
}
