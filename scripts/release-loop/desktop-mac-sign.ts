// MAC-SIGN-NOTARIZE-DESKTOP — the release desktop build signs Elanous.app and the dmg with the HQ Developer ID Application
// identity, notarizes and staples both, and proves it (stapler validate · spctl «Notarized Developer ID») before any asset
// is staged. Fail-closed: missing configuration, a rejected notarization or a failed Gatekeeper check fails desktop-build —
// there is no ad-hoc fallback for a release build.
//
// 세 얼굴:
// - 관측: node output `macSign` receipt (identity · profile · notarized app/dmg · spctl source) · failures name the step and the
//   missing configuration NAMES only — values never reach argv logs, stdout or the receipt (the keychain password goes by stdin).
// - 판단 근거: graphs/policies/desktop-release-assets.yaml `mac_sign` (secret names · identity prefix · notice line) ⊕ the
//   host's `eln secret` store (identity, keychain path, notary profile, keychain password — no code or host literals).
// - 수복과 인계: any failure throws → desktop-build fails → the release graph's failure edge; OP fixes the keychain/profile on the
//   build host (`eln secret set …`) and re-runs. Never «signed» without the receipt.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CommandRunner } from './node-verdict.js';

export interface MacSignPolicy {
  /** eln secret names, in order: identity · keychain path · notary profile · keychain password. */
  readonly identity_secret: string;
  readonly keychain_secret: string;
  readonly notary_profile_secret: string;
  readonly keychain_password_secret: string;
  readonly identity_prefix: string;
  readonly notarized_source: string;
  readonly notice_line: string;
  readonly app_bundle: string;
}

export interface MacSigning {
  readonly identity: string;
  readonly keychainPath: string;
  readonly notaryProfile: string;
  /** Held in memory only; goes to `security -i` by stdin. */
  readonly keychainPassword: string;
}

export interface MacSignReceipt {
  readonly ok: true;
  readonly identity: string;
  readonly notaryProfile: string;
  readonly app: { readonly codesignVerified: true; readonly stapled: true; readonly spctlSource: string };
  readonly dmg: { readonly name: string; readonly codesignVerified: true; readonly stapled: true; readonly spctlSource: string };
}

export type InputRunner = (command: string, args: string[], input: string, timeoutMs?: number) => { status: number | null };

export const runWithInput: InputRunner = (command, args, input, timeoutMs) => {
  const result = spawnSync(command, args, { input, timeout: timeoutMs, stdio: ['pipe', 'ignore', 'ignore'] });
  return { status: result.status };
};

export function macSignSecretNames(policy: MacSignPolicy): string[] {
  return [policy.identity_secret, policy.keychain_secret, policy.notary_profile_secret, policy.keychain_password_secret];
}

/** Reads the signing configuration from the host's eln secret store. Throws with names only. */
export function resolveMacSigning(policy: MacSignPolicy, run: CommandRunner, elnBin: string, timeoutMs: number): MacSigning {
  const names = macSignSecretNames(policy);
  const result = run(elnBin, ['secret', 'env', '--names', names.join(',')], undefined, timeoutMs);
  if (result.status !== 0) throw new Error(`Mac signing configuration unavailable (eln secret env exited ${result.status}): ${names.join(', ')}`);
  let values: Record<string, string>;
  try { values = parseSecretExports(result.stdout); } catch { throw new Error(`Mac signing configuration unreadable: ${names.join(', ')}`); }
  const missing = names.filter(name => !values[name]?.trim());
  if (missing.length) throw new Error(`Mac signing configuration missing: ${missing.join(', ')}`);
  const signing = {
    identity: values[policy.identity_secret]!.trim(),
    keychainPath: values[policy.keychain_secret]!.trim(),
    notaryProfile: values[policy.notary_profile_secret]!.trim(),
    keychainPassword: values[policy.keychain_password_secret]!,
  };
  if (!signing.identity.startsWith(policy.identity_prefix)) throw new Error(`Mac signing identity must be a «${policy.identity_prefix}» identity`);
  return signing;
}

