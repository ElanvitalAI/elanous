import type { BatchRow, Ledger } from './graph-nodes.js';

// BRAIN-FAILURE-ALARM: S: a subscription that stops answering ends every body it thinks for. C: 12-25 11:00–15:00, 83 Gemini subagents ended that
// way and nobody knew for four hours; new ones kept starting at full width. Q: how does the fleet notice by itself? A: count how the bodies of each
// subscription ended; over `failShare` it is said once and that subscription gets half its seats, and they come back step by step.
// Observation: `brain-alarm` events and one mail per change · judgement: the counts in both · recovery: the seats, and the mail when they are back.

export interface BrainAlarmPolicy { readonly windowMin: number; readonly failShare: number; readonly okShare: number; readonly minJobs: number; readonly tell: readonly string[] }
export interface BrainAlarm { cap: number; at: string; ended: number; cut: number }
export interface BrainAlarmChange { readonly brain: string; readonly kind: 'narrowed' | 'widened' | 'over'; readonly from: number; readonly to: number; readonly ended: number; readonly cut: number }

export function brainAlarmPolicy(raw: unknown): BrainAlarmPolicy | undefined {
  if (raw === undefined) return undefined;
  const r = raw as Record<string, unknown>, tell = r.tell;
  const at = (k: string, max: number): number => {
    const v = r[k];
    if (typeof v !== 'number' || !(v > 0) || v > max) throw new Error(`fleet-conductor policy: brain_alarm.${k} invalid`);
    return v;
  };
  if (!Array.isArray(tell) || !tell.length || !tell.every(t => typeof t === 'string' && t)) throw new Error('fleet-conductor policy: brain_alarm.tell invalid');
  return { windowMin: at('window_min', 1_440), failShare: at('fail_share', 1), okShare: at('ok_share', 1), minJobs: at('min_jobs', 1_000), tell: tell as string[] };
}

/** How the bodies of each subscription ended since `from`: a body its brain left (`cut`) says nothing about the goal. */
function endings(batches: readonly BatchRow[], from: (brain: string) => number): Map<string, { ended: number; cut: number }> {
  const out = new Map<string, { ended: number; cut: number }>();
  for (const b of batches) {
    const brain = b.brain?.payer, at = Date.parse(b.finishedAt ?? '');
    if (!brain || !(at >= from(brain))) continue;
    const row = out.get(brain) ?? { ended: 0, cut: 0 };
    for (const o of b.outcomes ?? []) { row.ended++; if (o.class === 'brain') row.cut++; }
    out.set(brain, row);
  }
  return out;
}

/** One look: changes `l.brainAlarms` and says what changed. Only endings after the last change judge the seats set by it. */
export function lookAtBrains(l: Pick<Ledger, 'batches' | 'brainAlarms'>, p: BrainAlarmPolicy, seats: number, now: Date): BrainAlarmChange[] {
  const alarms = l.brainAlarms ?? {}, windowMs = p.windowMin * 60_000, changes: BrainAlarmChange[] = [];
  const seen = endings(Object.values(l.batches), brain => Math.max(+now - windowMs * (alarms[brain] ? 2 : 1), alarms[brain] ? Date.parse(alarms[brain].at) : 0));
  for (const brain of new Set([...seen.keys(), ...Object.keys(alarms)])) {
    const { ended, cut } = seen.get(brain) ?? { ended: 0, cut: 0 }, old = alarms[brain], from = Math.min(old?.cap ?? seats, seats), age = old ? +now - Date.parse(old.at) : 0;
    const say = (kind: BrainAlarmChange['kind'], to: number): void => {
      if (kind === 'over') delete alarms[brain]; else alarms[brain] = { cap: to, at: now.toISOString(), ended, cut };
      changes.push({ brain, kind, from, to, ended, cut });
    };
    if (ended >= p.minJobs && cut / ended > p.failShare && (!old || age >= windowMs)) say('narrowed', Math.max(1, Math.floor(from / 2)));
    // Few seats end few bodies: after two windows without a new alarm the seats widen on what there is.
    else if (old && age >= windowMs && (ended >= p.minJobs ? 1 - cut / ended >= p.okShare : age >= 2 * windowMs && cut <= ended * p.failShare)) say(from * 2 >= seats ? 'over' : 'widened', Math.min(seats, from * 2));
  }
  if (Object.keys(alarms).length) l.brainAlarms = alarms; else delete l.brainAlarms;
  return changes;
}

/** The seats a subscription may use now. `brain` may name an account of it (`payer:account`). */
export const seatsOf = (l: Pick<Ledger, 'brainAlarms'>, brain: string, seats: number): number =>
  Math.min(seats, l.brainAlarms?.[brain]?.cap ?? l.brainAlarms?.[brain.split(':')[0]!]?.cap ?? seats);
