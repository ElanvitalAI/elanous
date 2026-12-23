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
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { currentSession } from './login-session.js';
import type { CommandRunner } from './node-verdict.js';
import { macHandDrGate, parseDrRecord, type MacHandDrRecord, type MacHandDrVerdict } from '../../apps/desktop/scripts/mac-hand-dr.js';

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
  /** More reads of the valid list when the full list names the identity without a fault, and the wait before each. */
  readonly identity_rereads: number;
  readonly identity_reread_wait_ms: number;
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
  // security -i reports the last command's status, so run each command separately.
  if (runInput('security', ['-i'], `unlock-keychain -p ${password} ${keychain}\n`, timeoutMs).status !== 0)
    throw new Error('Mac signing keychain unlock failed');
  if (runInput('security', ['-i'], `set-key-partition-list -S apple-tool:,apple:,codesign: -k ${password} ${keychain}\n`, timeoutMs).status !== 0)
    throw new Error('Mac signing keychain key access setup failed');
}

/** RELEASE-SIGNING-KEYCHAIN-AUTO-UNLOCK (12-18: the HQ Developer ID identity was there, yet background codesign — SSH · agents ·
 *  the release graph — failed errSecInternalComponent): the login keychain is GUI-only (its partition list prompts) — a release
 *  build signs from a release-only keychain the node unlocks itself on every run (reboot-proof). Names only in the message. */
const LOGIN_KEYCHAIN = /^login\.keychain(?:-db)?$/u;

function isLoginKeychainName(path: string): boolean {
  return LOGIN_KEYCHAIN.test(basename(path));
}

/** The path codesign and `security` will open. A symlink is followed; a missing path stays as given. */
export function resolveSigningKeychainPath(keychainPath: string): string {
  try {
    if (lstatSync(keychainPath).isSymbolicLink()) return realpathSync(keychainPath);
  } catch { /* absent in a synthetic scene — the literal path is what the command receives */ }
  return keychainPath;
}

/** RELEASE-SIGNING-KEYCHAIN-AUTO-UNLOCK, plus POST-LAND-CORE-48270: the last path segment is not enough — a differently named
 *  symlink to the login keychain is the login keychain. Refused before unlock. Names only. */
export function assertDedicatedSigningKeychain(signing: MacSigning, policy: MacSignPolicy): void {
  const target = resolveSigningKeychainPath(signing.keychainPath);
  if (isLoginKeychainName(signing.keychainPath) || isLoginKeychainName(target)) {
    throw new Error(`Mac signing keychain is the login keychain (GUI-only — background codesign fails errSecInternalComponent): set ${policy.keychain_secret} and ${policy.keychain_password_secret} to a release-only signing keychain`);
  }
}

/** `security find-identity -v -p codesigning <keychain>` lists only that file. A hit is the named identity in that keychain. */
export function signingIdentityInKeychain(text: string, identity: string): boolean {
  const want = identity.trim();
  return text.split(/\r?\n/u).some(line => /^\s*\d+\)\s+/u.test(line) && line.includes(`"${want}"`));
}

/** The identity list can leave out why this session distrusts an identity (cron, 2026-12-22): ask about the certificate itself. */
function trustFault(signing: MacSigning, keychain: string, run: CommandRunner, scratchDir: string, timeoutMs: number): string {
  const found = run('security', ['find-certificate', '-c', signing.identity, '-p', keychain], undefined, timeoutMs);
  if (found.status !== 0 || !found.stdout.trim()) return 'no reason given';
  mkdirSync(scratchDir, { recursive: true });
  const leaf = join(scratchDir, '.elanous-sign-leaf.pem');
  writeFileSync(leaf, found.stdout);
  const verdict = run('security', ['verify-cert', '-c', leaf, '-p', 'codeSign', '-l', '-L'], undefined, timeoutMs);
  return verdict.status === 0 ? 'the certificate itself is trusted'
    : `${verdict.stdout}\n${verdict.stderr}`.match(/\bCSSMERR_[A-Z0-9_]+\b/u)?.[0] ?? `verify-cert exited ${verdict.status}`;
}

