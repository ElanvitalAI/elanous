// DESKTOP-ZERO-SETUP-DAEMON (0.4.5 P0 UX · 대표 12-03 22:17 «eln doctor 처럼 대부분 자동화» · 22:36 «설치까지 자동으로 하는 준비 단계»):
// the first-run «Setting up Elanous» flow on macOS/Linux. It replaces the copy-paste page (not-running.html), which is kept
// only as the fallback when every automatic step failed.
//
//   detect: not installed · installed but daemon not registered · registered but not healthy · healthy (maybe without a brain)
//   steps:  install (official installer, checksum-verified, no sudo) → shell keys (one consent) → register (launchd/systemd)
//           → health (/v1/health) → brain (subscription sign-in in the app's browser pane, #42234) → open the app
//
// No Electron import: every side effect is a dependency, so the state machine runs under `bun test`.
// Values (URLs, arguments, timeouts) live in graphs/policies/desktop-first-run.yaml.
import { readFileSync, writeFileSync } from 'node:fs';
import { recoveryReceiver } from '../../../src/cli/backup-handoff.js';
import { createHash, randomInt } from 'node:crypto';
import wslPrompts from '../../../graphs/policies/desktop-win-add-wsl.yaml';
import type { SwitchRefusal } from '../../../src/platform/wsl-switch-refusal.js';
import windowsPolicy from '../../../graphs/policies/desktop-win-native-fallback.yaml';
import type { NativeHost, WindowsFallbackHost } from './first-run-win-native.js';
import { limitedModeLocale, windowsSetupText, offerWslAddition, type WindowsSetupDialog } from '../../../src/ui/windows-limited-mode.js';
import vaultPolicy from '../../../graphs/policies/desktop-vault.yaml';
import firstRunPolicyPack from '../../../graphs/policies/desktop-first-run.yaml';
import { sanitizeLine } from '../../../src/onboarding/sign-in-sanitize.js';
import { doctorContractRev, loadDoctorContract } from '../../../src/cli/doctor-contract.js';
import { cliReleasePolicy, latestInstalledLine, needsCliUpgrade, pickCliSource, type CliReleaseDeps, type CliSource } from './first-run-cli-release.js';
import type { CompanyJoin, CompanyRefusal, DesktopMemberFlow, MemberApiPaths, MemberFlowAction, MemberFlowView } from './member-api.js';
import type { OnboardingDoctorTable } from './startup-diagnostics.js';

/** What a restore brought. The command on the computer may be older than this app (0.4.24 and before told only the count):
 * what it does not tell is none, and a restore that worked is never shown as a fault for it. The count itself must be there. */
export function readRestoreSummary(result: { [key: string]: unknown }): { count: number; same: number; kept: string[] } {
  const number = (value: unknown): number => {
    if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error('Invalid vault restore result');
    return value as number;
  };
  const kept = result.kept ?? [];
  if (!Array.isArray(kept) || !kept.every((name: unknown) => typeof name === 'string')) throw new Error('Invalid vault restore result');
  return { count: number(result.count), same: number(result.same ?? 0), kept: kept as string[] };
}

// ── policy ─────────────────────────────────────────────────────────────────────────

export interface FirstRunPolicy {
  readonly installer: {
    readonly url: string;
    readonly checksumsName: string;
    readonly args: readonly string[];
    readonly downloadTimeoutMs: number;
    readonly runTimeoutMs: number;
    /** A first launch must not leave the person watching an unchanged installer forever. */
    readonly stallTimeoutMs?: number;
    readonly progress: ReadonlyArray<{ readonly match: RegExp; readonly percent: number }>;
  };
  readonly register: { readonly darwin: readonly string[]; readonly linux: readonly string[]; readonly timeoutMs: number };
  /** win32: run inside the daemon's WSL distro. */
  readonly restart: { readonly darwin: readonly string[]; readonly linux: readonly string[]; readonly win32: readonly string[]; readonly timeoutMs: number };
  readonly health: { readonly waitMs: number; readonly pollMs: number };
  readonly shellKeys: { readonly listArgs: readonly string[]; readonly importArgs: readonly string[]; readonly timeoutMs: number; readonly consentFile: string };
  readonly signIn: { readonly args: readonly string[]; readonly againArgs: readonly string[]; readonly timeoutMs: number; readonly pageWaitMs: number; readonly waitEndMs: number };
  /** Member sign-in, including system browser for Google, and restore / backup. */
  readonly member: {
    readonly signInUrl: string; readonly sessionCookieUrl: string; readonly sessionCookie: string;
    readonly pollMs: number; readonly timeoutMs: number; readonly cliTimeoutMs: number; readonly pageFailureReturnMs: number;
    readonly waitNoticeMs: number; readonly autoRetryMs: number; readonly autoRetryLimit: number;
    readonly recoveryGroupSize: number; readonly recoveryChoices: number; readonly clipboardClearMs: number;
    readonly requestTimeoutMs: number; readonly handleCheckDebounceMs: number; readonly resendDefaultSeconds: number;
    readonly emailCodeDigits: number; readonly handleMinLength: number; readonly handleMaxLength: number; readonly pkceRandomBytes: number; readonly deviceLabelChars: number;
    readonly callbackMinPort: number; readonly callbackMaxPort: number;
    readonly privacyVersion: string; readonly termsVersion: string;
    readonly privacyUrl: string; readonly termsUrl: string;
    readonly apiPaths: MemberApiPaths; readonly callbackPath: string;
    /** DESKTOP-SIGNUP-SOON-IN-APP: pages a sign-up link on the member page goes to while sign-up is not open yet (https · the
     *  hash is ignored) — held back in the built-in browser, the setup page explains in the app. Empty = sign-up is open. */
    readonly signupNotReady: readonly string[];
  };
  /** DESKTOP-FIRST-RUN-ORDER-VAULT: the vault step after the account question — the `eln secret` store this computer already has
   *  (`status_args` lists its key names, never values). Absent = the flow has no vault step. */
  readonly vault?: { readonly statusArgs: readonly string[]; readonly timeoutMs: number };
  /** Typical seconds per step (the «about N min left» line); measured values in the YAML. */
  readonly etaSec: Readonly<Partial<Record<StepId, number>>>;
  /** `offlineProbeMs`: how often a step that failed without internet looks whether it is back. Absent = the person presses. */
  readonly retries: { readonly automatic: number; readonly offlineProbeMs?: number };
  readonly log: { readonly maxLines: number };
  readonly fallbackCommands: { readonly darwin: readonly string[]; readonly linux: readonly string[]; readonly win32: readonly string[] };
  /** Windows: the WSL setup kit (scripts/windows-setup.ps1), which also resumes itself after the WSL restart. */
  readonly windowsKit: {
    readonly logFile: string; readonly resumeTask: string; readonly resumeStartMs: number; readonly pollMs: number; readonly timeoutMs: number;
    readonly progress: ReadonlyArray<{ readonly match: RegExp; readonly percent: number; readonly label?: string; readonly labelKo?: string }>;
    readonly restartMatch: RegExp; readonly failMatch: RegExp; readonly doneMatch: RegExp; readonly resumedCheckMatch?: RegExp;
    /** Invoke-Check's first log line: a whole check.json (complete: true) follows — after it the app waits for that file or the run's end. */
    readonly checkBeginsMatch?: RegExp;
    /** Legacy policy field. A running task is bounded by timeoutMs even before «check begins». */
    readonly checkWaitMs?: number;
  };
}

function obj(v: unknown, where: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`desktop-first-run policy: ${where} missing`);
  return v as Record<string, unknown>;
}
function str(v: unknown, where: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`desktop-first-run policy: ${where} must be a string`);
  return v;
}
function num(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`desktop-first-run policy: ${where} must be a number`);
  return v;
}
function list(v: unknown, where: string): string[] {
  if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string' && x.trim())) {
    throw new Error(`desktop-first-run policy: ${where} must be a non-empty list of strings`);
  }
  return v as string[];
}

/** Parse the policy pack; throws on any missing or malformed value (no silent defaults). */
export function parseFirstRunPolicy(raw: unknown): FirstRunPolicy {
  const root = obj(obj(raw, 'root').desktop_first_run, 'desktop_first_run');
  if (root.version !== 1) throw new Error('desktop-first-run policy: desktop_first_run.version must be 1');
  const inst = obj(root.installer, 'installer');
  const url = str(inst.url, 'installer.url');
  if (!url.startsWith('https://')) throw new Error('desktop-first-run policy: installer.url must be https');
  const progress = (Array.isArray(inst.progress) ? inst.progress : []).map((p, i) => {
    const o = obj(p, `installer.progress[${i}]`);
    return { match: new RegExp(str(o.match, `installer.progress[${i}].match`), 'i'), percent: num(o.percent, `installer.progress[${i}].percent`) };
  });
  const stallTimeoutMs = inst.stall_timeout_ms === undefined ? undefined : num(inst.stall_timeout_ms, 'installer.stall_timeout_ms');
  const reg = obj(root.register, 'register');
  const rst = obj(root.restart, 'restart');
  const health = obj(root.health, 'health');
  const keys = obj(root.shell_keys, 'shell_keys');
  const sign = obj(root.sign_in, 'sign_in');
  const member = obj(root.member, 'member');
  const memberDefaults = obj(obj(obj(firstRunPolicyPack, 'defaults').desktop_first_run, 'defaults.desktop_first_run').member, 'defaults.member');
  const memberUrl = (key: string) => {
    const value = str(member[key], `member.${key}`);
    // a member server on this very computer is a test one: nothing leaves the machine
    if (!value.startsWith('https://') && !(key === 'session_cookie_url' && value.startsWith('http://127.0.0.1:'))) throw new Error(`desktop-first-run policy: member.${key} must be https`);
    return value;
  };
  const signInUrl = memberUrl('sign_in_url');
  // DESKTOP-MEMBER-SIGNIN-URL: an API path answers JSON (the bare /v1/members is the profile → 401 in the pane);
  // the person needs the member sign-in page.
  if (/^\/v\d+(?:\/|$)/.test(new URL(signInUrl).pathname)) {
    throw new Error('desktop-first-run policy: member.sign_in_url must be the member sign-in page, not an API path (/v1/…, /v2/…)');
  }
  const signupNotReady = member.signup_not_ready === undefined || (Array.isArray(member.signup_not_ready) && member.signup_not_ready.length === 0)
    ? [] : list(member.signup_not_ready, 'member.signup_not_ready');
  const recoveryGroupSize: number = num(member.recovery_group_size ?? memberDefaults.recovery_group_size, 'member.recovery_group_size');
  const recoveryChoices: number = num(member.recovery_choices ?? memberDefaults.recovery_choices, 'member.recovery_choices');
  if (!Number.isInteger(recoveryGroupSize) || recoveryGroupSize < 1 || !Number.isInteger(recoveryChoices) || recoveryChoices < 2 || recoveryChoices > 32) throw new Error('desktop-first-run policy: invalid recovery check settings');
  for (const u of signupNotReady) {
    if (!u.startsWith('https://')) throw new Error('desktop-first-run policy: member.signup_not_ready entries must be https');
  }
  const vault = root.vault === undefined ? null : obj(root.vault, 'vault');
  const fb = obj(root.fallback_commands, 'fallback_commands');
  const kit = obj(root.windows_kit, 'windows_kit');
  return {
    installer: {
      url,
      checksumsName: str(inst.checksums_name, 'installer.checksums_name'),
      args: list(inst.args, 'installer.args'),
      downloadTimeoutMs: num(inst.download_timeout_ms, 'installer.download_timeout_ms'),
      runTimeoutMs: num(inst.run_timeout_ms, 'installer.run_timeout_ms'),
      progress,
      stallTimeoutMs,
    },
    register: { darwin: list(reg.darwin, 'register.darwin'), linux: list(reg.linux, 'register.linux'), timeoutMs: num(reg.timeout_ms, 'register.timeout_ms') },
    restart: { darwin: list(rst.darwin, 'restart.darwin'), linux: list(rst.linux, 'restart.linux'), win32: list(rst.win32, 'restart.win32'), timeoutMs: num(rst.timeout_ms, 'restart.timeout_ms') },
    health: { waitMs: num(health.wait_ms, 'health.wait_ms'), pollMs: num(health.poll_ms, 'health.poll_ms') },
    shellKeys: {
      listArgs: list(keys.list_args, 'shell_keys.list_args'),
      importArgs: list(keys.import_args, 'shell_keys.import_args'),
      timeoutMs: num(keys.timeout_ms, 'shell_keys.timeout_ms'),
      consentFile: str(keys.consent_file, 'shell_keys.consent_file'),
    },
    signIn: { args: list(sign.args, 'sign_in.args'), againArgs: list(sign.again_args, 'sign_in.again_args'), timeoutMs: num(sign.timeout_ms, 'sign_in.timeout_ms'),
      // A file without these two (an older one) keeps the old behaviour: the wait lasts as long as the sign-in itself, no page is offered.
      pageWaitMs: sign.page_wait_ms === undefined ? num(sign.timeout_ms, 'sign_in.timeout_ms') : num(sign.page_wait_ms, 'sign_in.page_wait_ms'),
      waitEndMs: sign.wait_end_ms === undefined ? num(sign.timeout_ms, 'sign_in.timeout_ms') : num(sign.wait_end_ms, 'sign_in.wait_end_ms') },
    member: {
      signInUrl, sessionCookieUrl: memberUrl('session_cookie_url'),
      sessionCookie: str(member.session_cookie, 'member.session_cookie'),
      pollMs: num(member.poll_ms, 'member.poll_ms'), timeoutMs: num(member.timeout_ms, 'member.timeout_ms'),
      pageFailureReturnMs: num(member.page_failure_return_ms ?? memberDefaults.page_failure_return_ms, 'member.page_failure_return_ms'),
      cliTimeoutMs: num(member.cli_timeout_ms, 'member.cli_timeout_ms'),
      waitNoticeMs: num(member.wait_notice_ms ?? memberDefaults.wait_notice_ms, 'member.wait_notice_ms'),
      autoRetryMs: num(member.auto_retry_ms ?? memberDefaults.auto_retry_ms, 'member.auto_retry_ms'),
      autoRetryLimit: num(member.auto_retry_limit ?? memberDefaults.auto_retry_limit, 'member.auto_retry_limit'),
      requestTimeoutMs: num(member.request_timeout_ms ?? memberDefaults.request_timeout_ms, 'member.request_timeout_ms'),
      handleCheckDebounceMs: num(member.handle_check_debounce_ms ?? memberDefaults.handle_check_debounce_ms, 'member.handle_check_debounce_ms'),
      resendDefaultSeconds: num(member.resend_default_seconds ?? memberDefaults.resend_default_seconds, 'member.resend_default_seconds'),
      emailCodeDigits: num(member.email_code_digits ?? memberDefaults.email_code_digits, 'member.email_code_digits'),
      handleMinLength: num(member.handle_min_length ?? memberDefaults.handle_min_length, 'member.handle_min_length'),
      handleMaxLength: num(member.handle_max_length ?? memberDefaults.handle_max_length, 'member.handle_max_length'),
      pkceRandomBytes: num(member.pkce_random_bytes ?? memberDefaults.pkce_random_bytes, 'member.pkce_random_bytes'),
      deviceLabelChars: num(member.device_label_chars ?? memberDefaults.device_label_chars, 'member.device_label_chars'),
      callbackMinPort: num(member.callback_min_port ?? memberDefaults.callback_min_port, 'member.callback_min_port'),
      callbackMaxPort: num(member.callback_max_port ?? memberDefaults.callback_max_port, 'member.callback_max_port'),
      privacyVersion: str(member.privacy_version ?? memberDefaults.privacy_version, 'member.privacy_version'),
      termsVersion: str(member.terms_version ?? memberDefaults.terms_version, 'member.terms_version'),
      privacyUrl: str(member.privacy_url ?? memberDefaults.privacy_url, 'member.privacy_url'),
      termsUrl: str(member.terms_url ?? memberDefaults.terms_url, 'member.terms_url'),
      apiPaths: {
        start: str(member.start_path ?? memberDefaults.start_path, 'member.start_path'),
        verify: str(member.verify_path ?? memberDefaults.verify_path, 'member.verify_path'),
        exchange: str(member.exchange_path ?? memberDefaults.exchange_path, 'member.exchange_path'),
        profile: str(member.profile_path ?? memberDefaults.profile_path, 'member.profile_path'),
        handleCheck: str(member.handle_check_path ?? memberDefaults.handle_check_path, 'member.handle_check_path'),
        handle: str(member.handle_path ?? memberDefaults.handle_path, 'member.handle_path'),
        logout: str(member.logout_path ?? memberDefaults.logout_path, 'member.logout_path'),
        webLogout: str(member.web_logout_path ?? memberDefaults.web_logout_path, 'member.web_logout_path'),
      },
      callbackPath: str(member.callback_path ?? memberDefaults.callback_path, 'member.callback_path'),
      recoveryGroupSize,
      recoveryChoices,
      clipboardClearMs: num(member.clipboard_clear_ms ?? memberDefaults.clipboard_clear_ms, 'member.clipboard_clear_ms'),
      signupNotReady,
    },
    ...(vault ? { vault: { statusArgs: list(vault.status_args, 'vault.status_args'), timeoutMs: num(vault.timeout_ms, 'vault.timeout_ms') } } : {}),
    etaSec: Object.fromEntries(Object.entries(obj(root.eta_sec, 'eta_sec')).map(([k, v]) => [k, num(v, `eta_sec.${k}`)])),
    retries: { automatic: num(obj(root.retries, 'retries').automatic, 'retries.automatic'),
      ...(obj(root.retries, 'retries').offline_probe_ms === undefined ? {} : { offlineProbeMs: num(obj(root.retries, 'retries').offline_probe_ms, 'retries.offline_probe_ms') }) },
    log: { maxLines: num(obj(root.log, 'log').max_lines, 'log.max_lines') },
    fallbackCommands: { darwin: list(fb.darwin, 'fallback_commands.darwin'), linux: list(fb.linux, 'fallback_commands.linux'), win32: list(fb.win32, 'fallback_commands.win32') },
    windowsKit: {
      logFile: str(kit.log_file, 'windows_kit.log_file'),
      resumeTask: str(kit.resume_task, 'windows_kit.resume_task'),
      resumeStartMs: kit.resume_start_ms === undefined ? 0 : num(kit.resume_start_ms, 'windows_kit.resume_start_ms'),
      pollMs: num(kit.poll_ms, 'windows_kit.poll_ms'),
      timeoutMs: num(kit.timeout_ms, 'windows_kit.timeout_ms'),
      progress: (Array.isArray(kit.progress) ? kit.progress : []).map((p, i) => {
        const o = obj(p, `windows_kit.progress[${i}]`);
        return {
          match: new RegExp(str(o.match, `windows_kit.progress[${i}].match`), 'i'),
          percent: num(o.percent, `windows_kit.progress[${i}].percent`),
          ...(typeof o.label === 'string' && o.label.trim() ? { label: o.label } : {}),
          ...(typeof o.label_ko === 'string' && o.label_ko.trim() ? { labelKo: o.label_ko } : {}),
        };
      }),
      restartMatch: new RegExp(str(kit.restart_match, 'windows_kit.restart_match'), 'i'),
      failMatch: new RegExp(str(kit.fail_match, 'windows_kit.fail_match'), 'i'),
      doneMatch: new RegExp(str(kit.done_match, 'windows_kit.done_match'), 'i'),
      ...(kit.resumed_check_match === undefined ? {} : { resumedCheckMatch: new RegExp(str(kit.resumed_check_match, 'windows_kit.resumed_check_match'), 'i') }),
      ...(kit.check_begins_match === undefined ? {} : { checkBeginsMatch: new RegExp(str(kit.check_begins_match, 'windows_kit.check_begins_match'), 'i') }),
      ...(kit.check_wait_ms === undefined ? {} : { checkWaitMs: num(kit.check_wait_ms, 'windows_kit.check_wait_ms') }),
    },
  };
}

let cachedPolicy: FirstRunPolicy | null = null;
export function firstRunPolicy(): FirstRunPolicy {
  cachedPolicy ??= parseFirstRunPolicy(firstRunPolicyPack);
  return cachedPolicy;
}

// ── state ──────────────────────────────────────────────────────────────────────────

export type SetupState = 'not-installed' | 'not-registered' | 'unhealthy' | 'healthy' | 'needs-brain';
export type StepId = 'account' | 'wsl' | 'install' | 'kit' | 'keys' | 'restore' | 'vault' | 'register' | 'health' | 'brain' | 'backup' | 'open';
/** `waiting` = paused for something outside the app (Windows restarting to finish WSL); the run resumes on its own. */
export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'waiting';

/** The row a failed first check shows (WIN-POLICY-PATH-BAKED) — its «Fix» checks this computer again. */
export const CHECK_LABEL = 'Check this computer';

export const STEP_LABEL: Readonly<Record<StepId, string>> = {
  account: 'Sign in to Elanous',
  wsl: 'Check this PC for WSL',
  restore: 'Restore your keys',
  vault: 'Your vault',
  backup: 'Back up your keys',
  install: 'Install Elanous',
  kit: 'Install WSL, Ubuntu and Elanous',
  keys: 'Bring in your API keys',
  register: 'Start Elanous in the background',
  health: 'Wait for Elanous to answer',
  brain: 'Connect your AI subscription',
  open: 'Open Elanous',
};

export interface Detected {
  nativeRecovery?: KitResult;
  canReturnNative?: boolean;
  state: SetupState;
  bin: string | null;
  baseUrl?: string;
  /** Windows: run the setup kit elevated (WSL missing: one UAC prompt), as the person, or follow a kit already running (resume after the restart). */
  kitMode?: KitMode;
  /** The daemon runs in setup mode (no brain): a sign-in is followed by one restart. Default: state === 'needs-brain'. */
  setupMode?: boolean;
  /** Windows: the CLI version installed inside WSL (install.json), or null when unknown. */
  cliVersion?: string | null;
}

export type KitMode = 'elevate' | 'user' | 'attach';

export interface DetectDeps {
  resolveBin: () => string | null;
  isRegistered: () => boolean;
  health: () => Promise<HealthAnswer>;
}

export type HealthAnswer = { up: true; baseUrl: string; setupMode: boolean; version?: string } | { up: false; reason: string;
  /** Starts in a row that ended by themselves, with no other service there. A slow start is none of them. */
  ended?: number };

/** Which of the four states the machine is in (a healthy daemon still in setup mode has no brain yet). */
export async function detectSetupState(deps: DetectDeps): Promise<Detected> {
  const bin = deps.resolveBin();
  const health = await deps.health();
  if (health.up) return { state: health.setupMode ? 'needs-brain' : 'healthy', bin, baseUrl: health.baseUrl };
  if (!bin) return { state: 'not-installed', bin };
  if (!deps.isRegistered()) return { state: 'not-registered', bin };
  return { state: 'unhealthy', bin };
}

/** The steps each state needs, in order. Windows: the WSL setup kit does install + register inside WSL. */
export function stepsFor(state: SetupState, platform: 'darwin' | 'linux' | 'win32' = 'darwin'): StepId[] {
  if (platform === 'win32') {
    switch (state) {
      case 'not-installed': case 'not-registered': return ['kit', 'keys', 'health', 'brain', 'open'];
      case 'unhealthy': return ['health', 'keys', 'brain', 'open'];
      case 'needs-brain': return ['brain', 'open'];
      case 'healthy': return ['open'];
    }
  }
  switch (state) {
    case 'not-installed': return ['install', 'keys', 'register', 'health', 'brain', 'open'];
    case 'not-registered': return ['keys', 'register', 'health', 'brain', 'open'];
    case 'unhealthy': return ['register', 'health', 'brain', 'open'];
    case 'needs-brain': return ['brain', 'open'];
    case 'healthy': return ['open'];
  }
}

// ── installer ──────────────────────────────────────────────────────────────────────

export interface HttpAnswer { status: number; location: string | null; body: Uint8Array }
export type HttpGet = (url: string, opts: { manualRedirect: boolean; timeoutMs: number }) => Promise<HttpAnswer>;

/** `latest/download/install.sh` → the tag's directory, from the first redirect (never a moving target for the checksum). */
export function releaseDirFromRedirect(location: string, base: string): string | null {
  let url: URL;
  let source: URL;
  try { source = new URL(base); url = new URL(location, source); } catch { return null; }
  const repo = /^(\/[^/]+\/[^/]+)\/releases\/latest\/download\/[^/]+$/.exec(source.pathname);
  const m = /^(\/[^/]+\/[^/]+)\/releases\/download\/[^/]+\/[^/]+$/.exec(url.pathname);
  if (source.protocol !== 'https:' || url.origin !== source.origin || !repo || !m || m[1] !== repo[1]) return null;
  return `${url.origin}${url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1)}`;
}

/** The SHA-256 listed for `name` in a SHA256SUMS file (lowercase hex), or null. */
export function checksumFor(sums: string, name: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (m && m[2] === name) return m[1]!.toLowerCase();
  }
  return null;
}

export function sha256Hex(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

/** Download the installer from one release tag and verify it against that tag's SHA256SUMS. Throws a person-readable reason. */
export async function fetchVerifiedInstaller(policy: FirstRunPolicy, get: HttpGet): Promise<{ script: Uint8Array; releaseDir: string }> {
  const { url, checksumsName, downloadTimeoutMs } = policy.installer;
  const name = url.slice(url.lastIndexOf('/') + 1);
  const first = await get(url, { manualRedirect: true, timeoutMs: downloadTimeoutMs });
  const releaseDir = first.status >= 300 && first.status < 400 && first.location ? releaseDirFromRedirect(first.location, url) : null;
  if (!releaseDir) throw new Error(`Could not find the latest Elanous release (HTTP ${first.status} from ${url}).`);
  const [script, sums] = await Promise.all([
    get(`${releaseDir}${name}`, { manualRedirect: false, timeoutMs: downloadTimeoutMs }),
    get(`${releaseDir}${checksumsName}`, { manualRedirect: false, timeoutMs: downloadTimeoutMs }),
  ]);
  if (script.status !== 200) throw new Error(`Downloading the installer failed (HTTP ${script.status}).`);
  if (sums.status !== 200) throw new Error(`Downloading the release checksums failed (HTTP ${sums.status}).`);
  const expected = checksumFor(new TextDecoder().decode(sums.body), name);
  if (!expected) throw new Error(`The release checksums do not list ${name}.`);
  const actual = sha256Hex(script.body);
  if (actual !== expected) throw new Error(`The installer failed its checksum (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…). Nothing was run.`);
  return { script: script.body, releaseDir };
}

/** Monotonic progress: the highest mark whose pattern matches a line seen so far. */
export function installerProgress(policy: FirstRunPolicy, current: number, line: string): number {
  let next = current;
  for (const mark of policy.installer.progress) if (mark.percent > next && mark.match.test(line)) next = mark.percent;
  return next;
}

/** The setup surface's explicit boundary for an installer that stopped making progress. */
export const FIRST_RUN_INSTALL_STALL_MS = 110_000;
export const installerStallMessage = (elapsedMs: number): string =>
  `Installation stopped making progress after ${Math.floor(elapsedMs / 1000)} seconds. Check your connection and disk space, then try again.`;

export function installerStallTimeout(policy: FirstRunPolicy): number {
  return policy.installer.stallTimeoutMs ?? FIRST_RUN_INSTALL_STALL_MS;
}

// ── log ────────────────────────────────────────────────────────────────────────────

/** A log line safe to show: the sign-in sanitizer plus `NAME=value` assignments. */
export function sanitizeLogLine(line: string): string {
  return sanitizeLine(line).replace(/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*)=\S+/g, '$1=[hidden]');
}

