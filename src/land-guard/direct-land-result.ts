/**
 * DIRECT-LAND-GRAPH-UNIFY · the result adapter: one graphs/ops/direct-land.yaml run → the old land command's `{ rc, text }`.
 *
 * S: the train (landHeld · `last` STOP line) and the land graph (classifyLandExit · retryMergeRace · red-receipt) read the exit code and
 *    the STOP / REFUSE / HOLD / OK lines of op-direct-land-v2.sh. The graph keeps one ledger row per node instead.
 * A: the nodes emit the old chain's lines and exit codes themselves (the YAML) — this adapter only folds a run's rows back into one
 *    answer: done → rc 0 · else the rc of the node that stopped it (a refused actor → rc 2 «STOP rights …») · text = every node's output
 *    in order. The callers' classifiers stay as they are (PR-B wires them; the replay scene proves the fold today).
 */
export interface DirectLandRow { readonly nodeId: string; readonly outcome?: string; readonly rc?: number | null; readonly timedOut?: boolean; readonly stdout?: string; readonly stderr?: string; readonly why?: string; readonly builtin?: string }

/** Exit code of a run stopped by the rights check (no node of the old chain had one) — «could not start», never a verdict on the car. */
export const RIGHTS_DENIED_RC = 2;

export function guardCrashed(text: string): boolean {
  return /^HOLD stale-base-revert infra\b/m.test(text)
    || (/^STOP stale-base-revert rc=/m.test(text) && !/^REFUSE stale-base-revert:/m.test(text));
}

export function directLandResult(rows: readonly DirectLandRow[], status: string): { rc: number; text: string; stoppedAt?: string } {
  const text = rows.filter(r => !r.builtin).map(r => `${r.stdout ?? ''}${r.stderr ?? ''}`).join('').replace(/\n{2,}/gu, '\n');
  if (status === 'done') return { rc: 0, text };
  const stop = [...rows].reverse().find(r => !r.builtin && r.outcome && r.outcome !== 'ok' && r.outcome !== 'partial');
  if (!stop) return { rc: 1, text: `${text}STOP direct-land graph ${status}\n` };
  if (stop.outcome === 'denied') return { rc: RIGHTS_DENIED_RC, text: `${text}STOP rights ${stop.nodeId}: ${stop.why ?? 'denied'}\n`, stoppedAt: stop.nodeId };
  // a node timeout = the old caller's timeout (124) · a node that never started (spawn error · rc null) = 127 — both unmeasured, never a
  // verdict on the car · a node that only left a reason (lock busy «HOLD …» · bad input) → its line
  const rc = typeof stop.rc === 'number' ? stop.rc : stop.timedOut ? 124 : stop.why ? 1 : 127;
  const own = `${stop.stdout ?? ''}${stop.stderr ?? ''}`;
  const line = stop.why && !own.includes(stop.why) ? `${/^(HOLD|STOP|REFUSE)\b/u.test(stop.why) ? '' : `STOP ${stop.nodeId}: `}${stop.why}\n` : '';
  return { rc, text: `${text}${line}`, stoppedAt: stop.nodeId };
}
