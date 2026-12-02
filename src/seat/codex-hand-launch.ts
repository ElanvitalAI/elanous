// HAND-SPAWN-CODEX-PERMISSION (0.4.5 P0 OP) — single contract for launching codex hand seats:
//   - Validates that a codex hand declares a safe seat profile AND that the profile table exists
//     in the single active codex config.toml (`$CODEX_HOME/config.toml` when CODEX_HOME is set, else `~/.codex/config.toml`)
//     parsed via Bun.TOML.parse (fail-closed — zero silently dead hands).
//   - Assembles launch argv carrying BOTH the verified seat profile (`-p <profile>`) AND the
//     permitted sandbox mode (`-s danger-full-access`).
//   - Observes first-turn `eln work next` completion via `<stateRoot>/steward/work-next.jsonl` + ELS pane read/status
//     and verifies `rc === 0` with zero `Permission denied`.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pullLedgerPath } from '../steward/space/sources.js';

export const CODEX_HAND_SANDBOX = 'danger-full-access' as const;

const DEFAULT_READBACK_TIMEOUT_MS = 15_000; // not-policy: bounded readback wait ceiling · 출처: ELS seat-open readback waits for work-next.jsonl or early exit
const DEFAULT_READBACK_POLL_MS = 250; // not-policy: poll cadence between ELS read/status checks · 출처: interactive ELS poll granularity

const SAFE_PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PERMISSION_DENIED_RE = /permission\s+denied/i;

export function isSafeCodexProfileName(value: unknown): value is string {
  return typeof value === 'string' && SAFE_PROFILE_RE.test(value.trim());
}

