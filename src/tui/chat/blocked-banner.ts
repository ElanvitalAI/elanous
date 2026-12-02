// ELN-BLOCKED-BANNER-STALE (16:47 OP incident: «⏸ Blocked … a person is needed» remained on screen right after
// RunShell re-verification succeeded) — tracks the active needs-person blocked banner and decides on each subsequent
// turn end whether the same cause was resolved (auto-clear banner + unblock) or re-verification failed (keep banner,
// never record as a successful turn).
import type { BlockReason, HandCause } from '../../agent-events/protocol.js';
import type { PlanTurnOutcome } from '../../code-edit/plan-outcome.js';

export interface BlockedBannerToolRow {
  readonly role: string;
  readonly toolName?: string;
  readonly toolArgs?: unknown;
  readonly toolResult?: unknown;
}

export interface ActiveBlockedBanner {
  readonly reasonCode: BlockReason;
  readonly detail: string;
  readonly reasonText: string;
  readonly cause?: HandCause;
  readonly bannerLine: string;
  readonly causeTools: readonly string[];
  readonly causeKey: string;
  /** Fingerprint of the actual failed call, when the blocking turn supplied unambiguous evidence. */
  readonly failedCall?: string;
  /** Distinct failed-call fingerprints when the blocking turn had cause-group failures but ambiguous identity. */
  readonly ambiguousCalls?: readonly string[];
}

function callFingerprint(row: BlockedBannerToolRow): string | undefined {
  if (!row.toolName || row.toolArgs == null) return undefined;
  const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)])) : value;
  try { return `${canonicalBlockedToolGroup(row.toolName)}:${JSON.stringify(stable(row.toolArgs))}`; } catch { return undefined; }
}

export type BlockedBannerTurnVerdict =
  | {
      readonly action: 'clear';
      readonly reason: string;
      readonly turnSucceeded: true;
      readonly causeKey: string;
      readonly resolvedTools: readonly string[];
    }
  | {
      readonly action: 'keep';
      readonly reason:
        | 'turn-failed'
        | 'plan-still-blocked'
        | 'cause-reverify-failed'
        | 'tool-reverify-failed'
        | 'reply-asks-human'
        | 'different-or-unverified-cause'
        | 'cause-unverified';
      readonly turnSucceeded: false;
      readonly causeKey: string;
      readonly failedGroups: readonly string[];
    };

const SHELL_TOOL_NAMES = new Set(['runshell', 'run_shell', 'shell', 'bash', 'exec']);
const FILE_WRITE_TOOL_NAMES = new Set([
  'write', 'edit', 'write_file', 'edit_file', 'multiedit', 'apply_patch', 'applypatch',
]);

const KNOWN_CAUSE_TOOL_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly group: string }> = [
  { pattern: /\b(?:runshell|run_shell|bash|shell|exec)\b/iu, group: 'shell' },
  { pattern: /\b(?:write_file|edit_file|apply_patch|applypatch|multiedit|file[\s_-]?write)\b/iu, group: 'file-write' },
  { pattern: /\b(?:read_file|readfile)\b/iu, group: 'readfile' },
  { pattern: /\b(?:msg_post|msgpost|msg_send|msgsend|send_message)\b/iu, group: 'msgpost' },
  { pattern: /\b(?:web_fetch|webfetch)\b/iu, group: 'webfetch' },
];

/** True when a TUI notice row is a «⏸ … a person is needed» blocked banner. */
export function isBlockedPersonNotice(line: string): boolean {
  const text = line.trim();
  return text.startsWith('⏸') && /\ba person is needed\b/iu.test(text);
}

/** Canonical cause group for a tool name (RunShell / Bash / exec → 'shell', file editors → 'file-write'). */
export function canonicalBlockedToolGroup(toolName: string): string {
  const name = toolName.trim().toLowerCase();
  if (SHELL_TOOL_NAMES.has(name)) return 'shell';
  if (FILE_WRITE_TOOL_NAMES.has(name)) return 'file-write';
  return name;
}

/** Extract canonical tool groups named in a blocked reason text (e.g. «RunShell 재검증 실패» → ['shell']). */
export function extractBlockedCauseTools(text: string): string[] {
  const groups = new Set<string>();
  for (const entry of KNOWN_CAUSE_TOOL_PATTERNS) {
    if (entry.pattern.test(text)) groups.add(entry.group);
  }
  return [...groups].sort();
}

function normalizeReasonToken(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64);
}