/** After the unlock: the identity must be inside the named keychain, then one signature from that keychain. `codesign --keychain`
 *  does not confine the identity search (POST-LAND-CORE-48270), so a login-keychain copy of the same name must not pass. */
export function probeMacSigning(signing: MacSigning, policy: MacSignPolicy, run: CommandRunner, scratchDir: string, timeoutMs: number): void {
  const keychain = resolveSigningKeychainPath(signing.keychainPath);
  const listValid = () => run('security', ['find-identity', '-v', '-p', 'codesigning', keychain], undefined, timeoutMs);
  const isValid = (result: ReturnType<typeof listValid>) => result.status === 0 && signingIdentityInKeychain(`${result.stdout}\n${result.stderr}`, signing.identity);
  const listed = listValid();
  if (!isValid(listed)) {
    // A background security session can omit an untrusted identity from -v. The full listing
    // is diagnostic only. Never log certificate names, hashes, paths or raw command output.
    const all = run('security', ['find-identity', '-p', 'codesigning', keychain], undefined, timeoutMs);
    const check = `check ${policy.keychain_secret}`;
    if (listed.status !== 0 || all.status !== 0) {
      throw new Error(`Mac signing probe failed: find-identity failed (valid=${listed.status}, all=${all.status}) — ${check}`);
    }
    const match = `${all.stdout}\n${all.stderr}`.split(/\r?\n/u).find(line => signingIdentityInKeychain(line, signing.identity));
    if (!match) throw new Error(`Mac signing probe failed: the identity is not in the signing keychain — check ${policy.keychain_secret}`);
    const reason = match.slice(match.lastIndexOf('"') + 1).match(/\bCSSMERR_[A-Z0-9_]+\b/u)?.[0];
    // The full list writes the fault behind an identity it rejects. No fault means the trust answer was not there yet for the
    // first read (0.4.23: the same identity signed and notarized the same day). Read again; a named fault is never retried.
    let valid = false;
    for (let read = 0; !reason && !valid && read < policy.identity_rereads; read += 1) {
      Bun.sleepSync(policy.identity_reread_wait_ms);
      valid = isValid(listValid());
    }
    if (!valid) throw new Error(`Mac signing probe failed: identity present but not valid for codesigning (${reason ?? trustFault(signing, keychain, run, scratchDir, timeoutMs)}) in session «${currentSession(args => run('launchctl', args, undefined, timeoutMs))}» — ${check}`);
  }
  mkdirSync(scratchDir, { recursive: true });
  const probe = join(scratchDir, '.elanous-sign-probe');
  writeFileSync(probe, 'elanous signing probe\n');
  const r = run('codesign', ['--force', '--sign', signing.identity, '--keychain', keychain, probe], undefined, timeoutMs);
  if (r.status !== 0) {
    const internal = /errSecInternalComponent/u.test(`${r.stdout}\n${r.stderr}`) ? ' (errSecInternalComponent)' : '';
    throw new Error(`Mac signing probe failed${internal}: the identity is not usable from the signing keychain after unlock — check ${policy.keychain_secret} · ${policy.keychain_password_secret} (set-key-partition-list)`);
  }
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

// RTCU-NATIVE-MAC-HELPER-SIGN — the hand helper rides this signing path: electron-builder signs Contents/MacOS/elanous-hand
// with the same Developer ID and hardened runtime, and the app notarization covers it. After the build this step proves the
// helper is in the bundle and strictly valid, then runs the DR gate against the previous release's record. Fail-closed:
// helper missing · unsigned · ad-hoc · other team → the release build fails. changed → the notice gets the re-approval line.
export interface MacHelperPolicy {
  readonly package_dir: string;
  readonly bundle_path: string;
  readonly dr_history_dir: string;
  readonly reapproval_notice_line: string;
}

export interface MacHelperReceipt {
  readonly included: boolean;
  readonly verdict?: MacHandDrVerdict;
  readonly note?: string | null;
  readonly reasons?: readonly string[];
  readonly noticeLine?: string | null;
  readonly record?: MacHandDrRecord;
}

export interface MacHelperGateInput {
  /** The checked-out desktop app directory (apps/desktop in the release tree). */
  readonly desktopDir: string;
  readonly output: string;
  readonly version: string;
  readonly previousVersion: string;
  /** Ledger history folder: `<previousVersion>.json` is read, `<version>.json` written. */
  readonly historyDir: string;
}

export function verifyMacHelper(input: MacHelperGateInput, signPolicy: MacSignPolicy, policy: MacHelperPolicy, run: CommandRunner, timeoutMs: number): MacHelperReceipt {
  if (!existsSync(join(input.desktopDir, policy.package_dir, 'Package.swift'))) return { included: false };
  const app = readdirSync(input.output).map(dir => join(input.output, dir, signPolicy.app_bundle)).find(path => existsSync(path));
  if (!app) throw new Error('Mac helper verification needs the app bundle');
  const helper = join(app, 'Contents', policy.bundle_path);
  if (!existsSync(helper)) throw new Error(`Mac helper missing from the app bundle: Contents/${policy.bundle_path}`);
  if (run('codesign', ['--verify', '--strict', helper], undefined, timeoutMs).status !== 0) throw new Error('Mac helper signature invalid');
  // A failed `codesign -d -r-` is refused whatever it printed: DR-looking text from a failed run must not pass the gate.
  const dr = (path: string) => {
    const r = run('codesign', ['-d', '-r-', path], undefined, timeoutMs);
    if (r.status !== 0) throw new Error(`Mac helper DR read failed (codesign -d -r- exit ${r.status}): ${path === helper ? 'helper' : 'app'}`);
    return `${r.stdout}\n${r.stderr}`;
  };
  const current = { app: dr(app), helper: dr(helper) };
  const previousPath = join(input.historyDir, `${input.previousVersion}.json`);
  const previous = existsSync(previousPath) ? parseDrRecord(readFileSync(previousPath, 'utf8')) : null;
  const gate = macHandDrGate({ previous, current });
  if (gate.verdict === 'identity-mismatch' || gate.verdict === 'unsigned' || gate.verdict === 'adhoc')
    throw new Error(`Mac helper DR gate refused the release: ${gate.verdict} (${gate.reasons.join('; ')})`);
  const record: MacHandDrRecord = { schema: 1, version: input.version, app: drLine(current.app), helper: drLine(current.helper), verdict: gate.verdict };
  mkdirSync(input.historyDir, { recursive: true });
  writeFileSync(join(input.historyDir, `${input.version}.json`), `${JSON.stringify(record, null, 2)}\n`);
  return { included: true, verdict: gate.verdict, note: gate.note, reasons: gate.reasons,
    noticeLine: gate.verdict === 'changed' ? policy.reapproval_notice_line : null, record };
}

/** Only the `designated =>` line is kept (no executable path of the build host). */
function drLine(text: string): string {
  return /(?:^|\n)\s*(?:#\s*)?(designated\s*=>[^\n]+)/.exec(text)?.[1]?.trim() ?? '';
}

/** The helper's re-approval line goes right after the «macOS:» line · no line → the notice unchanged. */
export function withMacHelperNoticeLine(notice: string, line: string | null | undefined): string {
  if (!line) return notice;
  const lines = notice.split('\n');
  const index = lines.findIndex(entry => entry.startsWith('macOS:'));
  if (index < 0) throw new Error('Release notice has no macOS line');
  lines.splice(index + 1, 0, line.trim());
  return lines.join('\n');
}
