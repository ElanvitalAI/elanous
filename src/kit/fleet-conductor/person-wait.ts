// PERSON-WAIT-FREES-SEAT — a fleet job waiting for a person gives back its body, seat, and paid server,
// persists its checkpoint, and resumes from the same place once when the answer arrives (even after a restart).
import { join } from 'node:path';
import {
  answerPersonWait,
  enterPersonWait,
  personWaitFolderStore,
  resumePersonWait,
  type PersonWaitStore,
  type SavedWork,
} from '../handover/index.js';
import type { HandoverFacts } from '../../worker/handover-note.js';
import { atTurn, event, hostBatchRoom, readLedger, saveLedger, type ConductorDeps, type GoalRow, type Ledger } from './graph-nodes.js';
import { lentRows } from './seat-lease.js';
import { withTurn } from './turn.js';

export interface GoalPersonSaved {
  readonly base: string;
  readonly head: string;
  readonly branch?: string;
  readonly host: string;
  readonly ref?: string;
  readonly note?: HandoverFacts;
}

export interface GoalPersonWait {
  readonly question: string;
  readonly at: string;
  readonly turn: number;
  readonly saved?: GoalPersonSaved;
  readonly answer?: string;
  readonly answeredAt?: string;
  readonly resumedAt?: string;
}

export const personWaitStoreOf = (d: Pick<ConductorDeps, 'dir'>): PersonWaitStore =>
  personWaitFolderStore(join(d.dir, 'person-waits'));

const toSavedWork = (work: string, turn: number, at: number, saved?: GoalPersonSaved): SavedWork | null =>
  saved ? { work, base: saved.base, head: saved.head, turn, at, stopped: true, ...(saved.note ? { note: saved.note } : {}) } : null;

/** Release body, lent seat, and paid server for a goal entering human-input wait on the ledger. */
export async function pauseOnLedger(
  d: ConductorDeps,
  l: Ledger,
  g: GoalRow,
  input: { readonly question: string; readonly saved?: GoalPersonSaved },
): Promise<{ readonly ok: true; readonly freedBody: boolean; readonly freedSeats: number; readonly freedPaidServer: string | null } | { readonly ok: false; readonly no: string }> {
  const question = input.question.trim();
  if (!question) return { ok: false, no: 'a person wait needs a question' };
  if (g.status === 'waiting-person') return { ok: false, no: `${g.id} is already waiting for a person` };

  const nowMs = d.now.getTime(), nowIso = d.now.toISOString();
  const prevBatch = g.batch, prevHost = g.host;
  const turn = (g.personWait?.turn ?? g.attempts ?? 0) + 1;
  const store = personWaitStoreOf(d);

  const saved = input.saved;
  const entered = await enterPersonWait(store, {
    work: g.id,
    question,
    turn,
    at: nowMs,
    saved: toSavedWork(g.id, turn, nowMs, saved),
  });
  if (!entered.ok) return entered;

  g.status = 'waiting-person';
  delete g.batch;
  delete g.host;
  g.why = `waiting for person: ${question.slice(0, 160)}`;
  g.progressAt = nowIso;
  g.personWait = { question, at: nowIso, turn, ...(saved ? { saved } : {}) };

  let freedBody = false;
  if (prevBatch && l.batches[prevBatch]) {
    const b = l.batches[prevBatch]!;
    const stillPlaced = b.goals.some(id => id !== g.id && l.goals[id]?.batch === prevBatch && l.goals[id]?.status === 'placed');
    if (!stillPlaced && b.state === 'placed') {
      b.state = 'harvested';
      b.finishedAt = nowIso;
      delete b.shipping;
      delete b.splitPending;
      delete b.unread;
      freedBody = true;
    }
  }

  let freedSeats = 0;
  if (l.lent) {
    for (const s of lentRows(l)) {
      const sameWork = s.batch === g.id || s.captain === g.id || (prevBatch && s.batch === prevBatch && !Object.values(l.goals).some(o => o.id !== g.id && o.batch === prevBatch && o.status === 'placed'));
      if (sameWork) {
        delete l.lent[s.seat];
        freedSeats++;
      }
    }
    if (freedSeats) event(d, { kind: 'seats-back', cell: g.id, seats: freedSeats, why: 'waiting-person' });
  }

  let freedPaidServer: string | null = null;
  if (prevHost && d.ports.market && d.ports.releasePaidServer && d.ports.market(prevHost) !== 'local' && hostBatchRoom(d, l, prevHost).placed === 0) {
    d.ports.releasePaidServer(prevHost, `waiting-person:${g.id}`);
    freedPaidServer = prevHost;
  }

  event(d, {
    kind: 'person-wait-entered',
    cell: g.id,
    host: prevHost ?? null,
    batch: prevBatch ?? null,
    freedBody,
    freedSeats,
    freedPaidServer,
    question: question.slice(0, 160),
    turn,
    hasSaved: !!saved,
  });
  return { ok: true, freedBody, freedSeats, freedPaidServer };
}