/** The account question was never answered on this machine (대표 12-10 20:1x: asked first, even when the daemon and an AI already
 *  work) — the app opens the account flow before its own page. A remembered answer (signed in · not now) is never asked again. */
export function accountQuestionPending(consent: SetupConsent | null | undefined): boolean {
  return consent?.account !== 'signed-in' && consent?.account !== 'not-now';
}

/** DESKTOP-FIRSTRUN-NO-AI-LOOP — the person pressed «Continue» with no AI: a daemon still in setup mode (no brain yet) opens the app
 *  (terminal · browser · vault · doctor work without an AI) instead of the setup again. 12-14 a clean Windows 11: Continue → «Open
 *  Elanous» → the setup came back to «Connect your AI» every time (state=needs-brain) — no way into the app. Connecting an AI clears the
 *  answer; File › Connect AI Subscription… opens the hub whatever it says. */
export function setupModeOpensApp(consent: SetupConsent | null | undefined): boolean {
  return consent?.ai === 'none';
}

/** Whether the app shows the setup by itself before its own page. The setup ends in the app: once it finished in this run of the app it
 *  never comes back by itself, whatever is written on disk. An answer that was not recorded kept a signed-in person out of the app
 *  (12-25, Windows: the setup started again every 16 s). Sign-in and AI stay one press away: File › Sign in to Elanous · Connect AI Subscription…. */
export class SetupGate {
  private finished: boolean = false;
  finish(): void { this.finished = true; }
  /** `brain` = the service has no AI and the person did not choose to go on without one · `account` = the account question was never answered. */
  before(consent: SetupConsent | null | undefined, setupMode: boolean): 'brain' | 'account' | null {
    if (this.finished) return null;
    if (setupMode && !setupModeOpensApp(consent)) return 'brain';
    return accountQuestionPending(consent) ? 'account' : null;
  }
}

// ── sign-in protocol (the CLI side is src/onboarding/subscription-sign-in-events.ts) ─

export type SignInQuestion =
  | { t: 'confirm'; id: string; question: string; defaultYes: boolean }
  | { t: 'choose'; id: string; options: Array<{ vendor: string; label: string; state: string; ready: boolean }>; preselected: string | null; nothingFound: boolean }
  | { t: 'ask'; id: string; prompt: string }
  | { t: 'secret'; id: string; prompt: string };

export type SignInEventIn =
  | { t: 'brain'; usable: boolean }
  | { t: 'line'; text: string }
  | SignInQuestion
  | { t: 'open-url'; url: string }
  | { t: 'page-opened'; url: string }
  | { t: 'page-by-program' }
  | { t: 'done'; ok: boolean; vendor?: string; model?: string; reason?: string };

/** One stdout line of the sign-in → an event. Anything that is not our JSON is a plain progress line. */
export function parseSignInLine(line: string): SignInEventIn | null {
  const text = line.trim();
  if (!text) return null;
  if (text.startsWith('{')) {
    try {
      const e = JSON.parse(text) as { t?: unknown };
      if (typeof e.t === 'string' && ['brain', 'line', 'confirm', 'choose', 'ask', 'secret', 'open-url', 'page-opened', 'page-by-program', 'done'].includes(e.t)) return e as SignInEventIn;
    } catch { /* not ours */ }
  }
  return { t: 'line', text };
}

export interface SignInProcess {
  answer(id: string, answer: unknown): void;
  /** Close stdin (the CLI resolves open questions as «stopped») and stop the process. */
  stop(): void;
  done: Promise<number | null>;
}

// ── the runner ─────────────────────────────────────────────────────────────────────

export interface StepView { id: StepId; mode?: 'native'; label: string; status: StepStatus; detail?: string; resumeWarning?: string; progress?: number; etaSec?: number;
  /** The service starts and ends again: said in words, with «Start again» instead of the step's error. */
  cannotStart?: boolean }

/** The person asked for a backup and the server said no. */
export type BackupRefusal = 'plan' | 'update' | 'too-large' | 'full' | 'newer' | 'nothing' | 'company-unknown';
/** The company's vault opens only on computers somebody of the company said yes to. */
export type DeviceRefusal = 'device-waiting' | 'device-lost' | 'device-refused' | 'device-limit' | 'device-clock';
export type MemberIssueReason = 'offline' | 'slow' | 'expired' | 'server' | 'local' | 'other-account' | 'company-account' | 'company-vault' | BackupRefusal | DeviceRefusal;
/** Nothing for the person to do but wait: asked again by itself. */
const AUTO_RETRY_REASONS: readonly MemberIssueReason[] = ['offline', 'slow', 'server'];
const COMPANY_REASONS: readonly MemberIssueReason[] = ['company-account', 'company-vault'];
const SWITCH_REASONS: readonly MemberIssueReason[] = ['expired', 'other-account', 'company-account', 'company-vault'];

export interface SetupView {
  flow?: 'account';
  /** git, Node and uv are being installed beside the questions: work that a restart would cut off. */
  preparingTools?: true;
  nativeStopWarning?: string;
  /** WIN-POLICY-PATH-BAKED: the first check failed — one failed row («Fix» = check again) instead of the steps. */
  checkFailed?: boolean;
  /** Set by the host when there is an address to write to: the line under «Send the problem». */
  problemSent?: string;
  state: SetupState | 'detecting';
  steps: StepView[];
  /** Where AI sign-in opens the browser (same win32 split as main.ts openInPane) — set before sign-in starts too. */
  browserTarget?: 'external' | 'pane';
  /** The one consent question about shell keys (names only). */
  keysDialog?: { names: string[] };
  signIn?: { canCancel?: boolean; canCancelMenu?: boolean; question?: SignInQuestion; context?: string; lines: string[]; openedInPane: boolean; openedExternally?: boolean; browserTarget?: 'external' | 'pane'; deviceUrl?: string; deviceCode?: string; vendor?: string };
  /** «Connect your AI» also takes an invitation / event code (COMPUTE-GRANT §9h): one more way to connect in the same step —
   *  `offered` = this build can redeem one · `result` = the server-named benefit line · `error` = why the last code did not apply. */
  code?: { offered: boolean; busy?: boolean; result?: string; error?: string };
  /** ONBOARD-ELEVATE-ONCE: the big approval guide while Windows asks once (Figma 78-2 F2) — `assets` = where the exported
   *  illustrations live (file URL) · waiting → approved (hidden) · declined → «Nothing changed — try again». */
  approval?: { phase: 'waiting' | 'declined'; assets?: string };
  /** DESKTOP-AI-CONNECT-HUB: the provider list (one screen for 0, 1 or several AIs). */
  aiList?: AiListView;
  /** The list was opened from the menu later: a connected row can be signed in again. */
  fromMenu?: true;
  /** Settings › Environment › WSL (Figma 78-2 R4/R5): the checklist · Add WSL when every precondition holds · the Windows Update
   *  guide when the build is too old. */
  /** `comesAlong` = what comes along to Ubuntu, said beside the button that starts it. */
  wsl?: { canReturnNative?: boolean; comesAlong?: string; precheck: WslPrecheckView; assets?: string; busy?: boolean };
  /** «Sign in to Elanous to restore your keys and settings?» (asked once) · then waiting for the sign-in in the browser. */
  /** `signup-soon` (DESKTOP-SIGNUP-SOON-IN-APP): the person pressed a sign-up link while sign-up is not open — the app says so
   *  and offers «Continue without an account» (codes · keys work now) or «Back to sign in». */
  account?: { phase: 'ask' | 'signing-in' | 'signup-soon'; later?: boolean; error?: string; desktop?: MemberFlowView };
  memberMemoryOnly?: boolean;
  vaultDeferred?: boolean;
  /** `eln ai` is asking the programs on this computer. */
  findingAi?: true;
  /** «I have a company code» beside a question about whose keys these are. */
  companyCode?: { busy?: true; error?: CompanyRefusal; joined?: { name: string; login: boolean } };
  /** A vault or account call is taking long: what it does and for how many seconds. */
  vaultWait?: { what: 'vault' | 'account'; seconds: number };
  /** The last four are about whose vault this is (src/cli/vault-owner.ts): «Try again» becomes «Sign in with another account». */
  /** `again`: asked again by itself every that many seconds. */
  memberIssue?: { reason: MemberIssueReason; again?: number; /** What the computer that says yes shows too. */ check?: string };
  /** Joined under an earlier privacy policy: asked once, when the first backup is turned on. `again` = the answer could not be saved. */
  policyConsent?: { again?: true; busy?: true };
  /** This computer had keys of its own when it joined the account's backup: how many came in, and the names left as they are here. */
  joined?: { count: number; kept: string[] };
  /** «Whose keys are on this computer?» — asked once, before a key leaves or enters. `companies` = where this account belongs. */
  vaultOwner?: { companies: string[]; /** What people call a company, by its short name. */ names?: Record<string, string>; /** Asked in one card with the backup offer: naming the owner is also «back up». */ backup?: true; /** Nothing is saved here yet: it is about an empty vault. */ empty?: true; keyNames?: string[]; keyCount?: number; /** Website sign-ins and other entries that travel key by key. */ signIns?: number; afterUpdate?: true;
    /** This computer holds headquarters keys: they are never «mine». */ companyKeys?: true;
    /** Backing up, signed in with the Google account of the only company: its button comes first and is the big one. The person still chooses. */ companyFirst?: true };
  /** The recovery-key card (a member backup exists for this account). `error` = why the last key did not open it. */
  restore?: { error?: string; busy?: boolean };
  /** No account (or «Later»): one line about the vault this computer keeps, then [Continue]. */
  vault?: { phase: 'create' };
  /** «Back up these keys to your Elanous account?» · then the recovery key, shown once. */
  backup?: { phase: 'offer' | 'working'; /** Only sign-ins are here, no key: how many. */ signIns?: number; /** Nothing is saved here yet: an empty vault is made. */ empty?: true } | { phase: 'saved-key'; recoveryKey: string; error?: boolean; note?: 'copied' | 'not-saved' } | { phase: 'check-key'; questions: Array<{ part: 'start' | 'end'; choices: string[] }> };
  /** Shown only when a step failed after its automatic retry. */
  fallback?: string[];
  /** True when an in-place update failed health check and rolled back to the earlier daemon version. */
  rolledBack?: boolean;
  canContinueNative?: boolean;
  /** The failed step could not reach the internet. It runs again by itself when the internet is back. */
  offline?: true;
  /** Paused for Windows to restart (the setup kit resumes after sign-in). */
  waiting?: string;
  /** Windows: the kit's final check (DESKTOP-WIN-ENV-AUTOSETUP) — the table and, for each `blocked` code, what · where · how. */
  envCheck?: KitEnvCheck;
  checkIssue?: KitResult['checkIssue'];
  /** Windows: onboarding doctor progress table (native + WSL rows; only ✗ rows expand). */
  onboardingDoctor?: OnboardingDoctorTable;
  onboardingDoctorBusy?: boolean;
  finished: boolean;
  logLines: number;
}

export function nativeRecoveryDialog(t: typeof windowsPolicy.windows.upgrade.en, busy: boolean, cancel: string) {
  return {
    type: 'info' as const, title: 'Elanous', message: busy ? t.port_busy : t.unknown, detail: '',
    buttons: [t.continue_native, t.retry_native, cancel], defaultId: 0, cancelId: 2,
  };
}

/** `quiet`: it was ended because it neither printed nor worked any more (CliOpts.quietMs). */
export interface RunResult { code: number | null; stdout: string; quiet?: boolean }

export interface KitRun {
  returnNative?: boolean;
  continueNative?: boolean;
  mode: KitMode;
  onLine: (line: string) => void;
  /** `activity` = what the kit is doing now, in plain words (policy progress mark `label`). */
  onProgress: (percent: number, activity?: string) => void;
  /** The app's own CLI release for step 6 (Windows paths); absent → the kit installs the latest public release. */
  cliPackage?: KitCliPackage;
}

/** DESKTOP-WIN-BUNDLED-CLI: the package inside the app (or a verified feed package saved by the app). */
export interface KitCliPackage { readonly version: string; readonly installer: string; readonly tarball: string }

export interface KitResult {
  ok: boolean;
  restartPending: boolean;
  declined?: boolean;
  detail?: string;
  /** WIN-NATIVE-FALLBACK: Elanous was installed and started on Windows itself. */
  native?: boolean;
  nativeChoice?: 'unknown' | 'port-busy';
  manualRetry?: boolean;
  /** Why Elanous stayed on Windows although WSL is ready. With `native`, Windows answers again and the setup goes on there. */
  refusal?: SwitchRefusal;
  /** The app opens by itself after the restart. */
  reopens?: boolean;
  /** The disk is full: said in the person's language, tried again when the person asks. */
  diskFull?: boolean;
  /** Only the kit's completed check can supply rows on success or failure. */
  envCheck?: KitEnvCheck;
  checkIssue?: 'missing' | 'incomplete' | 'timeout';
}

/** The four environment rows the setup screen draws (the kit's Tools / SignIn rows are not this app's setup — hidden). */
export type KitCheckRowId = 'WSL' | 'Ubuntu' | 'PowerShell' | 'Elanous';
/** `UNKNOWN` = the kit wrote no such row (an older kit) or a status this app does not know. */
export type KitCheckStatus = 'OK' | 'FAIL' | 'SKIP' | 'UNKNOWN';

/**
 * DESKTOP-WIN-ENV-AUTOSETUP — the kit's final check, as the screen shows it: WSL · Ubuntu · PowerShell · Elanous ✓/✗, and the codes
 * of what stopped it from outside the app (virtualization · build · policy · admin · network · disk · winget · restarts — a code this
 * build does not know yet is kept and gets the general line). `it` = the kit's own lines for an IT team (English, as written).
 * `checkedAt` = when the kit checked (its ISO time, this PC's clock) — the card shows it, so a «Check again» with the same rows is
 * still visibly a new check.
 */
export interface KitEnvCheck {
  checkedAt: string | null;
  rows: Array<{ id: KitCheckRowId; status: KitCheckStatus; text: string }>;
  blocked: string[];
  it: string[];
}

/** Remembered answers (under the app's userData folder): asked once, never again. */
export interface SetupConsent { keys?: 'yes' | 'no'; account?: 'signed-in' | 'not-now'; vault?: 'local'; /** `connected` = the person saw the list and went on with an AI: a setup that runs again does not ask while one is still found. */ ai?: 'none' | 'connected'; /** The backup was offered once on this computer: never offered again unasked. */ backupOffered?: true; backupDeferred?: { at: number; keyHashes: string[] };
  /** The recovery key the person last said they saved on this computer: a fingerprint of the key, never the key. */ recoverySaved?: string }

/** The member side of the app (main.ts): the built-in browser pane and its cookie jar. */
export interface MemberDeps {
  /** Open the legacy member page in the built-in browser. */
  open: (url: string) => boolean | void;
  /** The member session the sign-in left in the pane's cookie jar, or null. Never logged. */
  readSession: () => Promise<string | null>;
  /** DESKTOP-SIGNUP-SOON-IN-APP: hold back links on the person's tab that `match` (onHit instead) · returns the remover. */
  watchNavigation?: (match: (url: string) => boolean, onHit: (url: string) => void) => () => void;
  /** `opened` = the page answered. Without it, page_failure_return_ms after opening counts as «did not open». */
  watchPage?: (onEvent: (event: 'opened' | 'failed' | 'closed') => void) => () => void;
  /** The sign-in ended: its page does not stay open beside the setup. */
  leavePage?: () => void;
  /** Forget the member sign-in of the built-in browser, so another account can sign in. */
  signOut?: () => Promise<void>;
  createFlow?: (changed: (view: MemberFlowView) => void, expired: boolean, resumeToken?: string) => DesktopMemberFlow;
  /** Enter a company code for the signed-in member. */
  joinCompany?: (code: string, agreed: boolean) => Promise<CompanyJoin>;
  /** The computer has a network. Without it «no answer» cannot be told from «no internet». */
  online?: () => boolean;
  validateSession?: (session: string) => Promise<'valid' | 'handle' | 'expired' | 'unavailable'>;
}

/** DESKTOP-SIGNUP-SOON-IN-APP — does `url` go to one of the «sign-up not open yet» pages? Same origin and path, and every query
 *  parameter the policy names (more parameters are fine); the hash is ignored (the member page links `/?from=members#next`).
 *  A malformed URL never matches. */
export function signupNotReadyMatch(pages: readonly string[]): (url: string) => boolean {
  const parse = (u: string) => { try { return new URL(u); } catch { return null; } };
  const wanted = pages.map(parse).filter((u): u is URL => !!u);
  return (url) => {
    const t = parse(url);
    return !!t && wanted.some((w) => t.origin === w.origin && t.pathname === w.pathname
      && [...w.searchParams].every(([k, v]) => t.searchParams.getAll(k).includes(v)));
  };
}

export type CliOpts = { timeoutMs: number; quietMs?: number; onLine?: (line: string) => void; input?: string; env?: Partial<NodeJS.ProcessEnv> };

export interface SetupDeps {
  policy?: FirstRunPolicy;
  /** «Sign in to Elanous» (member restore / backup); absent = the flow has no account step. */
  member?: MemberDeps;
  windowsHost?: Pick<WindowsFallbackHost, 'nativeInstaller'> & Partial<Pick<WindowsFallbackHost, 'mode'>>;
  /** `account` = Settings › Account later: sign in → restore → back up, then the app. */
  /** `update`: only bring the installed release and its service to the app's; no question is asked (MAC-APP-UPDATE-BRINGS-CLI). */
  flow?: 'first-run' | 'account' | 'wsl' | 'update';
  /** ONBOARD-WSL-PRECHECK-ADD-LATER (flow `wsl` · Settings › Environment › WSL): the preconditions, read-only — the same engine
   *  as `eln doctor --onboarding` (src/cli/onboarding-wsl.ts). */
  wslPrecheck?: () => Promise<WslPrecheckView>;
  /** Open a system page (ms-settings:windowsupdate). */
  openSystem?: (uri: string) => void;
  platform: 'darwin' | 'linux' | 'win32';
  /** Platform detection (Windows: WSL / distro / eln / daemon); default = detectSetupState. */
  detect?: () => Promise<Detected>;
  /** Windows: run (or follow) the WSL setup kit. */
  runKit?: (run: KitRun) => Promise<KitResult>;
  /** Windows: run `doctor --onboarding --json` on native + WSL and return the progress table. */
  onboardingDoctor?: () => Promise<OnboardingDoctorTable>;
  /** Windows: fix failing onboarding doctor checks on the requested side and return the updated table. */
  fixOnboardingDoctor?: (side: 'native' | 'wsl', rowId: string) => Promise<OnboardingDoctorTable>;
  /** The elanous CLI (Windows: inside WSL); default = `run(resolveBin(), args)`. */
  runCli?: (args: readonly string[], opts: CliOpts) => Promise<RunResult>;
  /** Sign-in arguments instead of policy sign_in.args (the «Connect AI Subscription…» menu asks even when a brain is set). */
  signInArgs?: readonly string[];
  /** A command where the daemon runs (Windows: inside WSL); default = `run`. */
  runDaemonHost?: (command: string, args: readonly string[], opts: { timeoutMs: number; onLine?: (line: string) => void }) => Promise<RunResult>;
  uid: number;
  resolveBin: () => string | null;
  isRegistered: () => boolean;
  health: () => Promise<HealthAnswer>;
  /** Windows itself: start the service again and wait for it. */
  wake?: () => Promise<HealthAnswer>;
  httpGet: HttpGet;
  /** Write the verified installer somewhere private; returns its path. */
  saveInstaller: (script: Uint8Array) => string;
  /** Run a command, streaming each output line; env = the minimal child environment (HOME, PATH with the install bin). */
  run: (command: string, args: readonly string[], opts: CliOpts) => Promise<RunResult>;
  spawnSignIn: (bin: string, args: readonly string[], onLine: (line: string) => void) => SignInProcess;
  openInPane: (url: string) => void;
  readConsent: () => SetupConsent | null;
  /** The whole remembered value (the runner merges before writing). */
  writeConsent: (value: SetupConsent) => void;
  sleep: (ms: number) => Promise<void>;
  /** The flow finished: load the app from this daemon. */
  openApp: (baseUrl: string) => void;
  copyRecoveryKey?: (key: string, clearAfterMs: number) => void;
  /** true = the file was written and read back the same; false = the person closed the file dialog. */
  saveRecoveryKey?: (key: string) => Promise<boolean>;
  /** Redeem an invitation / event code (credit-redeem/code-benefits.ts): the benefit is applied by its handler; `line` is the
   *  result line built from what the server named (grant · until). Absent = the «connect your AI» step offers no code. */
  redeemCode?: (input: string) => Promise<{ ok: true; line: string; badge?: { from: string; left?: string; until: string }; practice?: { code: string; pending?: string[] } } | { ok: false; message: string; practice?: { code: string }; incomplete?: string[] }>;
  showPractice?: (code: string, details: NonNullable<import('./credit-redeem/grant-screen-window.js').GrantNavigation['practice']>) => void;
  /** DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK: [Continue] after a practice code → the Codex practice step (main.ts: open the Codex app ·
   *  code-default-relay PracticeOption.openCodex). Absent = Continue only finishes setup. */
  openPractice?: () => Promise<{ ok: boolean; detail?: string }>;
  /** DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK C1 — what a code would give, before anything is taken (code-default-relay firstRunCodePreview ·
   *  the same preview as Connections & codes). Present → the hub shows the preview card and redeems only after [Apply code]. */
  previewCode?: (input: string) => Promise<{ ok: true; from: string; until: string; perSeat?: string; practice: boolean } | { ok: false; message: string }>;
  /** The class code already set up in Codex on this PC (codex-practice.ts heldPracticeCode) · null = none. */
  heldCode?: () => { from: string; until: string } | null;
  /** File URL of the approval-guide illustrations (src/onboarding/setup-guide · packaged as a resource). */
  approvalAssets?: string;
  /** DESKTOP-CLI-SAME-RELEASE: install (or raise an older installed CLI to) the app's own release; absent = latest release. */
  cliRelease?: CliReleaseDeps;
  /** DESKTOP-AI-CONNECT-HUB: the «Connect your AI» step is ONE provider list read from `eln ai --json` (sign in · enter a key · a
   *  special code · Continue with any number). A CLI without `eln ai` falls back to the single subscription sign-in. */
  aiList?: boolean;
  /** Does any server the installation needs answer? Asked only after a step that downloads has failed. */
  internet?: () => Promise<boolean>;
}

/** One row of the provider list (`eln ai --json` · src/onboarding/ai-connect.ts) — where it was found, never a value. */
export interface AiListRow { id: string; label: string; connected: boolean; where: string; actions: string[]; installUrl?: string; /** the maker's own page for its program (ai-connect.yaml) */ installPage?: string; /** where its key is made */ keyUrl?: string; toolKey?: string; vaultKey?: boolean; vaultKeyNames?: string[]; legacyTool?: boolean }
export interface AiListView {
  rows: AiListRow[];
  /** The last row: a special code (class · company · event). */
  code: { connected: boolean; where: string };
  found: number;
  /** CLASS-CODE-CODEX-ONLY-NOTICE — a class code already set up in Codex on this PC (never the code itself). */
  held?: { from: string; until: string };
  /** what `eln ai` calls this computer («Mac» on macOS · «PC» elsewhere) — 12-12 run: «2 found on this PC» on a Mac */
  device?: 'Mac' | 'PC';
  continueTo: 'ready' | 'no-ai';
  /** found = 0: the ways in (Gemini free tier first) · what works without AI. */
  options?: { id: string; title: string; how: string; facts?: string; url?: string; cli?: string }[];
  /** The row a sign-in / key / code is working on. */
  busy?: string;
  /** What the busy row is waiting for, in plain words · whether [Cancel] stops waiting (a key check). */
  busyNote?: string;
  busyCancel?: boolean;
  /** The busy row waits for a sign-in: `starting` = nothing handed to the browser yet · `browser` = a page was handed over ·
   *  `no-page` = none came in time. Such a wait never locks the list: [Cancel], [Continue] and the other rows stay usable. */
  busySignIn?: 'starting' | 'browser' | 'no-page';
  /** A sign-in page was handed over and can be opened once more: the row offers «로그인 페이지 열기». Never the address itself. */
  signInPage?: true;
  /** Why the last key or code did not connect (plain words, never the key). */
  /** `install` = the program of this row is not on the PC: its name and, where our list has one, the maker's page. `unsupported` = no sign-in for it on this PC, and the page its key is made on. `unknown` = a row this app has no sign-in for. */
  error?: { id: string; message: string; install?: { name: string; page?: string }; unsupported?: { name: string; keyPage?: string }; unknown?: { name: string; key: boolean } };
  /** The Codex program's own sign-in was asked for and ChatGPT is connected, but that program is not signed in (often: it is not on this computer). */
  codexLater?: true;
  /** A second key was kept beside the first: the two vault names (never the key). */
  beside?: { id: string; saved: string; stays?: string };
  /** `codexOld` = Codex CLI is still signed in with the key that was replaced. */
  replaced?: { id: string; name: string; active?: string; codexOld?: true };
  /** DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK: the code was applied — the result card (what it gave · from · until) and the next step
   *  (Continue → Codex practice for a practice code), shown from the redeem's own answer, never waiting on the list read. */
  codeApplied?: CodeApplied;
  /** The preview card of a code not applied yet (what it would give) — [Apply code] redeems it · [Cancel] drops it. */
  codeOffer?: { code: string; from: string; until: string; perSeat?: string; practice: boolean };
}

/** DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK (Windows 12-17: the relay seat and the Codex setting were written, but the screen went
 *  «Checking…» → back to the empty row): an applied code is a connection even when `eln ai --json` read back (another side ·
 *  native Windows · a failed read) does not list it yet — the code row is ✓ with the redeem's line, Continue goes on as «ready»
 *  (not «no AI yet»), and the free-start options give way. */
