// CHECK-RED-REACHES-REPAIR — a PR whose check is red on its present head gets a repair goal that somebody will take.
// S: every red PR has a LAND-REPAIR cell, and the conductor makes one goal of that cell, once.
// C: a goal that ended keeps its row, and nodeRoute skips a cell that has a row. On 12-23 the landing audit's first class was 12 red checks:
//    23 of 24 such PRs already had the cell, and half of the goals had ended on an older head. Nobody would look at them again.
// A: `eln autopilot goal repair <pr>` starts that goal again for the red head, with the names of what fails there. A goal that is still
//    waiting or placed is left alone. The count of rewrites stays, so a PR that never turns green ends with a person.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairCellPolicy, repairCellContract } from '../../land-graph/repair-cell.js';
import { listPregateReceiptDirs, readPregateRedReceipts } from '../receipt/index.js';
import { liveRepairRowFor, retireContractlessRepairRows } from './external-goal.js';
import { conductorLockHolder, dropGoalText, event, ledgerReadState, readLedger, releaseLock, saveLedger, takeLock, type ConductorDeps } from './graph-nodes.js';
import { kindOf, worldOf } from './index.js';
import { testNames, typeErrors } from './pregate-red.js';
import { withTurn } from './turn.js';

/** What fails on this head and not on main, from the newest red receipt of the head. Empty = no receipt here names it. */
export function newFailureNames(pr: number, head: string, seatState: string): string[] {
  const receipt = readPregateRedReceipts(listPregateReceiptDirs(pr, 'PREGATE-RED', seatState), head, pr)[0];
  if (!receipt) return [];
  const raw = (name: string): string => { const p = join(receipt.dir, name); return existsSync(p) ? readFileSync(p, 'utf8') : ''; };
  const onMain = new Set(testNames(raw('baseline-focused.raw')));
  const steps = (JSON.parse(raw('receipt.json')) as { steps?: { name: string; exit?: number; missing?: string[] }[] }).steps ?? [];
  const missing = steps.flatMap(s => (s.exit && s.missing ? s.missing.map(f => `${s.name}: missing ${f}`) : []));
  return [...new Set([...testNames(raw('focused.raw')).filter(n => !onMain.has(n)), ...typeErrors(raw('changed-tsc.raw')), ...missing])];
}

export interface RepairAsk { readonly pr: number; readonly head: string; readonly by: string; readonly why: string; readonly failures: readonly string[] }
export type RepairAgain = { readonly outcome: 'routed' | 'in-line'; readonly goal: string; readonly why: string } | { readonly outcome: 'merged'; readonly why: string } | { readonly outcome: 'refused'; readonly why: string };
const refused = (why: string): RepairAgain => ({ outcome: 'refused', why });

type Ledger = ReturnType<typeof readLedger>;
type Ev = Parameters<typeof event>[1];

/** The decision for one ask on a ledger already read (no write): the row is set in `l` when it is routed. */
function planRepair(d: ConductorDeps, l: Ledger, r: RepairAsk): { result: RepairAgain; ev?: Ev } {
  const { idPrefix, priority } = loadRepairCellPolicy().cell;
  const id = `${idPrefix}${r.pr}`;
  const live = liveRepairRowFor(l.goals, r.pr, idPrefix);
  if (live) return { result: { outcome: 'in-line', goal: live.id, why: `${live.id} is ${live.status}` } };
  const prior = l.goals[id], mark = `check red at ${r.head.slice(0, 12)}`, tried = prior?.redHeads ?? [];
  // However it ended on this very head, the same text would end the same way. A person or the autopsy has it.
  if (tried.includes(r.head)) return { result: refused(`${id} was already started for this head and ended ${prior.status}`) };
  if (prior && !dropGoalText(d, prior, true)) return { result: refused(`${id} was rewritten ${prior.reauthors} times: a person decides`) };
  retireContractlessRepairRows(l.goals, r.pr, id);
  const what = (r.failures.length ? r.failures.join(' | ') : r.why);
  const done = `PR #${r.pr} has a green pregate on a new head. Red on ${r.head.slice(0, 12)}: ${what}`;
  const at = d.now.toISOString(), before = prior ? ` · the goal before ended ${prior.status}` : '';
  l.goals[id] = {
    id, version: 'elan', kind: kindOf(id, d.policy), world: worldOf(id, d.policy), priority, title: `Repair the red check of PR #${r.pr}`, done, route: 'goal',
    why: `${mark} · asked by ${r.by}${before}`, status: 'routed', attempts: 0, at, progressAt: at, triedHosts: [],
    repairHead: r.head, redHeads: [...tried, r.head], contract: repairCellContract(id, r.pr, 'pregate-red', done),
    ...(prior?.retakenHistory ? { retakenHistory: prior.retakenHistory } : {}), ...(prior?.reauthors ? { reauthors: prior.reauthors } : {}),
  };
  return { result: { outcome: 'routed', goal: id, why: `${r.failures.length} failure name(s)` },
    ev: { kind: 'repair-again', cell: id, by: r.by, pr: r.pr, head: r.head, failures: r.failures.length,
      prior: prior ? { status: prior.status, at: prior.at, pr: prior.pr ?? null, cls: prior.cls ?? null } : null } };
}

