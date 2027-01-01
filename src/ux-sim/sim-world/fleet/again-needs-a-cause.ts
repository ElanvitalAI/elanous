// AGAIN-NEEDS-A-CAUSE — the real conductor graph over a day's ledger, stand-in servers and the doctor's own queue door.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { fleetFailures } from '../../../kit/fleet-conductor/doctor-triage.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { ledgerPath, readLedger, runConductorNode, walkConductorGraph, type BatchRow, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGAIN-NEEDS-A-CAUSE', title: 'A goal that ran three times today starts again only with a named cause, and one out of time twice is cut',
  async run(ctx) {
    // Each case is one goal with the causes of its past starts and how many hours ago they were.
    const cases: Record<string, { causes: string[]; hours?: number; row?: Partial<GoalRow>; cls?: GoalOutcome['class'] }> = {
      NAMED: { causes: ['no-change', 'left-unfinished', 'no-change', 'push-refused'] },
      UNSAID: { causes: ['unnamed', 'unnamed', 'unnamed'] },
      GREEN: { causes: ['no-change', 'no-change', 'no-change'] },
      LANDED: { causes: ['no-change', 'no-change', 'no-change'] },
      TWICE: { causes: ['no-change', 'left-unfinished'] },
      SERVERS: { causes: ['host-lost', 'renewal-stopped', 'main-already-green', 'host-lost', 'no-change'] },
      YESTERDAY: { causes: ['no-change', 'no-change', 'no-change'], hours: 30 },
      REPAIR: { causes: ['no-change', 'no-change', 'no-change', 'no-change'], row: { kind: 'main-red' } },
      SLOW: { causes: ['no-change', 'body-time-limit', 'turn-count-limit'] },
      ASKED: { causes: ['no-change', 'no-change', 'no-change'], row: { askRunId: 'ask-1' } as Partial<GoalRow> },
      WHOLE: { causes: ['body-time-limit', 'body-time-limit'], row: { terms: { whole: true } } },
    };
    const probe = world(ctx.universeRoot, 'clock', { goals: [], batches: [] }), t0 = +probe.d('t').now;
    const batches = Object.entries(cases).flatMap(([id, c]) => c.causes.map((cause, i) => {
      const at = new Date(t0 - ((c.hours ?? 0) + c.causes.length - i) * HOUR).toISOString();
      return { id: `${id}-${i}`, host: 'old', goals: [id], at, finishedAt: at, state: 'ended', executionPath: 'capsule', account: null,
        outcomes: [{ goal: id, class: c.cls ?? 'agent-fail', cause, action: 'look', reason: `${id} ended: ${cause}`, wallMin: 9, peakRssMb: 1, body: 'child-harness' }] };
    }));
    const goals = Object.entries(cases).map(([id, c]) => ({ ...goal(id, 'verified'), batch: `${id}-${c.causes.length - 1}`, ...c.row })) as unknown as GoalRow[];
    const w = world(ctx.universeRoot, 'day', { goals, batches: batches as never, hosts: Object.keys(cases).map((_, i) => `h${i}`) });
    const ran = (id: string): boolean => w.seen.launched.some(x => x.endsWith(`:${id}`));
    const held = (): string[] => Object.values(w.goals()).filter(g => g.wait?.code === 'again-cause').map(g => g.id).sort();
    const fail = (what: string, x: unknown) => simWorldFailure(`${what} · ${JSON.stringify(x).slice(0, 600)}`);
    const rounds = async (from: number, n = 4) => { for (let i = 0; i < n; i++) await walkConductorGraph(w.d(`r${from + i}`, from + i)); };
    await rounds(0);
    const seen = () => ({ launched: w.seen.launched, waits: Object.fromEntries(Object.values(w.goals()).map(g => [g.id, `${g.status}:${g.wait?.code ?? ''}`])) });
    if (held().join() !== 'GREEN,LANDED,NAMED,UNSAID' || ran('NAMED') || ran('UNSAID')) return fail('three counted starts in a day wait for a cause, and no other goal does', { held: held(), ...seen() });
    // Enter the production placement node again, with only the outside completion facts changed.
    const next = w.d('completion', 5);
    next.ports.crossStatus = () => new Map([['GREEN', 'green']]);
    next.ports.mainSubjectsRead = () => ['LANDED completed (#12345)'];
    await runConductorNode('place', next);
    if (w.goals().GREEN?.status !== 'done' || w.goals().GREEN?.wait?.code !== 'closed-elsewhere') return fail('green board row ends a goal waiting after three starts on the next placement', seen());
    if (w.goals().LANDED?.status !== 'done' || w.goals().LANDED?.wait?.code !== 'already-on-main') return fail('merged PR ends a goal waiting after three starts on the next placement', seen());
    if (held().join() !== 'NAMED,UNSAID' || ran('GREEN') || ran('LANDED')) return fail('unfinished goals remain held and completed goals do not launch', seen());
    await runConductorNode('place', w.d('repeat', 6));
    if (w.goals().GREEN?.status !== 'done' || w.goals().LANDED?.status !== 'done' || ran('GREEN') || ran('LANDED')) return fail('completion survives another placement without launching', seen());
    for (const id of ['TWICE', 'SERVERS', 'YESTERDAY', 'WHOLE']) if (!ran(id)) return fail(`${id} goes out again`, seen());
    if (!w.goals().SLOW?.splitTried || w.goals().SLOW?.isolationLevel !== 'L3' || !ran('SLOW')) return fail('a goal out of time twice goes out to be cut', { slow: w.goals().SLOW, ...seen() });
    if (w.goals().WHOLE?.splitTried) return fail('a goal that must stay whole is not cut', w.goals().WHOLE);
    // The doctor sees both, answers the one whose cause has a way, and opens a repair for the one nobody could name.
    const l = readLedger({ dir: w.dir }), read = fleetFailures(l.goals, l.batches as Record<string, BatchRow>, { now: +w.d('x', 5).now, windowMs: 24 * HOUR, settleMs: 0, waitMs: 0 }).open.filter(f => held().includes(f.goal));
    const named = read.find(f => f.goal === 'NAMED'), unsaid = read.find(f => f.goal === 'UNSAID');
    if (named?.cause !== 'push-refused' || named.times !== 1 || named.way !== 'again' || !unsaid || unsaid.times < 2) return fail('the doctor reads both held goals with their last cause', read);
    const doctor = liveDeps(join(ctx.universeRoot, 'day'));
    await withPolicies({ fleet_note_chars: 500 }, async () => { doctor.sendGoal!(named, w.d('x', 5).now); doctor.sendGoal!(unsaid, w.d('x', 5).now); });
    await rounds(6);
    if (!ran('NAMED') || held().includes('NAMED')) return fail('a named cause lets the goal start', seen());
    if (ran('UNSAID') || held().join() !== 'UNSAID') return fail('an answer that names nothing does not', seen());
    // Nobody answers: the day's window lets it go.
    await rounds(26 * 60, 3);
    if (!ran('UNSAID')) return fail('without an answer the window ends the wait', seen());
    ctx.recorder.event('again:needs-cause', { launched: w.seen.launched.length, ledgerBytes: readFileSync(ledgerPath({ dir: w.dir }), 'utf8').length });
    return { ok: true };
  },
}];
