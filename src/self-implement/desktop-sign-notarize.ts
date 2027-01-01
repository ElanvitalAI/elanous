import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface SigningOptions {
  dmgPath: string;
  /** Keychain containing both the signing identity and the notarytool profile. */
  keychainPath: string;
  keychainPassword: string;
  identity: string;
  notaryProfile: string;
}

export interface DesktopDmgReceipt {
  readonly ok: true;
  readonly dmgPath: string;
  readonly identity: string;
  readonly notaryProfile: string;
  readonly notarizationStatus: 'Accepted';
  readonly codesignVerified: true;
  readonly stapled: true;
  readonly spctl: {
    readonly accepted: true;
    readonly source: 'Notarized Developer ID';
    readonly exitCode: number;
  };
  readonly staplerValidate: {
    readonly exitCode: number;
    readonly validated: true;
  };
}

type CommandResult = { status: number | null; stdout: string; stderr: string };
export type CommandRunner = (file: string, args: string[], input?: string) => CommandResult;

const runCommand: CommandRunner = (file, args, input) => {
  const result = spawnSync(file, args, { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 30 * 60_000 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

export function findStagedDesktopDmg(distDir: string): string | null {
  if (!existsSync(distDir)) return null;
  const dmg = readdirSync(distDir).filter((name) => name.endsWith('.dmg')).sort()[0];
  return dmg ? join(distDir, dmg) : null;
}

export function resolveDesktopSigningOptions(
  dmgPath: string,
  override: Partial<Omit<SigningOptions, 'dmgPath'>> = {},
  env: NodeJS.ProcessEnv = process.env,
): SigningOptions {
  return {
    dmgPath,
    keychainPath: override.keychainPath ?? env.ELANOUS_KEYCHAIN_PATH ?? '',
    keychainPassword: override.keychainPassword ?? env.ELANOUS_KEYCHAIN_PASSWORD ?? '',
    identity: override.identity ?? env.ELANOUS_SIGN_IDENTITY ?? '',
    notaryProfile: override.notaryProfile ?? env.ELANOUS_NOTARY_PROFILE ?? '',
  };
}

/** Runs the real commands and returns a sanitized receipt proving Gatekeeper & stapler verification. */
export function signAndNotarizeDesktopDmgWithReceipt(options: SigningOptions, run: CommandRunner = runCommand): DesktopDmgReceipt {
  const { dmgPath, keychainPath, keychainPassword, identity, notaryProfile } = options;
  if (![dmgPath, keychainPath, keychainPassword, identity, notaryProfile].every(value => typeof value === 'string' && value.trim().length > 0)) {
    throw new Error('Missing signing or notarization configuration');
  }
  if (!identity.startsWith('Developer ID Application:')) throw new Error('Developer ID Application identity required');

  const invoke = (step: string, file: string, args: string[], input?: string): CommandResult => {
    let result: CommandResult;
    try { result = run(file, args, input); } catch { throw new Error(`${step} failed`); }
    if (result.status !== 0) throw new Error(`${step} failed`);
    return result;
  };
  const quoteSecurity = (value: string): string => {
    if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid keychain configuration');
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  };
  const password = quoteSecurity(keychainPassword);
  const keychain = quoteSecurity(keychainPath);
  invoke('keychain unlock', 'security', ['-i'], `unlock-keychain -p ${password} ${keychain}\n`);
  invoke('key access', 'security', ['-i'], `set-key-partition-list -S apple-tool:,apple: -k ${password} ${keychain}\n`);
  invoke('signing', 'codesign', ['--force', '--sign', identity, '--keychain', keychainPath, '--timestamp', dmgPath]);
  const submission = invoke('notarization', 'xcrun', ['notarytool', 'submit', dmgPath, '--keychain-profile', notaryProfile, '--keychain', keychainPath, '--wait', '--output-format', 'json']);
  let status: unknown;
  try { status = JSON.parse(submission.stdout).status; } catch { throw new Error('notarization response invalid'); }
  if (status !== 'Accepted') throw new Error('notarization not accepted');
  invoke('stapling', 'xcrun', ['stapler', 'staple', dmgPath]);
  invoke('signature verification', 'codesign', ['--verify', '--strict', dmgPath]);
  const gatekeeper = invoke('Gatekeeper verification', 'spctl', ['-a', '-vv', '--type', 'open', '--context', 'context:primary-signature', dmgPath]);
  if (!/(?:^|\n)source=Notarized Developer ID\s*(?:\n|$)/.test(`${gatekeeper.stdout}\n${gatekeeper.stderr}`)) {
    throw new Error('Gatekeeper verification not notarized');
  }
  const stapleValidation = invoke('staple verification', 'xcrun', ['stapler', 'validate', dmgPath]);
  return {
    ok: true,
    dmgPath,
    identity,
    notaryProfile,
    notarizationStatus: 'Accepted',
    codesignVerified: true,
    stapled: true,
    spctl: { accepted: true, source: 'Notarized Developer ID', exitCode: gatekeeper.status ?? 0 },
    staplerValidate: { exitCode: stapleValidation.status ?? 0, validated: true },
  };
}

/** Runs the real commands by default; external output is never returned or logged. */
export function signAndNotarizeDesktopDmg(options: SigningOptions, run: CommandRunner = runCommand): { ok: true } {
  signAndNotarizeDesktopDmgWithReceipt(options, run);
  return { ok: true };
}