/** Deterministic cause key used to match same-cause vs distinct-cause blocked banners. */
export function blockedCauseKey(input: {
  readonly detail?: string;
  readonly reasonText?: string;
  readonly cause?: string;
}): string {
  const cause = input.cause?.trim();
  if (cause) return `cause:${normalizeReasonToken(cause)}`;
  const reasonText = input.reasonText?.trim() ?? '';
  const tools = extractBlockedCauseTools(reasonText);
  if (tools.length > 0) return `tools:${tools.join('+')}`;
  const detail = input.detail?.trim();
  if (detail === 'plan-limit' || detail === 'seat-cap-limit') return `detail:${detail}`;
  const norm = normalizeReasonToken(reasonText);
  if (norm) return `reason:${norm}`;
  return `detail:${normalizeReasonToken(detail ?? 'blocked') || 'blocked'}`;
}

/** Extract the cause key from a rendered «⏸ … a person is needed» notice row, or null for non-blocked rows. */
export function blockedNoticeCauseKey(line: string): string | null {
  if (!isBlockedPersonNotice(line)) return null;
  const text = line.trim();
  if (/^⏸\s*Plan still has open steps\b/iu.test(text)) return 'detail:plan-limit';
  if (/^⏸\s*Seat turn cap reached\b/iu.test(text)) return 'detail:seat-cap-limit';
  const match = /^⏸\s*Blocked:\s*(.+?)\s*(?:—|--|-)\s*a person is needed\b/iu.exec(text);
  if (match?.[1]) return blockedCauseKey({ reasonText: match[1] });
  return blockedCauseKey({ reasonText: text });
}

export function createActiveBlockedBanner(input: {
  readonly reasonCode: BlockReason;
  readonly detail: string;
  readonly reasonText: string;
  readonly cause?: HandCause;
  readonly bannerLine: string;
  readonly rows?: ReadonlyArray<BlockedBannerToolRow>;
  readonly toolSucceeded?: (result: unknown) => boolean;
}): ActiveBlockedBanner {
  const causeTools = extractBlockedCauseTools(input.reasonText);
  const failures = (input.rows ?? []).filter((row) => row.role === 'tool' && row.toolName && causeTools.includes(canonicalBlockedToolGroup(row.toolName)) && input.toolSucceeded && !input.toolSucceeded(row.toolResult));
  const fingerprints = [...new Set(failures.map(callFingerprint).filter((v): v is string => v !== undefined))];
  const failedCall = failures.length > 0 && failures.every((row) => callFingerprint(row) !== undefined) && fingerprints.length === 1 ? fingerprints[0] : undefined;
  const ambiguousCalls = fingerprints.length > 1 ? fingerprints : undefined;
  return {
    ...(failedCall ? { failedCall } : {}),
    ...(ambiguousCalls ? { ambiguousCalls } : {}),
    reasonCode: input.reasonCode,
    detail: input.detail,
    reasonText: input.reasonText,
    ...(input.cause ? { cause: input.cause } : {}),
    bannerLine: input.bannerLine,
    causeTools,
    causeKey: blockedCauseKey({ detail: input.detail, reasonText: input.reasonText, cause: input.cause }),
  };
}

export interface TurnToolOutcomeSummary {
  readonly failedGroups: readonly string[];
  readonly succeededGroups: readonly string[];
  readonly hasAnyFailure: boolean;
}

/**
 * Summarize per-tool-group outcomes in execution order. A failure in a tool group stays unresolved unless a
 * later call in the same canonical group succeeds in the same turn.
 */
export function summarizeTurnToolOutcomes(
  rows: ReadonlyArray<BlockedBannerToolRow> | undefined,
  succeeded: (result: unknown) => boolean,
): TurnToolOutcomeSummary {
  const unresolvedFailures = new Set<string>();
  const latestSucceeded = new Set<string>();
  for (const row of rows ?? []) {
    if (row.role !== 'tool' || !row.toolName) continue;
    const group = canonicalBlockedToolGroup(row.toolName);
    if (!group) continue;
    if (succeeded(row.toolResult)) {
      unresolvedFailures.delete(group);
      latestSucceeded.add(group);
    } else {
      latestSucceeded.delete(group);
      unresolvedFailures.add(group);
    }
  }
  return {
    failedGroups: [...unresolvedFailures].sort(),
    succeededGroups: [...latestSucceeded].sort(),
    hasAnyFailure: unresolvedFailures.size > 0,
  };
}

/**
 * Decide at the end of a turn whether an active «⏸ Blocked … a person is needed» banner should be auto-cleared
 * or kept. Re-verification failures are checked first (fail-closed) so a failing turn is never misrecorded as
 * a resolution.
 */
