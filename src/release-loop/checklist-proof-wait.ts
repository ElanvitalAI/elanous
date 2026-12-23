// BOARD-LIVE-PROOF-WAIT-SHOWN (DIRECTOR 12-22) — a signed cell whose completion asks for a real run or device, with no such run attached,
// stays signed but is not counted as complete. It is listed apart, and counts again when the «실제 증명» line is attached.
// 관측 = `proofWait` on the board output · 판단 근거 = each row's why (kit/requirement-judge/live-proof) · 수복 = attach the evidence line.
import { liveProofState, loadLiveProofPolicy, type LiveProofPolicy } from '../kit/requirement-judge/live-proof.js';
import { summarizeChecklist, type Checklist, type ChecklistSummary } from './checklist.js';

export interface ProofWaitRow { readonly id: string; readonly status: 'green' | 'done'; readonly why: string }
/** `null` = the rule could not be read, so nothing was set apart. */
export interface ProvenSummary extends ChecklistSummary { proofWait: ProofWaitRow[] | null }

export function summarizeProven(data: Checklist, readPolicy: () => LiveProofPolicy = loadLiveProofPolicy): ProvenSummary {
  const summary = summarizeChecklist(data);
  let policy: LiveProofPolicy;
  try { policy = readPolicy(); } catch { return { ...summary, proofWait: null }; }
  const proofWait: ProofWaitRow[] = [];
  for (const item of data.items) {
    if (item.status !== 'green' && item.status !== 'done') continue;
    const live = liveProofState({ ...item, contract: item.contract ?? undefined }, policy);
    if (live.state !== 'wait') continue;
    proofWait.push({ id: item.id, status: item.status, why: live.why });
    summary[item.status]--;
  }
  return { ...summary, proofWait };
}

/** One line for a person, or null when no signed cell waits. */
export function proofWaitLine(waits: readonly ProofWaitRow[] | null): string | null {
  if (waits === null) return '실제 증명 대기: 확인 못 함(규칙을 읽지 못해 완료 수에서 빼지 않음)';
  return waits.length ? `실제 증명 대기 ${waits.length}(완료 수에서 뺌): ${waits.map(w => w.id).join(', ')}` : null;
}

/** « · 실제 증명 대기 n» behind the four counts; empty when none waits. */
export function proofWaitCount(waits: readonly unknown[] | number | null): string {
  const n = typeof waits === 'number' || waits === null ? waits : waits.length;
  return n === null ? ' · 실제 증명 대기 확인 못 함' : n ? ` · 실제 증명 대기 ${n}` : '';
}