/** `export NAME='value'` lines from `eln secret env` (shell-quoted). Values are kept in memory only. */
export function parseSecretExports(stdout: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) throw new Error('Unexpected eln secret env export format');
    const value = match[2]!;
    values[match[1]!] = value.length >= 2 && value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1).replace(/'\\''/g, "'")
      : value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  }
  return values;
}

function quoteSecurity(value: string): string {
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid keychain configuration');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Unlocks the signing keychain and lets codesign use the key without a prompt. The password travels by stdin only. */
export function unlockMacKeychain(signing: MacSigning, runInput: InputRunner, timeoutMs: number): void {
  const password = quoteSecurity(signing.keychainPassword);
  const keychain = quoteSecurity(signing.keychainPath);
  const script = `unlock-keychain -p ${password} ${keychain}\nset-key-partition-list -S apple-tool:,apple:,codesign: -k ${password} ${keychain}\n`;
  if (runInput('security', ['-i'], script, timeoutMs).status !== 0) throw new Error('Mac signing keychain unlock failed');
}

/** env assignments for the Mac electron-builder run: Developer ID identity (no auto discovery) and the notary hooks. */
export function macBuildEnv(signing: MacSigning, policy: MacSignPolicy): string[] {
  return [
    `CSC_NAME=${signing.identity.slice(policy.identity_prefix.length).trim()}`,
    // the dedicated keychain need not be in the user's search list: electron-builder finds the identity there (macPackager CSC_KEYCHAIN)
    `CSC_KEYCHAIN=${signing.keychainPath}`,
    `ELANOUS_NOTARY_PROFILE=${signing.notaryProfile}`,
    `ELANOUS_NOTARY_KEYCHAIN=${signing.keychainPath}`,
  ];
}

function spctlSource(text: string): string | null {
  return /(?:^|\n)source=([^\n]+)/.exec(text)?.[1]?.trim() ?? null;
}

/** Proves the built app and dmg are Developer ID signed, notarized and stapled. Throws on the first failed step. */
export function verifyMacRelease(output: string, signing: MacSigning, policy: MacSignPolicy, run: CommandRunner, timeoutMs: number): MacSignReceipt {
  const app = readdirSync(output).map(dir => join(output, dir, policy.app_bundle)).find(path => existsSync(path));
  const dmgs = readdirSync(output).filter(name => name.endsWith('.dmg'));
  if (!app || dmgs.length !== 1) throw new Error('Mac signing verification needs one app bundle and one dmg');
  const dmg = join(output, dmgs[0]!);
  const step = (name: string, program: string, args: string[]) => {
    const result = run(program, args, undefined, timeoutMs);
    if (result.status !== 0) throw new Error(`Mac signing verification failed: ${name}`);
    return `${result.stdout}\n${result.stderr}`;
  };
  step('app signature', 'codesign', ['--verify', '--deep', '--strict', app]);
  step('app ticket', 'xcrun', ['stapler', 'validate', app]);
  const appSource = spctlSource(step('app Gatekeeper', 'spctl', ['-a', '-vv', '--type', 'execute', app]));
  step('dmg signature', 'codesign', ['--verify', '--strict', dmg]);
  step('dmg ticket', 'xcrun', ['stapler', 'validate', dmg]);
  const dmgSource = spctlSource(step('dmg Gatekeeper', 'spctl', ['-a', '-vv', '--type', 'open', '--context', 'context:primary-signature', dmg]));
  if (appSource !== policy.notarized_source || dmgSource !== policy.notarized_source)
    throw new Error(`Mac signing verification failed: Gatekeeper source is not «${policy.notarized_source}»`);
  return {
    ok: true, identity: signing.identity, notaryProfile: signing.notaryProfile,
    app: { codesignVerified: true, stapled: true, spctlSource: appSource },
    dmg: { name: dmgs[0]!, codesignVerified: true, stapled: true, spctlSource: dmgSource },
  };
}

/** The release notice with its «macOS:» line replaced by the notarized line. */
export function withMacNoticeLine(notice: string, line: string): string {
  const lines = notice.split('\n');
  const index = lines.findIndex(entry => entry.startsWith('macOS:'));
  if (index < 0) throw new Error('Release notice has no macOS line');
  lines[index] = line.trim();
  return lines.join('\n');
}