/** Pause a goal for human input under the conductor turn lock. */
export async function pauseGoalForPerson(
  d: ConductorDeps,
  goalId: string,
  input: { readonly question: string; readonly saved?: GoalPersonSaved; readonly expectedBatch?: string; readonly save?: (l: Ledger, g: GoalRow) => GoalPersonSaved | null },
): Promise<{ readonly ok: true; readonly freedBody: boolean; readonly freedSeats: number; readonly freedPaidServer: string | null } | { readonly ok: false; readonly no: string }> {
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, async () => {
    const l = readLedger(d);
    const g = l.goals[goalId];
    if (!g) return { ok: false as const, no: `unknown goal ${goalId}` };
    if (input.expectedBatch && (g.status !== 'placed' || g.batch !== input.expectedBatch || l.batches[input.expectedBatch]?.state !== 'placed')) return { ok: false as const, no: 'the placement changed' };
    const saved = input.save ? input.save(l, g) : input.saved;
    if (input.save && !saved) return { ok: false as const, no: 'the checkpoint is not available' };
    const res = await pauseOnLedger(atTurn(d), l, g, { question: input.question, ...(saved ? { saved } : {}) });
    if (res.ok) saveLedger(atTurn(d), l);
    return res;
  });
  if (!r.ok) return { ok: false, no: `the ledger stayed with ${r.late}` };
  return r.value;
}

/** Record a person's answer for a waiting goal. Empty answers and duplicates are refused. */
export async function answerGoalPersonWait(
  d: ConductorDeps,
  goalId: string,
  answer: string,
): Promise<{ readonly ok: true; readonly answer: string } | { readonly ok: false; readonly already?: 'answered' | 'resumed'; readonly no: string }> {
  const store = personWaitStoreOf(d);
  const ans = answerPersonWait(store, goalId, answer, d.now.getTime());
  if (!ans.ok) return ans;

  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => {
    const l = readLedger(d);
    const g = l.goals[goalId];
    if (g?.status === 'waiting-person' && g.personWait) {
      g.personWait = { ...g.personWait, answer: ans.record.answer, answeredAt: d.now.toISOString() };
      g.progressAt = d.now.toISOString();
      saveLedger(atTurn(d), l);
    }
  });
  if (!r.ok) return { ok: false, no: `the ledger stayed with ${r.late}` };
  event(d, { kind: 'person-wait-answered', cell: goalId });
  return { ok: true, answer: ans.record.answer! };
}

/** Resume any waiting-person goals whose answer has arrived (including answers recorded before a restart). */
export async function resumeAnsweredPersonWaits(d: ConductorDeps, l: Ledger): Promise<string[]> {
  const store = personWaitStoreOf(d);
  const lockDir = join(d.dir, 'person-waits', '.locks');
  const resumed: string[] = [];

  for (const g of Object.values(l.goals)) {
    if (g.status !== 'waiting-person') continue;
    const row = store.read(g.id);
    if (!row || (row.status !== 'answered' && row.status !== 'resumed')) continue;

    let turn: number;
    let from: string | null;
    let answer: string;
    if (row.status === 'answered') {
      const r = await resumePersonWait(store, g.id, {
        now: () => d.now.getTime(),
        lockDir,
        place: () => g.id,
        own: (_work, t) => t + 1,
        start: () => true,
      });
      if (!r.ok) continue;
      turn = r.turn;
      from = r.from;
      answer = r.answer;
    } else {
      // A cut between store.write('resumed') and saveLedger: finish the ledger transition once without re-running start.
      if (!row.answer?.trim()) continue;
      turn = row.resumedTurn ?? row.turn + 1;
      from = row.saved?.head ?? null;
      answer = row.answer;
    }

    const nowIso = d.now.toISOString();
    const saved = g.personWait?.saved;
    g.status = 'verified';
    g.why = 'person answered';
    g.progressAt = nowIso;
    if (saved) {
      g.resumedFrom = {
        ...(saved.branch ? { branch: saved.branch } : {}),
        host: saved.host,
        head: saved.head,
        ref: saved.ref ?? saved.head,
        at: nowIso,
      };
    }
    if (g.personWait) {
      g.personWait = {
        ...g.personWait,
        answer,
        answeredAt: g.personWait.answeredAt ?? nowIso,
        resumedAt: nowIso,
      };
    }
    const note = `\n\nPerson answer: ${answer}`;
    if (g.goal && !g.goal.includes(note)) g.goal = `${g.goal}${note}`;
    resumed.push(g.id);
    event(d, { kind: 'person-wait-resumed', cell: g.id, turn, from });
  }

  return resumed;
}
