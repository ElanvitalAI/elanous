/**
 * TURN-PROGRESS-CAPSULE — single-line encapsulated turn progress for the main TUI screen.
 *
 * Contract:
 *   - While running (collapsed): 0 tool lines listed on the main screen; exactly 1 English status row
 *     (`<spinner> [Step n/m · ]Working on <task> (<elapsed> • esc to interrupt)`), fitted strictly to `columns` (<= 80 cols).
 *   - On delegation failure: status row stays alive and transitions to direct execution
 *     (`Delegation failed · continuing directly (<elapsed> • esc to interrupt)`).
 *   - On stop (`Esc`): clears live spinner / `↻ Continuing` banners and renders a calm 1-line stopped state (`⏹ Stopped (<elapsed>)`).
 *   - On completion (collapsed): <= 3 main-screen lines (concise summary + artifact paths once + compact detail hint);
 *     intermediate delegated incomplete replies, stacked `↻ Continuing` lines, and raw verification output stay folded.
 *   - On explicit detail request (`Ctrl+O` / expand toggle): unfolds per-call tool activity and folded verification lines.
 */

import { isContinueBanner } from './continue-banner.js';
import { classifyInterimReply } from './goal-interim.js';
import { fitLogLine } from './log-view.js';
import {
  toolActivityLines,
  updateToolActivity,
  type PublicToolActivity,
  type ToolActivityRow,
} from './tool-activity.js';
import { formatWorkingElapsed, workingRowLine } from './working-row.js';

export const TURN_PROGRESS_EXPAND_HINT = 'ctrl+o for details';
export const TURN_PROGRESS_DONE_GLYPH = '✓';
export const TURN_PROGRESS_STOPPED_GLYPH = '⏹';

const DELEGATION_TOOLS = new Set(['Agent', 'spawn_agent', 'Subagent', 'delegate']);

export function isDelegationTool(name: string | undefined): boolean {
  return DELEGATION_TOOLS.has((name ?? '').trim());
}

export interface TurnProgressStep {
  readonly current: number;
  readonly total: number;
}

export interface TurnProgressCapsuleState {
  readonly status: 'idle' | 'running' | 'completed' | 'stopped';
  readonly taskLabel: string;
  readonly startedAtMs: number;
  readonly endedAtMs?: number;
  readonly step?: TurnProgressStep;
  readonly delegationFailed: boolean;
  readonly toolRows: readonly ToolActivityRow[];
  readonly verificationBlocks: readonly string[];
  readonly continuationCount: number;
  readonly finalSummary?: string;
  readonly artifactPaths: readonly string[];
  readonly expanded: boolean;
}

export interface TurnProgressRenderOptions {
  readonly nowMs: number;
  readonly columns: number;
}