export interface CodeApplied { line: string; from?: string; until?: string; practice: boolean }
export function withCodeApplied(list: AiListView, applied: CodeApplied): AiListView {
  list.codeApplied = applied;
  // the redeem's line is the code row's words whatever the read back says (connected or not · its own sources or none)
  list.code = { connected: true, where: applied.line };
  if (list.found < 1) list.found = 1;
  list.continueTo = 'ready';
  delete list.options;
  if (list.error?.id === 'code') delete list.error;
  return list;
}

/** `eln ai --json` output (noise lines before the JSON are skipped) → the list view; null when it is not that JSON. */
/** What is connected in this list; an applied code always counts as new. */
const connectedIn = (list: AiListView): Set<string> => new Set([...list.rows.filter((r) => r.connected).map((r) => r.id), ...(list.code.connected ? ['code'] : []), ...(list.codeApplied ? ['code-applied'] : [])]);

export function aiListFromJson(stdout: string): AiListView | null {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().startsWith('{'));
  if (start < 0) return null;
  let doc: { providers?: Array<{ id: string; label: string; connected: boolean; sources?: Array<{ where: string }>; notes?: string[]; actions?: string[]; installUrl?: string; installPage?: string; keyUrl?: string; toolKey?: string; vaultKey?: boolean; vaultKeyNames?: string[]; legacyTool?: boolean }>;
    code?: { connected?: boolean; sources?: Array<{ where: string }> }; device?: string; plan?: { found?: number; continueTo?: string; options?: AiListView['options'] } };
  try { doc = JSON.parse(lines.slice(start).join('\n')) as typeof doc; } catch { return null; }
  if (!Array.isArray(doc.providers) || !doc.plan) return null;
  return {
    rows: doc.providers.map((p) => ({ id: p.id, label: p.label, connected: !!p.connected, where: (p.sources ?? []).map((x) => x.where).join(' · ') || (p.actions?.length ? '' : (p.notes ?? []).join(' · ')), actions: p.actions ?? [], vaultKey: !!p.vaultKey, vaultKeyNames: Array.isArray(p.vaultKeyNames) ? p.vaultKeyNames.filter((name): name is string => typeof name === 'string') : [], legacyTool: !!p.legacyTool, ...(typeof p.installPage === 'string' && /^https:\/\//.test(p.installPage) ? { installPage: p.installPage } : {}), ...(typeof p.keyUrl === 'string' && /^https:\/\//.test(p.keyUrl) ? { keyUrl: p.keyUrl } : {}), ...(p.toolKey ? { toolKey: p.toolKey } : {}), ...(p.installUrl ? { installUrl: p.installUrl } : {}) })),
    code: { connected: !!doc.code?.connected, where: (doc.code?.sources ?? []).map((x) => x.where).join(' · ') },
    found: doc.plan.found ?? 0,
    ...(doc.device === 'Mac' || doc.device === 'PC' ? { device: doc.device } : {}),
    continueTo: doc.plan.continueTo === 'no-ai' ? 'no-ai' : 'ready',
    ...(doc.plan.options ? { options: doc.plan.options.map((o) => ({ ...o, ...desktopHow(o.how) })) } : {}),
  };
}

/** DESKTOP-ONBOARDING-POLISH-1211 #9: a person's screen shows no command line. A CLI command in a way-in («eln ai key …»,
 *  «eln ai login <codex|claude|agy>») moves to `cli` (shown only under «Details»); the plain words left stay as `how`. */
export function desktopHow(how: string): { how: string; cli?: string } {
  // only our own subcommands are a command line — a plain sentence starting «elanous could not reach …» keeps its words
  const cmd = /`?\b(?:eln|elanous)\s+(?:ai|login|grant|onboarding|secret)\b[^()`·—,]*[^()`·—,\s]`?/.exec(how);
  if (!cmd) return { how };
  const rest = (how.slice(0, cmd.index) + how.slice(cmd.index + cmd[0].length))
    .replace(/[()]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,·—-]+|[\s,·—-]+$/g, '').replace(/(?:,\s*)?\bthen$/i, '').trim();
  return { how: rest ? rest[0]!.toUpperCase() + rest.slice(1) : '', cli: cmd[0].replace(/`/g, '').trim() };
}

/** Plain words while a row waits. NUMGUARD 출처: «usually under a minute» = the key check measured ~50 s on the Windows
 *  zero-base run (seat-state/OP/evidence/20261211/win-zero-onboarding/RUN-LOG.md 22:45 · DESKTOP-ONBOARDING-POLISH-1211). */
export const AI_BUSY_NOTE = { key: 'Checking the key · usually under a minute', 'sign-in': 'Finish signing in in the browser', 'sign-in-start': 'Starting sign-in…', 'sign-in-no-page': 'The sign-in page did not open.', 'sign-in-look': 'Finish on the sign-in page in your browser', 'sign-in-question': 'Answer the question below', code: 'Checking the code…', apply: 'Applying the code…' } as const;

/** Which provider words a line names (the «None of these» question must not borrow another provider's words — #12). */
const PROVIDER_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ['openrouter', /openrouter/i], ['glm', /\bGLM\b|z\.ai/i], ['codex', /chatgpt|codex/i], ['claude', /claude/i],
  ['agy', /gemini|google ai|antigravity/i], ['grok', /grok|x premium/i],
];
const providersIn = (line: string) => new Set(PROVIDER_WORDS.filter(([, re]) => re.test(line)).map(([id]) => id));

/** The words shown under a sign-in yes/no question. A question that names a provider («Use an OpenRouter API key instead?»)
 *  keeps only lines about that provider — the plan list printed just before it (… GLM Coding Lite …) is not its context
 *  (Windows zero-base run 12-11 #12). A question naming none keeps the last two lines, as before. */
export function confirmContext(question: string, lines: readonly string[]): string {
  const asked = providersIn(question);
  if (!asked.size) return lines.slice(-2).join(' ');
  return lines.filter((l) => { const named = providersIn(l); return named.size > 0 && [...named].every((id) => asked.has(id)); }).slice(-2).join(' ').trim();
}

/** The vendor's own sign-in for a row (the existing `onboarding sign-in --events <service>`). */
const ROW_SIGN_IN: Readonly<Record<string, string>> = { 'chatgpt-elanous': 'chatgpt', 'codex-cli': 'chatgpt', codex: 'chatgpt', claude: 'claude', agy: 'google', grok: 'grok' };

/** The WSL preconditions as the screen draws them (src/cli/onboarding-wsl.ts WslPrecheck). */
export interface WslPrecheckView {
  ok: boolean;
  items: Array<{ id: string; label: string; ok: boolean | null; value: string; how?: string; open?: string }>;
  windows: { build: number; displayVersion: string | null; edition: string | null; arch: string } | null;
  /** The build `wsl --install` needs (policy). */
  minBuild: number;
}

/** The Windows doctor contract rev (DOCTOR-CONTRACT-DESKTOP-TRIGGER) — derived from graphs/policies/doctor-contract.yaml. */
export function nativeDoctorContractRev(): string {
  return doctorContractRev(loadDoctorContract(), 'win32');
}

/** The `since` part of a `.doctor-complete` record (`<since> <contract rev>`; ≤ 0.4.18 wrote `<since>` alone). */
export function nativeDoctorRecordSince(record: string): string {
  const cut = record.lastIndexOf(' ');
  return cut < 0 ? record : record.slice(0, cut);
}

export class FirstRunSetup {
  private readonly policy: FirstRunPolicy;
  private view: SetupView = { state: 'detecting', steps: [], finished: false, logLines: 0 };
  private log: string[] = [];
  private bin: string | null = null;
  private baseUrl: string | null = null;
  private setupMode = false;
  private keysAnswer: ((yes: boolean) => void) | null = null;
  private approvedKeys: string[] | null = null;
  private signIn: SignInProcess | null = null;
  private accountAnswer: ((yes: boolean) => void) | null = null;
  private desktopMemberFlow: DesktopMemberFlow | null = null;
  private expiredMemberSession: boolean = false;
  private needsMemberHandle: boolean = false;
  /** The Windows tools (git, Node, uv) still being prepared while the person answers. It never rejects. */
  private toolsSide: Promise<void> | null = null;
  /** DESKTOP-ONBOARDING-D-E-1211 (e): the account sign-in File › Sign in started beside the running step (see joinAccount). */
  private accountSide: Promise<{ detail?: string; skipped?: boolean }> | null = null;
  private restoreAnswer: ((key: string | null) => void) | null = null;
  private backupAnswer: ((answer: 'yes' | 'no' | 'saved' | 'kept') => void) | null = null;
  /** The vault on this computer has no owner yet (`secret backup status`). */
  private vaultUnowned: boolean = false;
  private companyKeys: boolean = false;
  private companyAccount: boolean = false;
  private companyNames: Record<string, string> = {};
  /** How many keys the backup brought in: more than that here = some of them are this computer's own. */
  private broughtKeys: number = 0;
  private autoRetries: number = 0;
  private joinedCompany: boolean = false;
  /** The company entered in this run, for the words beside the next question. */
  private enteredCompany: { name: string; login: boolean } | null = null;
  private memberIssueAnswer: ((retry: boolean) => void) | null = null;
  private consentCleared = false;
  private consentAnswer: ((agreed: boolean) => void) | null = null;
  private recoveryCheckAnswer: ((answer: [number, number] | null) => void) | null = null;
  private displayedRecoveryKey: string | null = null;
  private ownerAnswer: ((answer: string | null) => void) | null = null;
  /** `--owner …` once the person said whose keys these are; the CLI records it with the first backup or restore. */
  private ownerArgs: string[] = [];
  private companies: string[] = [];
  /** The companies whose own Google account this sign-in is. */
  private companyLogins: readonly unknown[] = [];
  private switchingAccount = false;
  private vaultAnswer: (() => void) | null = null;
  /** Held in memory only, until the CLI exists to store it (0600) — never in the view or the log. */
  private memberSession: string | null = null;
  private memberSignedIn: boolean = false;
  /** The person signed in during this run; false when an earlier sign-in was still good. */
  private signedInNow: boolean = false;
  /** The person said no (or cancelled) this run: restore and back up do nothing, even with an old pane cookie. */
  private accountDeclined = false;
  /** What the restore step learned: the remote backup state for this account. */
  private remoteBackup: 'absent' | 'present' | 'unknown' | 'restored' | null = null;
  private running = false;
  /** DESKTOP-CLI-SAME-RELEASE: the installed CLI is older than the app — the install step raises it (never lowers). */
  private cliUpgradeFrom: string | null = null;
  private nativeInstall?: Pick<NativeHost, 'install'>;
  private addWsl?: KitMode;
  private windowsOptions?: { ask: WindowsSetupDialog; native?: Pick<NativeHost, 'resolveBin' | 'retire'>
    & Partial<Pick<NativeHost, 'health' | 'verifyMode'>>
    & Partial<Pick<NativeHost, 'marker' | 'markerPath' | 'wake' | 'setHandover'>> };
  private keepWsl = false;
  private nativeRecovery?: KitResult;
  private upgradeText = windowsPolicy.windows.upgrade.en;
  private additionText = wslPrompts.windows.add_wsl.en;
  private windowsText = windowsSetupText('en');
  private kitMode: KitMode = 'user';
  private disposed = false;
  private listeners = new Set<(v: SetupView) => void>();
  private endings: (() => void)[] = [];

  constructor(private readonly deps: SetupDeps) {
    this.policy = deps.policy ?? firstRunPolicy();
    if (deps.flow === 'account') this.view.flow = 'account';
    this.view.browserTarget = this.browserTarget();
  }

  private browserTarget(): 'external' | 'pane' {
    return this.deps.platform === 'win32' ? 'external' : 'pane';
  }

  onChange(listener: (view: SetupView) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  snapshot(): SetupView { return JSON.parse(JSON.stringify(this.view)) as SetupView; }
  logText(): string[] { return [...this.log]; }

  private changed(): void {
    this.view.logLines = this.log.length;
    const v = this.snapshot();
    for (const l of this.listeners) l(v);
  }

  private addLog(line: string): void {
    const clean = sanitizeLogLine(line).trimEnd();
    if (!clean) return;
    this.log.push(clean);
    if (this.log.length > this.policy.log.maxLines) this.log.splice(0, this.log.length - this.policy.log.maxLines);
  }

  private step(id: StepId): StepView {
    return this.view.steps.find((s) => s.id === id)!;
  }

  private set(id: StepId, patch: Partial<StepView>): void {
    Object.assign(this.step(id), patch);
    this.changed();
  }

  static async clearWslResume(policy: FirstRunPolicy, run: SetupDeps['run'], locale?: string): Promise<string | undefined> {
    const task = policy.windowsKit.resumeTask;
    const missing = /cannot find the (?:file|task) specified|지정된 (?:파일|작업)을 찾을 수 없/i;
    let absent = false;
    try {
      const result = await run('schtasks.exe', ['/Delete', '/TN', task, '/F'], {
        timeoutMs: policy.restart.timeoutMs,
        onLine: line => { if (missing.test(line)) absent = true; },
      });
      if (result.code === 0 || (result.code !== null && (absent || missing.test(result.stdout)))) return;
    } catch { /* A missing runner must not block native setup. */ }
    const warning = {
      ko: '재부팅 후 WSL 설치가 재개될 수 있습니다. 작업 스케줄러에서 재개 작업을 확인하세요.',
      en: 'WSL setup may resume after restart. Check the resume task in Task Scheduler.',
    }[limitedModeLocale(locale)];
    return warning;
  }

  private async clearWslResume(locale?: string): Promise<string | undefined> {
    const task = this.policy.windowsKit.resumeTask;
    const warning = await FirstRunSetup.clearWslResume(this.policy, this.deps.run, locale);
    if (!warning) return;
    this.addLog(`[setup] ${task}: ${warning}`);
    return warning;
  }

  /** Detect, then run every step in order. */
  async start(native: Pick<NativeHost, 'install'> | undefined = this.deps.windowsHost?.nativeInstaller, locale?: string, wslChoice?: 'resume' | 'native', windows?: FirstRunSetup['windowsOptions']): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.detectRetry = null;
    try {
      let detected: Detected;
      try {
        detected = await (this.deps.detect ?? (() => detectSetupState(this.deps)))();
      } catch (error) {
        // WIN-POLICY-PATH-BAKED — a check that throws is a failed step with its cause and «Fix» (= check again), never an
        // endless «Checking this computer…» (12-17 signed 0.4.17 on a clean Win11 x64: an unhandled rejection here).
        this.detectFailed(error, () => this.start(native, locale, wslChoice, windows));
        return;
      }
      const win = this.deps.platform === 'win32' && this.deps.flow !== 'account' && !this.deps.signInArgs;
      this.windowsOptions = windows;
      this.nativeRecovery = detected.nativeRecovery;
      this.upgradeText = windowsPolicy.windows.upgrade[limitedModeLocale(locale)];
      this.additionText = wslPrompts.windows.add_wsl[limitedModeLocale(locale)];
      this.keepWsl = win && detected.bin === 'wsl' && (detected.state === 'healthy' || detected.state === 'needs-brain');
      const adding = win && !this.keepWsl && wslChoice !== 'native'
        && (this.deps.flow === 'wsl' || wslChoice === 'resume' || detected.kitMode === 'attach');
      this.addWsl = adding ? detected.kitMode === 'attach' ? 'attach' : 'elevate' : undefined;
      const prepare = this.keepWsl ? windows?.native && !windows.native.resolveBin()
        : adding || (windowsPolicy.windows.default_flow === 'native' && detected.state === 'not-installed');
      this.nativeInstall = win && prepare ? this.deps.windowsHost?.nativeInstaller ?? native : undefined;
      this.windowsText = windowsSetupText(locale);
      this.canReturnNative = !!detected.canReturnNative;
      this.kitMode = this.nativeInstall ? 'user' : this.deps.flow === 'wsl' ? 'elevate' : detected.kitMode ?? 'user';
      if (!this.nativeInstall && detected.kitMode === 'attach') this.kitMode = 'attach';
      this.bin = detected.bin;
      if (detected.baseUrl) this.baseUrl = detected.baseUrl;
      this.setupMode = detected.setupMode ?? detected.state === 'needs-brain';
      this.addLog(`[setup] state=${detected.state}`);
      if (this.deps.member?.createFlow && this.deps.flow !== 'wsl' && this.deps.flow !== 'update' && !this.deps.signInArgs) {
        try {
          const session: string | null = await this.deps.member.readSession();
          if (session) {
            const validity: 'valid' | 'handle' | 'expired' | 'unavailable' = await (this.deps.member.validateSession?.(session) ?? Promise.resolve('valid' as const)).catch(() => 'unavailable' as const);
            // No answer about the session is not a sign-out: the person stays signed in, and the next step says what is wrong.
            if (validity !== 'expired') { this.memberSession = session; this.memberSignedIn = true; this.needsMemberHandle = validity === 'handle'; }
            else { this.expiredMemberSession = true; void this.deps.member.signOut?.().catch(() => undefined); }
          }
        } catch { /* Show the sign-in card if the existing session cannot be read. */ }
      }
      const steps = this.initialSteps(detected.state);
      if (this.nativeRecovery && !steps.includes('kit')) steps.unshift('kit');
      this.view = {
        state: detected.state,
        ...(this.deps.flow === 'account' ? { flow: 'account' as const } : {}),
        steps: steps.map((id) => this.stepView(id)),
        browserTarget: this.browserTarget(),
        ...(this.deps.redeemCode ? { code: { offered: true } } : {}),
        finished: false,
        logLines: this.log.length,
      };
      if (this.nativeInstall && !this.view.steps.some(step => step.id === 'kit')) {
        this.view.steps.unshift(this.stepView('kit'));
      }
      this.withCliUpgrade(detected);
      if (this.nativeInstall && wslChoice === 'native') {
        const warning = await this.clearWslResume(locale);
        if (warning) this.step('kit').resumeWarning = warning;
      }
      this.changed();
      if (win && this.deps.onboardingDoctor) void this.refreshOnboardingDoctor();
      await this.runFrom(0);
    } finally {
      this.running = false;
    }
  }

  /** An installed CLI older than this app (macOS/Linux first run): an install step raises it to the app's release. */
  private withCliUpgrade(detected: Detected): void {
    const rel = this.deps.cliRelease;
    if (!rel || this.deps.flow === 'account' || this.deps.signInArgs || !detected.bin) return;
    // Windows: the CLI lives inside WSL; the setup kit raises it (DESKTOP-WIN-BUNDLED-CLI).
    const win = this.deps.platform === 'win32';
    if (this.deps.flow !== 'update' && this.view.steps.some((s) => s.id === (win ? 'kit' : 'install'))) return;
    const installed = win ? detected.cliVersion ?? null : rel.installedVersion();
    if (!needsCliUpgrade(installed, rel.appVersion)) return;
    this.cliUpgradeFrom = installed;
    this.addLog(`[setup] installed CLI ${installed} is older than this app ${rel.appVersion} — raising it`);
    if (this.deps.flow === 'update') return;
    // first, as in a new install: the update does not wait for an answer to the account question
    if (!win) { this.view.steps.unshift(this.stepView('install')); return; }
    this.kitMode = 'user';
    const add: StepId[] = this.view.steps.some((s) => s.id === 'health') ? ['kit'] : ['kit', 'health'];
    this.view.steps.unshift(...add.map((id) => this.stepView(id)));
  }

  private stepView(id: StepId): StepView {
    // an update of a program that already runs on Windows itself touches no WSL, so the step must not say WSL either
    const updatesWindows = !this.addWsl && !!this.bin && this.bin !== 'wsl';
    const name = id === 'kit' ? this.kitName(!!this.nativeInstall || updatesWindows) : { label: STEP_LABEL[id] };
    return { id, ...name, status: 'pending', etaSec: this.policy.etaSec[id] };
  }

  private kitName(native: boolean): Pick<StepView, 'label' | 'mode'> {
    return native ? { label: this.windowsText.install, mode: 'native' } : { label: STEP_LABEL.kit, mode: undefined };
  }

  /**
   * The steps for this run. The account question is asked only once (대표 12-06 13:5x «처음에 한 번만 묻고 No 하면 바로 다음
   * 구성으로»): a remembered «Not now» leaves no row; a remembered sign-in goes straight to the vault (restore) / back up.
   * 대표 12-10 20:1x «AI 가 감지돼도 항상 회원 질문 먼저»: a machine that already works (healthy) is asked too, once; later sign-ins
   * live in Settings › Account (flow = account). DESKTOP-FIRST-RUN-ORDER-VAULT (12-10 clean macOS first run): the automatic part
   * (install · keys · register · health) runs first, then the screens a person answers — account → vault → AI → open.
   */
  private initialSteps(state: SetupState): StepId[] {
    if (this.deps.flow === 'update') return ['install', 'health', 'open'];
    if (this.deps.flow === 'account') return this.memberSession && !this.needsMemberHandle ? ['restore', 'backup', 'open'] : ['account', 'restore', 'backup', 'open'];
    if (this.deps.flow === 'wsl') {
      if (this.keepWsl) return ['open'];
      return this.nativeInstall ? ['kit', 'open'] : ['wsl', 'kit', 'open'];
    }
    const base = stepsFor(state, this.deps.platform);
    if (!this.deps.member || this.deps.signInArgs) return base;
    if (this.memberSession && !this.needsMemberHandle) return this.withMemberSteps(base);
    const answer = this.deps.readConsent()?.account;
    if (answer === 'signed-in' && !this.deps.member.createFlow) return this.withMemberSteps(base);
    const out = this.withVault(base);
    // the account question opens the person's screens: before the shell-keys question and the vault (review #45141)
    const first = (['keys', 'vault'] as const).map((id) => out.indexOf(id)).filter((i) => i >= 0);
    if (answer !== 'not-now' || this.needsMemberHandle || this.expiredMemberSession) out.splice(first.length ? Math.min(...first) : FirstRunSetup.personAt(out), 0, 'account');
    return out;
  }

  /** Where the person's screens start: just before the AI step (or the app, when an AI already works). */
  private static personAt(steps: readonly StepId[]): number {
    const brain = steps.indexOf('brain');
    return brain >= 0 ? brain : steps.indexOf('open');
  }

  /** The vault step right before the AI step — only when this build's policy has one. The shell-keys question (a person card) moves
   *  out of the automatic part to the person's screens, after the account question (with or without a vault step): a key brought
   *  in after the checks reaches the brain the same way a restored key does (review #45141 — no person card before the checks end
   *  or before the account question). */
  private withVault(steps: StepId[]): StepId[] {
    const keys = steps.includes('keys');
    const out: StepId[] = steps.filter((id) => id !== 'vault' && id !== 'keys');
    // account → vault, then the shell-keys consent (its scan already ran before the checks) — review #45141 r6
    const person: StepId[] = [...(this.policy.vault ? ['vault' as const] : []), ...(keys ? ['keys' as const] : [])];
    out.splice(FirstRunSetup.personAt(out), 0, ...person);
    return out;
  }

  /** the vault (restore) before the subscription step (a restored key makes it «Already connected») · back up after it.
   *  A policy without a vault step keeps the plain restore step. */
  private withMemberSteps(steps: StepId[], useVault = !!this.policy.vault): StepId[] {
    const keys = steps.includes('keys');
    const out: StepId[] = steps.filter((id) => id !== 'restore' && id !== 'backup' && id !== 'vault' && id !== 'keys');
    out.splice(FirstRunSetup.personAt(out), 0, useVault ? 'vault' : 'restore', ...(keys ? ['keys' as const] : []));
    const after = out.indexOf('brain') >= 0 ? out.indexOf('brain') + 1 : out.indexOf('open');
    out.splice(after, 0, 'backup');
    return out;
  }

  private rememberConsent(patch: SetupConsent): void {
    this.deps.writeConsent({ ...(this.deps.readConsent() ?? {}), ...patch });
  }

  /** An AI is connected now: the «no AI yet» answer no longer holds (DESKTOP-FIRSTRUN-NO-AI-LOOP). */
  private forgetNoAi(): void {
    const { ai, ...rest } = this.deps.readConsent() ?? {};
    if (ai === 'none') this.deps.writeConsent(rest);
  }

  /** Only a failed Windows kit can switch hosts. Keep the ordinary open step and its health check. */
  async continueNative(): Promise<void> {
    const native = this.deps.windowsHost?.nativeInstaller;
    if (!native || this.running || this.disposed || !this.view.canContinueNative) return;
    this.nativeInstall = native;
    this.kitMode = 'user';
    Object.assign(this.step('kit'), this.kitName(true));
    this.baseUrl = null;
    await this.retry('kit');
  }

  /** WIN-POLICY-PATH-BAKED: «Fix» after a failed check runs the whole check again (the steps are not known yet). */
  private detectRetry: (() => Promise<void>) | null = null;

  private detectFailed(error: unknown, again: () => Promise<void>): void {
    const reason = `Could not check this computer: ${error instanceof Error ? error.message : String(error)}`;
    this.addLog(`[setup] ${reason}`);
    this.detectRetry = again;
    this.view = {
      state: 'not-installed',
      ...(this.deps.flow === 'account' ? { flow: 'account' as const } : {}),
      steps: [{ ...this.stepView('install'), label: CHECK_LABEL, status: 'failed', detail: sanitizeLogLine(reason) }],
      browserTarget: this.browserTarget(),
      checkFailed: true,
      finished: false,
      logLines: this.log.length,
    };
    this.changed();
  }

  /** «Retry» on a failed step: run again from it. */
  async retry(id: StepId): Promise<void> {
    const again = this.detectRetry;
    if (again && !this.running) { this.detectRetry = null; await again(); return; }
    const list = this.view.aiList;
    if (id === 'brain' && list && !list.busy && (list.rows.some((row) => row.installUrl) || list.error?.install)) {
      const ticket = this.aiKeyTicket;
      await this.refreshAiList({}, () => this.view.aiList === list && !list.busy && this.aiKeyTicket === ticket);
      return;
    }
    if (this.running) return;
    const index = this.view.steps.findIndex((s) => s.id === id);
    if (index < 0 || this.view.steps[index]!.status !== 'failed') return;
    this.running = true;
    delete this.view.offline;
    delete this.view.fallback;
    delete this.view.canContinueNative;
    delete this.view.approval;
    try { await this.runFrom(index); } finally { this.running = false; }
  }

  answerKeys(yes: boolean): void {
    const resolve = this.keysAnswer;
    this.keysAnswer = null;
    resolve?.(yes);
  }

  /** DESKTOP-SIGNUP-SOON-IN-APP «Back to sign in»: the member sign-in page again, the same wait goes on. */
  answerAccountBack(): void {
    if (this.view.account?.phase !== 'signup-soon') return;
    this.view.account = { ...this.view.account, phase: 'signing-in' };
    this.addLog('[setup] account: back to the sign-in page');
    this.memberDeps().open(this.policy.member.signInUrl);
    this.changed();
  }

  /** «Sign in with Google» (true) or «Not now» / «Cancel» (false). */
  answerAccount(yes: boolean): void {
    const resolve = this.accountAnswer;
    this.accountAnswer = null;
    resolve?.(yes);
  }

  async answerDesktopMember(action: MemberFlowAction): Promise<void> {
    if (action.kind === 'company-code') { await this.enterCompanyCode(action.code, action.agreed); return; }
    await this.desktopMemberFlow?.action(action);
  }

  /** Only beside a question the company answers. A company account that joins goes on to that very question, without a second sign-in. */
  private async enterCompanyCode(code: string, agreed: boolean): Promise<void> {
    const join = this.deps.member?.joinCompany;
    if (!join || !this.view.companyCode || this.view.companyCode.busy) return;
    this.view.companyCode = { busy: true };
    this.changed();
    const answer: CompanyJoin = await join(code, agreed).catch((): CompanyJoin => ({ ok: false, reason: 'server' }));
    if (this.disposed || !this.view.companyCode) return;
    this.addLog(`[setup] company code: ${answer.ok ? 'joined' : answer.reason}`);
    if (!answer.ok) { this.view.companyCode = { error: answer.reason }; this.changed(); return; }
    const status = await this.backupCli(['status']).catch(() => ({ ok: false }));
    if (this.disposed || !this.view.companyCode) return;
    if (status.ok) this.readVault(status);
    this.enteredCompany = { name: answer.name, login: answer.login };
    this.view.companyCode = { joined: this.enteredCompany };
    if (this.view.vaultOwner) this.view.vaultOwner = { ...this.view.vaultOwner, companyFirst: undefined, ...this.ownerCompanies(!!this.view.vaultOwner.backup) };
    this.changed();
    // «Sign in with the company account» was the only way on: now this account is one.
    if (this.view.memberIssue && answer.login) { this.ownerArgs = []; this.joinedCompany = true; this.answerMemberIssue(true); }
  }

  /** What the CLI says about this computer's vault and the account's companies. */
  private readVault(status: { [key: string]: unknown }): string | undefined {
    const vault = status.vault as { owner?: unknown; companyKeys?: unknown; account?: { companies?: unknown; companyLogins?: unknown; names?: unknown } | null } | undefined;
    this.vaultUnowned = vault?.owner === 'none';
    this.companyKeys = vault?.companyKeys === true;
    this.companyLogins = Array.isArray(vault?.account?.companyLogins) ? vault.account.companyLogins : [];
    this.companyAccount = this.companyLogins.length > 0;
    this.companies = Array.isArray(vault?.account?.companies) ? vault.account.companies.filter((slug): slug is string => typeof slug === 'string') : [];
    const names = vault?.account?.names;
    this.companyNames = names && typeof names === 'object' ? Object.fromEntries(Object.entries(names).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1])) : {};
    return typeof vault?.owner === 'string' ? vault.owner : undefined;
  }

  /**
   * DESKTOP-ONBOARDING-D-E-1211 (e) — File › Sign in to Elanous while this setup is still going (Windows zero-base run 12-11
   * 01:41: the menu restarted the setup and the AI step showed «Stopped»). The sign-in joins this run instead: the account
   * row is asked now, beside the step that is running (its sign-in, code or key keeps going), and a sign-in adds restore /
   * back up after it as usual. False when there is no run to join (finished, the account flow itself, no member build) —
   * the caller then opens the account flow as before.
   */
  joinAccount(): boolean {
    if (this.disposed || this.deps.flow === 'account' || this.deps.signInArgs || !this.deps.member) return false;
    if (this.view.finished || !this.view.steps.length) return false;
    if (this.memberSignedIn && !this.needsMemberHandle) return true;
    const row = this.view.steps.find((s) => s.id === 'account');
    if (this.accountSide || row?.status === 'running') return true;
    if (!row) {
      const busy = this.view.steps.findIndex((s) => s.status === 'running' || s.status === 'waiting' || s.status === 'failed');
      const next = this.view.steps.findIndex((s) => s.status === 'pending');
      const at = busy >= 0 ? busy + 1 : next >= 0 ? next : this.view.steps.length;
      this.view.steps.splice(at, 0, this.stepView('account'));
    }
    this.accountDeclined = false;
    this.addLog('[setup] account: File › Sign in — joined the running setup');
    this.set('account', { status: 'running', detail: undefined });
    const side = this.account();
    this.accountSide = side;
    void side.then((outcome) => {
      if (this.accountSide === side) this.accountSide = null;
      if (this.disposed) return;
      this.set('account', { status: outcome.skipped ? 'skipped' : 'done', detail: outcome.detail });
    }, (error: unknown) => {
      if (this.accountSide === side) this.accountSide = null;
      if (this.disposed) return;
      const detail = error instanceof BlockedOutside ? error.message : 'Could not sign in to Elanous. Try again.';
      this.set('account', { status: 'failed', detail });
    });
    return true;
  }

  /** An invitation / event code typed into «Connect your AI» — another way through the same step: applied → the sign-in
   *  question closes and the step is done with the benefit's line · refused → the message under the field, the step goes on. */
  async answerCode(input: string): Promise<void> {
    if (!this.deps.redeemCode || this.codeOutcome || this.view.code?.busy) return;
    this.view.code = { offered: true, busy: true };
    this.changed();
    let r: Awaited<ReturnType<NonNullable<SetupDeps['redeemCode']>>>;
    try { r = await this.deps.redeemCode(input); } catch (e) { r = { ok: false, message: String((e as Error)?.message ?? e) }; }
    this.presentPractice(r);
    if (!r.ok) { this.view.code = { offered: true, error: r.message }; this.changed(); return; }
    this.view.code = { offered: true, result: r.line };
    this.addLog(`[setup] connected with a code: ${r.line}`);
    this.codeOutcome = { ok: true, viaCode: true, line: r.line };
    if (this.signIn) this.signIn.stop();
    else if (this.view.steps.some((st) => st.id === 'brain' && (st.status === 'pending' || st.status === 'failed'))) {
      // the code came before (or after a stopped) sign-in: the step completes with it
      const failed = this.view.steps.findIndex((st) => st.id === 'brain' && st.status === 'failed');
      if (failed >= 0) void this.retry('brain');
    }
    this.changed();
  }

  private codeOutcome: SignInOutcome = null;

  /** A recovery key typed into the card, or null for «Skip». */
  answerRecoveryKey(key: string | null): void {
    const resolve = this.restoreAnswer;
    this.restoreAnswer = null;
    resolve?.(key);
  }

  /** [Continue] on the vault card (no account: the vault on this computer). */
  answerVault(): void {
    const resolve = this.vaultAnswer;
    this.vaultAnswer = null;
    resolve?.();
  }

  answerBackup(answer: 'yes' | 'no' | 'saved' | 'kept'): void {
    const resolve = this.backupAnswer;
    this.backupAnswer = null;
    resolve?.(answer);
  }

  answerMemberIssue(retry: boolean): void {
    const resolve: ((retry: boolean) => void) | null = this.memberIssueAnswer;
    this.memberIssueAnswer = null;
    resolve?.(retry);
  }

  answerPolicyConsent(agreed: boolean): void {
    const resolve = this.consentAnswer;
    this.consentAnswer = null;
    resolve?.(agreed);
  }

  answerRecoveryCheck(answer: [number, number] | null): void {
    const resolve: ((answer: [number, number] | null) => void) | null = this.recoveryCheckAnswer;
    this.recoveryCheckAnswer = null;
    resolve?.(answer);
  }

  copyRecoveryKey(): void {
    if (this.view.backup?.phase !== 'saved-key' || !this.displayedRecoveryKey || !this.deps.copyRecoveryKey) return;
    this.deps.copyRecoveryKey(this.displayedRecoveryKey, this.policy.member.clipboardClearMs);
    this.recoveryNote('copied');
  }

  async saveRecoveryKey(): Promise<void> {
    if (this.view.backup?.phase !== 'saved-key' || !this.displayedRecoveryKey || !this.deps.saveRecoveryKey) return;
    try { if (await this.deps.saveRecoveryKey(this.displayedRecoveryKey)) this.answerBackup('kept'); } catch { this.recoveryNote('not-saved'); }
  }

  private recoveryNote(note: 'copied' | 'not-saved'): void {
    if (this.view.backup?.phase !== 'saved-key') return;
    this.view.backup = { ...this.view.backup, note };
    this.changed();
  }

  /** `personal`, `company:<slug>` of a company this account belongs to, or null = later. */
  answerVaultOwner(answer: string | null): void {
    if (answer === 'personal' && this.companyKeys) return;
    if (answer !== null && answer !== 'personal' && !this.companies.some((slug) => answer === `company:${slug}`)) return;
    const resolve = this.ownerAnswer;
    this.ownerAnswer = null;
    resolve?.(answer);
  }

  answerSignIn(id: string, answer: unknown): void {
    const view = this.view.signIn;
    if (id === 'cancel-signin') {
      if (answer === null && (view?.canCancelMenu || (view?.canCancel && !view.question)) && !this.disposed) this.cancelSignIn?.();
      return;
    }
    if (view?.question?.id === id) {
      if (view.question.t === 'choose' && this.cancelSignIn) {
        view.canCancel = answer !== 'none';
        this.step('brain').status = 'running';
      }
      delete view.question;
      const row = this.view.aiList;
      if (row?.busySignIn === 'starting' && row.busyNote === AI_BUSY_NOTE['sign-in-question']) row.busyNote = AI_BUSY_NOTE['sign-in-start'];
    }
    this.signIn?.answer(id, answer);
    this.changed();
  }

  private onboardingDoctorInFlight: Promise<void> | null = null;

  /** Refresh the onboarding doctor progress table (coalesced so concurrent calls do not duplicate). */
  async refreshOnboardingDoctor(): Promise<void> {
    if (!this.deps.onboardingDoctor || this.disposed) return;
    if (this.onboardingDoctorInFlight) return this.onboardingDoctorInFlight;
    this.onboardingDoctorInFlight = (async () => {
      this.view.onboardingDoctorBusy = true;
      this.changed();
      try {
        const table = await this.deps.onboardingDoctor!();
        if (!this.disposed) this.view.onboardingDoctor = table;
      } catch (error) {
        this.addLog(`[setup] onboarding doctor failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (!this.disposed) {
          this.view.onboardingDoctorBusy = false;
          this.changed();
        }
        this.onboardingDoctorInFlight = null;
      }
    })();
    return this.onboardingDoctorInFlight;
  }

  /** Fix a failing onboarding doctor row on the given side and refresh the table. */
  async fixOnboardingRow(side: 'native' | 'wsl', rowId: string): Promise<void> {
    if (!this.deps.fixOnboardingDoctor || this.disposed || this.onboardingDoctorInFlight) return;
    this.onboardingDoctorInFlight = (async () => {
      this.view.onboardingDoctorBusy = true;
      this.changed();
      try {
        const table = await this.deps.fixOnboardingDoctor!(side, rowId);
        if (!this.disposed) this.view.onboardingDoctor = table;
      } catch (error) {
        this.addLog(`[setup] onboarding doctor fix failed (${side}:${rowId}): ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (!this.disposed) {
          this.view.onboardingDoctorBusy = false;
          this.changed();
        }
        this.onboardingDoctorInFlight = null;
      }
    })();
    return this.onboardingDoctorInFlight;
  }

  /** Runs once when this setup is over or another one takes its place. */
  onDispose(listener: () => void): void { this.endings.push(listener); }

  dispose(): void {
    this.disposed = true;
    this.desktopMemberFlow?.dispose();
    for (const end of this.endings.splice(0)) end();
    this.signIn?.stop();
    this.answerKeys(false);
    this.answerAccount(false);
    this.answerRecoveryKey(null);
    this.answerBackup('no');
    this.answerMemberIssue(false);
    this.answerRecoveryCheck(null);
    this.answerVaultOwner(null);
    this.answerVault();
    this.aiContinue?.();
    this.wslAnswer?.('close');
  }

  private async runFrom(index: number): Promise<void> {
    for (let i = index; i < this.view.steps.length; i += 1) {
      // A joined sign-in can finish while another step runs, even on a previously visited account row.
      // Leave a failed row for explicit Retry instead of asking again or opening the app.
      if (i > index && this.accountSide && this.view.steps.findIndex(s => s.id === 'account') < i) {
        await this.accountSide.catch(() => undefined);
      }
      if (i > index && this.view.steps.some(s => s.id === 'account' && s.status === 'failed')) return;
      const step = this.view.steps[i]!;
      if (step.status === 'done' || step.status === 'skipped') continue;
      if ((step.id === 'register' || step.id === 'health') && this.bin) {
        this.startSignInEarly();
        await this.scanShellKeysEarly();
      }
      let ok = false;
      for (let attempt = 0; attempt <= this.policy.retries.automatic && !ok && !this.disposed; attempt += 1) {
        const choosingAgain = step.id === 'brain' && this.signInRun && step.status === 'pending';
        this.set(step.id, { cannotStart: undefined, status: choosingAgain ? 'pending' : 'running', detail: attempt > 0 ? 'Trying again…' : step.id === 'brain' && this.signInRun ? this.step('brain').detail : undefined });
        try {
          const outcome = await this.runStep(step.id);
          this.set(step.id, { status: outcome.skipped ? 'skipped' : 'done', detail: outcome.detail, progress: undefined });
          ok = true;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          this.addLog(`[setup] ${step.id} failed: ${reason}`);
          if (!(error instanceof StoppedByPerson || error instanceof BlockedOutside || error instanceof RestartPending) && await this.withoutInternet(step.id)) this.view.offline = true;
          if (step.id === 'kit' && !this.nativeInstall && this.deps.windowsHost && !(error instanceof RestartPending)) {
            this.view.canContinueNative = true;
          }
          this.set(step.id, { status: 'failed', detail: sanitizeLogLine(reason), progress: undefined });
          // A person's «no» (sign-in stopped) is not retried automatically — nor a kit blocked from outside the app (BIOS,
          // Windows build, company policy…): running it again by itself would only ask Windows again; «Check again» is the person's.
          if (error instanceof StoppedByPerson || error instanceof BlockedOutside) break;
          if (error instanceof ModeSwitchRetry) break;
          if (error instanceof ServiceEnded) { this.set(step.id, { cannotStart: true }); break; }
          if (error instanceof RestartPending) {
            this.set(step.id, { status: 'waiting', detail: error.message, progress: undefined });
            this.view.waiting = error.message;
            this.changed();
            return;
          }
          // A failed elevation must wait for an explicit retry before asking Windows again.
          if (step.id === 'kit' && this.kitMode === 'elevate' && this.deps.windowsHost) break;
          if (this.view.offline) break;
        }
      }
      if (!ok) {
        // E1: when an in-place update's new daemon does not answer, restore the earlier version and start it again.
        if (this.deps.flow === 'update' && step.id === 'health' && this.deps.cliRelease?.rollback) {
          const restored = await this.deps.cliRelease.rollback();
          if (restored) {
            await this.restartService().catch(() => undefined);
            this.view.rolledBack = true;
            this.set('health', { status: 'failed', detail: 'The new background program did not answer; the old version was started again.' });
            this.addLog('[setup] update health failed: restored the earlier version and restarted the background program');
          }
        }
        // blocked from outside: the guidance lines say what to change — the terminal lines would not get past it
        const blocked = step.id === 'kit' && !!this.view.envCheck?.blocked.length;
        if (!blocked && (step.id === 'install' || step.id === 'kit' || step.id === 'register' || step.id === 'health')) this.view.fallback = [...this.policy.fallbackCommands[this.deps.platform]];
        this.changed();
        if (this.view.offline) void this.goOnWithInternet(step.id);
        return;
      }
    }
    this.view.finished = true;
    this.changed();
  }

  private async withoutInternet(id: StepId): Promise<boolean> {
    if ((id !== 'install' && id !== 'kit') || !this.deps.internet || !this.policy.retries.offlineProbeMs) return false;
    return !(await this.deps.internet().catch(() => true));
  }

  private internetWait = 0;

  /** The internet is back → the failed step runs again without a press. Ends with this setup, or when the person pressed first. */
  private async goOnWithInternet(id: StepId): Promise<void> {
    const turn = this.internetWait += 1;
    const waits = () => !this.disposed && !!this.view.offline && turn === this.internetWait;
    while (waits()) {
      await this.deps.sleep(this.policy.retries.offlineProbeMs!); // wait-reason: no event says that the servers can be reached again
      if (!waits() || await this.withoutInternet(id) || !waits()) continue;
      this.addLog('[setup] the internet is back: going on');
      await this.retry(id);
      return;
    }
  }

  private async runStep(id: StepId): Promise<{ detail?: string; skipped?: boolean }> {
    switch (id) {
      case 'install': return this.install();
      case 'kit': return this.wslClosed ? { skipped: true } : this.kit();
      case 'wsl': return this.wslCheck();
      case 'keys': return this.keys();
      case 'register': return this.register();
      case 'health': return this.waitHealthy();
      case 'brain': return this.brain();
      case 'account': return this.accountSide ?? this.account();
      case 'restore': case 'vault': case 'backup':
        try { return await this[id](); }
        catch {
          this.memberSession = this.remoteBackup = null;
          delete this.view.restore;
          delete this.view.backup;
          delete this.view.vault;
          this.view.vaultDeferred = true;
          return { skipped: true, detail: 'Vault setup deferred' };
        }
      case 'open': {
        if (this.toolsSide) {
          this.set('open', { detail: this.additionText.checking });
          await this.toolsSide;
          if (this.disposed) return {};
        }
        if (!this.baseUrl) await this.waitHealthy();
        this.deps.openApp(this.baseUrl!);
        return {};
      }
    }
  }

  private requireBin(): string {
    this.bin ??= this.deps.resolveBin();
    if (!this.bin) throw new Error('The elanous program was not found after installing.');
    return this.bin;
  }

  private cli(bin: string, args: readonly string[], opts: CliOpts): Promise<RunResult> {
    return this.deps.runCli ? this.deps.runCli(args, opts) : this.deps.run(bin, args, opts);
  }

  // ── ONBOARD-WSL-PRECHECK-ADD-LATER: Settings › Environment › WSL ─────────────────────────────────

  private async resolveNativeChoice(result: KitResult): Promise<KitResult> {
    const ask = this.windowsOptions?.ask;
    const t = this.upgradeText;
    while (result.nativeChoice && ask && this.deps.runKit && !this.disposed) {
      const dialog = nativeRecoveryDialog(t, result.nativeChoice === 'port-busy', this.windowsText.decline);
      const { response } = await ask(dialog);
      if (this.disposed || response === dialog.cancelId) break;
      result = await this.deps.runKit({ mode: 'user', returnNative: true, continueNative: response === 0,
        onLine: line => this.addLog(line), onProgress: () => {} });
    }
    return result;
  }

  private canReturnNative = false;
  private wslClosed = false;
  private wslAnswer: ((op: 'recheck' | 'native' | 'add' | 'close') => void) | null = null;

  /** The checklist: re-checks until every precondition holds and the person presses Add WSL (→ the kit, one approval), or closes it. */
  private async wslCheck(): Promise<{ detail?: string; skipped?: boolean }> {
    if (!this.deps.wslPrecheck) throw new Error('The WSL check is not available in this build.');
    for (;;) {
      if (this.view.wsl) this.view.wsl.busy = true; this.changed();
      const precheck = await this.deps.wslPrecheck();
      this.view.wsl = { precheck, comesAlong: this.upgradeText.comes_along, canReturnNative: this.canReturnNative, ...(this.deps.approvalAssets ? { assets: this.deps.approvalAssets } : {}) };
      this.addLog(`[setup] wsl preconditions: ${precheck.items.map((i) => `${i.id}=${i.ok === null ? '?' : i.ok ? 'ok' : 'no'}`).join(' ')}`);
      this.changed();
      const op = await new Promise<'recheck' | 'native' | 'add' | 'close'>((resolve) => { this.wslAnswer = resolve; });
      this.wslAnswer = null;
      if (this.disposed || op === 'close') { delete this.view.wsl; this.wslClosed = true; this.changed(); return { skipped: true, detail: 'WSL can be added later — Settings › Environment › WSL' }; }
      if (op === 'native' && this.canReturnNative && this.deps.runKit) {
        const r = await this.resolveNativeChoice(await this.deps.runKit({ mode: 'user', returnNative: true, onLine: () => {}, onProgress: () => {} }));
        if (!r.ok || !r.native) throw new StoppedByPerson(r.detail);
        this.wslClosed = true;
        delete this.view.wsl;
        // Re-detect to wake the native daemon and discard the WSL address.
        this.baseUrl = (await this.deps.detect?.())?.baseUrl ?? null;
        return { detail: r.detail };
      }
      if (op === 'add' && precheck.ok) { delete this.view.wsl; this.changed(); return { detail: 'Every precondition holds — adding WSL' }; }
    }
  }

  /** Settings › Environment › WSL buttons: re-check · add (only when every precondition holds) · Windows Update · close. */
  answerWsl(op: 'recheck' | 'native' | 'add' | 'update' | 'close'): void {
    if (op === 'update') {
      const uri = this.view.wsl?.precheck.items.find((i) => i.open)?.open ?? 'ms-settings:windowsupdate';
      this.addLog('[setup] wsl: Windows Update opened');
      this.deps.openSystem?.(uri);
      return;
    }
    if (op === 'add' && !this.view.wsl?.precheck.ok) return;
    this.wslAnswer?.(op);
  }

  /** The marker still routes runCli to native here. doctor owns planning and application,
   *  including the separate Git result. Never request sudo, WSL or a service restart. */
  private async nativeDoctor(): Promise<string | undefined> {
    this.set('kit', { detail: this.additionText.checking }); // the bar keeps the install's place: this is its last part, not a new start
    const failed = new Set<string>();
    try {
      const result = await this.cli(this.requireBin(), ['doctor', '--fix', '--yes', '--json'], {
        timeoutMs: this.policy.windowsKit.timeoutMs,
      });
      const report: {
        results: { items: { id: string; result: string }[]; exitCode: number };
        gitInstall?: { ok: boolean };
        report?: { requiredMissing?: string[] };
      } = JSON.parse(result.stdout);
      for (const item of report.results.items) if (item.result === 'failed') failed.add(item.id);
      if (report.gitInstall?.ok === false) failed.add('git');
      for (const id of report.report?.requiredMissing ?? []) failed.add(id);
      if (!failed.size && result.code === 0 && report.results.exitCode === 0) return;
    } catch {
      // Missing binary, timeout or unreadable report. Never log raw doctor output.
      failed.add('doctor');
    }
    if (!failed.size) failed.add('doctor');
    const detail = this.additionText.partial.replace('{rows}', [...failed].join(', '));
    this.addLog(`[setup] ${detail}`);
    return detail;
  }

  /** DOCTOR-CONTRACT-DESKTOP-TRIGGER: `doctor --upgrade --json` carries out only the doctor contract items whose rev moved.
   *  true only for a parsed result whose `complete` is true. A failure, timeout or unreadable result is one log line (never raw
   *  output) and false — the app still opens and the next start tries again. */
  private async nativeDoctorUpgrade(): Promise<boolean> {
    this.set('kit', { detail: this.additionText.upgrading });
    try {
      const result = await this.cli(this.requireBin(), ['doctor', '--upgrade', '--json'], {
        timeoutMs: this.policy.windowsKit.timeoutMs,
      });
      const parsed = JSON.parse(result.stdout) as { complete?: unknown };
      if (parsed && parsed.complete === true) return true;
      this.addLog('[setup] doctor contract upgrade incomplete; tried again on the next start');
    } catch {
      this.addLog('[setup] doctor contract upgrade did not finish; tried again on the next start');
    }
    return false;
  }

  /** Run the native plan once, before retirement or an optional WSL handover. */
  private async kit(): Promise<{ detail?: string; skipped?: boolean }> {
    if (this.nativeRecovery) {
      const result = await this.resolveNativeChoice(this.nativeRecovery);
      if (!result.ok || !result.native) throw new ModeSwitchRetry(result.detail);
      this.nativeRecovery = undefined;
      this.bin = this.deps.resolveBin();
      this.baseUrl = null;
      return { detail: result.detail };
    }
    const native = this.nativeInstall;
    if (!native) return this.runWindowsKit();
    const previous = { bin: this.bin, baseUrl: this.baseUrl };
    let ready;
    let partial: string | undefined;
    try {
      const host = this.windowsOptions?.native;
      const marker = this.addWsl && host?.marker?.();
      // Never start Windows on the shared port during transfer. Only a verified
      // Windows daemon already listening there can cancel a stale handover.
      const awake = marker && (marker.handover ? this.addWsl !== 'attach' && await host?.health?.() : await host?.wake?.());
      if (marker && marker.handover && !(awake && awake.up && await host?.verifyMode?.(awake.baseUrl, 'win32'))) {
        this.kitMode = 'attach';
        Object.assign(this.step('kit'), this.kitName(false));
        return this.runWindowsKit();
      }
      const state = host?.markerPath && host.markerPath + windowsPolicy.windows.doctor_state_suffix;
      // DOCTOR-CONTRACT-DESKTOP-TRIGGER: the record is `<since> <contract rev>`. `since` survives an app update, so a record of
      // `since` alone (≤ 0.4.18) or of an older contract rev still runs `doctor --upgrade` — never the whole plan again.
      const contractRev = nativeDoctorContractRev();
      let recorded = '';
      if (marker && awake && awake.up) {
        if (marker.handover) host?.setHandover?.(false);
        this.bin = this.deps.resolveBin();
        this.baseUrl = awake.baseUrl;
        ready = { detail: this.windowsText.ready };
        if (state && marker.since) {
          try { recorded = readFileSync(state, 'utf8'); }
          catch { /* No readable completion record: run the plan. */ }
        }
      } else {
        ready = await this.runWindowsKit(native);
      }
      const since = host?.marker?.()?.since;
      // A new installation gets a new marker, even at the same path.
      const planDone = !!since && nativeDoctorRecordSince(recorded) === since;
      if (!this.disposed && (!planDone || recorded !== `${since} ${contractRev}`)) {
        const prepareTools = async (): Promise<string | undefined> => {
          const missed = planDone ? undefined : await this.nativeDoctor();
          const upgraded = !this.disposed && await this.nativeDoctorUpgrade();
          if (!missed && upgraded && state && since) {
            // ps1-encoding: not-ps1 native doctor completion record
            try { writeFileSync(state, `${since} ${contractRev}`); }
            catch { this.addLog('[setup] could not record native doctor completion'); }
          }
          return missed;
        };
        // The service answers already, and git, Node and uv take two more minutes on a new PC. The person's questions
        // come meanwhile; opening the chat waits for the tools. WSL work after this one needs its result first.
        if (this.addWsl || this.keepWsl) partial = await prepareTools();
        else {
          const done = ready.detail;
          this.view.preparingTools = true;
          this.toolsSide = prepareTools().then((missed) => { delete this.view.preparingTools; this.set('kit', { detail: missed ?? done }); });
        }
      }
      if (partial) ready = { detail: partial };
    } catch (error) {
      // r1d ⑥: a «restart Windows» stop (an installer tree that could not be ended) must reach runFrom as waiting — never a retry
      if (error instanceof ModeSwitchRetry || error instanceof RestartPending) throw error;
      if (!this.keepWsl) throw new Error(`${this.additionText.repair} ${error instanceof Error ? error.message : error}`);
      this.addLog(`[setup] native preparation failed, keeping WSL: ${error}`);
      ready = { detail: this.additionText.repair, skipped: true };
    } finally {
      if (this.keepWsl) {
        this.bin = previous.bin;
        this.baseUrl = previous.baseUrl;
        let retired = false;
        try { retired = await this.windowsOptions?.native?.retire() ?? false; }
        catch { /* A rejected stop leaves the same warning as an unverified stop. */ }
        if (!retired) this.addLog('[setup] native retirement failed');
        this.view.nativeStopWarning = retired ? undefined : this.additionText.native_stop_warning;
        this.changed();
      }
    }
    if (!this.addWsl || this.disposed) return ready;
    const mode = this.addWsl;
    const ask = this.windowsOptions?.ask;
    // Settings can collect an explicit Add in its own view. A precheck alone is never consent.
    if (!ask) {
      if (this.deps.flow !== 'wsl' || !this.listeners.size || !this.deps.wslPrecheck) return ready;
      try {
        if ((await this.wslCheck()).skipped || this.disposed) return ready;
      } catch {
        this.addLog('[setup] WSL precheck failed');
        return ready;
      }
    }
    this.set('kit', { detail: ready.detail, progress: undefined });
    // Like the question of the menu: what comes along is said before anything starts.
    const offer = { ...this.additionText, detail: `${partial ? `${partial} ${this.additionText.partial_offer}` : this.additionText.detail}\n\n${this.upgradeText.comes_along}` };
    try {
      if (ask && !await offerWslAddition(offer, ask)) return ready;
      if (this.disposed) return ready;
      if (ask && this.deps.wslPrecheck && !(await this.deps.wslPrecheck()).ok) {
        if ((await this.wslCheck()).skipped || this.disposed) return ready;
      }
      this.kitMode = mode;
      this.baseUrl = null;
      Object.assign(this.step('kit'), this.kitName(false));
      const wsl = await this.runWindowsKit();
      return partial ? { ...wsl, detail: `${partial} ${wsl.detail ?? ''}` } : wsl;
    } catch (error) {
      if (error instanceof ModeSwitchRetry) throw error;
      this.addLog(`[setup] optional WSL: ${error}`);
      // The embedded precheck has its own retry / continue controls.
      if (!ask && !(error instanceof RestartPending)) {
        this.nativeInstall = undefined;
        this.addWsl = undefined;
        throw error;
      }
      delete this.view.approval;
      this.kitMode = 'user';
      Object.assign(this.step('kit'), this.kitName(true));
      if (error instanceof RestartPending || !(await this.deps.health()).up) {
        const restored = await this.runWindowsKit(native);
        return partial ? ready : restored;
      }
      return ready;
    }
  }

  private async runWindowsKit(native?: Pick<NativeHost, 'install'>): Promise<{ detail?: string; skipped?: boolean }> {
    const runKit = native ? (run: KitRun) => native.install(run, []) : this.deps.runKit;
    if (!runKit) throw new Error('The Windows setup kit is not available in this build.');
    const first = native || this.step('kit').mode === 'native' ? this.windowsText.install : this.kitMode === 'elevate' ? 'Windows asks once for permission to install WSL…'
      : this.kitMode === 'attach' ? this.upgradeText.continuing : 'Setting up Ubuntu and Elanous…';
    const cliPackage = await this.kitCliPackage();
    // Raising an installed CLI: only to the app's own release — never a whole kit run for «latest».
    if (this.cliUpgradeFrom && !cliPackage) return { skipped: true, detail: `Elanous ${this.cliUpgradeFrom} kept — the ${this.deps.cliRelease?.appVersion ?? 'app\'s'} package was not found` };
    // «This app's release» in the step itself (12-11 Windows: the kit had quietly installed the older public release).
    const release = cliPackage ? ` · this app's release: Elanous ${cliPackage.version}` : '';
    this.set('kit', { detail: `${first}${release}`, progress: 3 });
    let progress = 3;
    // the approval guide fills the screen while Windows asks — it goes once the elevated part runs (approved)
    if (this.kitMode === 'elevate') { this.view.approval = { phase: 'waiting', ...(this.deps.approvalAssets ? { assets: this.deps.approvalAssets } : {}) }; this.changed(); }
    const approved = () => { if (this.view.approval) { delete this.view.approval; this.addLog('[setup] approval given — installing'); this.changed(); } };
    let kept: string | null = null;
    let r: KitResult;
    try {
      r = await runKit({
        mode: this.kitMode,
        ...(cliPackage ? { cliPackage } : {}),
        onLine: (line) => {
          this.addLog(line);
          kept = /elanous-cli-kept (\S+)/.exec(line)?.[1] ?? kept;
          if (this.view.approval && /Installing WSL|WSL is ready|== 2\/7|PowerShell 7/.test(line)) approved();
          // Sign-in may start while the kit finishes; the kit step still waits for its outcome.
          if (this.policy.windowsKit.doneMatch.test(line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\s+/, ''))) { this.bin = this.deps.resolveBin() ?? 'wsl'; this.startSignInEarly(); }
        },
        onProgress: (percent, activity) => {
          if (percent > progress || activity) {
            progress = Math.max(progress, percent);
            this.set('kit', { progress, ...(activity ? { detail: activity } : {}) });
          }
        },
      });
    } catch (e) {
      // the kit could not run at all: the guide must not keep covering the failure and its Fix button
      approved();
      throw e;
    }
    // DESKTOP-WIN-ENV-AUTOSETUP: the kit's final check goes on the screen whether it finished or stopped (a declined prompt ran
    // nothing — the last check still describes this PC).
    if (r.checkIssue) this.view.checkIssue = r.checkIssue;
    else delete this.view.checkIssue;
    if (r.envCheck) this.view.envCheck = shownEnvCheck(r.envCheck);
    else if (!r.declined) delete this.view.envCheck;
    // A declined UAC prompt is the person's answer: no automatic re-prompt; «Fix» asks again (the mode stays elevated).
    if (r.declined) this.view.approval = { phase: 'declined', ...(this.deps.approvalAssets ? { assets: this.deps.approvalAssets } : {}) };
    else approved();
    if (r.nativeChoice) r = await this.resolveNativeChoice(r);
    if (r.refusal && r.native) {
      // Nothing is broken: Elanous answers on Windows again. It opens there and says why (main.ts, the note of the switch).
      this.addWsl = undefined;
      this.nativeInstall = undefined;
      this.kitMode = 'user';
      this.bin = this.deps.resolveBin();
      this.baseUrl = null;
      return { detail: r.detail };
    }
    if (r.checkIssue) {
      const reason = r.checkIssue === 'incomplete' ? 'Check incomplete. No result is available.' : 'No check result.';
      throw new ModeSwitchRetry([reason, r.detail].filter(Boolean).join(' '));
    }
    if (r.diskFull) throw new ModeSwitchRetry(this.windowsText.diskFull);
    if (r.manualRetry) {
      // An embedded Add has its own retry / continue buttons. Keep them available
      // after a failed elevation when the original Windows daemon is back.
      if (!native && !this.windowsOptions?.ask && !r.nativeChoice && this.addWsl === 'elevate'
          && this.deps.windowsHost?.mode?.() === 'native' && (await this.deps.health()).up) {
        this.nativeInstall = undefined;
        this.addWsl = undefined;
      }
      throw new ModeSwitchRetry(r.detail);
    }
    if (r.declined) throw new StoppedByPerson(r.detail ?? 'Windows did not get permission to install WSL. Press Fix to ask again.');
    if (r.restartPending) { this.kitMode = 'attach'; throw new RestartPending(r.detail ?? 'Windows restarts in about a minute to finish WSL. Setup continues by itself after you sign in.'); }
    if (!r.ok && this.view.envCheck?.blocked.length) {
      // a resumed run (after the WSL restart) is over: «Check again» starts a new kit instead of following the finished one —
      // with the rights its own check says it needs (WSL still missing → one approval · as wslInstallKitMode decides at detect)
      if (this.kitMode === 'attach') this.kitMode = this.view.envCheck.rows.find((row) => row.id === 'WSL')?.status === 'OK' ? 'user' : 'elevate';
      this.addLog(`[setup] kit blocked from outside the app: ${this.view.envCheck.blocked.join(' ')} — «Check again» runs the kit (${this.kitMode})`);
      throw new BlockedOutside(r.detail ?? 'Something on this PC stopped the setup kit.');
    }
    if (!r.ok) throw new Error(r.detail ?? 'The setup kit stopped. See the log for its last lines.');
    this.kitMode = 'user';
    // WIN-NATIVE-FALLBACK: WSL could not run here — Elanous runs on Windows itself (first-run-win-native.ts) and says so.
    if (r.native) { this.bin = this.deps.resolveBin(); this.baseUrl = null; return { detail: native ? this.windowsText.ready : r.detail ?? 'Ready (on Windows)' }; }
    this.bin = this.deps.resolveBin() ?? 'wsl';
    if (this.deps.flow === 'wsl') this.baseUrl = null;
    if (cliPackage && kept) return { detail: `Elanous ${kept} kept — newer than this app's release ${cliPackage.version}` };
    if (cliPackage && this.cliUpgradeFrom) {
      this.baseUrl = null;
      return { detail: `Elanous ${this.cliUpgradeFrom} → ${cliPackage.version} (this app's release)` };
    }
    if (cliPackage) return { detail: `WSL, Ubuntu and Elanous ${cliPackage.version} (this app's release) are installed` };
    return { detail: 'WSL, Ubuntu and Elanous are installed' };
  }

  /** Windows: the app's own CLI release for the kit — the package inside the app → the verified feed package → none (latest). */
  private async kitCliPackage(): Promise<KitCliPackage | undefined> {
    const rel = this.deps.cliRelease;
    // A resumed kit reads the package the app staged before the WSL restart.
    if (!rel || this.kitMode === 'attach') return undefined;
    const source = await pickCliSource(rel.policy ?? cliReleasePolicy(), rel, this.deps.httpGet);
    if (source.kind === 'latest') {
      this.addLog(`[setup] Elanous ${rel.appVersion} package not found: ${source.why} — the kit installs the latest public release`);
      return undefined;
    }
    const from = source.kind === 'bundled' ? 'the package inside the app' : `the update feed (${source.channel})`;
    this.addLog(`[setup] this app's release: Elanous ${source.version} from ${from}`);
    if (source.kind === 'bundled') return { version: source.version, installer: source.installer, tarball: source.tarball };
    return { version: source.version, installer: this.deps.saveInstaller(source.installer), tarball: rel.savePackage(source.tarball) };
  }

  private async install(): Promise<{ detail?: string; skipped?: boolean }> {
    const rel = this.deps.cliRelease;
    if (this.deps.flow === 'update' && !needsCliUpgrade(rel?.installedVersion() ?? null, rel?.appVersion ?? '')) {
      await this.restartService(); // the files are there already; only the service still runs the old ones
      return { detail: `Elanous ${rel?.installedVersion()} is in place` };
    }
    if (rel) {
      this.set('install', { detail: `Looking for Elanous ${rel.appVersion} (this app's release)…`, progress: Math.max(2, this.installReached) });
      const source = await pickCliSource(rel.policy ?? cliReleasePolicy(), rel, this.deps.httpGet);
      if (source.kind !== 'latest') return this.installSameRelease(source, rel);
      this.addLog(`[setup] Elanous ${rel.appVersion} package not found: ${source.why}`);
      // Raising an installed CLI: only to the app's own release — «latest» could be the same old one (or lower it).
      if (this.deps.flow === 'update') throw new Error(`The Elanous ${rel.appVersion} package was not found: ${source.why}.`);
      if (this.cliUpgradeFrom) return { skipped: true, detail: `Elanous ${this.cliUpgradeFrom} kept — the ${rel.appVersion} package was not found` };
    }
    this.set('install', { detail: 'Downloading the official installer…', progress: Math.max(3, this.installReached) });
    const { script, releaseDir } = await fetchVerifiedInstaller(this.policy, this.deps.httpGet);
    const tag = /\/download\/([^/]+)\/$/.exec(releaseDir)?.[1] ?? 'latest';
    this.addLog(`[setup] installer ${tag} verified (sha256)`);
    this.set('install', { detail: `Installing Elanous ${tag}…`, progress: Math.max(8, this.installReached) });
    const path = this.deps.saveInstaller(script);
    await this.runInstaller(path, [], 8);
    return { detail: latestInstalledLine(tag, rel?.appVersion ?? null) };
  }

  /** The app's own release: the package inside the app or the verified feed package, through its own installer (--source). */
  private async installSameRelease(source: Exclude<CliSource, { kind: 'latest' }>, rel: CliReleaseDeps): Promise<{ detail?: string }> {
    if (this.deps.flow === 'update') rel.snapshot?.();
    const from = source.kind === 'bundled' ? 'the package inside the app' : `the update feed (${source.channel})`;
    this.addLog(`[setup] Elanous ${source.version} from ${from}`);
    this.set('install', { detail: `Installing Elanous ${source.version} from ${from}…`, progress: Math.max(8, this.installReached) });
    const installer = source.kind === 'bundled' ? source.installer : this.deps.saveInstaller(source.installer);
    const tarball = source.kind === 'bundled' ? source.tarball : rel.savePackage(source.tarball);
    await this.runInstaller(installer, ['--source', tarball], 8);
    if (this.cliUpgradeFrom) {
      // The daemon still runs the old release: one restart (same command as after a sign-in) moves it to the new one.
      if (this.deps.isRegistered()) await this.restartService();
      return { detail: `Elanous ${this.cliUpgradeFrom} → ${source.version} (this app's release)` };
    }
    return { detail: `Elanous ${source.version} installed (this app's release)` };
  }

  private async restartService(): Promise<void> {
    const [cmd, ...args] = this.policy.restart[this.deps.platform].map((a) => a.replace('{uid}', String(this.deps.uid)));
    await (this.deps.runDaemonHost ?? this.deps.run)(cmd!, args, { timeoutMs: this.policy.restart.timeoutMs, onLine: (line) => this.addLog(line) });
    this.baseUrl = null;
  }

  private installReached: number = 0;
  private installLanded: boolean = false;

  private async runInstaller(path: string, extra: readonly string[], start: number): Promise<void> {
    // MAC-INSTALL-NEVER-GOES-BACK — a second try goes on from what the first one reached: the bar never goes back, and an Elanous that
    // was already put in place is not put there again (what is left after it are repairs the doctor makes too).
    let progress = Math.max(start, this.installReached);
    if (progress !== start) this.set('install', { progress });
    if (this.installLanded && (this.bin = this.deps.resolveBin())) return;
    const stallMs = installerStallTimeout(this.policy);
    // A first install may take as long as the runner allows; it is ended early only when it stands still for `stallMs`: no line and no
    // work. (It was ended after 110 s of any install, 12-27 to 12-29.) Windows and updates are as they were.
    const first = this.deps.flow !== 'update' && this.deps.platform !== 'win32';
    const timeoutMs = first || this.deps.flow === 'update' ? this.policy.installer.runTimeoutMs : Math.min(this.policy.installer.runTimeoutMs, stallMs);
    const r = await this.deps.run('bash', [path, ...extra, ...this.policy.installer.args], {
      timeoutMs, ...(first ? { quietMs: stallMs } : {}),
      env: { ELANOUS_INSTALL_OWNER: 'desktop-app' },
      onLine: (line) => {
        this.addLog(line);
        if (first && /^Installed elanous \d/.test(line)) this.installLanded = true;
        const next = installerProgress(this.policy, progress, line);
        if (next !== progress) {
          progress = next;
          if (first) this.installReached = next;
          this.set('install', { progress, detail: `Installing Elanous… ${progress}%` });
        }
      },
    });
    if (r.quiet || (r.code === null && this.deps.flow !== 'update')) throw new Error(installerStallMessage(r.quiet || !first ? stallMs : timeoutMs));
    if (r.code !== 0) throw new Error(`The installer stopped (exit ${r.code ?? 'timeout'}). See the log for its last lines.`);
    this.bin = this.deps.resolveBin();
    if (!this.bin) throw new Error('The installer finished, but the elanous program was not found.');
  }

  /** The shell-key scan (names only · automatic) — once, before the checks: only the consent card waits for the person's screens
   *  (review #45141). `null` = the scan could not read the shell. */
  private shellKeysScan: Promise<string[] | null> | null = null;

  private scanShellKeys(): Promise<string[] | null> {
    this.shellKeysScan ??= (async () => {
      const listed = await this.cli(this.requireBin(), this.policy.shellKeys.listArgs, { timeoutMs: this.policy.shellKeys.timeoutMs });
      if (listed.code !== 0) {
        this.addLog(`[setup] reading shell keys failed (exit ${listed.code ?? 'timeout'})`);
        return null;
      }
      let names: string[] = [];
      try { names = (JSON.parse(listed.stdout.trim().split('\n').pop() ?? '{}') as { found?: string[] }).found ?? []; } catch { names = []; }
      return names.filter((n) => /^[A-Z][A-Z0-9_]*$/.test(n));
    })();
    return this.shellKeysScan;
  }

  /** Before register/health: scan the shell keys while nobody is asked; the keys row says what was found and that the question comes
   *  after the account. */
  private async scanShellKeysEarly(): Promise<void> {
    if (this.shellKeysScan || this.deps.readConsent()?.keys) return;
    const row = this.view.steps.find((s) => s.id === 'keys');
    if (!row || row.status !== 'pending') return;
    const names = await this.scanShellKeys().catch(() => null);
    if (names?.length) {
      this.addLog(`[setup] shell keys found: ${names.length} — asked after the account question`);
      this.set('keys', { detail: `${names.length} API key${names.length === 1 ? '' : 's'} found in your shell — you'll be asked after sign-in` });
    }
  }

  private async keys(): Promise<{ detail?: string; skipped?: boolean }> {
    const bin = this.requireBin();
    const consent = this.deps.readConsent();
    if (consent?.keys) return { skipped: true, detail: consent.keys === 'yes' ? 'Already brought in' : 'You chose not to' };
    let names = await this.scanShellKeys().catch(() => null);
    if (names === null) {
      this.shellKeysScan = null; // a retry reads the shell again
      return { skipped: true, detail: 'Could not read your shell keys (you can add keys later in Settings)' };
    }
    if (!names.length) return { skipped: true, detail: 'No API keys in your shell' };
    if (!this.approvedKeys) {
      this.view.keysDialog = { names };
      this.changed();
      const yes = await new Promise<boolean>((resolve) => { this.keysAnswer = resolve; });
      delete this.view.keysDialog;
      if (!yes) {
        this.rememberConsent({ keys: 'no' });
        return { skipped: true, detail: 'Not imported (you can add keys later in Settings)' };
      }
      this.approvedKeys = names;
    }
    names = this.approvedKeys;
    const imported = await this.cli(bin, [...this.policy.shellKeys.importArgs, names.join(',')], { timeoutMs: this.policy.shellKeys.timeoutMs });
    if (imported.code !== 0) throw new Error('Importing the keys failed. Check Settings before retrying.');
    this.rememberConsent({ keys: 'yes' });
    this.addLog(`[setup] imported keys: ${names.join(', ')}`);
    return { detail: `${names.length} key${names.length === 1 ? '' : 's'} imported` };
  }

  private async register(): Promise<{ detail?: string }> {
    const bin = this.requireBin();
    if (this.deps.platform === 'win32') throw new Error('Windows registers the daemon inside WSL through the setup kit.');
    const r = await this.deps.run(bin, this.policy.register[this.deps.platform], {
      timeoutMs: this.policy.register.timeoutMs,
      onLine: (line) => this.addLog(line),
    });
    if (r.code !== 0) throw new Error(`Registering the background service failed (exit ${r.code ?? 'timeout'}).`);
    return { detail: this.deps.platform === 'darwin' ? 'Starts at login (launchd)' : 'Starts at login (systemd)' };
  }

  private healthTried = false;

  private async waitHealthy(): Promise<{ detail?: string }> {
    const deadline = this.policy.health.waitMs;
    // an update whose service did not change: the next try (its own, then Fix) asks for the restart again
    const pressed = this.healthTried;
    if (this.deps.flow === 'update' && pressed) await this.restartService();
    this.healthTried = true;
    let waited = 0;
    let last = 'no answer yet';
    for (;;) {
      let h = await this.deps.health();
      // It ended by itself: waiting brings nothing. Start it again, or say so when that was done already.
      if (!h.up && h.ended) {
        if (this.deps.wake && (pressed || h.ended < 2)) h = await this.deps.wake();
        if (!h.up && h.ended) throw new ServiceEnded('Elanous could not start: it ended right after each start.');
      }
      const app = this.deps.flow === 'update' ? this.deps.cliRelease?.appVersion : undefined;
      const old = h.up && app && needsCliUpgrade(h.version ?? null, app);
      if (h.up && !old) {
        this.baseUrl = h.baseUrl;
        this.setupMode = h.setupMode;
        return { detail: `Answering at ${h.baseUrl}` };
      }
      last = h.up ? `it still runs ${h.version}, not ${app}` : h.reason;
      if (waited >= deadline) break;
      await this.deps.sleep(this.policy.health.pollMs);
      waited += this.policy.health.pollMs;
      if (this.view.steps.some((s) => s.id === 'health')) this.set('health', { detail: `Starting… ${Math.round(waited / 1000)}s` });
    }
    throw new Error(`Elanous did not answer within ${Math.round(deadline / 1000)}s (${last}).`);
  }

  /**
   * Start the subscription sign-in now, beside the steps still running (대표 12-03 23:44 «중간중간 로그인도»): as soon as the
   * elanous CLI exists, the person can sign in in the pane while Elanous finishes installing. Idempotent.
   */
  startSignInEarly(): void {
    if (this.deps.aiList) return; // the list asks nothing until a row is pressed
    if (this.deps.readConsent()?.ai === 'none' && !this.deps.signInArgs) return; // «no AI yet» answered before: not asked again
    if (this.signInRun || this.disposed || !this.view.steps.some((s) => s.id === 'brain' && s.status === 'pending')) return;
    // Keys may still come back from the member backup: the subscription question waits for the restore.
    if (this.view.steps.some((s) => (s.id === 'account' || s.id === 'restore' || s.id === 'vault') && (s.status === 'pending' || s.status === 'running'))) return;
    this.addLog('[setup] sign-in offered now, beside the remaining setup steps');
    this.set('brain', { status: 'running', detail: 'You can sign in now — Elanous keeps installing meanwhile' });
    this.signInRun = this.signInOnce();
    // A failure surfaces when the run reaches the brain step; here it only must not be unhandled.
    this.signInRun.catch(() => undefined);
  }

  private cancelSignIn?: () => void;
  private signInRun: Promise<SignInOutcome> | null = null;

  // ── member: sign in · restore · back up (DESKTOP-MEMBER-RESTORE) ──────────────────────

  private memberDeps(): MemberDeps {
    if (!this.deps.member) throw new Error('Signing in to Elanous is not available in this build.');
    return this.deps.member;
  }

  private async account(error?: string, legacy: boolean = false): Promise<{ detail?: string; skipped?: boolean }> {
    const member = this.memberDeps();
    const later = this.deps.flow === 'account' || this.switchingAccount;
    if (member.createFlow && !legacy) {
      const flow: DesktopMemberFlow = member.createFlow((desktop: MemberFlowView) => {
        this.view.account = { phase: 'ask', ...(later ? { later: true } : {}), desktop };
        this.changed();
      }, this.expiredMemberSession, this.needsMemberHandle ? this.memberSession ?? undefined : undefined);
      this.expiredMemberSession = false;
      this.needsMemberHandle = false;
      // While the person signs in, the vault program is read once: on a new PC its first start takes most of a minute.
      if (this.bin) void this.cli(this.bin, ['secret', 'backup', 'session', 'status', '--json'], { timeoutMs: this.policy.member.cliTimeoutMs }).catch(() => undefined);
      this.desktopMemberFlow = flow;
      const result = await flow.run();
      this.desktopMemberFlow = null;
      delete this.view.account;
      if (result.kind === 'legacy') return this.account(undefined, true);
      if (result.kind === 'later' || this.disposed) {
        this.accountDeclined = true;
        if (!later && !this.disposed) this.rememberConsent({ account: 'not-now' });
        return { skipped: true, detail: 'Skipped — you can sign in later from File › Sign in to Elanous' };
      }
      this.memberSession = result.session;
      this.memberSignedIn = this.signedInNow = true;
      this.view.memberMemoryOnly = result.memoryOnly;
      const done: StepView[] = this.view.steps.filter((s: StepView) => s.status === 'done' || s.status === 'skipped' || s.status === 'running');
      if (!later) {
        const useVault: boolean = !!this.policy.vault && !done.some((s: StepView) => s.id === 'vault');
        const rest: StepId[] = this.withMemberSteps(this.view.steps.map((s: StepView) => s.id), useVault).filter((id: StepId) => !done.some((s: StepView) => s.id === id));
        this.view.steps = [...done, ...rest.map((id: StepId) => this.view.steps.find((s: StepView) => s.id === id) ?? this.stepView(id))];
      }
      return { detail: 'Signed in' };
    }
    this.view.account = { phase: 'ask', ...(later ? { later: true } : {}), ...(error ? { error } : {}) };
    this.changed();
    const yes = legacy ? true : await new Promise<boolean>((resolve) => { this.accountAnswer = resolve; });
    if (!yes || this.disposed) {
      delete this.view.account;
      this.accountDeclined = true;
      // closing the app is no answer: the question comes again
      if (!later && !this.disposed) this.rememberConsent({ account: 'not-now' });
      this.addLog(`[setup] account: ${this.disposed ? 'no answer yet' : 'not now'}`);
      return { skipped: true, detail: 'Skipped — you can sign in later from File › Sign in to Elanous' };
    }
    this.view.account = { phase: 'signing-in', ...(later ? { later: true } : {}) };
    this.changed();
    this.addLog('[setup] account: sign-in page opened in the built-in browser');
    const opened: boolean | void = member.open(this.policy.member.signInUrl);
    let pageEvent: 'failed' | 'closed' | null = opened === false ? 'failed' : null;
    let wake: () => void = () => {};
    let answered: boolean = !member.watchPage;
    const interruption: Promise<null> = new Promise<null>((resolve) => { wake = () => resolve(null); });
    const stopPage = member.watchPage?.((event) => {
      if (event === 'opened') { answered = true; return; }
      pageEvent = event;
      wake();
    }) ?? (() => {});
    const stopWatch = this.policy.member.signupNotReady.length && member.watchNavigation
      ? member.watchNavigation(signupNotReadyMatch(this.policy.member.signupNotReady), () => {
        if (this.view.account?.phase !== 'signing-in') return;
        this.view.account = { ...this.view.account, phase: 'signup-soon' };
        this.addLog('[setup] account: sign-up is not open yet — explained in the app (no page that leads nowhere)');
        this.changed();
      })
      : () => {};
    let cancelled = false;
    let without = false; // «Continue without an account» on the «sign-up opens soon» card is an answer, not a way back
    this.accountAnswer = (again) => { if (!again) { without = this.view.account?.phase === 'signup-soon'; cancelled = true; wake(); } };
    let session: string | null = null;
    try {
      const pollMs: number = Math.min(this.policy.member.pollMs, this.policy.member.pageFailureReturnMs);
      for (let waited = 0; !this.disposed && !cancelled && !pageEvent; waited += pollMs) {
        // The sign-in happens in a page: look for its session again after one policy interval, or at once on Cancel.
        const tick: Promise<void> = this.deps.sleep(pollMs);
        session = await Promise.race([this.readMemberSession(member), interruption, tick.then(() => null)]);
        if (session || pageEvent || waited >= this.policy.member.timeoutMs) break;
        await Promise.race([tick, interruption]);
        if (!answered && !pageEvent && waited + pollMs >= this.policy.member.pageFailureReturnMs) pageEvent = 'failed';
      }
    } catch (err) {
      if (!cancelled && !this.disposed) throw err;
    } finally {
      this.accountAnswer = null;
      stopWatch();
      if ((pageEvent as 'failed' | 'closed' | null) !== 'closed') member.leavePage?.();
      stopPage();
      delete this.view.account;
    }
    // A late cookie must not undo a skip while the browser read was in flight.
    if (cancelled || pageEvent || this.disposed) session = null;
    if (!session) {
      this.addLog(`[setup] account: ${cancelled ? 'cancelled' : 'sign-in not finished'}`);
      if (this.disposed) return { skipped: true };
      if (without) {
        this.accountDeclined = true;
        if (!later) this.rememberConsent({ account: 'not-now' });
        return { skipped: true, detail: 'Not signed in — you can sign in later from File › Sign in to Elanous' };
      }
      const explanation: string | undefined = cancelled ? undefined : pageEvent === 'failed' ? (member.online?.() ? 'The server is not answering. Try again.' : 'The page did not open. Check your internet.')
        : pageEvent === 'closed' ? 'The page was closed. Nothing changed.' : 'Sign-in timed out. Try again.';
      return this.account(explanation);
    }
    this.memberSession = session;
    this.memberSignedIn = this.signedInNow = true;
    this.addLog('[setup] account: signed in');
    if (!later) {
      const done = this.view.steps.filter((s) => s.status === 'done' || s.status === 'skipped' || s.status === 'running');
      // A local vault already visited before File › Sign in did not check this account's backup.
      const useVault = !!this.policy.vault && !done.some((s) => s.id === 'vault');
      const rest = this.withMemberSteps(this.view.steps.map((s) => s.id), useVault).filter((id) => !done.some((s) => s.id === id));
      this.view.steps = [...done, ...rest.map((id) => this.view.steps.find((s) => s.id === id) ?? this.stepView(id))];
    }
    return { detail: 'Signed in' };
  }

  /** The last JSON line of a `--json` CLI answer (other lines may be progress noise). */
  private static jsonAnswer(r: RunResult): { ok: boolean; code?: string; [key: string]: unknown } {
    const line = r.stdout.trim().split('\n').reverse().find((l) => l.trim().startsWith('{'));
    try {
      const value = line ? JSON.parse(line) as { ok?: unknown; code?: unknown } : null;
      if (value && typeof value.ok === 'boolean') {
        return { ...value, ok: value.ok, ...(typeof value.code === 'string' && /^(?:BACKUP|POLICY|DEVICE)_[A-Z_]+$/.test(value.code) ? { code: value.code } : { code: undefined }) };
      }
    } catch { /* not ours */ }
    return { ok: false, code: r.code === null ? 'BACKUP_NO_ANSWER' : 'BACKUP_FAILED' };
  }

  private backupCli(args: readonly string[], input?: string): Promise<{ ok: boolean; code?: string; [key: string]: unknown }> {
    const bin = this.requireBin();
    // No onLine: these answers (a recovery key above all) never enter the setup log.
    const started: number = Date.now();
    const notice = setInterval(() => {
      this.view.vaultWait = { what: args[0] === 'session' ? 'vault' : 'account', seconds: Math.round((Date.now() - started) / 1000) };
      this.changed();
    }, this.policy.member.waitNoticeMs);
    return this.cli(bin, ['secret', 'backup', ...args, '--json'], { timeoutMs: this.policy.member.cliTimeoutMs, ...(input !== undefined ? { input } : {}) })
      .then((r) => {
        const answer = FirstRunSetup.jsonAnswer(r);
        if (answer.ok) this.autoRetries = 0;
        // The server could not be reached although this computer has a network.
        if (answer.code === 'BACKUP_OFFLINE' && this.deps.member?.online?.()) answer.code = 'BACKUP_FAILED';
        // A question for the person (whose keys? which recovery key?) is not a vault that has to wait.
        if (!answer.ok) { if (!PERSON_ANSWERS.includes(answer.code ?? '')) this.view.vaultDeferred = true; }
        else if (args[0] !== 'session') delete this.view.vaultDeferred;
        return answer;
      }).finally(() => { clearInterval(notice); delete this.view.vaultWait; });
  }

  /** A backup code → the plain sentence for a deferred remote backup or restore. */
  private static unavailable(code: string | undefined, what: 'restore' | 'backup'): string {
    const later = `${what === 'restore' ? 'restore' : 'back up'} later from File › Sign in to Elanous`;
    switch (code) {
      case 'BACKUP_OFFLINE': return `You're offline — ${later}`;
      case 'BACKUP_NO_ANSWER': return `The vault did not answer in time — ${later}`;
      case 'BACKUP_SESSION_EXPIRED': case 'BACKUP_SESSION_MISSING': case 'BACKUP_SESSION_INVALID': return `Your sign-in expired — sign in again and ${later}`;
      case 'POLICY_CONSENT_REQUIRED': return 'Not turned on. Everything else keeps working.';
      case 'BACKUP_PLAN_REQUIRED': return 'Key backup is not included in your plan yet';
      case 'BACKUP_APP_UPDATE_REQUIRED': return 'Update Elanous to back up your keys';
      case 'BACKUP_TOO_LARGE': return 'This vault is larger than one backup can hold — nothing was sent';
      case 'BACKUP_FULL': return 'Your backup space is full — nothing was sent';
      case 'BACKUP_NEWER_REMOTE': return 'Another computer made a newer backup — nothing was replaced';
      case 'BACKUP_EMPTY': return 'No keys to back up yet';
      case 'BACKUP_OWNER_UNKNOWN': case 'BACKUP_COMPANY_CHOICE_REQUIRED': return 'Nothing was sent — say whose keys these are later from File › Sign in to Elanous';
      case 'BACKUP_OWNER_MISMATCH': return 'This vault belongs to another account — nothing was mixed';
      case 'BACKUP_COMPANY_VAULT': case 'BACKUP_COMPANY_ACCOUNT_REQUIRED': return 'Company keys stay here until you sign in with the company account using Google';
      case 'BACKUP_COMPANY_UNKNOWN': return 'We can’t tell whether this backup is yours or your company’s, so it stays closed. It is kept. Back up once more from the computer that made it. If you no longer have it, contact us';
      case 'DEVICE_WAITING': return 'Company vault: waiting for a yes to this computer';
      case 'DEVICE_REFUSED': return 'Company vault: the company said no to this computer';
      case 'DEVICE_LIMIT': return 'Company vault: your account has too many computers';
      default: return `Not available right now — ${later}`;
    }
  }

  private async readMemberSession(member: MemberDeps): Promise<string | null> {
    try { return await member.readSession(); }
    catch { throw new BlockedOutside('Could not read your Elanous sign-in. Try again.'); }
  }

  /** What the backup brought. Told on a card when this computer already had some of the keys; a new computer just goes on. */
  private async joined(r: { [key: string]: unknown }, tell: boolean): Promise<string> {
    const { count, same, kept } = readRestoreSummary(r);
    this.broughtKeys = count;
    if (!kept.length && same === 0) return `${count} keys restored`;
    if (tell && !this.disposed) {
      this.view.joined = { count, kept };
      this.changed();
      await new Promise<boolean>((resolve) => { this.memberIssueAnswer = resolve; });
      delete this.view.joined;
      this.changed();
    }
    return kept.length ? `Connected to your account — new keys: ${count}, kept as they are here: ${kept.length}` : `Connected to your account — new keys: ${count}`;
  }

  /** What this computer shows while the company has not said yes to it: the six characters, and whether no approved computer is left. */
  private async waitingDevice(): Promise<{ check?: string; lost: boolean }> {
    const status: { [key: string]: unknown } = await this.backupCli(['status']).catch(() => ({ ok: false }));
    const device = status.device as { check?: unknown; needs?: unknown } | undefined;
    return { ...(typeof device?.check === 'string' && /^[A-Za-z0-9]{4,12}$/.test(device.check) ? { check: device.check } : {}), lost: Array.isArray(device?.needs) && device.needs.length > 0 };
  }

  /** The question the member server left to this window. true = the person agreed and the server wrote it down: ask it again. */
  private async policyConsent(): Promise<boolean> {
    const consent = async (args: string[]): Promise<{ ok: boolean; code?: unknown; privacy?: unknown }> => {
      const session = this.memberSession ?? (this.deps.member ? await this.readMemberSession(this.deps.member) : null);
      if (!session) return { ok: false, code: 'NO_SESSION' };
      const r = await this.cli(this.requireBin(), ['member', 'consent', ...args, '--json', '--session-stdin'], { timeoutMs: this.policy.member.cliTimeoutMs, input: session });
      const line = r.stdout.trim().split('\n').reverse().find((l) => l.startsWith('{'));
      try { return line ? JSON.parse(line) as { ok: boolean } : { ok: false }; } catch { return { ok: false }; }
    };
    for (let again = false; !this.disposed; again = true) {
      const asked = await consent(['status']);
      // Answered on another computer a moment ago: go on, once.
      if (asked.ok && asked.privacy === null && !this.consentCleared) { this.consentCleared = true; return true; }
      // The date is the server's: the person agrees to the policy that is up now, never to one this app remembers.
      if (!asked.ok || typeof asked.privacy !== 'string') { delete this.view.policyConsent; return this.memberProblem(asked.code === 'NO_SESSION' ? 'BACKUP_SESSION_EXPIRED' : 'BACKUP_FAILED'); }
      this.view.policyConsent = again ? { again: true } : {};
      this.changed();
      const agreed = await new Promise<boolean>((resolve) => { this.consentAnswer = resolve; });
      if (!agreed || this.disposed) { delete this.view.policyConsent; this.addLog('[setup] privacy policy: not now'); this.changed(); return false; }
      this.view.policyConsent = { busy: true };
      this.changed();
      const saved = await consent(['accept', '--privacy', asked.privacy]);
      this.addLog(`[setup] privacy policy: ${saved.ok ? `agreed to ${asked.privacy}` : 'the answer could not be saved'}`);
      if (saved.ok) { delete this.view.policyConsent; this.changed(); return true; }
    }
    return false;
  }

  private async memberProblem(code: string | undefined): Promise<boolean> {
    if (code === 'POLICY_CONSENT_REQUIRED') return this.policyConsent();
    const asked = memberIssueReason(code);
    const device = asked === 'device-waiting' ? await this.waitingDevice() : undefined;
    const reason: MemberIssueReason = device?.lost ? 'device-lost' : asked;
    const again: boolean = AUTO_RETRY_REASONS.includes(reason) && this.autoRetries < this.policy.member.autoRetryLimit;
    this.view.memberIssue = { reason, ...(again ? { again: Math.round(this.policy.member.autoRetryMs / 1000) } : {}), ...(device?.check ? { check: device.check } : {}) };
    this.joinedCompany = false;
    if (this.deps.member?.joinCompany && COMPANY_REASONS.includes(reason)) this.view.companyCode = {};
    this.addLog(`[setup] account: ${code ?? 'no code'}${again ? ' — asked again by itself' : ''}`);
    this.changed();
    const timer = again ? setTimeout(() => { this.autoRetries += 1; this.answerMemberIssue(true); }, this.policy.member.autoRetryMs) : undefined;
    const retry: boolean = await new Promise<boolean>((resolve) => { this.memberIssueAnswer = resolve; });
    clearTimeout(timer);
    delete this.view.memberIssue;
    delete this.view.companyCode;
    this.changed();
    if (retry && this.joinedCompany && !this.disposed) return true;
    if (retry && !this.disposed && SWITCH_REASONS.includes(reason)) {
      await this.switchAccount();
      throw new AccountSwitched();
    }
    return retry && !this.disposed;
  }

  /** Sign out here and ask again: the vault stays as it is, only the account changes. */
  private async switchAccount(): Promise<void> {
    await this.memberDeps().signOut?.();
    await this.backupCli(['session', 'clear']).catch(() => null);
    this.memberSession = null;
    this.memberSignedIn = this.signedInNow = false;
    this.ownerArgs = [];
    this.remoteBackup = null;
    delete this.view.restore;
    delete this.view.backup;
    this.switchingAccount = true;
    try { await this.account(); } finally { this.switchingAccount = false; }
  }

  /** Where this account belongs, as the owner card shows it. */
  private ownerCompanies(backup: boolean): { companies: string[]; companyFirst?: true } {
    const [only] = this.companies;
    return { companies: this.companies, ...(backup && this.companies.length === 1 && this.companyLogins.includes(only) ? { companyFirst: true as const } : {}) };
  }

  /** «Whose keys are on this computer?» false = not now. */
  private async askVaultOwner(backup: boolean = false, own?: { keys: number; signIns?: number }): Promise<boolean> {
    const kept = { restore: this.view.restore, backup: this.view.backup };
    delete this.view.restore;
    delete this.view.backup;
    const keys = backup && own?.keys !== 0 ? await this.localKeys() : null;
    this.view.vaultOwner = { ...(backup && this.cliUpgradeFrom ? { afterUpdate: true as const } : {}), ...(keys ? { keyNames: keys.keyNames.slice(0, vaultPolicy.backup_question_max_names), keyCount: keys.keys } : {}), ...(backup && own && !own.keys && !own.signIns ? { empty: true as const } : {}), ...(own?.signIns ? { signIns: own.signIns } : {}), ...this.ownerCompanies(backup), ...(Object.keys(this.companyNames).length ? { names: this.companyNames } : {}), ...(backup ? { backup: true as const } : {}), ...(this.companyKeys ? { companyKeys: true as const } : {}) };
    if (this.enteredCompany) this.view.companyCode = { joined: this.enteredCompany };
    else if (this.deps.member?.joinCompany && !this.companies.length) this.view.companyCode = {};
    this.changed();
    const answer = await new Promise<string | null>((resolve) => { this.ownerAnswer = resolve; });
    delete this.view.vaultOwner;
    delete this.view.companyCode;
    if (answer === null || this.disposed) { this.changed(); return false; }
    this.ownerArgs = answer === 'personal' ? ['--owner', 'personal'] : ['--owner', 'company', '--org', answer.slice('company:'.length)];
    if (kept.restore) this.view.restore = kept.restore;
    if (kept.backup) this.view.backup = kept.backup;
    this.changed();
    return true;
  }

  /** `push` and `restore`: the CLI says when it does not know whose vault this is; the person answers and it runs again. */
  private async vaultCli(args: readonly string[], input?: string): Promise<{ ok: boolean; code?: string; [key: string]: unknown }> {
    for (;;) {
      const r: { ok: boolean; code?: string; [key: string]: unknown } = await this.backupCli([...args, ...this.ownerArgs], input).catch(() => ({ ok: false, code: 'BACKUP_FAILED' }));
      if (r.ok || (r.code !== 'BACKUP_OWNER_UNKNOWN' && r.code !== 'BACKUP_COMPANY_CHOICE_REQUIRED')) return r;
      if (!await this.askVaultOwner()) return r;
    }
  }

  private async restore(): Promise<{ detail?: string; skipped?: boolean }> {
    for (;;) {
      try { return await this.restoreOnce(); } catch (error) { if (!(error instanceof AccountSwitched)) throw error; }
    }
  }

  private async restoreOnce(): Promise<{ detail?: string; skipped?: boolean }> {
    const member = this.memberDeps();
    if (this.accountDeclined) return { skipped: true, detail: 'Not signed in — you can sign in later from File › Sign in to Elanous' };
    const session = this.memberSession ?? await this.readMemberSession(member);
    if (!session) {
      this.remoteBackup = null;
      return { skipped: true, detail: 'Not signed in — you can sign in later from File › Sign in to Elanous' };
    }
    // The app asks the account question before its own page until this is remembered: without it the setup starts again right after it ends.
    if (this.memberSession && !this.deps.readConsent()?.account) this.rememberConsent({ account: 'signed-in' });
    let saved: { ok: boolean; code?: string; [key: string]: unknown } = await this.backupCli(['session', 'save'], session).catch(() => ({ ok: false, code: 'BACKUP_SESSION_NOT_SAVED' }));
    while (!saved.ok) {
      if (!await this.memberProblem(saved.code)) { this.remoteBackup = null; return { skipped: true, detail: FirstRunSetup.unavailable(saved.code, 'restore') }; }
      saved = await this.backupCli(['session', 'save'], session).catch(() => ({ ok: false, code: 'BACKUP_SESSION_NOT_SAVED' }));
    }
    if (this.memberSession) this.rememberConsent({ account: 'signed-in' });
    this.memberSession = null;
    let status: { ok: boolean; code?: string; [key: string]: unknown } = await this.backupCli(['status']).catch(() => ({ ok: false, code: 'BACKUP_FAILED' }));
    while (!status.ok && status.code !== 'BACKUP_PLAN_REQUIRED' && status.code !== 'BACKUP_EMPTY') {
      if (!await this.memberProblem(status.code)) { this.remoteBackup = null; return { skipped: true, detail: FirstRunSetup.unavailable(status.code, 'restore') }; }
      status = await this.backupCli(['status']).catch(() => ({ ok: false, code: 'BACKUP_FAILED' }));
    }
    if (status.ok && (typeof status.remote !== 'string' || !['absent', 'present', 'unknown'].includes(status.remote))) throw new Error('BACKUP_INVALID_STATUS');
    this.addLog(`[setup] restore: status ${status.ok ? String(status.remote) : status.code ?? 'unknown'}`);
    if (!status.ok) { this.remoteBackup = null; return { skipped: true, detail: FirstRunSetup.unavailable(status.code, 'restore') }; }
    const owner = this.readVault(status);
    // Said before anything is offered: another account's vault is neither backed up here nor mixed with this account's keys.
    if (owner === 'other' && !await this.memberProblem('BACKUP_OWNER_MISMATCH')) {
      this.remoteBackup = null;
      return { skipped: true, detail: FirstRunSetup.unavailable('BACKUP_OWNER_MISMATCH', 'restore') };
    }
    if (status.remote === 'absent') { this.remoteBackup = 'absent'; return { skipped: true, detail: 'No backup on your account yet' }; }
    if (status.remote === 'present') {
      // This machine already holds the backup identity: no key needed.
      let r: { ok: boolean; code?: string; [key: string]: unknown } = await this.vaultCli(['restore']);
      while (!r.ok && r.code !== 'BACKUP_IMPORT_CONFLICT' && !OWNER_LATER.includes(r.code ?? '')) {
        if (!await this.memberProblem(r.code)) { this.remoteBackup = null; return { skipped: true, detail: FirstRunSetup.unavailable(r.code, 'restore') }; }
        r = await this.vaultCli(['restore']);
      }
      this.remoteBackup = 'present';
      if (r.ok) {
        // This computer made the backup: the account menu shows its recovery key again.
        if (this.deps.flow !== 'account') this.remoteBackup = 'restored';
        return { detail: await this.joined(r, Number(r.count) > 0) };
      }
      return { skipped: true, detail: r.code === 'BACKUP_IMPORT_CONFLICT' ? 'Your keys are already on this computer' : FirstRunSetup.unavailable(r.code, 'restore') };
    }
    this.remoteBackup = 'unknown';
    let error: string | undefined;
    for (;;) {
      this.view.restore = error ? { error } : {};
      this.changed();
      const key = await new Promise<string | null>((resolve) => { this.restoreAnswer = resolve; });
      if (key === null || this.disposed) { delete this.view.restore; this.addLog('[setup] restore: skipped'); return { skipped: true, detail: 'Skipped — restore later from File › Sign in to Elanous' }; }
      this.view.restore = { busy: true };
      this.changed();
      let r: { ok: boolean; code?: string; [key: string]: unknown } = await this.vaultCli(['restore', '--recovery-key-stdin'], key);
      // The key was right and the company has not said yes yet: «Check again» asks with the same key, nobody types it twice.
      while (!r.ok && r.code === 'DEVICE_WAITING') {
        const card: SetupView['restore'] = this.view.restore;
        delete this.view.restore;
        if (!await this.memberProblem(r.code)) return { skipped: true, detail: FirstRunSetup.unavailable(r.code, 'restore') };
        this.view.restore = card;
        this.changed();
        r = await this.vaultCli(['restore', '--recovery-key-stdin'], key);
      }
      this.addLog(`[setup] restore: ${r.ok ? 'restored' : r.code ?? 'failed'}`);
      if (r.ok) { delete this.view.restore; this.remoteBackup = 'restored'; return { detail: await this.joined(r, true) }; }
      // No lockout: a wrong key is checked locally (checksum · backup id), so the person simply tries again.
      if (r.code === 'BACKUP_RECOVERY_KEY_INVALID') error = 'That does not look like a recovery key. Check it and try again.';
      else if (r.code === 'BACKUP_NOT_FOUND' || r.code === 'BACKUP_RECOVERY_KEY_MISMATCH') error = 'This key does not match a backup on your account. Try another key.';
      else if (r.code === 'BACKUP_IMPORT_CONFLICT') { delete this.view.restore; return { skipped: true, detail: 'Keys with the same names are already on this computer — nothing was replaced' }; }
      else {
        delete this.view.restore;
        if (OWNER_LATER.includes(r.code ?? '') || !await this.memberProblem(r.code)) return { skipped: true, detail: FirstRunSetup.unavailable(r.code, 'restore') };
        error = undefined;
      }
    }
  }

  /**
   * DESKTOP-FIRST-RUN-ORDER-VAULT — the vault step (after the account question, before the AI list):
   *   signed in      → restore / sync from the member backup (the restore step above, unchanged)
   *   keys already on this computer, or the vault was set up before → «Vault ready», no question
   *   no account · «Later» → one line about the vault this computer keeps + [Continue] (asked once, remembered)
   * The vault is the `eln secret` store the AI list, the browser and Settings already write to — no other store is made here.
   */
  private async vault(): Promise<{ detail?: string; skipped?: boolean }> {
    if (!this.accountDeclined && (this.memberSession || (!this.deps.member?.createFlow && this.deps.readConsent()?.account === 'signed-in'))) return this.restore();
    const vault = this.policy.vault;
    if (!vault) return { skipped: true };
    const listed = await this.localKeys();
    if (!listed) {
      this.view.vaultDeferred = true;
      return { skipped: true, detail: 'Could not open the vault now — keys can be added later in Settings' };
    }
    const { names, keys } = listed;
    if (names > 0 || this.deps.readConsent()?.vault === 'local') {
      this.rememberConsent({ vault: 'local' });
      this.addLog(`[setup] vault: ready (${keys} keys)`);
      return { detail: `Vault ready — ${keys} key${keys === 1 ? '' : 's'} on this computer` }; // the count even at 0 (a vault set up before)
    }
    this.view.vault = { phase: 'create' };
    this.changed();
    await new Promise<void>((resolve) => { this.vaultAnswer = resolve; });
    delete this.view.vault;
    if (this.disposed) return { skipped: true };
    this.rememberConsent({ vault: 'local' });
    this.addLog('[setup] vault: local vault on this computer');
    return { detail: 'Vault ready on this computer — sign in later to back it up' };
  }

  /** Names in this computer's vault, and how many of them are keys the person has. Null = the vault could not be read. */
  private async localKeys(backup = false): Promise<{ names: number; keys: number; keyNames: string[]; signIns?: number } | null> {
    const vault = this.policy.vault;
    const listed = vault && await this.cli(this.requireBin(), vault.statusArgs, { timeoutMs: vault.timeoutMs }).catch(() => null);
    if (!listed || listed.code !== 0) {
      this.addLog(`[setup] vault: not readable (exit ${listed?.code ?? 'error'})`);
      return null;
    }
    // `secret list`: a header line, then one line per key name (never a value) · «no secrets» when empty.
    const names = listed.stdout.split('\n').map((l) => l.trim()).filter((l) => l && !/^no secrets$/i.test(l) && !/^id\t/.test(l));
    // What the app itself keeps there is not «a key you have».
    const keyNames = names.map((line) => line.split('\t')[0]!).filter((name) => !vaultPolicy.internal_prefixes.some((prefix: string) => name.startsWith(prefix)));
    if (!backup) return { names: names.length, keys: keyNames.length, keyNames };
    // No answer (offline, an older CLI) is not «no keys»: the caller neither offers a backup nor says that one is there.
    const status = await this.backupCli(['status']).catch(() => null);
    const info = status?.backupKeys as { count?: unknown; signIns?: unknown } | undefined;
    const count = info?.count, signIns = typeof info?.signIns === 'number' && Number.isSafeInteger(info.signIns) && info.signIns > 0 ? info.signIns : 0;
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? { names: names.length, keys: count, keyNames, signIns } : null;
  }

  private async backup(): Promise<{ detail?: string; skipped?: boolean }> {
    for (;;) {
      try { return await this.backupOnce(); } catch (error) { if (!(error instanceof AccountSwitched)) throw error; }
      // The other account may already hold a backup: look first, then offer.
      const restored = await this.restore();
      if (this.remoteBackup !== 'absent') return restored;
    }
  }

  private async backupOnce(): Promise<{ detail?: string; skipped?: boolean }> {
    if (this.accountDeclined) return { skipped: true, detail: 'Not signed in' };
    // This machine holds the backup identity (it made the backup): the menu flow shows the recovery key again.
    if (this.remoteBackup === 'present' && this.deps.flow === 'account') {
      // «Your keys are backed up» must also hold for the keys added after the first backup. A vault made empty stays one until something is saved.
      const here = await this.localKeys(true), push = here && !here.keys && !here.signIns ? ['push', '--empty'] : ['push'];
      let pushed = await this.vaultCli(push);
      // Another computer went ahead: take its keys in first (nothing here is replaced), then add this computer's.
      if (pushed.code === 'BACKUP_NEWER_REMOTE' && (await this.vaultCli(['restore'])).ok) pushed = await this.vaultCli(push);
      while (!pushed.ok && pushed.code !== 'BACKUP_EMPTY' && !OWNER_LATER.includes(pushed.code ?? '')) {
        if (!await this.memberProblem(pushed.code)) return { skipped: true, detail: FirstRunSetup.unavailable(pushed.code, 'backup') };
        pushed = await this.vaultCli(push);
      }
      if (!pushed.ok) return { skipped: true, detail: FirstRunSetup.unavailable(pushed.code, 'backup') };
      const key = await this.recoveryKey();
      if (!key) return { skipped: true, detail: 'Your keys are backed up — the recovery key could not be read right now' };
      // Signing in again is not a reason to ask again. Opened from the menu while signed in, the key is shown as before.
      const saved = recoveryFingerprint(key);
      if (this.signedInNow && saved && this.deps.readConsent()?.recoverySaved === saved) return { detail: 'Your keys are backed up' };
      await this.showRecoveryKey(key);
      return { detail: 'Your keys are backed up — recovery key shown' };
    }
    // Only a signed-in person whose account has no backup yet is asked (a member with a backup restored it above).
    if (this.remoteBackup === 'restored' || this.remoteBackup === 'present') {
      // «Backed up» is said only when this computer's own keys — and the ones entered a moment ago — are in the backup too.
      const mine = await this.localKeys(true);
      if (mine && mine.keys <= this.broughtKeys) return { skipped: true, detail: 'Your keys are backed up' };
      let added = await this.vaultCli(['push']);
      if (added.code === 'BACKUP_NEWER_REMOTE' && (await this.vaultCli(['restore'])).ok) added = await this.vaultCli(['push']);
      this.addLog(`[setup] backup: ${added.ok ? 'added this computer’s keys' : added.code ?? 'failed'}`);
      return { skipped: true, detail: added.ok ? 'Your keys are backed up' : FirstRunSetup.unavailable(added.code, 'backup') };
    }
    if (this.remoteBackup !== 'absent') return { skipped: true, detail: 'Not offered — you can back up later from File › Sign in to Elanous' };
    // A new computer without a single key: nothing to ask. Keys entered in the AI step are already in the vault here.
    const local = await this.localKeys(true);
    if (!local) return { skipped: true, detail: 'Could not read the vault — try again later in Settings, Vault' };
    const signInsOnly = local.keys === 0 && !!local.signIns;
    // Opened from the menu, the person asked for a vault: it may be made while nothing is in it. The first setup never asks about an empty one.
    const empty = local.keys === 0 && !signInsOnly;
    if (empty && this.deps.flow !== 'account') return { skipped: true, detail: FirstRunSetup.unavailable('BACKUP_EMPTY', 'backup') };
    const push = empty ? ['push', '--empty'] : ['push'];
    const hashes = local.keyNames.map((name) => createHash('sha256').update(name).digest('hex'));
    const deferred = this.deps.readConsent()?.backupDeferred;
    if (this.deps.flow !== 'account' && deferred && (Date.now() - deferred.at < vaultPolicy.backup_reminder_interval_ms || !hashes.some((hash) => !deferred.keyHashes.includes(hash)))) return { skipped: true, detail: 'You can back up later in Settings, Vault' };
    // Sign-ins alone are asked about once: «not now» stays the answer until a key is added, or the person opens it from the menu.
    if (this.deps.flow !== 'account' && deferred && signInsOnly && !hashes.some((hash) => !deferred.keyHashes.includes(hash))) return { skipped: true, detail: 'You can back up later in Settings, Vault' };
    // Headquarters keys and an account that is not the company's: say so instead of an offer that would be refused.
    while (this.companyKeys && !this.companyAccount) {
      if (await this.memberProblem('BACKUP_COMPANY_ACCOUNT_REQUIRED')) continue; // a company code made it the company's
      return { skipped: true, detail: FirstRunSetup.unavailable('BACKUP_COMPANY_ACCOUNT_REQUIRED', 'backup') };
    }
    this.rememberConsent({ backupOffered: true });
    let yes: boolean;
    if (this.vaultUnowned && !this.ownerArgs.length) yes = await this.askVaultOwner(true, local);
    else {
      this.view.backup = { phase: 'offer', ...(signInsOnly ? { signIns: local.signIns } : {}), ...(empty ? { empty: true as const } : {}) };
      this.changed();
      yes = await new Promise<string>((resolve) => { this.backupAnswer = resolve; }) === 'yes';
    }
    if (!yes && !this.disposed && (this.vaultUnowned || signInsOnly)) this.rememberConsent({ backupDeferred: { at: Date.now(), keyHashes: hashes } });
    if (!yes || this.disposed) { delete this.view.backup; this.addLog('[setup] backup: not now'); return { skipped: true, detail: 'Not backed up — you can do it later from File › Sign in to Elanous' }; }
    this.view.backup = { phase: 'working', ...(empty ? { empty: true as const } : {}) };
    this.changed();
    let pushed: { ok: boolean; code?: string; [key: string]: unknown } = await this.vaultCli(push);
    // The person said yes, so «no key here can be backed up» is said too: the window never just closes.
    while (!pushed.ok && !OWNER_LATER.includes(pushed.code ?? '')) {
      delete this.view.backup;
      if (pushed.code === 'BACKUP_EMPTY') { await this.memberProblem(pushed.code); return { skipped: true, detail: FirstRunSetup.unavailable(pushed.code, 'backup') }; }
      if (!await this.memberProblem(pushed.code)) return { skipped: true, detail: FirstRunSetup.unavailable(pushed.code, 'backup') };
      this.view.backup = { phase: 'working', ...(empty ? { empty: true as const } : {}) };
      this.changed();
      pushed = await this.vaultCli(push);
    }
    this.addLog(`[setup] backup: ${pushed.ok ? 'pushed' : pushed.code ?? 'failed'}`);
    if (!pushed.ok) { delete this.view.backup; return { skipped: true, detail: FirstRunSetup.unavailable(pushed.code, 'backup') }; }
    const key = await this.recoveryKey();
    if (!key) { delete this.view.backup; return { detail: 'Backed up — see your recovery key from File › Sign in to Elanous' }; }
    return { detail: await this.showRecoveryKey(key) ? 'Backed up — your recovery key is in the file you saved' : 'Backed up — keep your recovery key somewhere safe' };
  }

  /** The local recovery key (two tries: it is a local file read, a retry covers a busy lock). */
  private async recoveryKey(): Promise<string | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const receiver = recoveryReceiver();
      const r = await this.backupCli(['recovery-key'], receiver.input);
      if (r.ok && typeof r.wrapped === 'string') return receiver.open(r.wrapped);
      this.view.vaultDeferred = true;
    }
    return null;
  }

  /** Shown once; a file that was read back the same closes it, or «I saved it» and the check; never logged. true = the file. */
  private async showRecoveryKey(recoveryKey: string): Promise<boolean> {
    this.displayedRecoveryKey = recoveryKey;
    // What a person can check without counting: how the saved key begins and how it ends (a cut copy fails the second).
    const size = Math.min(this.policy.member.recoveryGroupSize, recoveryKey.length);
    const parts = [{ part: 'start' as const, text: recoveryKey.slice(0, size) }, { part: 'end' as const, text: recoveryKey.slice(-size) }];
    let error: boolean = false;
    let kept: boolean = false;
    let saved: boolean = false; // the file was read back, or both questions were answered right
    while (!this.disposed) {
      this.view.backup = { phase: 'saved-key', recoveryKey, ...(error ? { error: true } : {}) };
      this.changed();
      const answer: string = await new Promise((resolve) => { this.backupAnswer = resolve; });
      if (answer === 'kept') { kept = saved = true; break; }
      if (answer !== 'saved' || this.disposed) continue;
      const answers: number[] = [];
      const questions = parts.map(({ part, text }) => {
        const choices: string[] = [text];
        while (choices.length < this.policy.member.recoveryChoices) {
          const other = lookalike(text);
          if (!choices.includes(other)) choices.push(other);
        }
        const slot: number = randomInt(choices.length);
        [choices[0], choices[slot]] = [choices[slot]!, choices[0]!];
        answers.push(slot);
        return { part, choices };
      });
      this.view.backup = { phase: 'check-key', questions };
      this.changed();
      const selected: [number, number] | null = await new Promise((resolve) => { this.recoveryCheckAnswer = resolve; });
      if (selected && selected[0] === answers[0] && selected[1] === answers[1]) { saved = true; break; }
      error = selected !== null;
    }
    delete this.view.backup;
    this.displayedRecoveryKey = null;
    const fingerprint = saved ? recoveryFingerprint(recoveryKey) : null;
    if (fingerprint) this.rememberConsent({ recoverySaved: fingerprint });
    this.changed();
    return kept;
  }

  /** The daemon booted in setup mode (no brain): one restart leaves it once a brain is connected. */
  private async restartIfSetupMode(): Promise<void> {
    if (!this.setupMode) return;
    const [cmd, ...args] = this.policy.restart[this.deps.platform].map((a) => a.replace('{uid}', String(this.deps.uid)));
    await (this.deps.runDaemonHost ?? this.deps.run)(cmd!, args, { timeoutMs: this.policy.restart.timeoutMs, onLine: (line) => this.addLog(line) });
    this.baseUrl = null;
    await this.waitHealthy();
  }

  private async brain(): Promise<{ detail?: string; skipped?: boolean }> {
    // DESKTOP-WIN-CODE-BRAIN-WSL — a code now connects the brain where the daemon runs too (code-brain.ts): restart out of setup mode
    if (this.codeOutcome) { await this.restartIfSetupMode(); return { detail: this.codeOutcome.line }; }
    // WIN-AU-POSTUPDATE-SETUP-REPROMPT — the person already answered «no AI yet» (remembered in userData, which an update keeps):
    // a setup that runs again (an app update raising the CLI · a daemon that was down) does not ask again while no AI is found.
    // An AI found now still shows the list (it connects in one press); File › Connect AI Subscription… always asks (signInArgs).
    const rememberedNoAi = this.deps.readConsent()?.ai === 'none' && !this.deps.signInArgs;
    if (this.deps.aiList && !this.signInRun) {
      this.view.findingAi = true;
      this.changed();
      const list = await this.readAiList();
      delete this.view.findingAi;
      // Answered before, or set up by an earlier version (its service exists and the account question was answered): one still found = nothing to ask.
      const consent = this.deps.readConsent();
      if (list?.found && !this.deps.signInArgs && (consent?.ai === 'connected' || (consent?.account && !consent.ai && this.view.state === 'unhealthy'))) {
        await this.restartIfSetupMode();
        return { skipped: true, detail: `Connected: ${list.rows.filter((r) => r.connected).map((r) => r.label).join(' · ') || list.code.where || 'a special code'}` };
      }
      if (list && rememberedNoAi && list.found === 0) return this.keptNoAi();
      if (list) return this.aiListStep(list);
      this.addLog('[setup] `eln ai` not available in this CLI — the single sign-in instead');
    }
    if (rememberedNoAi && !this.signInRun) return this.keptNoAi();
    const run = this.signInRun ?? this.signInOnce();
    this.signInRun = null;
    const r = await run;
    // a code applied while the sign-in was asking: the step is done with the benefit (its key reached the brain — code-brain.ts)
    if (r?.viaCode) { await this.restartIfSetupMode(); return { detail: r.line }; }
    if (r?.menuCancelled) return { skipped: true, detail: 'Not changed' };
    if (!r || !r.ok) {
      const reason = r?.reason ?? 'the sign-in stopped';
      if (reason === 'no-subscription' && this.deps.platform === 'win32' && !this.deps.signInArgs) {
        // Same choice as Continue with no AI in the hub. Leave the daemon in setup mode.
        this.rememberConsent({ ai: 'none' });
        return { skipped: true, detail: 'needs-brain' };
      }
      // File › Connect AI Subscription… is pressed in the running app: «none» leaves everything as it was and goes back there.
      // setupMode is no answer here — the daemon keeps saying «no AI» after a code connected one, until its next start (seen 12-25).
      if (this.deps.signInArgs && (reason === 'no-subscription' || reason === 'declined-paid')) return { skipped: true };
      if (reason === 'no-subscription' || reason === 'stopped' || reason === 'declined-paid') throw new StoppedByPerson(`Not connected (${reason}). Press Retry to choose again.`);
      throw new Error(`Sign-in did not finish (${reason}).`);
    }
    if (this.setupMode) {
      // The daemon booted in setup mode (no brain): one restart leaves it.
      const [cmd, ...args] = this.policy.restart[this.deps.platform].map((a) => a.replace('{uid}', String(this.deps.uid)));
      await (this.deps.runDaemonHost ?? this.deps.run)(cmd!, args, { timeoutMs: this.policy.restart.timeoutMs, onLine: (line) => this.addLog(line) });
      this.baseUrl = null;
      await this.waitHealthy();
    }
    if (this.deps.platform === 'win32') this.forgetNoAi();
    if (r.already) return { skipped: true, detail: 'Already connected' };
    return { detail: r.vendor ? `Connected: ${r.vendor}${r.model ? ` (${r.model})` : ''}` : 'Connected' };
  }

  /** The remembered «no AI yet» answer holds: the step passes without a question (the daemon stays in setup mode). */
  private keptNoAi(): { detail: string; skipped: true } {
    this.addLog('[setup] connect your AI: «no AI yet» answered before — not asked again (add one any time: File › Connect AI Subscription…)');
    return { skipped: true, detail: 'No AI yet (answered before) — add one any time' };
  }

  // ── DESKTOP-AI-CONNECT-HUB: one provider list ────────────────────────────────────────

  private aiContinue: (() => void) | null = null;

  private async readAiList(): Promise<AiListView | null> {
    try {
      const r = await this.cli(this.requireBin(), ['ai', '--json'], { timeoutMs: this.policy.signIn.timeoutMs });
      const list = r.code === 0 ? aiListFromJson(r.stdout) : null;
      const held = list && this.deps.heldCode?.();
      return list && held ? { ...list, held: { from: sanitizeLine(held.from), until: held.until } } : list;
    } catch { return null; }
  }

  /** Each list read's generation — only the newest read started may land (review #47997 r1b ③: an applied code's background read
   *  that answers after a later sign-in's read would otherwise put the older list back over the new connection). */
  private aiListGen = 0;

  private async refreshAiList(extra: Partial<AiListView> | (() => Partial<AiListView>) = {}, stillCurrent: () => boolean = () => true): Promise<void> {
    const gen = ++this.aiListGen;
    const list = await this.readAiList();
    if (gen !== this.aiListGen || !stillCurrent()) return;
    const additions = typeof extra === 'function' ? extra() : extra;
    if (list && this.view.aiList) this.view.aiList = { ...list, ...additions };
    else if (this.view.aiList) { delete this.view.aiList.busy; delete this.view.aiList.busyNote; delete this.view.aiList.busyCancel; delete this.view.aiList.busySignIn; delete this.view.aiList.signInPage; Object.assign(this.view.aiList, additions); }
    if (this.view.aiList && this.codeApplied) withCodeApplied(this.view.aiList, this.codeApplied);
    this.changed();
  }

  private async aiListStep(list: AiListView): Promise<{ detail?: string; skipped?: boolean }> {
    const fromMenu = !!this.deps.signInArgs;
    const before = connectedIn(list);
    if (fromMenu) this.view.fromMenu = true;
    this.view.aiList = list;
    this.addLog(`[setup] connect your AI: ${list.found} found on this ${list.device ?? 'computer'} (${list.rows.filter((r) => r.connected).map((r) => r.id).join(', ') || 'none'})`);
    this.set('brain', { status: 'running', detail: list.found ? `${list.found} found on this ${list.device ?? 'computer'}` : 'Pick any you have — or continue without' });
    this.changed();
    await new Promise<void>((resolve) => { this.aiContinue = resolve; });
    this.aiContinue = null;
    const final = this.view.aiList ?? list;
    delete this.view.aiList;
    this.changed();
    if (this.disposed) throw new StoppedByPerson('Stopped.');
    // Opened from the menu of a running app and nothing new was connected: nothing is remembered and the service is not restarted.
    if (fromMenu && [...connectedIn(final)].every((id) => before.has(id))) return { skipped: true };
    if (!final.found) {
      this.addLog('[setup] connect your AI: continued with none');
      // DESKTOP-FIRSTRUN-NO-AI-LOOP: remembered — the next start in setup mode opens the app, not this step again
      this.rememberConsent({ ai: 'none' });
      return { skipped: true, detail: 'No AI yet — the terminal, browser, vault and doctor work now · add one any time' };
    }
    this.rememberConsent({ ai: 'connected' });
    await this.restartIfSetupMode();
    const connected = `Connected: ${final.rows.filter((r) => r.connected).map((r) => r.label).join(' · ') || final.code.where || 'a special code'}`;
    // a practice code: Continue goes on to the Codex practice step (the Codex app opens) — CLASS-CODEX-PRACTICE-CONNECT
    if (final.codeApplied?.practice && this.deps.openPractice) {
      const opened = await this.deps.openPractice().catch((e: unknown) => ({ ok: false, detail: String((e as Error)?.message ?? e) }));
      this.addLog(`[setup] practice in Codex: ${opened.ok ? 'opened' : `not opened (${opened.detail ?? 'unknown'})`}`);
      return { detail: `${connected} · ${opened.ok ? 'Practice in Codex — Codex is open' : 'Practice in Codex — open the Codex app to start'}` };
    }
    return { detail: connected };
  }

  /** A row's [Sign in]: the vendor's own sign-in, then the list is read again (that row turns ✓).
   *  The wait never locks the list: [Cancel] on the row, [Continue], or a press on another row ends it; a page that did not
   *  open is said after `page_wait_ms`; and it ends by itself after `wait_end_ms` (desktop-first-run.yaml sign_in). */
  async answerAiSignIn(id: string): Promise<void> {
    const service = ROW_SIGN_IN[id];
    const offers = (list: AiListView | undefined) => !!list && list.rows.some((row) => row.id === id && (row.actions.includes('sign-in') || (id === 'codex' && !!row.installUrl && !list.rows.some((other) => other.id === 'chatgpt-elanous')))); // ChatGPT signs in without the Codex program, also on a row of an older elanous
    const list = this.view.aiList;
    if (!list || !offers(list)) return;
    if (!service) {
      // A row of the list that this app has no sign-in for: said on the screen. Before, the press ended here without a word (codex-cli, 0.4.29 – 0.5.1).
      if (list.busy) return;
      const row = list.rows.find((item) => item.id === id);
      const name = row?.label ?? id;
      list.error = { id, message: `Elanous cannot open the sign-in of ${name} yet.`, unknown: { name, key: !!row?.actions.includes('key') } };
      this.addLog(`[setup] connect your AI: no sign-in known for ${id}`);
      this.changed();
      return;
    }
    if (list.busy && !list.busySignIn) return;
    if (list.busySignIn && list.busy === id) return;
    if (list.busySignIn) this.answerAiCancel();
    if (this.signIn && !this.aiSignInProc) return;
    await this.runAiSignIn(list, id, service);
  }

  private aiSignInProc?: Promise<void>;
  private aiSignInTicket = 0;
  /** The sign-in address that was handed to the browser · kept here, never in the view or the log. */
  private aiSignInPage?: string;
  /** A maker's program opens its page itself and may not say so: «it did not open» would be a guess. */
  private aiPageByProgram = false;

  /** Another row, a key, a code or [Continue] was pressed while a row waits for its sign-in: that wait ends first. */
  private async endSignInWait(): Promise<void> {
    if (this.view.aiList?.busySignIn) this.answerAiCancel();
    await this.aiSignInProc?.catch(() => undefined);
  }

  private async runAiSignIn(list: AiListView, id: string, service: string): Promise<void> {
    this.aiKeyTicket += 1; // invalidate any cancelled-key refresh started before this operation
    this.aiListGen += 1; // a read still in flight (an applied code's or cancelled sign-in's background read) is older than this sign-in
    const ticket = ++this.aiSignInTicket;
    const waitForPrev = this.aiSignInProc;
    let resolveProc!: () => void;
    const myProc = new Promise<void>((r) => { resolveProc = r; });
    this.aiSignInProc = myProc;
    list.busy = id; list.busyNote = AI_BUSY_NOTE['sign-in-start']; list.busyCancel = true; list.busySignIn = 'starting'; delete list.error; delete list.codexLater; delete list.signInPage;
    this.aiSignInPage = undefined; this.aiPageByProgram = false;
    this.changed();
    this.addLog(`[setup] connect your AI: sign in · ${id}`);
    let started = false;
    let endedByItself = false;
    let outcome: SignInOutcome = null;
    try {
      if (waitForPrev) await waitForPrev.catch(() => undefined);
      if (ticket !== this.aiSignInTicket || this.disposed || this.view.aiList !== list || this.signIn) return;
      started = true;
      const waiting = () => { const now = this.view.aiList; return now?.busy === id && now.busySignIn ? now : undefined; };
      // wait-reason: a maker's program that never hands a page to the browser must not leave «finish in the browser» standing
      let noPage: ReturnType<typeof setTimeout>;
      const lookForPage = () => {
        const now = waiting();
        if (!now || now.busySignIn === 'browser') return;
        noPage = setTimeout(lookForPage, this.policy.signIn.pageWaitMs); // wait-reason: a question may still come, and its answer starts the wait again
        if (now.busySignIn !== 'starting' || this.view.signIn?.question) return;
        if (this.aiPageByProgram) {
          now.busySignIn = 'browser'; now.busyNote = AI_BUSY_NOTE['sign-in-look'];
          this.addLog('[setup] connect your AI: the maker\'s program did not say whether its page opened');
          this.changed();
          return;
        }
        now.busySignIn = 'no-page'; now.busyNote = AI_BUSY_NOTE['sign-in-no-page'];
        this.addLog('[setup] connect your AI: no sign-in page was opened');
        this.changed();
      };
      noPage = setTimeout(lookForPage, this.policy.signIn.pageWaitMs);
      // wait-reason: nobody should find a row still waiting after a quarter of an hour; the sign-in can be tried again
      const end = setTimeout(() => { if (waiting()) { endedByItself = true; this.addLog('[setup] connect your AI: sign-in wait ended by itself'); this.cancelSignIn?.(); } }, this.policy.signIn.waitEndMs);
      // a connected row is asked again only from the menu: another subscription, or the same one signed in again
      const connected = list.rows.some((row) => row.id === id && row.connected);
      try { outcome = await this.signInOnce([...(connected && this.deps.signInArgs || this.policy.signIn.args), service]).catch(() => null); }
      finally { clearTimeout(noPage); clearTimeout(end); this.aiSignInPage = undefined; }
    } finally {
      resolveProc();
      if (this.aiSignInProc === myProc) this.aiSignInProc = undefined;
    }
    if (!started) return;
    // Never silence: a program that is not on this PC, a sign-in this PC cannot do, or a wait that ended by itself is said.
    const row = list.rows.find((item) => item.id === id);
    const name = row?.label ?? id;
    await this.refreshAiList(
      outcome && !outcome.ok && outcome.reason === 'needs-program'
        ? { error: { id, message: `Install ${name} first.`, install: { name, ...(row?.installPage ? { page: row.installPage } : {}) } } }
        : outcome && !outcome.ok && outcome.reason === 'unsupported' ? { error: { id, message: `${name} sign-in is not available on this computer.`, unsupported: { name, ...(row?.keyUrl && row.actions.includes('key') ? { keyPage: row.keyUrl } : {}) } } }
          : endedByItself || (outcome && !outcome.ok && this.aiSignInTicket === ticket) ? { error: { id, message: 'Sign-in did not finish. Try again.' } }
            : id === 'codex-cli' && outcome?.ok ? { codexLater: true } : {},
      () => this.view.aiList === list && (this.aiSignInTicket === ticket || !list.busy),
    );
  }

  /** A page was really handed to the browser: only now the row says «finish signing in in the browser». */
  private signInPageHandedOver(url?: string): void {
    const list = this.view.aiList;
    if (!list?.busySignIn) return;
    list.busySignIn = 'browser'; list.busyNote = AI_BUSY_NOTE['sign-in'];
    // The same address can be opened once more by the person (a browser's own welcome swallowed it, a window was closed).
    if (url?.startsWith('https://')) { this.aiSignInPage = url; list.signInPage = true; }
  }

  /** «로그인 페이지 열기» on a row whose page did not open by itself. */
  answerAiOpenPage(): void {
    const list = this.view.aiList;
    if (!list?.busySignIn || !this.aiSignInPage) return;
    this.addLog('[setup] connect your AI: sign-in page opened by the person');
    this.deps.openInPane(this.aiSignInPage);
    this.signInPageHandedOver(this.aiSignInPage);
    this.changed();
  }

  /** A row's [Enter key]: one field → `eln ai key --provider <id>` (key on stdin, checked with one tiny call, saved to the vault). */
  async answerAiKey(id: string, key: string, second?: string): Promise<void> {
    if (!key.trim()) return;
    if (this.view.aiList?.busySignIn || this.aiSignInProc) await this.endSignInWait(); // nothing waits: no extra turn before the row shows its own wait
    const list = this.view.aiList;
    if (!list || list.busy) return;
    list.busy = id; list.busyNote = AI_BUSY_NOTE.key; list.busyCancel = true; delete list.error;
    const ticket = ++this.aiKeyTicket;
    this.changed();
    this.addLog(`[setup] connect your AI: key · ${id}`); // never the key
    let r: RunResult;
    try { r = await this.cli(this.requireBin(), ['ai', 'key', '--provider', id, ...(second ? ['--second', second] : [])], { timeoutMs: this.policy.signIn.timeoutMs, input: `${key.trim()}\n` }); }
    catch (e) { r = { code: 1, stdout: String((e as Error)?.message ?? e) }; }
    if (ticket !== this.aiKeyTicket) {
      // [Cancel] already let the person go on: only refresh if no newer operation superseded this cancellation (`ticket + 1`),
      // so a late key finish after a subsequent code/sign-in completion (or failure) never overwrites that later state.
      const current = this.view.aiList;
      if (current && !current.busy && this.aiKeyTicket === ticket + 1) {
        await this.refreshAiList({}, () => this.view.aiList === current && !current.busy && this.aiKeyTicket === ticket + 1);
      }
      return;
    }
    const said = (r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? '').split(key.trim()).join('[key]');
    const kept = r.code === 0 ? /^([A-Z0-9_]+) is kept beside ([A-Z0-9_]+);/m.exec(r.stdout) : null;
    const unknown = r.code === 0 ? /^([A-Z0-9_]+) is kept beside the existing keys; the key in use is unknown\./m.exec(r.stdout) : null;
    const replaced = r.code === 0 ? /^([A-Z0-9_]+) was replaced; (?:the key in use is ([A-Z0-9_]+)|the key in use is unknown)\.( Codex CLI still uses the old key;)?/m.exec(r.stdout) : null;
    await this.refreshAiList(
      () => ticket !== this.aiKeyTicket || r.code === 0 ? (kept ? { beside: { id, saved: kept[1]!, stays: kept[2]! } } : unknown ? { beside: { id, saved: unknown[1]! } } : replaced ? { replaced: { id, name: replaced[1]!, ...(replaced[2] ? { active: replaced[2] } : {}), ...(replaced[3] ? { codexOld: true as const } : {}) } } : {}) : { error: { id, message: desktopHow(sanitizeLine(said)).how || 'The key did not connect.' } },
      () => this.view.aiList === list && (ticket === this.aiKeyTicket || (this.aiKeyTicket === ticket + 1 && !list.busy)),
    );
  }

  async answerAiTool(action: 'on' | 'off' | 'no', provider = 'claude'): Promise<void> {
    const list = this.view.aiList;
    if (!list || list.busy) return;
    if (!['claude', 'codex', 'agy', 'grok'].includes(provider)) return;
    list.busy = provider; delete list.error; this.changed();
    let r: RunResult;
    try { r = await this.cli(this.requireBin(), ['ai', 'tool', provider, action], { timeoutMs: this.policy.signIn.timeoutMs }); }
    catch (e) { r = { code: 1, stdout: String((e as Error)?.message ?? e) }; }
    const message = sanitizeLine(r.stdout.split(/\r?\n/).filter(Boolean).pop() ?? 'Could not change Claude Code.');
    await this.refreshAiList(r.code === 0 ? {} : { error: { id: provider, message } });
  }

  private aiKeyTicket = 0;

  /** [Cancel] on a key check: stop waiting (the row is free again · Continue works) — the late answer is only read, never shown as an error. */
  answerAiCancel(): void {
    const list = this.view.aiList;
    if (!list?.busy || !list.busyCancel) return;
    if (list.busySignIn) {
      // The row is free at once; the sign-in program is ended and the list read again behind it.
      this.aiSignInTicket += 1;
      delete list.busy; delete list.busyNote; delete list.busyCancel; delete list.busySignIn; delete list.signInPage;
      this.addLog('[setup] connect your AI: sign-in wait cancelled');
      this.changed();
      this.cancelSignIn?.();
      return;
    }
    this.aiKeyTicket += 1;
    delete list.busy; delete list.busyNote; delete list.busyCancel;
    this.addLog('[setup] connect your AI: key check cancelled');
    this.changed();
  }

  /** The last row: a special code → `eln ai code <code> --json` (the rows the code gives turn ✓ «via code»). */
  async answerAiCode(code: string): Promise<void> {
    if (!code.trim()) return;
    if (this.view.aiList?.busySignIn || this.aiSignInProc) await this.endSignInWait(); // nothing waits: no extra turn before the row shows its own wait
    const list = this.view.aiList;
    if (!list || list.busy) return;
    this.aiKeyTicket += 1; // a later code operation also supersedes cancelled-key refreshes
    list.busy = 'code'; list.busyNote = AI_BUSY_NOTE.code; delete list.error;
    this.changed();
    this.addLog('[setup] connect your AI: special code');
    delete list.codeOffer;
    // C1: preview first (nothing taken) → the card · the redeem waits for [Apply code] (the same steps as Connections & codes)
    if (this.deps.previewCode && this.deps.redeemCode) {
      let p: Awaited<ReturnType<NonNullable<SetupDeps['previewCode']>>>;
      try { p = await this.deps.previewCode(code.trim()); } catch (e) { p = { ok: false, message: String((e as Error)?.message ?? e) }; }
      if (this.view.aiList !== list) return;
      delete list.busy; delete list.busyNote; delete list.busyCancel;
      if (p.ok) {
        list.codeOffer = { code: code.trim(), from: sanitizeLine(p.from), until: p.until, ...(p.perSeat ? { perSeat: sanitizeLine(p.perSeat) } : {}), practice: p.practice };
        this.addLog(`[setup] code preview: ${list.codeOffer.from}`);
      } else list.error = { id: 'code', message: sanitizeLine(p.message) || 'The code was not accepted.' };
      this.changed();
      return;
    }
    await this.applyAiCode(code.trim(), list);
  }

  /** [Apply code] on the preview card → the redeem (seat · benefit handlers · Codex practice setup). */
  async answerAiCodeConfirm(): Promise<void> {
    const list = this.view.aiList;
    const offer = list?.codeOffer;
    if (!list || !offer || list.busy) return;
    this.aiKeyTicket += 1;
    delete list.codeOffer;
    list.busy = 'code'; list.busyNote = AI_BUSY_NOTE.apply; delete list.error;
    this.changed();
    this.addLog('[setup] connect your AI: apply the previewed code');
    await this.applyAiCode(offer.code, list);
  }

  /** [Cancel] on the preview card: nothing was taken — the code row is free again. */
  answerAiCodeCancel(): void {
    const list = this.view.aiList;
    if (!list?.codeOffer || list.busy) return;
    delete list.codeOffer;
    this.changed();
  }

  private async applyAiCode(code: string, list: AiListView): Promise<void> {
    // The desktop redeems (this PC's one seat · Codex where the desktop runs) and hands it to the eln where the daemon runs
    // (code-brain.ts: inside WSL on Windows · the local CLI elsewhere) — never a second redeem by the CLI with another device id
    // (DESKTOP-WIN-CODE-BRAIN-WSL «Every seat on this code is taken» · review #45155 same-pc-cli-after-desktop-redeem)
    if (this.deps.redeemCode) {
      let w: Awaited<ReturnType<NonNullable<SetupDeps['redeemCode']>>>;
      try { w = await this.deps.redeemCode(code.trim()); } catch (e) { w = { ok: false, message: String((e as Error)?.message ?? e) }; }
      if (w.ok) {
        this.addLog(`[setup] connected with a code: ${w.line}`);
        this.codeApplied = {
          line: sanitizeLine(w.line.split(/\r?\n/)[0] ?? '') || 'Code applied',
          ...(w.badge?.from ? { from: sanitizeLine(w.badge.from) } : {}), ...(w.badge?.until ? { until: w.badge.until } : {}),
          practice: !!w.practice,
        };
        // the answer is on screen now (✓ · result card · Continue) — the list read back only refreshes the other rows, in the
        // background: a slow or stuck `eln ai --json` never holds the row in «Checking…» (review #47997 r1 ②)
        if (this.view.aiList === list) {
          delete list.busy; delete list.busyNote; delete list.busyCancel;
          withCodeApplied(list, this.codeApplied);
          this.changed();
        }
        this.presentPractice(w);
        this.codeRefresh = this.refreshAiList({}, () => !!this.view.aiList && !this.view.aiList.busy);
        return;
      }
      this.presentPractice(w);
      await this.refreshAiList({ error: { id: 'code', message: sanitizeLine(w.message) || 'The code was not accepted.' } });
      return;
    }
    let r: RunResult;
    try { r = await this.cli(this.requireBin(), ['ai', 'code', code.trim(), '--json'], { timeoutMs: this.policy.signIn.timeoutMs }); }
    catch (e) { r = { code: 1, stdout: String((e as Error)?.message ?? e) }; }
    const next = r.code === 0 ? aiListFromJson(r.stdout) : null;
    if (next) { this.view.aiList = next; this.changed(); return; }
    await this.refreshAiList({ error: { id: 'code', message: desktopHow(sanitizeLine(r.stdout.split(/\r?\n/).filter(Boolean).pop() ?? '')).how || 'The code was not accepted.' } });
  }

  /** What the last applied code gave (DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK) — kept across later list reads. */
  private codeApplied: CodeApplied | null = null;
  private practiceCode?: string;

  private presentPractice(result: Awaited<ReturnType<NonNullable<SetupDeps['redeemCode']>>>): void {
    if (result.ok) this.practiceCode = result.practice?.code;
    if (!result.practice) return;
    const { code } = result.practice;
    if (result.ok) {
      this.deps.showPractice?.(code, { left: result.badge?.left, pending: result.practice.pending });
    } else if (result.incomplete?.length) {
      this.deps.showPractice?.(code, { failure: { reason: sanitizeLine(result.message), incomplete: result.incomplete } });
    }
  }

  practiceDisconnected(code: string): void {
    if (code !== this.practiceCode || !this.view.aiList) return;
    this.practiceCode = undefined;
    this.codeApplied = null;
    const list = this.view.aiList;
    delete list.codeApplied;
    list.code = { connected: false, where: '' };
    this.changed();
    this.codeRefresh = this.refreshAiList();
  }
  /** The background list read after an applied code (scenes wait on it). */
  codeRefresh: Promise<void> = Promise.resolve();

  /** [Continue] — with any number found. */
  answerAiContinue(): void {
    const list = this.view.aiList;
    if (list?.busy) {
      // A sign-in that waits is left behind; a key or code check still has to answer first.
      if (!list.busySignIn) return;
      this.answerAiCancel();
    }
    this.aiContinue?.();
  }

  private async signInOnce(argsOverride?: readonly string[]): Promise<SignInOutcome> {
    const bin = this.requireBin();
    this.view.signIn = { lines: [], openedInPane: false, browserTarget: this.browserTarget(), ...(this.deps.platform === 'win32' && this.deps.signInArgs && !argsOverride ? { canCancelMenu: true } : {}) };
    this.changed();
    let result: SignInOutcome = null;
    let cancelled = false;
    const proc = this.deps.spawnSignIn(bin, argsOverride ?? this.deps.signInArgs ?? this.policy.signIn.args, (raw) => {
      if (cancelled || result || this.disposed) return;
      const e = parseSignInLine(raw);
      if (!e) return;
      const view = this.view.signIn!;
      switch (e.t) {
        case 'line': {
          // The CLI emits the device instructions as separate, already-sanitized lines.
          // Only accept OpenAI's exact device endpoint, never an arbitrary URL from output.
          if (this.deps.platform === 'win32') {
            // The desktop supplies its own localized next step instead of the terminal instruction.
            if (/\b(?:eln|elanous)\s+onboarding\s+sign-in\b/.test(e.text)) break;
            const urlMatch = /^\s*1\) Open in any browser:\s*(\S+)\s*$/.exec(e.text);
            if (urlMatch) {
              view.deviceCode = undefined;
              view.deviceUrl = undefined;
              try {
                const url = new URL(urlMatch[1]!);
                if (url.protocol === 'https:' && url.hostname === 'auth.openai.com' && !url.port && !url.username && !url.password && url.pathname === '/codex/device') {
                  view.deviceUrl = 'https://auth.openai.com/codex/device';
                  view.openedExternally = true;
                  this.deps.openInPane(view.deviceUrl);
                  this.signInPageHandedOver(view.deviceUrl);
                }
              } catch { /* malformed output is not a link */ }
              break;
            }
            const codeMatch = /^\s*2\) Enter the code:\s*([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})?)\s*$/.exec(e.text);
            if (codeMatch) {
              if (view.deviceUrl) view.deviceCode = codeMatch[1];
              break; // A device code is transient and must not enter the setup log.
            }
          }
          this.addLog(e.text);
          view.lines = [...view.lines, sanitizeLogLine(e.text)].slice(-6);
          break;
        }
        case 'brain':
          if (e.usable) this.addLog('[setup] a brain is already set');
          break;
        case 'open-url':
          this.addLog('[setup] sign-in page requested');
          if (this.deps.platform === 'win32') view.openedExternally = true;
          else view.openedInPane = true;
          this.deps.openInPane(e.url);
          this.signInPageHandedOver(e.url);
          break;
        case 'page-opened':
          this.addLog('[setup] sign-in page opened in the browser');
          view.openedExternally = true;
          this.signInPageHandedOver(e.url);
          break;
        case 'page-by-program': {
          this.aiPageByProgram = true;
          const row = this.view.aiList;
          if (row?.busySignIn === 'no-page') { row.busySignIn = 'browser'; row.busyNote = AI_BUSY_NOTE['sign-in-look']; }
          break;
        }
        case 'done':
          delete view.canCancel;
          result = { ok: e.ok, ...(e.vendor ? { vendor: e.vendor } : {}), ...(e.model ? { model: e.model } : {}), ...(e.reason ? { reason: e.reason } : {}), already: e.reason === 'already-set' };
          proc.stop();
          break;
        default:
          view.question = e;
          // No page can come before this question is answered, so that is what the row says.
          if (this.view.aiList?.busySignIn && this.view.aiList.busySignIn !== 'browser') { this.view.aiList.busySignIn = 'starting'; this.view.aiList.busyNote = AI_BUSY_NOTE['sign-in-question']; }
          if (e.t === 'confirm') view.context = confirmContext(e.question, view.lines);
          else delete view.context;
          if (e.t === 'choose') this.addLog(`[setup] sign-in options: ${e.options.map((o) => o.vendor).join(', ')}`);
          break;
      }
      this.changed();
    });
    this.signIn = proc;
    // Keep the same brain step (including an early run) waiting for the next CLI choice.
    if (this.deps.platform === 'win32' || argsOverride) {
      // Provider rows start directly. Their caller refreshes the list after the process stops.
      // A row's wait can be ended on every system (its [Cancel], [Continue], another row); the sign-in card's own [Cancel] stays Windows only.
      this.cancelSignIn = () => {
        cancelled = true;
        this.cancelSignIn = undefined;
        this.signIn = null;
        delete this.view.signIn;
        proc.stop();
        this.addLog('[setup] sign-in cancelled');
        if (argsOverride) this.changed();
        else this.set('brain', { status: 'pending', detail: undefined });
      };
      if (argsOverride && this.deps.platform === 'win32') {
        this.view.signIn.canCancel = true;
        this.changed();
      }
    }
    await proc.done;
    this.cancelSignIn = undefined;
    if (cancelled && !argsOverride && !this.disposed && !this.codeOutcome) {
      if (this.deps.signInArgs) return { ok: true, menuCancelled: true };
      return this.signInOnce();
    }
    if (this.codeOutcome) result = this.codeOutcome;
    this.signIn = null;
    delete this.view.signIn;
    this.changed();
    return result;
  }
}

