// FAILURE-CASES-GET-A-CAPTAIN. S: on 12-28 seven repeated failures held 107 goals and nobody looked for a cause.
// Q: does a captain with several elans repair them without a person? A: the real round over a real inbox, ledger, goal queue and placement.
// Only the brains, the code reads and the pull request states are given here.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainPolicy, captainRound, goalsBehind, withCaseView, type CaptainPorts } from '../../../kit/failure-inbox/captain.js';
import { inboxSnapshot } from '../../../kit/failure-inbox/snapshot.js';
import { graphLine, tellOwner } from '../../../kit/failure-inbox/captain-run.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { applyPendingClose, endWhatIsOver, failures, queuePendingClose, promoteRepeatFailures, recordFleetOutcome, type Failure } from '../../../kit/failure-inbox/index.js';
import { takeCloseQueue } from '../../../kit/fleet-conductor/close-queue.js';
import { takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, T0 = Date.parse('2026-12-28T06:00:00.000Z');
const CAUSES = { lost: ['the runner lost its lease while it packed', 'the pack step found no lease file'], quota: ['the mirror refused the push'] };
type Turn = { who: string; user: string };

async function world(root: string, seed: number, lines: readonly string[]) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'land-graph'), { recursive: true }); mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true });
  const set = await setOpsValue({ key: 'fleet-conductor.yaml#board.cause_first.on', value: true, by: 'TC', why: 'Synthetic switch' }, { stateRoot: root });
  assert.ok(set.ok, JSON.stringify(set));
  const goal = (id: string): GoalRow => ({ id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
    at: new Date(T0).toISOString(), attempts: 0, triedHosts: [], goal: `Synthetic ${id}` } as unknown as GoalRow);
  const goals: Record<string, GoalRow> = {}, order = seed % 2 ? lines : [...lines].reverse();
  for (const line of order) for (let i = 0; i < 6; i++) { // six of ten goals: a mass case by share
    const id = `WORK-${seed}-${lines.indexOf(line)}-${i}`;
    if (i < 2) goals[id] = goal(id);
    recordFleetOutcome(line, { kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: `fleet:${line}`, evidence: `${line}: batch ${i}`, fleetTotal: 10 }, root, T0, JSON.stringify([`b${i}`, id]), { git: () => ({ status: 1, stdout: '', stderr: 'synthetic' }), serverBuilds: new Map() });
  }
  promoteRepeatFailures(root, T0, () => {});
  const rows = failures(root);
  assert.equal(rows.filter(r => r.mass).length, lines.length, 'every line is one mass case');
  const struct = goal(`FAIL-STRUCT-${rows[0]!.id}`); goals[struct.id] = struct; // the goal that says only «repair this record»
  const save = (l: unknown) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  save({ goals, batches: {}, pregates: {} });
  const p = loadFleetConductorPolicy(undefined, root);
  /** The real placement: what it starts, and why the rest stands still. */
  const place = (at: number): string[] => {
    const sent: string[] = [], ports = { hosts: () => ['host-1'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'synthetic' }),
      launch: (_h: string, _b: string, r: readonly { id: string }[]) => { sent.push(...r.map(x => x.id)); return { ok: true, detail: 'synthetic' }; } };
    const d = { dir, runId: 'captain', ports, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 } } };
    for (let i = 0; i < 2; i++) nodePlace({ ...d, now: new Date(at + i * 60_000) } as unknown as ConductorDeps);
    return sent;
  };
  /** The conductor's own turn: it takes the queued goals and closes. */
  const conduct = (at: number): void => {
    const l = readLedger({ dir }), took = takeGoalQueue(dir, l.goals as never, 100), closed = takeCloseQueue(dir, l.goals as never, 100, (req, g) => applyPendingClose(req, g, at));
    assert.deepEqual([took.refused, closed.refused], [[], []]);
    save(l); took.settle(); closed.settle();
  };
  const land = (prs: Record<string, number>): void => {
    const l = readLedger({ dir });
    for (const [id, pr] of Object.entries(prs)) Object.assign(l.goals[id]!, { status: 'done', pr });
    save(l);
    writeFileSync(join(root, 'land-graph', 'cell-link-state.json'), JSON.stringify({ done: Object.fromEntries(Object.values(prs).map(pr => [pr, {}])) }));
    writeFileSync(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), '{}');
  };
  const queued = (): string[] => takeGoalQueue(dir, readLedger({ dir }).goals as never, 100).taken.filter(id => id.startsWith('CASE-REPAIR-')).sort();
  const add = (g: Partial<GoalRow> & { id: string }): void => { const l = readLedger({ dir }); l.goals[g.id] = { ...goal(g.id), ...g }; save(l); };
  return { root, dir, struct: struct.id, place, conduct, land, queued, add, goals: () => readLedger({ dir }).goals, rows: () => failures(root) };
}