export interface FoldedMainScreenReply {
  readonly summary: string;
  readonly artifactPaths: readonly string[];
  readonly foldedVerification: readonly string[];
  readonly droppedContinueLines: number;
  readonly droppedDelegatedInterim: boolean;
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\x00-\x1f\x7f]/g;
const VERIFICATION_FENCE_RE = /```(?:python|py|bash|sh|shell|zsh|console|output)?\n([\s\S]*?)```/gi;
const ARTIFACT_PATH_RE = /(?:^|[\s(`'"[])((?:\/|~\/|\.{1,2}\/|[A-Za-z0-9_.-]+\/)[A-Za-z0-9_.+~/-]+\.(?:md|txt|json|jsonl|ya?ml|ts|tsx|js|mjs|py|sh|html|pdf|png|jpg|jpeg|svg|csv|tsv|log|raw))(?=$|[\s)`'"\].,;:])/g;

/** Normalize a turn request into a short, strictly-English label safe for an 80-col status line. */
export function sanitizeCapsuleTaskLabel(raw: string): string {
  const asciiOnly = raw
    .replace(ANSI_RE, '')
    .replace(CTRL_RE, ' ')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!asciiOnly) return 'request';
  const words = asciiOnly.split(' ').filter(w => !/^(?:Bearer|token|secret|key=)/i.test(w)).slice(0, 6);
  const compact = words.join(' ').trim();
  if (!compact) return 'request';
  return compact.length <= 24 ? compact : `${compact.slice(0, 23)}…`;
}

/** Extract unique artifact file paths from reply text in first-seen order. */
export function extractArtifactPaths(text: string): string[] {
  const plain = text.replace(ANSI_RE, '');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of plain.matchAll(ARTIFACT_PATH_RE)) {
    const candidate = match[1]?.trim();
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out;
}

/**
 * Clean a settled reply for the main screen (hand-offs #1–#4 from TURN-GIVES-UP-NO-WORK):
 *   - drops stacked/lingering `↻ Continuing` banners,
 *   - drops delegated intermediate «unable / 작성하지 못했습니다» preambles when a real answer follows,
 *   - folds fenced verification scripts/outputs (e.g. python) into `foldedVerification`,
 *   - extracts concise summary + unique artifact paths once.
 */
export function foldTurnReplyForMainScreen(text: string): FoldedMainScreenReply {
  const plain = text.replace(ANSI_RE, '');
  const foldedVerification: string[] = [];
  const withoutFences = plain.replace(VERIFICATION_FENCE_RE, (_full, body: string) => {
    const trimmed = body.trim();
    if (trimmed) foldedVerification.push(trimmed);
    return '';
  });

  const rawLines = withoutFences.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let droppedContinueLines = 0;
  const nonContinue: string[] = [];
  for (const line of rawLines) {
    if (isContinueBanner(line)) {
      droppedContinueLines++;
      continue;
    }
    nonContinue.push(line);
  }

  let droppedDelegatedInterim = false;
  const kept: string[] = [];
  for (let i = 0; i < nonContinue.length; i++) {
    const line = nonContinue[i]!;
    const hasLaterLine = i < nonContinue.length - 1;
    if (hasLaterLine && classifyInterimReply([line]).interim) {
      droppedDelegatedInterim = true;
      continue;
    }
    kept.push(line);
  }

  const artifactPaths = extractArtifactPaths(plain);
  const summary = kept[0] ?? 'Completed.';
  return { summary, artifactPaths, foldedVerification, droppedContinueLines, droppedDelegatedInterim };
}

export function createIdleTurnProgressCapsule(): TurnProgressCapsuleState {
  return {
    status: 'idle',
    taskLabel: 'request',
    startedAtMs: 0,
    delegationFailed: false,
    toolRows: [],
    verificationBlocks: [],
    continuationCount: 0,
    artifactPaths: [],
    expanded: false,
  };
}

export function beginTurnProgressCapsule(
  requestText: string,
  nowMs: number,
  step?: TurnProgressStep,
): TurnProgressCapsuleState {
  return {
    status: 'running',
    taskLabel: sanitizeCapsuleTaskLabel(requestText),
    startedAtMs: nowMs,
    ...(step ? { step } : {}),
    delegationFailed: false,
    toolRows: [],
    verificationBlocks: [],
    continuationCount: 0,
    artifactPaths: [],
    expanded: false,
  };
}

/** Absorb tool activity into the capsule; never exposes tool rows on the collapsed main screen. */
export function recordCapsuleToolActivity(
  state: TurnProgressCapsuleState,
  event: PublicToolActivity,
  nowMs: number,
): TurnProgressCapsuleState {
  if (state.status !== 'running') return state;
  const toolRows = updateToolActivity(state.toolRows, event, nowMs);
  const delegationFailed = state.delegationFailed
    || (event.phase === 'finish' && event.failed === true && isDelegationTool(event.name));
  return { ...state, toolRows, delegationFailed };
}

/** Keep the status line alive and transition to direct execution when delegation fails. */
export function noteCapsuleDelegationFallback(
  state: TurnProgressCapsuleState,
  step?: TurnProgressStep,
): TurnProgressCapsuleState {
  if (state.status !== 'running') return state;
  return {
    ...state,
    delegationFailed: true,
    continuationCount: state.continuationCount + 1,
    ...(step ? { step } : {}),
  };
}

export function noteCapsuleStep(
  state: TurnProgressCapsuleState,
  current: number,
  total: number,
): TurnProgressCapsuleState {
  if (state.status !== 'running') return state;
  return { ...state, step: { current, total } };
}

export function recordCapsuleVerification(
  state: TurnProgressCapsuleState,
  rawOutput: string,
): TurnProgressCapsuleState {
  const trimmed = rawOutput.replace(ANSI_RE, '').trim();
  if (!trimmed) return state;
  return { ...state, verificationBlocks: [...state.verificationBlocks, trimmed] };
}

export function completeTurnProgressCapsule(
  state: TurnProgressCapsuleState,
  finalText: string,
  nowMs: number,
  explicitArtifacts: readonly string[] = [],
): TurnProgressCapsuleState {
  const folded = foldTurnReplyForMainScreen(finalText);
  const artifacts = [...new Set([...folded.artifactPaths, ...explicitArtifacts])];
  return {
    ...state,
    status: 'completed',
    endedAtMs: Math.max(state.startedAtMs, nowMs),
    finalSummary: folded.summary,
    artifactPaths: artifacts,
    verificationBlocks: [...state.verificationBlocks, ...folded.foldedVerification],
  };
}

export function stopTurnProgressCapsule(
  state: TurnProgressCapsuleState,
  nowMs: number,
): TurnProgressCapsuleState {
  return {
    ...state,
    status: 'stopped',
    endedAtMs: Math.max(state.startedAtMs, nowMs),
  };
}

export function toggleTurnProgressCapsuleExpanded(
  state: TurnProgressCapsuleState,
): TurnProgressCapsuleState {
  return { ...state, expanded: !state.expanded };
}

function fitToWidth(line: string, columns: number): string {
  const width = Math.max(1, Math.floor(columns));
  if (Bun.stringWidth(line) <= width) return line;
  return width >= 2 ? `${fitLogLine(line, width - 1)}…` : fitLogLine(line, width);
}

/**
 * Render the main-screen lines for this turn capsule.
 * Guarantees:
 *   - Collapsed (`expanded === false`): <= 3 lines, 0 tool lines, every line <= `columns` display width.
 *   - Running (collapsed): exactly 1 English status line with elapsed time & `esc to interrupt`.
 *   - Expanded (`expanded === true`): adds per-call tool activity & folded verification lines on demand.
 */
export function renderTurnProgressCapsuleLines(
  state: TurnProgressCapsuleState,
  options: TurnProgressRenderOptions,
): string[] {
  const columns = Math.max(1, Math.floor(options.columns));
  const endMs = state.endedAtMs ?? options.nowMs;
  const elapsedMs = Math.max(0, endMs - state.startedAtMs);
  const elapsed = formatWorkingElapsed(elapsedMs);

  if (state.status === 'idle') return [];

  if (state.status === 'running') {
    const statusLine = workingRowLine({
      phase: {
        kind: 'capsule',
        summary: state.taskLabel,
        ...(state.step ? { step: state.step } : {}),
        fallbackDirect: state.delegationFailed,
      },
      elapsedMs,
      queued: 0,
      columns,
    });
    if (!state.expanded) return [statusLine];
    const details = [
      ...toolActivityLines(state.toolRows, options.nowMs, { expanded: true }),
      ...state.verificationBlocks.flatMap(block => block.split(/\r?\n/)).map(l => `  ${l}`),
    ].map(line => fitToWidth(line, columns));
    return [statusLine, ...details];
  }

  if (state.status === 'stopped') {
    const stoppedLine = fitToWidth(`${TURN_PROGRESS_STOPPED_GLYPH} Stopped (${elapsed})`, columns);
    if (!state.expanded || state.toolRows.length === 0) return [stoppedLine];
    const details = toolActivityLines(state.toolRows, endMs, { expanded: true }).map(line => fitToWidth(line, columns));
    return [stoppedLine, ...details];
  }

  // Completed: <= 3 main-screen lines (summary + artifacts once + detail hint).
  const mainLines: string[] = [];
  if (state.finalSummary) {
    mainLines.push(fitToWidth(state.finalSummary, columns));
  }
  if (state.artifactPaths.length > 0) {
    mainLines.push(fitToWidth(`Artifacts: ${state.artifactPaths.join(', ')}`, columns));
  }
  const hasDetails = state.toolRows.length > 0 || state.verificationBlocks.length > 0;
  const doneSuffix = hasDetails ? ` · ${TURN_PROGRESS_EXPAND_HINT}` : '';
  mainLines.push(fitToWidth(`${TURN_PROGRESS_DONE_GLYPH} Done (${elapsed})${doneSuffix}`, columns));

  if (!state.expanded || !hasDetails) return mainLines;

  const detailLines: string[] = [];
  if (state.toolRows.length > 0) {
    detailLines.push(...toolActivityLines(state.toolRows, endMs, { expanded: true }));
  }
  for (const block of state.verificationBlocks) {
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.trim()) detailLines.push(`  ${rawLine.trim()}`);
    }
  }
  return [...mainLines, ...detailLines.map(line => fitToWidth(line, columns))];
}

/** Compact one-line capsule detail marker for settled turns in `entry.ts`. */
export function settledCapsuleHintLine(columns: number): string {
  return fitToWidth(`${TURN_PROGRESS_DONE_GLYPH} Details folded · ${TURN_PROGRESS_EXPAND_HINT}`, columns);
}