type SignInOutcome = { ok: boolean; vendor?: string; model?: string; reason?: string; already?: boolean; viaCode?: boolean; line?: string; menuCancelled?: boolean } | null;

export class StoppedByPerson extends Error {}
class ModeSwitchRetry extends Error {}

/** Windows has to restart (WSL): not a failure. The kit's resume task continues after sign-in. */
export class RestartPending extends Error {}

/** The kit stopped on something only the person (or their IT team) can change — its check names it (`blocked`). Not retried by
 *  itself; the screen shows what · where · how and «Check again» (the kit step's retry). */
export class BlockedOutside extends Error {}
/** The service starts and ends again; it was started several times already. */
class ServiceEnded extends Error {}
/** The person signed in with another account in the middle of a step: the step starts over with it. */
class AccountSwitched extends Error {}
const OWNER_LATER: readonly string[] = ['BACKUP_OWNER_UNKNOWN', 'BACKUP_COMPANY_CHOICE_REQUIRED'];
const PERSON_ANSWERS: readonly string[] = [...OWNER_LATER, 'POLICY_CONSENT_REQUIRED', 'DEVICE_WAITING', 'DEVICE_REFUSED', 'DEVICE_LIMIT', 'BACKUP_RECOVERY_KEY_INVALID', 'BACKUP_RECOVERY_KEY_MISMATCH', 'BACKUP_NOT_FOUND', 'BACKUP_IMPORT_CONFLICT'];

