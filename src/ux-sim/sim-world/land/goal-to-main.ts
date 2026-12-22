// GOAL-TO-MAIN — the real graph, runner, ARG append and policy walk one goal; only the doors' answers and the clock are synthetic.
import assert from 'node:assert/strict';
import { deskAnswer, implementOutcome, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowAnswer, FlowGate, FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario } from '../types.js';

const no = (code: string, why = code): FlowAnswer => ({ ok: false, code, why });
/** Answers per gate, taken in order; a gate with none left passes. `repairs: false` = the shadow. */
async function walk(answers: Partial<Record<FlowGate, FlowAnswer[]>>, o: { repairs?: boolean; prior?: FlowRow[]; moveOnce?: FlowGate; stuck?: boolean; fleet?: Awaited<ReturnType<FlowPorts['implemented']>>[]; landing?: FlowAnswer[]; main?: FlowAnswer[]; busy?: number } = {}) {
  let clock = 0, head = 1, moved = false;
  const rows: FlowRow[] = [...o.prior ?? []], asked: string[] = [], repaired: string[] = [], seats: string[] = [], start = rows.length;
  const ports: FlowPorts = {
    implemented: async () => o.fleet ? o.fleet.shift() : 7, headOf: async () => String(head).repeat(40),
    gate: async name => {
      asked.push(`${name}@${head}`);
      if (name === o.moveOnce && !moved) { moved = true; head++; return no('pending'); }
      return answers[name]?.shift() ?? { ok: true, evidence: 'pass' };
    },
    repair: async (_, r) => { if (o.busy) { o.busy--; return 'busy'; } repaired.push(`${r.code}:${r.act}:${r.step}`); if (!o.stuck) head++; return null; },
    seats: async limit => { seats.push(limit); },
    landed: async () => o.landing?.shift() ?? { ok: true, landed: !!o.main, evidence: '' }, confirm: async () => o.main?.shift() ?? { ok: true, evidence: '' },
    rows: () => rows, record: r => { rows.push(r); }, now: () => clock, sleep: async ms => { clock += ms; },
  };
  const r = await runGoalFlow(ports, o.repairs ?? true);
  return { end: r.run.path.at(-1), green: r.green, status: r.run.status, reason: r.run.reason, asked, repaired, seats, rows: rows.slice(start), landedAt: rows.find(x => x.node === 'land')?.head?.[0] };
}
const scene = (id: string, title: string, body: () => Promise<void>): SimWorldScenario => ({ id, title, async run() {
  try { await body(); return { ok: true as const }; } catch (error) { return { ok: false as const, reason: 'the walk differs', diff: String(error).slice(0, 1500) }; }
} });