/** One write of the ledger. The door reads the PR before it asks for the ledger, so the conductor never waits for a network read. */
export function startRepair(d: ConductorDeps, r: RepairAsk): RepairAgain {
  return startRepairs(d, [r])[0]!;
}

/** REPAIR-MANY-ONE-TURN: many asks in one read and one write of the ledger. Each ask is decided on the ledger as the asks before it left it,
 *  so the same PR twice in one list is started once (the second is in line), and a refused ask does not stop the others. */
export function startRepairs(d: ConductorDeps, rs: readonly RepairAsk[]): RepairAgain[] {
  // readLedger answers a broken file with an empty ledger: saving that would lose every goal.
  if (ledgerReadState(d) === 'corrupt') return rs.map(() => refused('the conductor ledger cannot be read: nothing was written'));
  const l = readLedger(d), planned = rs.map(r => planRepair(d, l, r));
  if (planned.some(p => p.ev)) saveLedger(d, l);
  for (const p of planned) if (p.ev) event(d, p.ev);
  return planned.map(p => p.result);
}

/** The ledger is free, or its holder gives turns between two of its nodes (turn.ts). A holder that gives none is not waited for. */
export async function repairAgain(d: ConductorDeps, r: RepairAsk, waitMs: number): Promise<RepairAgain> {
  if (!conductorLockHolder(d) && takeLock(d).ok) { try { return startRepair(d, r); } finally { releaseLock(d); } }
  const got = await withTurn(d, waitMs, (): RepairAgain => {
    const holder = conductorLockHolder(d);
    return holder && !holder.turns ? refused(`conductor ledger is busy (${holder.run})`) : startRepair(d, r);
  });
  return got.ok ? got.value : refused(`conductor ledger is busy (${got.late})`);
}

/** The same, for many asks in one turn of the ledger. */
export async function repairAgainMany(d: ConductorDeps, rs: readonly RepairAsk[], waitMs: number): Promise<RepairAgain[]> {
  if (!rs.length) return [];
  if (!conductorLockHolder(d) && takeLock(d).ok) { try { return startRepairs(d, rs); } finally { releaseLock(d); } }
  const got = await withTurn(d, waitMs, (): RepairAgain[] => {
    const holder = conductorLockHolder(d);
    return holder && !holder.turns ? rs.map(() => refused(`conductor ledger is busy (${holder.run})`)) : startRepairs(d, rs);
  });
  return got.ok ? got.value : rs.map(() => refused(`conductor ledger is busy (${got.late})`));
}

/** `eln autopilot goal repair-many`: every PR is read first (open · still at its red head); the ones that pass share one ledger turn. */
export async function repairAgainManyDoor(d: ConductorDeps, rs: readonly Omit<RepairAsk, 'failures'>[], seatState: string, waitMs: number): Promise<RepairAgain[]> {
  const out: (RepairAgain | null)[] = [], asks: RepairAsk[] = [], slot: number[] = [];
  for (const r of rs) {
    const now = d.ports.prView(r.pr);
    if (now?.state === 'MERGED') { out.push({ outcome: 'merged', why: `PR #${r.pr} is MERGED` }); continue; }
    const why = !now ? `PR #${r.pr} could not be read` : now.state !== 'OPEN' ? `PR #${r.pr} is ${now.state}` : now.head !== r.head ? `PR #${r.pr} moved to ${now.head.slice(0, 12)}` : '';
    if (why) { out.push(refused(why)); continue; }
    slot.push(out.length); out.push(null); asks.push({ ...r, failures: newFailureNames(r.pr, r.head, seatState) });
  }
  const got = await repairAgainMany(d, asks, waitMs);
  slot.forEach((i, k) => { out[i] = got[k]!; });
  return out as RepairAgain[];
}

/** `eln autopilot goal repair`: the read and ledger turn share the caller's time bound. */
export async function repairAgainDoor(d: ConductorDeps, r: Omit<RepairAsk, 'failures'>, seatState: string, waitMs: number): Promise<RepairAgain> {
  const started = Date.now();
  if (waitMs <= 0) return refused(`PR #${r.pr} could not be read in time`);
  const now = d.ports.prView(r.pr, waitMs);
  if (!now) return refused(`PR #${r.pr} could not be read`);
  if (now.state === 'MERGED') return { outcome: 'merged', why: `PR #${r.pr} is MERGED` };
  if (now.state !== 'OPEN') return refused(`PR #${r.pr} is ${now.state}`);
  if (now.head !== r.head) return refused(`PR #${r.pr} moved to ${now.head.slice(0, 12)}`);
  const failures = newFailureNames(r.pr, r.head, seatState);
  const left = waitMs - (Date.now() - started);
  if (left <= 0) return refused(`PR #${r.pr} could not be repaired in time`);
  return repairAgain(d, { ...r, failures }, left);
}