/** Which recovery key this is, without the key: the same after every backup (the number of the backup and the checksum
 *  at the end change, the keys do not). null = a shape this app does not know, so the person is asked. */
export function recoveryFingerprint(text: string): string | null {
  const [id, backupNumber, ...rest] = text.split('.');
  if (!id?.startsWith('ELN1-') || !/^\d+$/.test(backupNumber ?? '') || rest.length !== 5 || rest.some((part) => !part)) return null;
  return createHash('sha256').update([id, ...rest.slice(0, 4)].join('.')).digest('hex');
}

/** Another piece of the same shape (the ELN1- mark, dashes and dots stay), so the right one does not stand out. */
function lookalike(text: string): string {
  const hex = /^(ELN1-)?[0-9a-f-]+$/.test(text), mark = text.startsWith('ELN1-') ? 'ELN1-' : '';
  const letters = hex ? '0123456789abcdef' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return mark + [...text.slice(mark.length)].map((c) => (/[\w]/.test(c) ? letters[randomInt(letters.length)] : c)).join('');
}

function memberIssueReason(code: string | undefined): MemberIssueReason {
  switch (code) {
    case 'BACKUP_OFFLINE': return 'offline';
    case 'BACKUP_NO_ANSWER': return 'slow';
    case 'BACKUP_SESSION_EXPIRED': case 'BACKUP_SESSION_INVALID': case 'BACKUP_SESSION_MISSING': return 'expired';
    case 'BACKUP_OWNER_MISMATCH': return 'other-account';
    case 'BACKUP_COMPANY_ACCOUNT_REQUIRED': return 'company-account';
    case 'BACKUP_COMPANY_VAULT': return 'company-vault';
    case 'BACKUP_PLAN_REQUIRED': return 'plan';
    case 'BACKUP_APP_UPDATE_REQUIRED': return 'update';
    case 'BACKUP_TOO_LARGE': return 'too-large';
    case 'BACKUP_COMPANY_UNKNOWN': return 'company-unknown';
    case 'BACKUP_FULL': return 'full';
    case 'BACKUP_NEWER_REMOTE': return 'newer';
    case 'BACKUP_EMPTY': return 'nothing';
    case 'DEVICE_WAITING': return 'device-waiting';
    case 'DEVICE_REFUSED': return 'device-refused';
    case 'DEVICE_LIMIT': return 'device-limit';
    case 'DEVICE_CLOCK': return 'device-clock';
    // This computer's own files, not the server.
    case 'BACKUP_OWNER_UNREADABLE': case 'BACKUP_PRIVATE_FILE_REQUIRED': case 'BACKUP_IDENTITY_INVALID': case 'BACKUP_DPAPI_DECRYPT_FAILED': case 'BACKUP_SESSION_NOT_SAVED': return 'local';
    default: return 'server';
  }
}

