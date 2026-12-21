// GOAL-POST-LAND-CORE-48270-PROOF — post-land core findings on #48270.
//
// C1: codesign --keychain does not confine identity search. The probe must see the identity inside the named keychain
//     (security find-identity -p codesigning <that file>) before it signs. A dedicated keychain with no identity, while
//     the login keychain has the same name, fails before the build.
// C2: assertDedicatedSigningKeychain follows a symlink. A differently named link to the login keychain is refused
//     before unlock.
// E1: a real release-only keychain that contains the identity still unlocks, probes and signs. A missing path is judged
//     by its own name, so a synthetic scene without a keychain file keeps its result.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  assertDedicatedSigningKeychain,
  probeMacSigning,
  resolveSigningKeychainPath,
  signingIdentityInKeychain,
  unlockMacKeychain,
  type MacSigning,
} from '../../../../scripts/release-loop/desktop-mac-sign.js';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import type { CommandResult, CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

const IDENTITY = 'Developer ID Application: Scene Signer (SCENE00001)';
const LOGIN = '/Users/scene/Library/Keychains/login.keychain-db';
const DEDICATED = '/scene/keychains/signing.keychain-db';

function signing(keychainPath: string): MacSigning {
  return { identity: IDENTITY, keychainPath, notaryProfile: 'scene-notary', keychainPassword: 'scene-password' };
}

function policy() {
  return desktopReleasePolicy().mac_sign;
}

const threw = (fn: () => unknown): string => { try { fn(); return ''; } catch (error) { return String(error); } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48270-PROOF',
  title: 'The signing probe requires the identity in the named keychain, and a symlink to the login keychain is refused before unlock',
  async run(ctx) {
    const pack = parse(readFileSync(new URL('../../worlds/packs/land/GOAL-POST-LAND-CORE-48270-PROOF.yaml', import.meta.url), 'utf8')) as { schema: number };
    if (pack.schema !== 1) return { ok: false, diff: 'pack schema' };
    const mismatches: string[] = [];
    const listed = `  1) DEADBEEF "${IDENTITY}"\n     1 valid identities found\n`;
    if (!signingIdentityInKeychain(listed, IDENTITY) || signingIdentityInKeychain('     0 valid identities found\n', IDENTITY)) {
      mismatches.push('identity listing');
    }

    // C1 — the dedicated keychain has no identity. codesign would still succeed from the login search list; the probe must not.
    const searches: string[][] = [];
    const signs: string[][] = [];
    const run: CommandRunner = (program, args) => {
      if (program === 'security' && args[0] === 'find-identity') {
        searches.push(args);
        const keychain = args.at(-1);
        if (keychain === LOGIN) return { status: 0, stdout: listed, stderr: '' };
        return { status: 0, stdout: '     0 valid identities found\n', stderr: '' };
      }
      if (program === 'codesign') { signs.push(args); return { status: 0, stdout: '', stderr: '' }; }
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };
    const absent = threw(() => probeMacSigning(signing(DEDICATED), policy(), run, join(ctx.universeRoot, 'probe'), 1000));
    ctx.recorder.event('land.post-land-core.48270', { case: 'identity-not-in-keychain', refused: absent !== '', searches: searches.length, signs: signs.length, seed: ctx.seed });
    if (!/not in the signing keychain/u.test(absent) || searches.length !== 2 || searches.some(args => args.at(-1) !== DEDICATED) || signs.length !== 0) {
      mismatches.push(`C1 ${absent.slice(0, 180)} searches=${searches.length} signs=${signs.length}`);
    }

    // C2 — a differently named symlink to the login keychain is refused before any unlock.
    const login = join(ctx.universeRoot, 'login.keychain-db');
    const alias = join(ctx.universeRoot, 'release.keychain-db');
    writeFileSync(login, 'scene login keychain\n');
    symlinkSync(login, alias);
    if (resolveSigningKeychainPath(alias) !== login) mismatches.push('symlink resolve');
    const unlocks: string[] = [];
    const aliasError = threw(() => assertDedicatedSigningKeychain(signing(alias), policy()));
    if (!aliasError) unlockMacKeychain(signing(alias), (_c, _a, input) => { unlocks.push(input); return { status: 0 }; }, 1000);
    ctx.recorder.event('land.post-land-core.48270', { case: 'login-symlink', refused: aliasError !== '', unlocks: unlocks.length });
    if (!/login keychain/u.test(aliasError) || !aliasError.includes(policy().keychain_secret) || unlocks.length !== 0) {
      mismatches.push(`C2 ${aliasError.slice(0, 180)}`);
    }

    // E1 — the dedicated keychain contains the identity, so the probe signs from that file. A missing synthetic path is unchanged.
    const present: CommandRunner = (program, args) => {
      if (program === 'security') return { status: 0, stdout: listed, stderr: '' } satisfies CommandResult;
      if (program === 'codesign') return args.at(-2) === DEDICATED ? { status: 0, stdout: '', stderr: '' } : { status: 1, stdout: '', stderr: 'wrong keychain' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };
    const signed = threw(() => probeMacSigning(signing(DEDICATED), policy(), present, join(ctx.universeRoot, 'probe-ok'), 1000));
    const untouched = resolveSigningKeychainPath(DEDICATED);
    const direct = threw(() => assertDedicatedSigningKeychain(signing(LOGIN), policy()));
    ctx.recorder.event('land.post-land-core.48270', { case: 'outside', signed: signed === '', untouched, direct: direct !== '' });
    if (signed || untouched !== DEDICATED || !/login keychain/u.test(direct)) mismatches.push(`E1 ${signed.slice(0, 120)} ${untouched}`);
    mkdirSync(ctx.universeRoot, { recursive: true });
    return mismatches.length ? { ok: false, diff: mismatches.join('\n') } : { ok: true };
  },
}];