/** Brains that answer by the words of the records. `refuse` says how often the checker says no. */
function brains(over: { verdict?: string; cells?: Map<string, boolean>; refuse?: number; landed?: (files: readonly string[], since: number) => boolean; tested?: () => boolean; captain?: () => void; elan?: (user: string) => void } = {}) {
  const turns: Turn[] = []; let refused = 0, at = 0, most = 0;
  const lost = (user: string) => CAUSES.lost.some(l => user.includes(l));
  const ports: CaptainPorts = {
    async ask(who, _system, user) {
      turns.push({ who, user });
      if (who === 'captain') {
        over.captain?.();
        const cases = user.split('\n').map(l => JSON.parse(l) as { id: string; message: string }), groups = new Map<string, string[]>();
        for (const c of cases) { const k = lost(c.message) ? 'lost' : c.message; groups.set(k, [...groups.get(k) ?? [], c.id]); }
        return JSON.stringify({ groups: [...groups].map(([cause, ids]) => ({ cause, cases: ids })) });
      }
      if (who === 'elan') {
        most = Math.max(most, ++at); await new Promise(r => setTimeout(r, 5)); at--;
        over.elan?.(user);
        if (!user.includes('## Read')) return JSON.stringify({ read: [{ grep: 'lease' }] });
        return JSON.stringify({ verdict: over.verdict ?? 'defect', cause: lost(user) ? 'src/pack.ts:3 drops the lease' : 'src/push.ts:9 ignores the quota', files: [lost(user) ? 'src/pack.ts' : 'src/push.ts'], test: lost(user) ? 'src/pack.test.ts' : 'src/push.test.ts', goal: 'Keep it; the test shows it.' });
      }
      return refused++ < (over.refuse ?? 0) ? '{"confirmed":false,"reason":"line 3 does not run in this state"}' : '{"confirmed":true,"reason":"line 3 shows it"}';
    },
    read: () => 'src/pack.ts:3: drop(lease)', onMain: () => true, landedWith: () => over.tested?.() ?? true, landedSince: (files, since) => over.landed?.(files, since) ?? false, records: () => ['the last lines of the run'], prState: () => 'CLOSED', addCell: (_v, cell) => { over.cells?.set(cell.id, false); }, cellDone: (_v, id) => over.cells?.get(id) ?? false,
  };
  return { ports, turns, asked: (who: string) => turns.filter(t => t.who === who), most: () => most };
}
const repairOf = (rows: readonly Failure[], line: string) => rows.find(r => r.line === line)?.captain?.goal;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAILURE-CASES-GET-A-CAPTAIN', title: 'A captain and several elans repair repeated failures without a person',
  async run(ctx) {
    const at = (name: string) => { const d = join(ctx.universeRoot, name); mkdirSync(d, { recursive: true }); return d; };
    const all = [...CAUSES.lost, ...CAUSES.quota];
    {
      const w = await world(at('m1'), ctx.seed, all); let tested = false; const b = brains({ tested: () => tested });
      assert.deepEqual(w.place(T0), [], 'M1: the cases hold their goals');
      assert.equal([...goalsBehind(w.rows(), w.goals()).values()].flat().length, 7);
      const r = await captainRound(w.root, b.ports, T0 + 10 * 60_000), sent = w.queued();
      assert.equal(sent.length, 2, `M1: three cases with two causes give two repair goals: ${JSON.stringify(r)}`);
      assert.equal(b.asked('captain').length, 1);
      assert.equal(repairOf(w.rows(), all[0]!), repairOf(w.rows(), all[1]!));
      const view = withCaseView(w.root, w.rows()).map(x => ('case' in x ? x.case : {}));
      assert.ok(view.every(v => v.captainRun === r.run && v.elan && v.cause && sent.includes(String(v.repairGoal)) && Number(v.goalsWaiting) >= 2), `M1: eln fail ls: ${JSON.stringify(view)}`);
      w.conduct(T0 + HOUR / 4);
      assert.deepEqual((await captainRound(w.root, b.ports, T0 + HOUR / 3)).goals, [], 'E1: a case with a repair gets no second one');
      assert.deepEqual(w.place(T0 + HOUR / 2).sort(), sent, 'M1: the ordinary fleet places the repairs, and nothing behind the cases');
      assert.ok(w.goals()[sent[0]!]!.goal!.includes('.test.ts'));
      w.land({ [sent[0]!]: 101, [sent[1]!]: 102 });
      await captainRound(w.root, b.ports, T0 + HOUR); w.conduct(T0 + HOUR);
      assert.ok(w.rows().every(x => x.closed === undefined), 'M1: a landing without the named test is no proof yet');
      tested = true;
      await captainRound(w.root, b.ports, T0 + HOUR); w.conduct(T0 + HOUR);
      assert.deepEqual(w.rows().map(x => x.status), ['closed', 'closed', 'closed']);
      assert.equal(w.goals()[w.struct]!.status, 'done', 'M1: the goal under cause-first ends with its case');
      assert.equal(w.place(T0 + HOUR + 60_000).length, 6, 'M1: no goal waits behind a case');
      ctx.recorder.event('captain.landed', { sent, round: r });
    }
    {
      const w = await world(at('m2'), ctx.seed, CAUSES.quota), b = brains({ refuse: 2 });
      const r = await captainRound(w.root, b.ports, T0 + 10 * 60_000);
      assert.deepEqual([w.queued(), r.refused.length, w.rows()[0]!.captain?.state], [[], 1, 'refused'], 'M2: an unconfirmed cause starts nothing');
      assert.equal(b.asked('checker').length, 2, 'M2: it is asked once more');
      assert.ok(b.asked('elan').at(-1)!.user.includes('line 3 does not run in this state'), 'M2: with the reason');
      const before = b.turns.length;
      await captainRound(w.root, b.ports, T0 + 20 * 60_000);
      assert.equal(b.turns.length, before, 'M2: and then left for a while');
      await captainRound(w.root, b.ports, T0 + 10 * 60_000 + captainPolicy(w.root).noCauseMs);
      assert.equal(w.queued().length, 1, 'M2: a confirmed answer starts it');
    }
    {
      let silent = true, cut = true;
      const w = await world(at('e1'), ctx.seed, all), b = brains({ captain: () => { if (silent) throw Error('no brain answered'); }, elan: u => { if (cut && u.includes(CAUSES.quota[0]!)) throw Error('the brain went away'); } });
      const r = await captainRound(w.root, b.ports, T0 + HOUR);
      assert.deepEqual([r.outcome, w.queued()], ['fail', []], 'E1: a silent captain sends nothing');
      silent = false;
      await captainRound(w.root, b.ports, T0 + 2 * HOUR);
      const first = w.queued(); assert.equal(first.length, 1, 'E1: one elan was cut, the other went on');
      cut = false;
      const captains = b.asked('captain').length;
      await captainRound(w.root, b.ports, T0 + 3 * HOUR);
      assert.equal(b.asked('captain').length, captains, 'E1: the kept group needs no captain');
      const sent = w.queued(); assert.ok(sent.length === 2 && sent.includes(first[0]!), 'E1: one repair for each cause');
    }
    {
      const w = await world(at('hand'), ctx.seed, all), b = brains(), row = w.rows().find(r => r.line === CAUSES.quota[0])!;
      w.add({ id: 'SENT-BY-HAND', status: 'placed', goal: `Repairs the failure ${row.id}.` });
      await captainRound(w.root, b.ports, T0 + 10 * 60_000);
      const sent = w.queued();
      assert.deepEqual([sent.length, repairOf(w.rows(), row.line)], [1, undefined], 'E1: a repair sent by hand counts');
      // The captain's own repair ends as a closed pull request: the cause is looked for again, with that as the reason.
      w.conduct(T0 + HOUR); w.add({ ...w.goals()[sent[0]!]!, status: 'done', pr: 103 });
      await captainRound(w.root, b.ports, T0 + 4 * HOUR);
      const at7 = T0 + 4 * HOUR + captainPolicy(w.root).againMs;
      await captainRound(w.root, b.ports, at7);
      assert.ok(b.asked('elan').at(-1)!.user.includes('#103') && w.queued().some(id => !sent.includes(id)), 'E1: a repair that never landed is replaced');
    }
    {
      // Two cases of one cause share one structural goal, as promoteRepeatFailures links them.
      const w = await world(at('shared'), ctx.seed, CAUSES.lost), [one, two] = w.rows(), file = join(w.root, 'failure-inbox.jsonl');
      appendFileSync(file, [one!, two!].map(r => `${JSON.stringify({ ...r, structCell: w.struct })}\n`).join(''));
      w.place(T0);
      assert.equal(w.goals()[w.struct]!.wait?.code, 'cause-first');
      queuePendingClose(w.root, one!.id, 'PR merged #201', T0 + HOUR); w.conduct(T0 + HOUR);
      assert.deepEqual([w.rows().filter(r => r.closed !== undefined).length, w.goals()[w.struct]!.status], [1, 'verified'], 'M1: the shared goal stays while another open case needs it');
      queuePendingClose(w.root, two!.id, 'PR merged #202', T0 + HOUR); w.conduct(T0 + HOUR);
      assert.deepEqual([w.rows().filter(r => r.closed !== undefined).length, w.goals()[w.struct]!.status], [2, 'done'], 'M1: and ends with the last one');
    }
    {
      const cells = new Map<string, boolean>(), w = await world(at('product'), ctx.seed, CAUSES.quota), b = brains({ verdict: 'broken-promise', cells });
      await captainRound(w.root, b.ports, T0 + HOUR);
      const [id] = [...cells.keys()]; assert.deepEqual([w.queued(), repairOf(w.rows(), CAUSES.quota[0]!)], [[], id], 'a broken promise opens a cell and no repair goal');
      await captainRound(w.root, b.ports, T0 + 2 * HOUR); w.conduct(T0 + 2 * HOUR);
      assert.deepEqual([cells.size, w.rows()[0]!.closed], [1, undefined], 'an open cell keeps its case, once');
      cells.set(id!, true);
      await captainRound(w.root, b.ports, T0 + 3 * HOUR); w.conduct(T0 + 3 * HOUR);
      assert.equal(w.rows()[0]!.status, 'closed', 'a finished cell closes its case');
    }
    {
      const w = await world(at('many'), ctx.seed, ['alpha broke', 'beta broke', 'gamma broke', 'delta broke', 'epsilon broke']), b = brains();
      await captainRound(w.root, b.ports, T0 + 10 * 60_000);
      assert.deepEqual([w.queued().length, b.most()], [5, captainPolicy(w.root).groupsAtOnce], 'five causes, three elans at a time');
    }
    {
      // 12-31: 101 groups without a cause came back every two hours with nothing new. A group may return early only for something new.
      const w = await world(at('refused'), ctx.seed, ['the first broke']), p = captainPolicy(w.root), file = join(w.root, 'failure-inbox.jsonl');
      const landings: string[][] = [], looks = () => landings.length; let landed = false;
      const over = { verdict: 'unknown', refuse: 0, landed: (files: readonly string[]) => { landings.push([...files]); return landed; } };
      const b = brains(over), round = async (ms: number) => { const n = b.asked('elan').length; await captainRound(w.root, b.ports, ms); return b.asked('elan').length > n; };
      const say = (evidence: string, lastSeen: number) => appendFileSync(file, `${JSON.stringify({ ...w.rows()[0]!, evidence, lastSeen })}\n`);
      assert.ok(await round(T0 + HOUR), 'the first look');
      const t1 = T0 + HOUR; assert.equal(w.rows()[0]!.captain!.state, 'refused');
      const words = w.rows()[0]!.evidence!;
      assert.equal(await round(t1 + p.againMs), false, 'nothing is new, so nobody is asked');
      say(words.replace(/\d+/gu, '77'), t1 + p.againMs);
      assert.equal(await round(t1 + p.againMs), false, 'the same words with another number are not new');
      say('the pack step found a torn file', t1 + p.againMs);
      assert.ok(await round(t1 + p.againMs), 'the failure says something else');
      const t2 = t1 + p.againMs; assert.equal(await round(t2 + p.noCauseMs - 2 * HOUR), false, 'three days are the pause');
      landed = true;
      assert.ok(looks() > 0 && await round(t2 + p.noCauseMs - HOUR), 'an answer without a cause named a file too, and something landed on it');
      landed = false;
      over.verdict = 'defect'; over.refuse = 99;
      const t3 = t2 + 2 * p.noCauseMs; assert.ok(await round(t3), 'then it is asked again');
      const before = looks(); assert.equal(await round(t3 + p.againMs), false, 'the named file did not change');
      landed = true;
      assert.ok(looks() === before + 1 && landings.at(-1)!.length > 0 && await round(t3 + p.againMs), 'something landed on the file the refused cause names');
    }
    {
      // 12-31: 40 of 73 fleet failures without a cause were single tries whose goal was done by then.
      const w = await world(at('done-try'), ctx.seed, ['the try stopped']), p = captainPolicy(w.root), b = brains({ verdict: 'unknown' }), id = `WORK-${ctx.seed}-0-0`;
      const seen = (patch: object) => appendFileSync(join(w.root, 'failure-inbox.jsonl'), `${JSON.stringify({ ...w.rows()[0]!, ...patch })}\n`);
      seen({ count: 1, fleetSources: [JSON.stringify(['b0', id])], lastSeen: T0, structCell: undefined });
      w.land({ [id]: 71 });
      for (const ms of [HOUR, p.doneTryMs]) await captainRound(w.root, b.ports, T0 + ms);
      assert.equal(b.turns.length, 0, 'the goal landed: nobody is asked');
      // The sweep reads that this landing came before the failure: it says nothing about it, and the case is asked about like any other.
      const early = await world(at('landed-before'), ctx.seed, ['the try stopped']), e = brains({ verdict: 'unknown' }), landedAt = new Date(T0 - HOUR).toISOString();
      appendFileSync(join(early.root, 'failure-inbox.jsonl'), `${JSON.stringify({ ...early.rows()[0]!, count: 1, fleetSources: [JSON.stringify(['b0', id])], lastSeen: T0, structCell: undefined })}\n`);
      early.land({ [id]: 72 });
      await captainRound(early.root, e.ports, T0 + p.doneTryMs);
      assert.equal(e.turns.length, 0, 'the landing is not read yet');
      endWhatIsOver(early.root, T0 + p.doneTryMs, inboxSnapshot(early.root), 9, { openPrs: () => new Set([1]), prStates: () => new Map([[72, { state: 'MERGED', closedAt: landedAt }]]) });
      await captainRound(early.root, e.ports, T0 + p.doneTryMs);
      assert.deepEqual([early.rows()[0]!.closed, e.asked('elan').length > 0], [undefined, true], 'a landing before the failure keeps nobody from asking');
      const struct = await world(at('structural'), ctx.seed, ['the try stopped']), c0 = brains({ verdict: 'unknown' });
      appendFileSync(join(struct.root, 'failure-inbox.jsonl'), `${JSON.stringify({ ...struct.rows()[0]!, count: 1, fleetSources: [JSON.stringify(['b0', id])], lastSeen: T0, structCell: 'FAIL-STRUCT-X' })}\n`);
      struct.land({ [id]: 73 });
      await captainRound(struct.root, c0.ports, T0 + p.doneTryMs);
      assert.ok(c0.asked('elan').length > 0, 'no landing ends a structural case, so none keeps it from being asked about');
      const l = readLedger({ dir: w.dir }); l.goals[id]!.pr = null; writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(l));
      await captainRound(w.root, b.ports, T0 + HOUR);
      assert.equal(b.turns.length, 0, 'done without a landing: not on the same day');
      await captainRound(w.root, b.ports, T0 + p.doneTryMs);
      const c = w.rows()[0]!.captain!;
      assert.deepEqual([c.state, c.end, c.turns], ['refused', 'no-cause', b.asked('elan').length], 'the row says how many answers it took and why it ended');
      assert.deepEqual(withCaseView(w.root, w.rows()).map(x => 'case' in x && [x.case.turns, x.case.end]), [[c.turns, 'no-cause']], 'and `eln fail ls` shows it');
      const late = await world(at('late'), ctx.seed, ['the try stopped']); let now = T0;
      const slow = brains({ elan: () => { now += captainPolicy(late.root).roundMs; } });
      await captainRound(late.root, { ...slow.ports, clock: () => now }, T0 + HOUR);
      assert.deepEqual([late.rows()[0]!.captain!.end, late.rows()[0]!.captain!.turns], ['out-of-time', 1]);
    }
    {
      // 12-30: 161 groups stood in line, nobody was asked, and every round said «ok».
      const w = await world(at('line'), ctx.seed, ['the first broke']), one = w.rows()[0]!, file = join(w.root, 'failure-inbox.jsonl'), of = 161;
      const id = (i: number) => `${i.toString(16).toUpperCase().padStart(20, 'C')}-${i + 100}`;
      const behind = (i: number) => (i === of - 1 ? ['WORK-LAST-1', 'WORK-LAST-2', 'WORK-LAST-3'] : i === of - 2 ? ['WORK-NEXT'] : []);
      appendFileSync(file, Array.from({ length: of }, (_, i) => `${JSON.stringify({ ...one, id: id(i), line: `cause number ${i} broke`, signature: `fleet:cause ${i}`, fleetSources: behind(i).map(g => JSON.stringify(['b', g])),
        structCell: undefined, captain: { run: 'captain-old', group: id(i), state: 'grouped', asks: 0, sent: 0, at: T0 } })}\n`).join('') + `${JSON.stringify({ ...one, status: 'closed', closed: T0, proof: 'test green' })}\n`);
      for (const g of [...behind(of - 1), ...behind(of - 2)]) w.add({ id: g, wait: { code: 'same-failure', why: 'a case', since: new Date(T0).toISOString(), at: new Date(T0).toISOString() } } as never);
      const nobody = brains(), asks = (b: { turns: Turn[] }) => [...new Set(b.turns.filter(t => t.who === 'elan').map(t => /cause number (\d+) broke/u.exec(t.user)![1]!))].map(Number);
      const spent = await captainRound(w.root, { ...nobody.ports, clock: (() => { let n = 0; return () => (n++ ? T0 + 2 * HOUR : T0); })() }, T0 + HOUR);
      assert.deepEqual([spent.outcome, nobody.turns.length], ['fail', 0], 'a round with groups that asked nobody is not «ok»');
      assert.match(spent.why!, /nobody was asked/u);
      const heard: number[][] = [], counts: number[] = [];
      for (let round = 0; round < 3; round++) {
        const b = brains({ verdict: 'unknown' }), r = await captainRound(w.root, b.ports, T0 + (round + 2) * HOUR / 4);
        assert.equal(r.outcome, 'ok', JSON.stringify(r)); counts.push(r.later); heard.push(asks(b));
      }
      assert.deepEqual(counts, [101, 41, 0], 'what has no place is counted and comes next');
      assert.deepEqual(heard[0]!.slice(0, 2), [of - 1, of - 2], 'the most waiting goals go first');
      assert.deepEqual([heard.map(h => h.length), new Set(heard.flat()).size], [[60, 60, 41], of], 'nobody is passed over');
      // One that was passed over three times goes before a case with goals behind it.
      const old = await world(at('old'), ctx.seed, ['the first broke']), row = old.rows()[0]!;
      const pair = [0, 1].map(i => ({ ...row, id: id(i), line: `cause number ${i} broke`, fleetSources: i ? [JSON.stringify(['b', 'WORK-LAST-1'])] : [], structCell: undefined,
        captain: { run: 'captain-old', group: id(i), state: 'grouped', asks: 0, sent: 0, at: T0, ...(i ? {} : { passed: 3 }) } }));
      appendFileSync(join(old.root, 'failure-inbox.jsonl'), [...pair, { ...row, status: 'closed', closed: T0, proof: 'test green' }].map(r => `${JSON.stringify(r)}\n`).join(''));
      old.add({ id: 'WORK-LAST-1', wait: { code: 'same-failure', why: 'a case', since: new Date(T0).toISOString(), at: new Date(T0).toISOString() } } as never);
      const b = brains({ verdict: 'unknown' }); await captainRound(old.root, b.ports, T0 + HOUR);
      assert.deepEqual(asks(b), [0, 1], 'three rounds are the most that anybody waits');
      assert.ok(old.rows().filter(r => r.captain).every(r => r.captain!.passed === undefined), 'who was asked is no longer counted');
      // The owner hears it once a day, and the graph line of the same failure stays the same, so that the watch of standing loops counts it.
      tellOwner(w.root, spent.why!, T0); tellOwner(w.root, spent.why!.replace('60', '58'), T0 + HOUR);
      const store = openMsgStore(join(w.root, 'msg', 'messages.db'));
      try { assert.deepEqual((store.db.query("SELECT recipient FROM msg_messages WHERE body LIKE '%nobody was asked%'").all() as { recipient: string }[]).map(m => m.recipient), ['RUN-DOCTOR']); } finally { store.close(); }
      assert.deepEqual(graphLine({ ...spent }), { outcome: 'fail', why: spent.why });
    }
    return { ok: true };
  },
}];