/** Resolve the single active CODEX_HOME directory that `codex` itself reads (`$CODEX_HOME` if set, else `~/.codex`). */
export function resolveCodexHome(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const explicit = env.CODEX_HOME?.trim();
  return explicit ? explicit : join(home, '.codex');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Pure: parse TOML structurally and check that root `[profiles]` contains a table for `profile`. */
export function hasCodexProfileInToml(toml: string, profile: string): boolean {
  if (!isSafeCodexProfileName(profile)) return false;
  const trimmed = profile.trim();
  try {
    const parsed = Bun.TOML.parse(toml);
    if (!isPlainRecord(parsed)) return false;
    const profiles = parsed.profiles;
    if (!isPlainRecord(profiles)) return false;
    if (!Object.prototype.hasOwnProperty.call(profiles, trimmed)) return false;
    return isPlainRecord(profiles[trimmed]);
  } catch {
    return false;
  }
}

export type CodexProfileLookup =
  | { readonly found: true; readonly configPath: string }
  | { readonly found: false; readonly configPath: string };

/** Inspect the single active `$CODEX_HOME/config.toml` (no fallback to `~/.codex` when `CODEX_HOME` is set). */
export function findCodexProfile(
  profile: string,
  codexHome: string = resolveCodexHome(),
): CodexProfileLookup {
  const configPath = join(codexHome, 'config.toml');
  if (!existsSync(configPath)) return { found: false, configPath };
  try {
    const content = readFileSync(configPath, 'utf8');
    if (hasCodexProfileInToml(content, profile)) {
      return { found: true, configPath };
    }
  } catch {
    /* unreadable config fails closed */
  }
  return { found: false, configPath };
}

export interface BuildCodexHandLaunchOpts {
  readonly profile?: string;
  readonly codexHome?: string;
}

export type BuildCodexHandLaunchResult =
  | { readonly ok: true; readonly command: string[]; readonly profile: string; readonly sandbox: typeof CODEX_HAND_SANDBOX; readonly configPath: string }
  | { readonly ok: false; readonly error: string };

/**
 * Assemble the codex hand launch argv (`codex -p <profile> -s danger-full-access`).
 * Always fail-closed: refuses launch when profile is missing, unsafe, or absent from the active codex config.toml.
 */
export function buildCodexHandLaunchCommand(opts: BuildCodexHandLaunchOpts): BuildCodexHandLaunchResult {
  const rawProfile = opts.profile?.trim();
  if (!rawProfile) {
    return { ok: false, error: 'codex hand requires a declared seat profile (missing profile — refusing silent launch)' };
  }
  if (!isSafeCodexProfileName(rawProfile)) {
    return { ok: false, error: `invalid or unsafe codex profile name: ${JSON.stringify(opts.profile)}` };
  }

  const lookup = findCodexProfile(rawProfile, opts.codexHome ?? resolveCodexHome());
  if (!lookup.found) {
    return {
      ok: false,
      error: `codex profile "${rawProfile}" not found in codex config (${lookup.configPath}) — refusing launch`,
    };
  }

  return {
    ok: true,
    command: ['codex', '-p', rawProfile, '-s', CODEX_HAND_SANDBOX],
    profile: rawProfile,
    sandbox: CODEX_HAND_SANDBOX,
    configPath: lookup.configPath,
  };
}

export interface CodexFirstTurnReadbackInput {
  readonly seat: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type CodexFirstTurnReadbackVerdict =
  | { readonly ok: true; readonly rc: 0; readonly permissionDenied: false; readonly output: string }
  | { readonly ok: false; readonly rc: number | null; readonly permissionDenied: boolean; readonly reason: string; readonly output: string };

/** Verify first-turn `eln work next` readback from a newly launched codex hand (rc=0 and Permission denied=0). */
export function verifyCodexHandFirstTurnReadback(input: CodexFirstTurnReadbackInput): CodexFirstTurnReadbackVerdict {
  const output = [input.stdout, input.stderr].filter(Boolean).join('\n');
  const permissionDenied = PERMISSION_DENIED_RE.test(output);
  if (permissionDenied) {
    return {
      ok: false,
      rc: input.exitCode,
      permissionDenied: true,
      reason: `codex hand ${input.seat} first-turn readback hit Permission denied (rc=${input.exitCode ?? 'null'})`,
      output,
    };
  }
  if (input.exitCode !== 0) {
    return {
      ok: false,
      rc: input.exitCode,
      permissionDenied: false,
      reason: `codex hand ${input.seat} first-turn readback failed with rc=${input.exitCode ?? 'null'}`,
      output,
    };
  }
  return { ok: true, rc: 0, permissionDenied: false, output };
}

/** Map a `work-next.jsonl` row outcome to the actual `eln work next` exit code (`src/steward/space/work-next.ts`). */
export function workNextOutcomeExitCode(outcome: string): number {
  if (outcome === 'claimed') return 0;
  if (outcome === 'empty' || outcome === 'policy-restricted') return 3;
  if (outcome === 'wip' || outcome === 'wip-pr' || outcome === 'pr-done' || outcome === 'lost') return 4;
  return 1;
}

interface ObservedWorkNextRow {
  readonly outcome: string;
  readonly exitCode: number;
  readonly raw: string;
}

/** Read `<stateRoot>/steward/work-next.jsonl` for the latest completion row by `seat` at or after `openedAtMs`. */
export function readLatestWorkNextCompletion(
  ledgerPath: string,
  seat: string,
  openedAtMs: number,
): ObservedWorkNextRow | undefined {
  if (!existsSync(ledgerPath)) return undefined;
  let text: string;
  try {
    text = readFileSync(ledgerPath, 'utf8');
  } catch {
    return undefined;
  }
  const wantSeat = seat.toUpperCase();
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim();
    if (!line || !line.includes(wantSeat)) continue;
    try {
      const row = JSON.parse(line) as { seat?: unknown; at?: unknown; outcome?: unknown; exitCode?: unknown };
      if (typeof row.seat !== 'string' || row.seat.toUpperCase() !== wantSeat) continue;
      const atMs = typeof row.at === 'string' ? Date.parse(row.at) : Number.NaN;
      if (!Number.isFinite(atMs) || atMs < openedAtMs) continue;
      if (typeof row.outcome !== 'string' || row.outcome === 'auto-park') continue;
      const exitCode = typeof row.exitCode === 'number' && Number.isInteger(row.exitCode)
        ? row.exitCode
        : workNextOutcomeExitCode(row.outcome);
      return { outcome: row.outcome, exitCode, raw: line };
    } catch {
      continue;
    }
  }
  return undefined;
}

function isPaneExitedStatus(message: string): { readonly exited: boolean; readonly exitCode: number | null } {
  try {
    const parsed = JSON.parse(message) as { state?: unknown; exited?: unknown; alive?: unknown; exitCode?: unknown };
    const exited = parsed.state === 'exited' || parsed.exited === true || parsed.alive === false;
    const exitCode = typeof parsed.exitCode === 'number' && Number.isInteger(parsed.exitCode) ? parsed.exitCode : null;
    return { exited, exitCode };
  } catch {
    return { exited: false, exitCode: null };
  }
}

export interface WaitForCodexFirstTurnReadbackOpts {
  readonly seat: string;
  readonly pane: string;
  readonly stateRoot: string;
  readonly openedAtMs: number;
  readonly request: (r: { readonly op: 'read'; readonly pane: string } | { readonly op: 'status'; readonly pane: string }) =>
    Promise<{ readonly exitCode: number; readonly message: string }>;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Poll ELS pane read/status together with `<stateRoot>/steward/work-next.jsonl` until either:
 *   - `Permission denied` appears on the pane (immediate failure),
 *   - a real `eln work next` completion row for `seat` at/after `openedAtMs` is recorded (returns its actual exit code),
 *   - the pane exits before first-turn completion (immediate failure), or
 *   - the readback timeout expires (returns `exitCode: null` — never mistakes an empty/booting screen for `rc=0`).
 */
export async function waitForCodexHandFirstTurnReadback(
  opts: WaitForCodexFirstTurnReadbackOpts,
): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_READBACK_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? DEFAULT_READBACK_POLL_MS;
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const ledgerPath = pullLedgerPath(opts.stateRoot);
  const deadline = now() + timeoutMs;
  let lastScreen = '';

  while (true) {
    const screenReply = await opts.request({ op: 'read', pane: opts.pane });
    if (screenReply.exitCode !== 0) {
      return { exitCode: screenReply.exitCode, stdout: lastScreen, stderr: screenReply.message };
    }
    lastScreen = screenReply.message;
    if (PERMISSION_DENIED_RE.test(lastScreen)) {
      return { exitCode: 126, stdout: lastScreen, stderr: 'Permission denied observed on codex pane' };
    }

    const observed = readLatestWorkNextCompletion(ledgerPath, opts.seat, opts.openedAtMs);
    if (observed) {
      return {
        exitCode: observed.exitCode,
        stdout: lastScreen ? `${lastScreen}\n${observed.raw}` : observed.raw,
        stderr: observed.exitCode === 0 ? '' : `eln work next outcome=${observed.outcome} (rc=${observed.exitCode})`,
      };
    }

    const statusReply = await opts.request({ op: 'status', pane: opts.pane });
    if (statusReply.exitCode !== 0) {
      return { exitCode: statusReply.exitCode, stdout: lastScreen, stderr: statusReply.message };
    }
    const status = isPaneExitedStatus(statusReply.message);
    if (status.exited) {
      return {
        exitCode: status.exitCode !== null && status.exitCode !== 0 ? status.exitCode : 1,
        stdout: lastScreen,
        stderr: `codex pane ${opts.pane} exited before first-turn eln work next completed (paneExitCode=${status.exitCode ?? 'unknown'})`,
      };
    }

    const remaining = deadline - now();
    if (remaining <= 0) {
      return {
        exitCode: null,
        stdout: lastScreen,
        stderr: `timed out after ${timeoutMs}ms waiting for first-turn eln work next completion for ${opts.seat}`,
      };
    }
    await sleep(Math.min(pollMs, remaining));
  }
}