/** The kit's check as the page shows it: the same sanitizer as the log for its words (a row is the kit's own text). */
function shownEnvCheck(check: KitEnvCheck): KitEnvCheck {
  return {
    checkedAt: check.checkedAt,
    rows: check.rows.map((row) => ({ ...row, text: sanitizeLogLine(row.text) })),
    blocked: [...check.blocked],
    it: check.it.map(sanitizeLogLine),
  };
}

/**
 * DESKTOP-UPDATE-CHECK-BEFORE-SETUP: a step is really working (installing, copying, uploading …), so an app restart would
 * cut it off. A step that only waits for the person's answer, a failed one or «Checking this computer…» does not count.
 */
export function setupStepRunning(v: SetupView): boolean {
  const asking: Partial<Record<StepId, boolean>> = {
    account: !!v.account, keys: !!v.keysDialog, restore: !!v.memberIssue || !!v.joined || !!v.vaultOwner || (!!v.restore && !v.restore.busy), vault: !!v.memberIssue || !!v.joined || !!v.vaultOwner || (!!v.restore && !v.restore.busy) || !!v.vault,
    backup: (!!v.policyConsent && !v.policyConsent.busy) || !!v.memberIssue || !!v.vaultOwner || !!v.account || (!!v.backup && v.backup.phase !== 'working'), wsl: !!v.wsl && !v.wsl.busy,
    // the list or a sign-in question is up; reading `eln ai`, a sign-in check or the restart after Continue is work
    brain: !!v.aiList || !!v.signIn?.question,
  };
  return !!v.preparingTools || !!v.aiList?.busy || !!v.code?.busy || v.steps.some((s) => s.status === 'running' && !asking[s.id]);
}

