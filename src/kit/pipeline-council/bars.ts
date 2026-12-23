// SAME-ORDER-ONCE-A-DAY: an order that did nothing is not sent again for a day. On 12-22 every hourly council ordered land-repair-lane, and
// the lever answered 66 times out of 67 that it had nothing to repair. Pure: `barredOrders` gets the lever's answers and the last minutes.

export interface LeverSaid { readonly at: string; readonly lever?: string; readonly result: string; readonly why?: string }
interface Stage { readonly id: string; readonly red?: boolean | null; readonly value: number | null; readonly queue: number | null }
export interface Meeting { readonly at: string; readonly decisions?: readonly { readonly stage: string | null; readonly owner?: string; readonly action?: string }[]; readonly pipeline?: { readonly stages: readonly Stage[] } | null }
export interface Outcome { readonly at: string; readonly result: string; readonly why: string }

/** More done an hour, or less waiting, by this share is «better». */
export function better(was: Stage, now: Stage, ratio: number): boolean {
  return now.red === false || (was.value !== null && now.value !== null && now.value > was.value * (1 + ratio))
    || (was.queue !== null && now.queue !== null && now.queue < was.queue * (1 - ratio));
}

/** Why the outcomes bar an act · null = free. A failure bars for `hours`; only a better result after it frees the act earlier. */
export function barWhy(outcomes: readonly Outcome[], hours: number, nowMs: number): string | null {
  const recent = outcomes.filter(o => nowMs - Date.parse(o.at) < hours * 3_600_000).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)); // not-policy: unit conversion
  const freed = recent.map(o => o.result).lastIndexOf('better'), since = recent.slice(freed + 1);
  return since.length ? `${since.at(-1)!.why} (${since.length} in ${hours} h)` : null;
}

/** What came of one owner's lever: its own refusals, and for each meeting that gave it this order, whether it ran and the stage got better by the next reading.
 *  Each outcome carries the time of the order, so a late next meeting never stretches the day. */
export function leverOutcomes(owner: string, lever: string, said: readonly LeverSaid[], meetings: readonly Meeting[], now: Meeting, ratio: number): Outcome[] {
  const answers = said.filter(s => s.lever === lever), out: Outcome[] = answers.filter(s => s.result === 'failed').map(s => ({ at: s.at, result: 'failed', why: s.why || 'the lever failed' }));
  const readings = [...meetings, now], between = (s: LeverSaid, from: string, to: string) => Date.parse(s.at) >= Date.parse(from) && Date.parse(s.at) < Date.parse(to);
  meetings.forEach((m, i) => {
    const next = readings[i + 1]!, stages = (m.decisions ?? []).filter(d => d.action === lever && d.owner === owner).map(d => d.stage);
    if (!stages.length) return;
    const heard = answers.filter(s => between(s, m.at, next.at) && s.result !== 'intent');
    if (heard.some(s => s.result === 'failed')) return;
    if (!heard.some(s => s.result === 'pulled')) { out.push({ at: m.at, result: 'not-run', why: 'nobody ran it' }); return; }
    const pairs = stages.flatMap(id => { const was = m.pipeline?.stages.find(s => s.id === id), is = next.pipeline?.stages.find(s => s.id === id); return was && is ? [[was, is] as const] : []; });
    if (pairs.length) out.push(pairs.some(([was, is]) => better(was, is, ratio)) ? { at: m.at, result: 'better', why: 'the stage got better' }
      : { at: m.at, result: 'no-effect', why: 'it ran and the stage did not get better' });
  });
  return out;
}
