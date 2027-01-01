// SCENE-CELL-ENDS-WITH-ITS-TARGET — a cell that only asks for the scene of another cell ends when that scene does its work.
// S: the grid makes such cells («author», «write», «look at the whole promise»). C: on 12-31 there were 821 open ones; no scene can show their own promise, because it is
// a work order. Q: when is the order done? A: the scene of the named cell is green on today's main and two conversations read it against that cell's promise and saw no
// critical gap. The cell then ends as done, never green, and names its target. Money, secrets, permissions, deletion and customers stay with a person, on either side.
// 세 얼굴: 관측 = one line a round in gone-faults-rounds.jsonl · 판단 근거 = the sealed scene proofs · 수복과 인계 = a reason for every cell that stays.
import { cellProofRound, promiseScenes, readProofRecords, speakingProofs, type ProofState } from '../kit/cell-proof/index.js';
import { sensitiveContract } from '../kit/cell-proof/sensitive.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import { bindPlannedScenes } from '../kit/requirement-judge/contract-evidence.js';
import { promiseOrdinary, recordPathsEligible } from '../kit/requirement-judge/record-eligibility.js';
import { completeTargetCell, listChecklist, type ChecklistItem } from './checklist.js';
import { evidencePrRefs } from './green-triage.js';

export interface TargetAnswer { readonly cell: string; readonly closed: boolean; readonly why: string }

/** The cell whose scene this one is about, and the scene when its maker named one. Null = this is no such cell. */
export function sceneTarget(cell: Pick<ChecklistItem, 'id' | 'source'>): { readonly cell: string; readonly scene?: string } | null {
  if (/^SCENE-AUTHOR-[0-9A-F]{8,}$/u.test(cell.id)) { const m = /^judge-scene-author (\S+) (\S+\/\S+)$/u.exec(cell.source ?? ''); return m ? { cell: m[1]!, scene: m[2]! } : null; }
  const m = /^SCENE-(?:LOOKS|WRITE)-(.+)$/u.exec(cell.id);
  return m && /^green-verify@1\b/u.test(cell.source ?? '') ? { cell: m[1]! } : null;
}

const ENDED = 'its target is well on main · '; // the line of a cell that ended here
/** As the judge says it: neither the promise nor a row speaks of money, secrets, permissions, deletion or customers. */
const ordinary = (cell: ChecklistItem): boolean => !!cell.contract && !sensitiveContract(cell.contract as GoalContract) && promiseOrdinary(cell, cell.contract as GoalContract);

/** End the cells whose target is proven and read. `state` answers for the target as the judge does. */
export function closeTargetCells(version: string, o: { readonly repo: string; readonly main: string; readonly stateRoot: string; readonly now: () => Date; readonly dryRun: boolean; /** False = this visit writes no further cell. */ readonly hasTime?: () => boolean }): TargetAnswer[] {
  const board = listChecklist(version).items, by = new Map(board.map(c => [c.id, c]));
  const mine = board.flatMap(cell => { const target = cell.status === 'yellow' ? sceneTarget(cell) : null; return target ? [{ cell, target, to: by.get(target.cell) }] : []; });
  // Only the targets that may end something are looked at: the look compares each of them with main.
  const looked = new Set(mine.flatMap(m => m.to && ordinary(m.cell) && ordinary(m.to) ? [m.to.id] : [])), proofs = looked.size ? speakingProofs(readProofRecords(o.stateRoot)) : new Map();
  const round = cellProofRound(o.repo, o.main, () => o.stateRoot, looked), said = new Map<string, ProofState>();
  const of = (target: ChecklistItem, contract: GoalContract): ProofState => {
    const known = said.get(target.id); if (known) return known;
    const state = round(target.id, contract, evidencePrRefs(target.evidence ?? ''), id => by.has(id)); said.set(target.id, state); return state;
  };
  return mine.map(({ cell, target, to }): TargetAnswer => {
    const stays = (why: string): TargetAnswer => ({ cell: cell.id, closed: false, why });
    if (!to?.contract) return stays('its target is not on this board');
    const proof = proofs.get(to.id);
    if (!ordinary(cell) || !ordinary(to) || proof && !recordPathsEligible([...proof.reverted, ...proof.kept])) return stays('a person reads it: money, secrets, permissions, deletion or customers');
    if (cell.evidence?.includes(ENDED)) return stays('somebody opened it again after it had ended this way');
    const contract = bindPlannedScenes(to.contract as GoalContract, to.id);
    if (target.scene && !promiseScenes(contract).includes(target.scene)) return stays('its target is proven by another scene');
    const state = of(to, contract);
    if (state.state !== 'accepted') return stays(state.state === 'none' ? 'the scene of its target was never measured' : `the scene of its target: ${state.why.split(/: | \(/u)[0]!.replace(/@?\b(?=\w*\d)[0-9a-f]{12}\b|FU-[A-Z0-9-]+/gu, '…')}`);
    const why = `${ENDED}${to.id} · ${state.note} · main ${o.main.slice(0, 12)} · read ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${cell.id} --status yellow`; // not-policy: length of a short commit name
    if (o.hasTime?.() === false) return stays('this visit had no time left');
    if (!o.dryRun) try { completeTargetCell(version, cell, [cell.evidence, why].filter(Boolean).join('\n')); } catch (error) { return stays(error instanceof Error ? error.message : String(error)); }
    return { cell: cell.id, closed: true, why };
  });
}
