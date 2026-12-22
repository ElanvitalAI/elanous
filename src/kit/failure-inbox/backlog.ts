import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { listChecklist, setItemIfSnapshot, type ChecklistItem } from '../../release-loop/checklist.js';
import { failures, isHealFailure, type Failure } from './index.js';

export interface BacklogVerdict {
  cell: string;
  verdict: 'resolved' | 'duplicate' | 'repair';
  evidence: string;
  handoff: string;
  outcome?: 'done' | 'recorded' | 'deferred';
  error?: string;
}

// These are board dispositions, not another failure or liveness taxonomy.
export function recoveryVerdict(item: ChecklistItem, inbox: readonly Failure[], board: readonly ChecklistItem[]): BacklogVerdict {
  const matches = inbox.filter(row => row.cell === item.id || row.goalId === item.id || 'FU-RECOVERY-' + row.id === item.id);
  const row = matches.length === 1 ? matches[0] : undefined;
  const base = { cell: item.id, handoff: row && isHealFailure(row) ? 'HEAL' : row?.owner ?? 'RECOVERY' };
  if (item.status === 'done' || item.status === 'green')
    return { ...base, verdict: 'resolved', evidence: 'Board already signed: ' + item.status, handoff: 'none' };
  if (!row) return { ...base, verdict: 'repair', evidence: matches.length ? 'Ambiguous inbox linkage; inspect before repair' : 'No linked inbox receipt; inspect before repair' };
  const canonical = row.cell ?? row.goalId;
  if (canonical && canonical !== item.id && board.some(cell => cell.id === canonical))
    return { ...base, verdict: 'duplicate', evidence: 'Same inbox incident ' + row.id + '; canonical cell ' + canonical };
  if (row.status === 'closed' && Number.isFinite(row.closed) && row.proof?.trim())
    return { ...base, verdict: 'resolved', evidence: 'Closed inbox incident ' + row.id + ': ' + row.proof,
      handoff: item.contract ? 'JUDGE-BUTLER' : 'none' };
  return { ...base, verdict: 'repair', evidence: 'Open inbox incident ' + row.id + '; ' + (row.decision ?? row.status) };
}

/** Explicit live sweep: preserve evidence, use the existing snapshot/judge gates, never infer health from age. */
export function sweepRecoveryBacklog(version: string): BacklogVerdict[] {
  const board = listChecklist(version).items;
  const cells = board.filter(item => item.id.startsWith('FU-RECOVERY-'));
  if (!cells.length) throw Error('No FU-RECOVERY cells observed; check the authoritative board and version');
  const inbox = failures(elanousStateRoot());
  return cells.map(item => {
    const verdict = recoveryVerdict(item, inbox, board);
    const line = '[recovery-backlog] ' + JSON.stringify(verdict);
    const evidence = (item.evidence ?? '').split('\n').includes(line) ? item.evidence : [item.evidence, line].filter(Boolean).join('\n');
    // A live writer or a contract must keep its existing completion authority.
    const close = verdict.verdict === 'resolved' && !item.contract && !item.writer && item.status !== 'green';
    try {
      setItemIfSnapshot(version, item.id, { evidence, ...(close ? { status: 'done' as const } : {}) }, 'RECOVERY', item);
      return { ...verdict, outcome: close || item.status === 'done' ? 'done' : 'recorded' };
    } catch (error) {
      return { ...verdict, outcome: 'deferred', error: String(error) };
    }
  });
}