// ── page → shell actions (setup.html sends window.open('elanous-setup://<action>?…')) ─

export type SetupAction =
  | { action: 'ready' }
  | { action: 'service-problem' }
  | { action: 'update-install' }
  | { action: 'account-back' }
  | { action: 'continue-native' }
  | { action: 'retry'; step: StepId }
  | { action: 'keys'; yes: boolean }
  | { action: 'answer'; id: string; answer: unknown }
  | { action: 'log' }
  | { action: 'repair-kit'; step: StepId }
  | { action: 'restart' }
  | { action: 'account'; yes: boolean }
  | { action: 'recovery-key'; key: string | null }
  | { action: 'backup'; answer: 'yes' | 'no' | 'saved' }
  | { action: 'member-issue'; retry: boolean }
  | { action: 'policy-consent'; answer: 'agree' | 'later' | 'read' }
  | { action: 'recovery-check'; choices: [number, number] | null }
  | { action: 'recovery-copy' | 'recovery-save' }
  | { action: 'vault-owner'; answer: string | null }
  | { action: 'vault' }
  | { action: 'code'; code: string }
  | { action: 'ai'; op: 'signin' | 'key' | 'code' | 'continue' | 'tool'; id?: string; value?: string; second?: string }
  | { action: 'wsl'; op: 'recheck' | 'native' | 'add' | 'update' | 'close' }
  | { action: 'ai'; op: 'cancel' | 'code-confirm' | 'code-cancel' | 'open-page' }
  | { action: 'onboarding-fix'; side: 'native' | 'wsl'; id: string }
  | { action: 'onboarding-recheck' };

