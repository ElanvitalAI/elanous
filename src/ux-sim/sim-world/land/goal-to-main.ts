// GOAL-TO-MAIN — the real graph, runner, ARG append and policy walk one goal; only the doors' answers and the clock are synthetic.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { deskAnswer, implementOutcome, runGoalFlow, startGoalWalks, takenOnce } from '../../../land-graph/goal-flow/live.js';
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
const scene = (id: string, title: string, body: (root: string) => Promise<void>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { await body(ctx.universeRoot); return { ok: true as const }; } catch (error) { return { ok: false as const, reason: 'the walk differs', diff: String(error).slice(0, 1500) }; }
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
  scene('GOAL-TO-MAIN-UNLAUNCHED', 'A goal nobody launches ends with the reason the fleet gave, written once per reason', async () => {
    const held = { code: 'host-room', why: 'no host has room on sim-a, since 04:18', waiting: true as const };
    const r = await walk({}, { fleet: [undefined, ...Array.from({ length: 900 }, () => held)] });
    assert.deepEqual([r.green, r.rows.filter(x => x.node === 'implement').map(x => [x.outcome, x.code])], [false, [['waiting', 'host-room'], ['red', 'host-room']]], r.reason);
    const later = await walk({}, { fleet: [held, held, undefined, 7] }), moved = await walk({}, { fleet: [held, held, { ...held, why: 'no host has room on sim-b, since 04:18' }, 7] });
    assert.equal(moved.rows.filter(x => x.outcome === 'waiting').length, 2, 'another host is another row');
    assert.deepEqual([later.green, later.rows.filter(x => x.node === 'implement').map(x => x.outcome)], [true, ['waiting', 'ok']], 'a goal that was launched later is not refused');
  }),
  scene('GOAL-TO-MAIN-FLEET-TO-CONFIRM', 'The fleet makes the PR, a person lands it, and the walk ends only when main is green past the landing', async () => {
    const r = await walk({}, { fleet: [undefined, undefined, 7], landing: [no('pending'), { ok: true, landed: true, evidence: 'abc' }], main: [no('pending'), no('main-red'), { ok: true, evidence: 'green' }] });
    assert.deepEqual([r.green, r.end, r.rows.map(x => `${x.node}:${x.sec}`)], [true, 'done', ['implement:60', 'merge-state:0', 'checks:0', 'types:0', 'review:0', 'land:30', 'confirm:60', 'cleanup:0', 'cleanup:0', 'cleanup:0', 'cleanup:0', 'cleanup:0']], r.reason);
  }),
  scene('GOAL-TO-MAIN-FLEET-NO-PR', 'A goal already in main ends done with no gate; a blocked, empty, unknown or only board-closed one goes to a person with its reason', async () => {
    const as = (cls?: string, pr?: string) => implementOutcome({ ok: !!pr, summary: 'card', ...(pr ? { outputPr: pr } : {}) }, cls ? { class: cls, reason: `why ${cls}` } : undefined);
    assert.equal(as('pr', '7'), 7);
    const already = await walk({}, { fleet: [{ code: 'already-on-main', why: 'Merged on main in PR #9', already: true }] });
    assert.deepEqual([already.end, already.asked], ['done', []], already.reason);
    const closed = await walk({}, { fleet: [as('verified-elsewhere')] });
    assert.deepEqual([closed.green, closed.end, closed.rows[0]!.code, closed.rows[0]!.why], [false, 'person', 'closed-elsewhere', 'why verified-elsewhere; its work was not seen on main']);
    for (const cls of ['blocked', 'empty', undefined]) {
      const r = await walk({}, { fleet: [as(cls)] });
      assert.deepEqual([r.green, r.end, r.asked, r.rows[0]!.code, r.rows[0]!.why], [false, 'person', [], cls ?? 'unknown', cls ? `why ${cls}` : 'card']);
    }
  }),
  scene('GOAL-TO-MAIN-REPAIR-BUSY', 'A PR another repair holds is asked again, not counted twice', async () => {
    const r = await walk({ checks: [no('new-failure')] }, { busy: 2 });
    assert.deepEqual([r.green, r.repaired.length, r.rows.filter(x => x.node === 'repair').length], [true, 1, 1], r.reason);
  }),
  scene('GOAL-TO-MAIN-WALKS-START', 'Fleet PRs get their run without a command, newest first and within the ledger value; a head is run once, a dead run once more', async root => {
    const head = (c: string) => c.repeat(40);
    const value = async (n: number) => { const r = await setOpsValue({ key: 'goal-to-main.yaml#runs_at_once', value: String(n), by: 'OP', why: 'sim' }, { stateRoot: root }); assert.ok(r.ok, r.error); };
    const prs = [{ number: 1, headRefOid: head('a'), headRefName: 'fleet/a', updatedAt: '2026-12-23T01' }, { number: 2, headRefOid: head('b'), headRefName: 'fleet/b', updatedAt: '2026-12-23T03' }, { number: 3, headRefOid: head('c'), headRefName: 'fleet/c', updatedAt: '2026-12-23T02' },
      { number: 4, headRefOid: head('d'), headRefName: 'fleet/d', updatedAt: '2026-12-23T04', baseRefName: 'release/x' }];
    const living = new Map<number, string>(), rows: (FlowRow & { mode: string })[] = [], calls: number[] = [];
    let clock = 1_000, pid = 100;
    const pass = () => startGoalWalks(root, root, { slug: 'acme/widget' }, ['none'], { prs: () => prs, rows: () => rows, born: p => living.get(p) ?? null, now: () => clock, start: pr => { calls.push(pr); living.set(++pid, `run ${pr}`); return pid; } });
    const end = (pr: number, at: string, node = 'land', outcome = 'shadow') => rows.push({ mode: 'run', at: new Date(clock += 1_000).toISOString(), pr, head: at, node, outcome, sec: 1 });
    assert.deepEqual([pass().started, calls], [[], []], 'as shipped nothing starts');
    await value(2);
    assert.deepEqual(pass().started, [2, 3], 'newest change first, only PRs into main');
    assert.deepEqual([pass().started, pass().walking], [[], 2], 'a full pass starts none');
    living.delete(101); end(2, head('b'));
    assert.deepEqual(pass().started, [1], 'the seat of an ended run goes to the next PR');
    living.clear(); clock += 1_000;                       // 3 and 1 died without a last row
    const again = pass();
    assert.deepEqual([again.started, again.died.sort()], [[3, 1], [1, 3]]);
    for (const p of living.keys()) living.set(p, 'another program');   // both died and their process numbers were given away
    assert.deepEqual(pass().started, [], 'a second death is not started a third time');
    prs[1] = { ...prs[1]!, headRefOid: head('e') };
    assert.deepEqual(pass().started, [2], 'a new head gets its own run');
    assert.ok(!readdirSync(join(root, 'land-graph', 'goal-runs')).includes(`2-${head('b').slice(0, 12)}.json`), 'the note of the old head is gone');
    prs.push({ number: 5, headRefOid: head('f'), headRefName: 'fleet/f', updatedAt: '2026-12-23T05' }); end(5, head('f'));
    assert.deepEqual(pass().started, [], 'a head somebody already ran by command is not run again');
  }),
  scene('GOAL-TO-MAIN-FLEET-PR-RUNS', 'A PR a fleet body opened goes on to main without a command; no draft, no other hand, and a shadow of the same head does not count', async root => {
    const head = (c: string) => c.repeat(40);
    const value = async (n: number) => { const r = await setOpsValue({ key: 'goal-to-main.yaml#runs_at_once', value: String(n), by: 'OP', why: 'sim' }, { stateRoot: root }); assert.ok(r.ok, r.error); };
    const prs = [{ number: 1, headRefOid: head('a'), headRefName: 'fleet/proposal-1', updatedAt: '2' }, { number: 2, headRefOid: head('b'), headRefName: 'capsule/x', updatedAt: '1' },
      { number: 3, headRefOid: head('c'), headRefName: 'fleet/y', isDraft: true, updatedAt: '4' }, { number: 4, headRefOid: head('d'), headRefName: 'OP/fleet/z', updatedAt: '3' }];
    const living = new Map<number, string>(), rows: (FlowRow & { mode: string })[] = [{ mode: 'shadow', at: '2026-12-23T00:00:00.000Z', pr: 1, head: head('a'), node: 'land', outcome: 'shadow', sec: 1 }];
    let pid = 100, clock = Date.parse('2026-12-23T01:00:00Z');
    const pass = () => startGoalWalks(root, root, { slug: 'acme/widget' }, ['none'], { prs: () => prs, rows: () => rows, born: p => living.get(p) ?? null, now: () => clock += 1_000, start: (pr, mode) => { assert.equal(mode, 'run'); living.set(++pid, `run ${pr}`); return pid; } });
    assert.deepEqual(pass().started, [], 'as shipped nothing starts');
    await value(5);
    assert.deepEqual(pass().started, [1, 2]);
    assert.deepEqual(pass().started, [], 'a living run is not started twice');
    prs[0] = { ...prs[0]!, headRefOid: head('e') };
    assert.deepEqual(pass().started, [], 'its own repair pushed: the run that lives goes on');
    living.clear(); rows.push({ mode: 'run', at: new Date(clock += 1_000).toISOString(), pr: 2, head: head('b'), node: 'decide', outcome: 'person', sec: 1 });
    assert.deepEqual(pass().started, [1], 'a run that a person has to answer is not repeated; the new head of a dead run is taken up');
    await value(0); living.clear();
    assert.deepEqual(pass().started, [], 'zero stops new runs at the next pass');
  }),
  scene('GOAL-TO-MAIN-ONE-RUN-PER-PR', 'One PR has one run, whoever starts it: ticks that overlap in several processes, a run typed by a person, and two PRs with the same head', async root => {
    const head = (c: string) => c.repeat(40), pr = (number: number, at = 'a') => ({ number, headRefOid: head(at), headRefName: 'fleet/x', updatedAt: '1' });
    const r = await setOpsValue({ key: 'goal-to-main.yaml#runs_at_once', value: '3', by: 'OP', why: 'sim' }, { stateRoot: root }); assert.ok(r.ok, r.error);
    // Six real processes pass at the same moment; what they start is a real process each, so all of them see it live.
    const log = join(root, 'starts.txt'), live = join(import.meta.dir, '../../../land-graph/goal-flow/live.ts');
    const code = `const { startGoalWalks } = await import(${JSON.stringify(live)}); const { appendFileSync } = await import('node:fs'); const { spawn } = await import('node:child_process');
      const prs = ${JSON.stringify([1, 2, 3, 4, 5].map(n => pr(n, String(n))))};
      startGoalWalks(${JSON.stringify(root)}, ${JSON.stringify(root)}, { slug: 'acme/widget' }, ['none'], { prs: () => prs, rows: () => [], start: n => { Bun.sleepSync(30); const c = spawn('sleep', ['20'], { detached: true, stdio: 'ignore' }); c.unref(); appendFileSync(${JSON.stringify(log)}, n + ' ' + c.pid + '\\n'); return c.pid; } });`;
    const ticks = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, '-e', code], { stdout: 'ignore', stderr: 'pipe' }));
    const errs = await Promise.all(ticks.map(async t => (await t.exited) ? await new Response(t.stderr).text() : ''));
    const starts = readFileSync(log, 'utf8').trim().split('\n').map(l => l.split(' ').map(Number));
    for (const [, pid] of starts) try { process.kill(pid!); } catch { /* it ended */ }
    assert.deepEqual([errs.join(''), starts.map(s => s[0]).sort()], ['', [1, 2, 3]], 'three runs in all, one per PR');
    // A person's run takes the PR itself: the starter leaves it alone, and a second run of it ends before any repair.
    const dir = join(root, 'typed'), living = new Map([[11, 'typed'], [12, 'second']]), born = (p: number) => living.get(p) ?? null, ports = { implemented: async () => 7, headOf: async () => head('7') };
    const s = await setOpsValue({ key: 'goal-to-main.yaml#runs_at_once', value: '9', by: 'OP', why: 'sim' }, { stateRoot: dir }); assert.ok(s.ok, s.error);
    assert.equal(await takenOnce(dir, ports, born, 11), 7);
    assert.equal(await takenOnce(dir, ports, born, 11), 7, 'its own PR stays its own');
    const second = await takenOnce(dir, ports, born, 12);
    assert.ok(typeof second === 'object' && second.code === 'running' && second.why.includes('process 11'));
    const rows: (FlowRow & { mode: string })[] = [], calls: number[] = [];
    const pass = (prs: ReturnType<typeof pr>[]) => startGoalWalks(dir, dir, { slug: 'acme/widget' }, ['none'], { prs: () => prs, rows: () => rows, born, now: () => Date.parse('2099-01-01T00:00:00Z'), start: n => { calls.push(n); living.set(100 + n, `run ${n}`); return 100 + n; } }).started;
    assert.deepEqual(pass([pr(7, '7')]), [], 'the typed run has it');
    // Two PRs of one commit: the end of one says nothing about the other.
    rows.push({ mode: 'run', at: '2026-12-23T00:00:00.000Z', pr: 8, head: head('b'), node: 'decide', outcome: 'person', sec: 1 });
    assert.deepEqual(pass([pr(8, 'b'), pr(9, 'b')]), [9]);
    // The command it starts says that the system started it, so the run is not counted as a person's.
    const said = join(root, 'argv.txt');
    startGoalWalks(dir, dir, { slug: 'acme/widget' }, [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(said)}, process.argv.slice(1).join(' '))`], { prs: () => [pr(6, '6')], rows: () => rows });
    for (let i = 0; i < 100 && !existsSync(said); i++) await Bun.sleep(50);
    assert.ok(readFileSync(said, 'utf8').endsWith('land goal-run --pr 6 --repair --started-by goal-walks'));
  }),
  scene('GOAL-TO-MAIN-TYPES-UNMEASURED', 'No server can measure types: the walk tries once more, says so and goes on; a type error, a test nobody measured and a missing review still stop it', async () => {
    const r = await walk({ types: [no('no-host', 'aws lane 6/6'), no('no-host', 'aws lane 6/6'), no('no-host')] });
    assert.deepEqual([r.green, r.repaired, r.asked.filter(x => x.startsWith('types')).length, r.rows.find(x => x.node === 'types')!.why?.startsWith('not measured, 2 tries (aws lane 6/6)')], [true, [], 2, true], r.reason);
    const wrong = await walk({ types: [no('no-host'), no('type-error', 'a.ts')] });
    assert.deepEqual([wrong.green, wrong.repaired, wrong.asked.filter(x => x.startsWith('types')).length], [true, ['type-error:repair:same'], 3], 'an answer after the first try counts');
    const tests = await walk({ checks: Array.from({ length: 500 }, () => no('no-host', 'full')) });
    assert.deepEqual([tests.green, tests.rows.find(x => x.node === 'checks')!.code], [false, 'timeout'], 'tests are not passed unmeasured');
  }),
];
