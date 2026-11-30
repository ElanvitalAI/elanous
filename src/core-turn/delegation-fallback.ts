// TURN-GIVES-UP-NO-WORK (CEO field report 11-28 21:5x) — a delegation (Agent/Task) that did not start must not end the work.
// Field: «메모리 조사해 계약 문서로 저장» in a fresh folder — the research turn refused the Agent call with
// `{ error: 'Research tool budget reached. Answer with the evidence collected so far.' }` (count 0 of 20), the row
// painted ✗ and the model answered «확인하지 못해 작성하지 못했습니다». The refusal told it to stop.
//
// Three faces:
//   관측 = `core.turn delegation-failed {tool, reason}` on every failed delegation (thrown, refused or success:false).
//   판단 = structural only: the tool name is a delegation tool and the dispatch threw / said success:false / carried a
//          non-empty `error` field. No reply text is read.
//   수복 = the tool result the model reads is one structured shape — status `failed`, `fallback: 'inline'` and an
//          instruction to do the same work now, in this turn, with its own tools. The turn goes on; nothing is asked.

/** The model-facing delegation tools (the subagent spawn and its legacy alias). */
export const DELEGATION_TOOL_NAMES: ReadonlySet<string> = new Set(['Agent', 'Task']);

export const DELEGATION_INLINE_INSTRUCTION = 'The delegated agent did not start, so none of this work was delegated. '
  + 'Do the same work yourself now, in this turn, with your own tools (search, read, and write any file the request asked for). '
  + 'Do not end the turn by saying the work could not be done.';

/** Why a delegation failed — a code, never prose from the model. */
export type DelegationFailureReason =
  | 'spawn-threw'
  | 'spawn-refused'
  | 'research-subagent-gate';

export interface DelegationFailedResult {
  success: false;
  status: 'failed';
  delegation: 'failed';
  fallback: 'inline';
  reason: DelegationFailureReason;
  error: string;
  instruction: string;
}

export function isDelegationTool(name: string): boolean {
  return DELEGATION_TOOL_NAMES.has(name);
}

export function delegationFailedResult(reason: DelegationFailureReason, error: string): DelegationFailedResult {
  return {
    success: false,
    status: 'failed',
    delegation: 'failed',
    fallback: 'inline',
    reason,
    error: error.trim() || 'delegation failed',
    instruction: DELEGATION_INLINE_INSTRUCTION,
  };
}

/** Do not turn an explicit permission denial or cancellation into permission to retry inline.
 * Only structured codes are interpreted here; natural-language errors are not authority. */
export function delegationWasStopped(result: unknown): boolean {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return false;
  const r = result as Record<string, unknown>;
  if (r.cancelled === true || r.canceled === true || r.denied === true) return true;
  const stopCodes = new Set(['cancelled', 'canceled', 'aborted', 'denied', 'permission-denied', 'approval-denied', 'permission_denied', 'approval_denied', 'user_denied', 'aborterror', 'notallowederror']);
  return [r.status, r.code, r.reason, r.reasonCode, r.name].some(value => typeof value === 'string' && stopCodes.has(value.toLowerCase()));
}

/** State for deciding whether a completed model pass needs one inline recovery pass. */
export class DelegationRecoveryTracker {
  private failure: DelegationFailedResult | undefined;
  private stopped = false;
  private active = false;
  private claimed = false;

  observe(name: string, result: unknown): void {
    if (delegationWasStopped(result)) { this.stopped = true; return; }
    if (!isDelegationTool(name)) {
      // Any successful direct tool may already have produced an external side effect.
      if (this.failure && /^(Write|Edit|Bash|RunShell|PtyShellSend|TerminalModalInject)$/i.test(name) && !delegationResultFailed(result)) this.active = true;
      return;
    }
    if (isDelegationTool(name)) {
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        const value = result as Record<string, unknown>;
        if (value.delegation === 'failed' && value.fallback === 'inline' && value.status === 'failed') {
          this.failure = result as DelegationFailedResult;
        } else if (value.status === 'running' || value.status === 'pending' || value.backgroundId || value.taskId) {
          this.active = true;
        }
      }
    }
  }

  claim(aborted: boolean): DelegationFailedResult | undefined {
    if (this.claimed || aborted || this.stopped || this.active || !this.failure) return undefined;
    this.claimed = true;
    return this.failure;
  }
}

export function delegationResultFailed(result: unknown): boolean {
  if (result === null || typeof result !== 'object' || Array.isArray(result) || delegationWasStopped(result)) return false;
  const r = result as Record<string, unknown>;
  if (r.success === false || r.ok === false || r.isError === true) return true;
  return typeof r.error === 'string' && r.error.trim() !== '';
}

/** The message of a failed delegation result (its `error` field, else a fixed code line). */
export function delegationFailureMessage(result: unknown): string {
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    const error = (result as Record<string, unknown>).error;
    if (typeof error === 'string' && error.trim()) return error.trim();
  }
  return 'delegation refused';
}
