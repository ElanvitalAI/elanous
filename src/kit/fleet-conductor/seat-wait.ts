// SEATS-AND-GOALS-MEET — free fleet seats and waiting goals at the same time: how long, what holds the goals, and one step for it.
//
// S: 12-23 20:00 the fleet had seats free while 389 goals waited, 163 of them for more than 20 minutes on one cause (place-time). DSP
//    counted only idle hands, so it read «met». C: every waiting goal carries its reason (launch-wait.ts), and nobody acted on the reasons
//    as a whole. Q: what does DSP own here? A: the number and what holds the goals. The conductor launches; DSP never does.
// 세 얼굴: 관측 = <dsp>/fleet-seats.json (kpi.seat_and_goal_min · held by code · acts with the number before and after) / 판단 근거 = dsp agent.yaml seat_* policies /
//          수복과 인계 = host-side hold → the longest waiting go first · it did not help, or another hold → one repair for that cause, after two RUN-DOCTOR (kit/flow-step).
import { nextFlowSteps, type FlowPolicy, type FlowRow, type FlowStep } from '../flow-step/index.js';
import { HOST_SIDE_CODES, type LaunchWait } from './launch-wait.js';

export const SEATS_FILE = 'fleet-seats.json';
/** Holds that are right as they are: the goal waits for work that already runs, or for a rule that means to hold it. On 12-23 23:11 DSP opened
 *  a repair for `cause-first` (30 goals held on purpose until their cause is known) and for `repair-cap` (115 behind too many open repairs). */
const WAITS_RIGHTLY: readonly string[] = ['same-failure', 'repair-running', 'goal-hold', 'checkpoint-wait', 'cause-first', 'again-cause', 'repair-cap', 'clash-cap'];

export interface SeatGoal { readonly id: string; readonly status: string; readonly wait?: LaunchWait }
export interface SeatRow extends FlowRow {
  /** null = the room was not measured */ readonly free: number | null; readonly waiting: number;
  readonly samples: readonly { readonly at: string; readonly both: boolean | null }[];
  readonly kpi: { readonly seat_and_goal_min: number | null };
}
export interface SeatPolicy extends FlowPolicy { readonly windowMs: number; readonly gapMs: number }

/** Minutes of the window in which both were there. A gap between two looks longer than `gapMs` was not measured and counts for nothing. */
export function bothMinutes(samples: SeatRow['samples'], p: Pick<SeatPolicy, 'gapMs'>): number | null {
  let ms = 0, measured = 0;
  for (let i = 1; i < samples.length; i++) {
    const from = samples[i - 1]!, span = Date.parse(samples[i]!.at) - Date.parse(from.at);
    if (from.both === null || samples[i]!.both === null || !(span > 0) || span > p.gapMs) continue;
    measured += span;
    if (from.both) ms += span;
  }
  return measured ? Math.round(ms / 60_000) : null; // not-policy: milliseconds to minutes
}

export function lookAtSeats(goals: readonly SeatGoal[], free: number | null, last: SeatRow | null, p: SeatPolicy, now: Date): { row: SeatRow; steps: readonly FlowStep[] } {
  const waiting = goals.filter(g => g.status === 'verified'), at = now.toISOString();
  const samples = [...(last?.samples ?? []).filter(s => +now - Date.parse(s.at) <= p.windowMs && s.at < at), { at, both: free === null ? null : free > 0 && waiting.length > 0 }];
  const value = bothMinutes(samples, p), held = waiting.flatMap(g => (g.wait ? [{ id: g.id, code: g.wait.code, since: g.wait.since, why: g.wait.why }] : []));
  const seen = nextFlowSteps(held, value, last, p, code => (WAITS_RIGHTLY.includes(code) ? null : HOST_SIDE_CODES.includes(code) ? ['first'] : []), now);
  // Going first needs no way back: the mark ends when the goal is placed.
  return { row: { ...seen.row, free, waiting: waiting.length, samples, kpi: { seat_and_goal_min: value } }, steps: free ? seen.steps : [] };
}
