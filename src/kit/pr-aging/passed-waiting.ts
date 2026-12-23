// PASSED-PR-WAITING — open PRs that passed their check and still wait, each with one word for what it waits on.
// S: the system train lands nothing while its share is 0 %, so a passed PR lands only when somebody puts it on the hand line.
// C: 12-22 — 79 open PRs had a GREEN on their head and 56 of them were on nobody's list; no stage number showed it.
// A: at every triage count, list those that passed longer ago than `passed_waiting_hours`. `not-in-line` = nothing on file holds it back:
//    the hand line takes these in. The other words name who moves it next.
// 세 얼굴: 관측 = pr-triage.json `inventory.passedWaiting` ⊕ the «PR 재고-통과 대기» stage / 판단 근거 = the same-head GREEN, the land holds,
//          GitHub's mergeable state, the review admission and the train ledger / 수복과 인계 = the hand line reads `not-in-line`.
import { join } from 'node:path';
import { readLedgerTail } from '../../cli/land-train-cli.js';
import { readyHoldMarker, type PrTriagePolicy, type TriagePr } from './index.js';

export type PassedWait = 'held' | 'conflict' | 'review' | 'types' | 'not-in-line';
export interface PassedWaitingRow { readonly pr: number; readonly head: string; readonly hours: number; readonly wait: PassedWait }
export interface PassedWaiting { readonly rows: readonly PassedWaitingRow[]; /** passed, but not known since when */ readonly unknown: number }

const HOUR = 3_600_000; // not-policy: unit conversion
interface TrainRow { event: string; pr: number; head: string; why?: string; verdict?: string; at: string }

export function passedWaiting(stateRoot: string, inputs: readonly TriagePr[], pol: PrTriagePolicy, afterHours: number, nowMs: number): PassedWaiting {
  const hand = new Map<string, TrainRow>(), parked = new Map<string, string>();
  for (const line of readLedgerTail(join(stateRoot, 'land-graph', 'train.jsonl'), 64 * 1024 * 1024).split('\n')) { // not-policy: read size
    if (!line.includes('"train.hand-verdict"') && !line.includes('"train.parked"')) continue;
    let r: TrainRow; try { r = JSON.parse(line) as TrainRow; } catch { continue; } // a torn line
    const key = `${r.pr}@${String(r.head).slice(0, 12)}`;
    if (r.event === 'train.hand-verdict') hand.set(key, r); else parked.set(key, r.why ?? '');
  }
  // `elanous:keep` says «do not close» and the fleet puts it on its own PRs; it holds no landing (12-22: 67 of the 87 waiting carried it)
  const holds = pol.keepLabels.filter(l => !pol.harvest?.agentKeepLabels.includes(l));
  const rows: PassedWaitingRow[] = [];
  let unknown = 0;
  for (const p of inputs) {
    const key = `${p.pr}@${p.head.slice(0, 12)}`, verdict = hand.get(key);
    // stacked PRs land after their base · a RED on this head, of the check or of the hand line, is not a pass
    if (p.green === null || p.base !== pol.readyBase || p.sameHeadRed || verdict?.verdict === 'red') continue;
    const at = p.greenAt ?? Number.NaN;
    if (!Number.isFinite(at)) { unknown++; continue; }
    if (nowMs - at < afterHours * HOUR) continue;
    const held = p.held || p.labels.some(l => holds.includes(l)) || pol.keepTitleMarkers.some(m => p.title.toLowerCase().includes(m)) || readyHoldMarker(p, pol) !== null;
    const wait: PassedWait = held ? 'held' : p.conflicting ? 'conflict' : p.reviewFail !== false || p.reviewMust ? 'review'
      : /tsc/u.test(parked.get(key) ?? '') ? 'types' : 'not-in-line';
    rows.push({ pr: p.pr, head: p.head, hours: Math.round((nowMs - at) / HOUR * 10) / 10, wait }); // not-policy: display rounding
  }
  return { rows: rows.sort((a, b) => b.hours - a.hours), unknown };
}