const STEP_IDS: readonly StepId[] = ['account', 'wsl', 'install', 'kit', 'keys', 'restore', 'vault', 'register', 'health', 'brain', 'backup', 'open'];

/** Parse one action URL; anything else (another scheme, an unknown action, a malformed answer) is null. */
export function parseSetupAction(target: string): SetupAction | null {
  let url: URL;
  try { url = new URL(target); } catch { return null; }
  if (url.protocol !== 'elanous-setup:') return null;
  const action = url.hostname || url.pathname.replace(/^\/+/, '');
  const q = url.searchParams;
  switch (action) {
    case 'ready': case 'update-install': case 'continue-native': case 'log': case 'service-problem': case 'restart': case 'recovery-copy': case 'recovery-save': return { action };
    case 'vault': return q.get('answer') === 'continue' ? { action } : null;
    case 'repair-kit': {
      // DOCTOR-REMEDY-CATALOG: pick a repair kit file (.elanous-kit), verify it, then run the failed step again
      const step = q.get('step') as StepId | null;
      return step && STEP_IDS.includes(step) ? { action, step } : null;
    }
    case 'retry': {
      const step = q.get('step') as StepId | null;
      return step && STEP_IDS.includes(step) ? { action, step } : null;
    }
    case 'account-back': return { action };
    case 'member-issue': {
      const answer: string | null = q.get('answer');
      return answer === 'retry' || answer === 'open' ? { action, retry: answer === 'retry' } : null;
    }
    case 'policy-consent': {
      const answer = q.get('answer');
      return answer === 'agree' || answer === 'later' || answer === 'read' ? { action, answer } : null;
    }
    case 'vault-owner': {
      const a = q.get('answer');
      if (a === 'later') return { action, answer: null };
      return a === 'personal' || (a !== null && /^company:[\w.-]{1,200}$/.test(a)) ? { action, answer: a } : null;
    }
    case 'recovery-check': {
      if (q.get('back') === '1') return { action, choices: null };
      const first: string | null = q.get('first');
      const second: string | null = q.get('second');
      if (first === null || second === null || !/^\d+$/.test(first) || !/^\d+$/.test(second)) return null;
      return { action, choices: [Number(first), Number(second)] };
    }
    case 'keys': case 'account': {
      const a = q.get('answer');
      return a === 'yes' || a === 'no' ? { action, yes: a === 'yes' } : null;
    }
    case 'recovery-key': {
      if (q.get('skip') === '1') return { action, key: null };
      const key = q.get('key');
      return key && key.length <= 400 ? { action, key } : null;
    }
    case 'code': {
      const code = q.get('value')?.trim();
      return code && code.length <= 400 ? { action, code } : null;
    }
    case 'backup': {
      const a = q.get('answer');
      return a === 'yes' || a === 'no' || a === 'saved' ? { action, answer: a } : null;
    }
    case 'ai': {
      const op = q.get('op');
      const id = q.get('id') ?? undefined;
      const value = q.get('value') ?? undefined;
      const second = q.get('second');
      if (second !== null && second !== 'replace' && second !== 'beside' && !/^[A-Z][A-Z0-9_]{0,127}$/.test(second)) return null;
      if (op === 'continue') return { action, op };
      if (op === 'cancel' || op === 'code-confirm' || op === 'code-cancel' || op === 'open-page') return { action, op };
      if ((op === 'signin' || op === 'key') && (!id || !/^[a-z0-9-]{1,32}$/.test(id))) return null;
      if (op === 'tool' && (value === 'on' || value === 'off' || value === 'no') && (!id || ['claude', 'codex', 'agy', 'grok'].includes(id))) return { action, op, value, ...(id ? { id } : {}) };
      if (op === 'signin') return { action, op, id: id! };
      if ((op === 'key' || op === 'code') && value && value.length <= 400) return op === 'key' ? { action, op, id: id!, value, ...(second ? { second } : {}) } : { action, op, value };
      return null;
    }
    case 'wsl': {
      const op = q.get('op');
      return op === 'native' || op === 'recheck' || op === 'add' || op === 'update' || op === 'close' ? { action, op } : null;
    }
    case 'onboarding-fix': {
      const side = q.get('side');
      const id = q.get('id');
      return (side === 'native' || side === 'wsl') && id && /^[\w.:-]{1,80}$/.test(id) ? { action, side, id } : null;
    }
    case 'onboarding-recheck': return { action };
    case 'answer': {
      const id = q.get('id');
      const raw = q.get('answer');
      if (id === 'cancel-signin' && raw === 'null') return { action, id, answer: null };
      if (!id || !/^q\d{1,6}$/.test(id) || raw === null) return null;
      try { return { action, id, answer: JSON.parse(raw) as unknown }; } catch { return null; }
    }
    default: return null;
  }
}