export const simWorldScenarios: SimWorldScenario[] = [
  scene('GOAL-TO-MAIN-GREEN', 'A clean PR passes every gate once and nothing is merged', async () => {
    const r = await walk({}, { repairs: false });
    assert.deepEqual([r.green, r.end, r.asked, r.repaired], [true, 'shadow', ['merge-state@1', 'checks@1', 'types@1', 'review@1'], []], r.reason);
  }),
  scene('GOAL-TO-MAIN-REPAIR-RECHECKS', 'A type error gets one repair body, and every gate runs again on the new head', async () => {
    const r = await walk({ types: [no('type-error', 'a.ts(1,1): TS2322')] });
    assert.deepEqual([r.green, r.repaired, r.landedAt], [true, ['type-error:repair:same'], '2'], r.reason);
    assert.deepEqual(r.asked, ['merge-state@1', 'checks@1', 'types@1', 'merge-state@2', 'checks@2', 'types@2', 'review@2']);
  }),
  scene('GOAL-TO-MAIN-LADDER-THEN-PERSON', 'The same refusal climbs to another brain, then another body, then a person', async () => {
    const r = await walk({ checks: Array.from({ length: 9 }, () => no('new-failure', 'x.test.ts > y')) });
    assert.deepEqual([r.green, r.end, r.repaired], [false, 'person', ['new-failure:repair:same', 'new-failure:repair:other-brain', 'new-failure:repair:other-body']], r.reason);
    const again = await walk({ checks: [no('ratchet')] }, { prior: r.rows });
    assert.deepEqual([again.end, again.repaired], ['person', []], 'a second run must not get a fresh count');
  }),
  scene('GOAL-TO-MAIN-CONFLICT-MERGES', 'A conflict gets a merge, not a rewrite; a repair that delivers nothing still counts', async () => {
    const r = await walk({ 'merge-state': [no('conflict', 'a.ts')] });
    assert.deepEqual([r.green, r.repaired], [true, ['conflict:merge:same']], r.reason);
    const stuck = await walk({ checks: Array.from({ length: 9 }, () => no('new-failure')) }, { stuck: true });
    assert.deepEqual([stuck.end, stuck.repaired.length], ['person', 3]);
  }),
  scene('GOAL-TO-MAIN-WAITS', 'A full pool asks for seats by the limit name once, a red main waits, and neither is a repair', async () => {
    const r = await walk({ 'merge-state': [no('main-red')], checks: [no('no-host', 'aws lane 6/6'), no('no-host', 'aws lane 6/6'), no('pending')] });
    assert.deepEqual([r.green, r.repaired, r.seats], [true, [], ['aws lane 6/6']], r.reason);
    assert.equal(r.rows.find(x => x.node === 'checks')!.sec, 90);
  }),
  scene('GOAL-TO-MAIN-HEAD-MOVES', 'A push during a gate starts the gates over: no result of the old head counts', async () => {
    const r = await walk({}, { moveOnce: 'types' });
    assert.deepEqual([r.green, r.landedAt, r.asked.slice(-4)], [true, '2', ['merge-state@2', 'checks@2', 'types@2', 'review@2']], r.reason);
  }),
  scene('GOAL-TO-MAIN-SHADOW-RED', 'A shadow repairs nothing and says what it would have done; an unknown code goes to a person', async () => {
    const r = await walk({ types: [no('type-error', 'a.ts')] }, { repairs: false });
    assert.deepEqual([r.green, r.end, r.repaired, r.rows.at(-1)!.why], [false, 'person', [], 'shadow: would repair · a.ts'], r.reason);
    const unknown = await walk({ review: [no('gate-off')] });
    assert.deepEqual([unknown.green, unknown.end, unknown.repaired], [false, 'person', []]);
  }),
  scene('GOAL-TO-MAIN-DESK-ENDED', 'A check the desk cancelled for a closed PR ends the walk; it is not asked for again and again', async () => {
    const job = { key: 'cheap-check-1', host: 'sim-pad' }, closed = deskAnswer({ ...job, status: 'cancelled', cancellation: { by: 'gate-desk', why: 'pr-closed: #7 is not open (merged or closed)' } });
    const r = await walk({ checks: [deskAnswer({ ...job, status: 'queued' }), closed] });
    assert.deepEqual([r.green, r.end, r.repaired, r.asked.filter(x => x.startsWith('checks')).length], [false, 'person', [], 2], r.reason);
    assert.deepEqual([deskAnswer({ ...job, status: 'lost' }), deskAnswer({ ...job, status: 'done', result: { rc: 1, outTail: 'scripts/ratchets/a.test.ts > x' } as never })].map(a => !a.ok && a.code), ['no-host', 'ratchet']);
  }),
  scene('GOAL-TO-MAIN-FLEET-TO-CONFIRM', 'The fleet makes the PR, a person lands it, and the walk ends only when main is green past the landing', async () => {
    const r = await walk({}, { fleet: [undefined, undefined, 7], landing: [no('pending'), { ok: true, landed: true, evidence: 'abc' }], main: [no('pending'), no('main-red'), { ok: true, evidence: 'green' }] });
    assert.deepEqual([r.green, r.end, r.rows.map(x => `${x.node}:${x.sec}`)], [true, 'done', ['implement:60', 'merge-state:0', 'checks:0', 'types:0', 'review:0', 'land:30', 'confirm:60']], r.reason);
  }),
  scene('GOAL-TO-MAIN-FLEET-NO-PR', 'A goal already in main ends done with no gate; a blocked, empty or unknown one goes to a person with its reason', async () => {
    const as = (cls?: string, pr?: string) => implementOutcome({ ok: !!pr, summary: 'card', ...(pr ? { outputPr: pr } : {}) }, cls ? { class: cls, reason: `why ${cls}` } : undefined);
    assert.equal(as('pr', '7'), 7);
    const already = await walk({}, { fleet: [as('verified-elsewhere')] });
    assert.deepEqual([already.end, already.asked], ['done', []], already.reason);
    for (const cls of ['blocked', 'empty', undefined]) {
      const r = await walk({}, { fleet: [as(cls)] });
      assert.deepEqual([r.green, r.end, r.asked, r.rows[0]!.code, r.rows[0]!.why], [false, 'person', [], cls ?? 'unknown', cls ? `why ${cls}` : 'card']);
    }
  }),
  scene('GOAL-TO-MAIN-REPAIR-BUSY', 'A PR another repair holds is asked again, not counted twice', async () => {
    const r = await walk({ checks: [no('new-failure')] }, { busy: 2 });
    assert.deepEqual([r.green, r.repaired.length, r.rows.filter(x => x.node === 'repair').length], [true, 1, 1], r.reason);
  }),
];