export function evaluateBlockedBannerTurn(input: {
  readonly active: ActiveBlockedBanner;
  readonly failed: boolean;
  readonly planKind: PlanTurnOutcome['kind'];
  readonly goalComplete?: boolean;
  readonly rows?: ReadonlyArray<BlockedBannerToolRow>;
  readonly toolSucceeded: (result: unknown) => boolean;
  readonly replyAsksHuman: boolean;
  readonly madeProgress: boolean;
}): BlockedBannerTurnVerdict {
  const { active } = input;
  if (input.failed) {
    return { action: 'keep', reason: 'turn-failed', turnSucceeded: false, causeKey: active.causeKey, failedGroups: [] };
  }
  if (input.planKind === 'blocked') {
    return { action: 'keep', reason: 'plan-still-blocked', turnSucceeded: false, causeKey: active.causeKey, failedGroups: [] };
  }
  const outcomes = summarizeTurnToolOutcomes(input.rows, input.toolSucceeded);
  const causeFailed = active.causeTools.filter((group) => outcomes.failedGroups.includes(group));
  if (causeFailed.length > 0) {
    return { action: 'keep', reason: 'cause-reverify-failed', turnSucceeded: false, causeKey: active.causeKey, failedGroups: causeFailed };
  }
  if (active.causeTools.length === 0 && outcomes.hasAnyFailure) {
    return { action: 'keep', reason: 'tool-reverify-failed', turnSucceeded: false, causeKey: active.causeKey, failedGroups: outcomes.failedGroups };
  }
  if (active.causeTools.length > 0 && active.failedCall) {
    // Strongest evidence: the blocking turn pinned the exact failed call — only that call's own success
    // resolves the banner (a completed plan or an unrelated call never clears it).
    const matchingRows = (input.rows ?? []).filter((row) => row.role === 'tool' && callFingerprint(row) === active.failedCall);
    const lastMatch = matchingRows.at(-1);
    if (lastMatch && input.toolSucceeded(lastMatch.toolResult)) {
      return { action: 'clear', reason: 'same-cause-reverify-succeeded', turnSucceeded: true, causeKey: active.causeKey, resolvedTools: [canonicalBlockedToolGroup(lastMatch.toolName!)] };
    }
    return { action: 'keep', reason: 'different-or-unverified-cause', turnSucceeded: false, causeKey: active.causeKey, failedGroups: [] };
  }
  if (active.causeTools.length > 0 && active.ambiguousCalls) {
    // Ambiguous identity: every distinct failed call of the cause group must succeed — fail-closed on partial evidence.
    const distinctSuccess = new Set((input.rows ?? []).filter((row) => row.role === 'tool' && input.toolSucceeded(row.toolResult)).map(callFingerprint).filter((v): v is string => v !== undefined));
    if ([...active.ambiguousCalls].every((fp) => distinctSuccess.has(fp))) {
      return { action: 'clear', reason: 'same-cause-reverify-succeeded', turnSucceeded: true, causeKey: active.causeKey, resolvedTools: outcomes.succeededGroups };
    }
    return { action: 'keep', reason: 'different-or-unverified-cause', turnSucceeded: false, causeKey: active.causeKey, failedGroups: [] };
  }
  if (active.causeTools.length > 0) {
    // Banner pinned only a tool group (the blocking turn supplied no per-call rows) — a recovered call in the
    // same group re-verifies the same cause (the 16:47 incident: RunShell re-verify passed after the banner).
    const causeSucceeded = active.causeTools.filter((group) => outcomes.succeededGroups.includes(group));
    if (causeSucceeded.length > 0) {
      return { action: 'clear', reason: 'same-cause-reverify-succeeded', turnSucceeded: true, causeKey: active.causeKey, resolvedTools: causeSucceeded };
    }
  }
  if (input.goalComplete) {
    return { action: 'clear', reason: 'goal-completed', turnSucceeded: true, causeKey: active.causeKey, resolvedTools: outcomes.succeededGroups };
  }
  // Banners that pinned cause evidence (group or per-call) clear only through re-verification above — a bare
  // successful plan must not erase them. Evidence-free banners (no tool named in the reason) fall back to plan signals.
  if (active.causeTools.length === 0 && (input.planKind === 'done' || input.planKind === 'continue' || input.planKind === 'waiting')) {
    return { action: 'clear', reason: `plan-${input.planKind}`, turnSucceeded: true, causeKey: active.causeKey, resolvedTools: outcomes.succeededGroups };
  }
  if (input.replyAsksHuman) {
    return { action: 'keep', reason: 'reply-asks-human', turnSucceeded: false, causeKey: active.causeKey, failedGroups: [] };
  }
  if ((active.detail === 'plan-limit' || active.detail === 'seat-cap-limit') && (input.madeProgress || outcomes.succeededGroups.length > 0)) {
    return { action: 'clear', reason: 'cap-turn-progressed', turnSucceeded: true, causeKey: active.causeKey, resolvedTools: outcomes.succeededGroups };
  }
  return { action: 'keep', reason: 'cause-unverified', turnSucceeded: false, causeKey: active.causeKey, failedGroups: [] };
}
