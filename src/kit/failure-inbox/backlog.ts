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
  if (canonical && canonical !== item.id) {
    if (board.some(cell => cell.id === canonical))
      return { ...base, verdict: 'duplicate', evidence: 'Same inbox incident ' + row.id + '; canonical cell ' + canonical };
    return { ...base, verdict: 'repair', evidence: 'Canonical cell ' + canonical + ' is missing from the board; inspect inbox incident ' + row.id };
  }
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

/**
 * RECOVERY-CELL-CARRIES-ITS-RECORD: when the record behind a generated cell is closed with proof, nobody should pick the cell up any more
 * (12-22: 322 of 385 such cells stayed P0 work after their record had closed). It leaves the work list as `umbrella` with the proof on it —
 * never `done`: the record closing is not a judgement of the cell. A cell somebody holds, or that names a pull request, is left alone; what a hand wrote on it stays.
 */
export function retireClosedRecordCells(version: string, max: number, root = elanousStateRoot()): string[] {
  const closed = new Map(failures(root).filter(row => row.closed !== undefined && row.proof?.trim())
    .flatMap(row => ['FU-RECOVERY-', 'FAIL-STRUCT-'].map(kind => [kind + row.id, row] as const)));
  const out: string[] = [];
  for (const item of listChecklist(version).items) {
    if (out.length >= max) break;
    const row = closed.get(item.id);
    if (!row || item.status !== 'yellow' || item.dispatchKind === 'umbrella' || item.writer || /#\d|\bpr:\d/iu.test(item.evidence ?? '')
      || (item.owner && item.owner !== 'RECOVERY')) continue;
    try {
      setItemIfSnapshot(version, item.id, { dispatchKind: 'umbrella',
        evidence: (item.evidence ? item.evidence + '\n' : '') + '[record-closed] ' + row.proof!.trim() + ' · original record: eln fail show ' + row.id + ' · not a completion judgement' }, 'RECOVERY', item);
      out.push(item.id);
    } catch { /* the cell changed meanwhile: the next sweep reads it again */ }
  }
  return out;
}
