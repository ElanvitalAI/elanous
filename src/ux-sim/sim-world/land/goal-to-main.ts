// GOAL-TO-MAIN — the real graph, runner, ARG append and policy walk one goal; only the doors' answers and the clock are synthetic.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { appendJsonl } from '../../../kit/homeostasis/ledger.js';
import { deskAnswer, goalFlowGraphVersion, goalFlowLedger, implementOutcome, runGoalFlow, startGoalWalks, takenOnce } from '../../../land-graph/goal-flow/live.js';
import type { FlowAnswer, FlowGate, FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario } from '../types.js';

const no = (code: string, why = code): FlowAnswer => ({ ok: false, code, why });
/** Answers per gate, taken in order; a gate with none left passes. `repairs: false` = the shadow. */
async function walk(answers: Partial<Record<FlowGate, FlowAnswer[]>>, o: { repairs?: boolean; prior?: FlowRow[]; moveOnce?: FlowGate; stuck?: boolean; fleet?: Awaited<ReturnType<FlowPorts['implemented']>>[]; landing?: FlowAnswer[]; main?: FlowAnswer[]; busy?: number; /** the fleet's word while no body began the repair · `beginsAt` = the ask at which a body takes it and delivers */ unbegun?: { code: string; why: string }; beginsAt?: number } = {}) {
  let clock = 0, head = 1, moved = false;
  const rows: FlowRow[] = [...o.prior ?? []], asked: string[] = [], repaired: string[] = [], seats: string[] = [], start = rows.length;
  const ports: FlowPorts = {
    implemented: async () => o.fleet ? o.fleet.shift() : 7, headOf: async () => String(head).repeat(40),
    gate: async name => {
      asked.push(`${name}@${head}`);
      if (name === o.moveOnce && !moved) { moved = true; head++; return no('pending'); }
      return answers[name]?.shift() ?? { ok: true, evidence: 'pass' };
    },
    repair: async (_, r) => { if (o.busy) { o.busy--; return 'busy'; } repaired.push(`${r.code}:${r.act}:${r.step}`); if (o.unbegun ? repaired.length === o.beginsAt : !o.stuck) head++; return null; },
    ...(o.unbegun ? { repairBegan: async () => o.unbegun! } : {}),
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
  scene('GOAL-TO-MAIN-REPAIR-NOT-BEGUN', 'A repair that no body began is no try: the walk says what it waits for, asks once more, then a person reads the true reason', async () => {
    // Run ab128752 of 12-25: the fleet's row waited for a server for six hours, the walk wrote three repairs and ran every gate four times on one head.
    const full = { code: 'host-room', why: 'every server is full' }, r = await walk({ types: [no('type-error', 'a.ts(1,1): TS2322')] }, { unbegun: full });
    const waits = r.rows.filter(x => x.node === 'repair-wait');
    assert.deepEqual([r.end, r.asked, r.repaired.length, r.rows.filter(x => x.node === 'repair').length, waits.map(x => `${x.outcome}:${x.code}`)],
      ['person', ['merge-state@1', 'checks@1', 'types@1'], 2, 0, ['waiting:host-room', 'red:no-body']], JSON.stringify(r.rows));
    assert.match(waits[1]!.why!, /^no body began the repair in 180 min: host-room: every server is full$/u);
    // The body takes it at the second ask: every gate runs once on the new head, and one repair is counted.
    const late = await walk({ types: [no('type-error', 'a.ts(1,1): TS2322')] }, { unbegun: full, beginsAt: 2 });
    assert.deepEqual([late.green, late.asked.slice(3), late.rows.filter(x => x.node === 'repair').length, late.rows.filter(x => x.node === 'repair-wait').map(x => x.outcome)],
      [true, ['merge-state@2', 'checks@2', 'types@2', 'review@2'], 1, ['waiting']], JSON.stringify(late.rows));
    // Three rows of waiting from an earlier run take none of the three repairs of this one.
    const prior = [1, 2, 3].map(() => ({ at: '', pr: 7, node: 'repair-wait', outcome: 'red', code: 'no-body', sec: 0 }));
    const next = await walk({ types: [no('type-error', 'a.ts(1,1): TS2322')] }, { prior });
    assert.deepEqual([next.green, next.repaired], [true, ['type-error:repair:same']], JSON.stringify(next.rows));
  }),
  scene('GOAL-GATE-RECEIPT-IDENTITY', 'A green gate is reused only for the same head, inputs and graph', async () => {
    const h1 = 'a'.repeat(40), h2 = 'b'.repeat(40), clock = Date.parse('2026-12-26T12:00:00Z');
    const rows: (FlowRow & { mode?: string })[] = [], asked: string[] = [];
    let head = h1, inputs = 'main-a review-a', refuse = false;
    const ports: FlowPorts = {
      implemented: async () => 7, headOf: async () => head,
      gateInputs: async () => inputs,
      gate: async name => { asked.push(name); return refuse && name === 'merge-state' ? no('conflict', 'main changed') : { ok: true, evidence: 'pass' }; },
      repair: async () => null, seats: async () => {}, landed: async () => ({ ok: true, evidence: 'shadow' }),
      confirm: async () => ({ ok: true, evidence: '' }), rows: () => rows, record: row => { rows.push({ ...row, mode: 'run' }); },
      now: () => clock, sleep: async () => {},
    };
    assert.equal((await runGoalFlow(ports, true)).green, true);
    const initial = rows.slice();
    const again = async (whichHead: string, whichInputs: string, previous: FlowRow[]) => {
      rows.splice(0, rows.length, ...previous); asked.length = 0; head = whichHead; inputs = whichInputs; refuse = true;
      const result = await runGoalFlow(ports, false);
      return { green: result.green, asked: [...asked], refusal: result.refusal };
    };
    const same = await again(h1, 'main-a review-a', initial);
    assert.deepEqual([same.green, same.asked], [true, []], 'all matching receipts are reused');
    for (const [label, nextHead, nextInputs, previous] of [
      ['head', h2, 'main-a review-a', initial],
      ['inputs', h1, 'main-b review-a', initial],
      ['graph', h1, 'main-a review-a', initial.map(row => ({ ...row, graphVersion: 'older graph' }))],
    ] as const) {
      const result = await again(nextHead, nextInputs, [...previous]);
      assert.deepEqual([result.green, result.asked, result.refusal?.code], [false, ['merge-state'], 'conflict'], label);
    }
    // A live door without a complete input identity must be asked again, including review.
    for (const changed of ['merge-state', 'review'] as const) {
      rows.splice(0, rows.length, ...initial); asked.length = 0; head = h1;
      const fresh = await runGoalFlow({ ...ports, gateInputs: async () => undefined, gate: async name => {
        asked.push(name); return name === changed ? no(name === 'review' ? 'review-fail' : 'conflict', 'changed') : { ok: true, evidence: 'pass' };
      } }, false);
      assert.equal(fresh.green, false, changed);
      assert.ok(asked.includes(changed), changed);
    }
  }),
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
    // Asked from inside another program's file, the command is still this build's own, and the words of a run that dies at once are kept.
    const { walkCommand } = await import('../../../cli/land-graph-cli.js'), asked = process.argv[1];
    try { process.argv[1] = '/x/src/kit/fleet-conductor/graph-nodes.ts'; assert.ok(walkCommand()[1]!.endsWith('/bin/elanous.mjs') && existsSync(walkCommand()[1]!), walkCommand().join(' ')); } finally { process.argv[1] = asked!; }
    startGoalWalks(dir, dir, { slug: 'acme/widget' }, [process.execPath, '-e', `console.error('no such program'); process.exit(1)`], { prs: () => [pr(5, '5')], rows: () => rows });
    const err = join(dir, 'land-graph', 'goal-runs', '5.err');
    for (let i = 0; i < 100 && !(existsSync(err) && readFileSync(err, 'utf8')); i++) await Bun.sleep(50);
    assert.ok(readFileSync(err, 'utf8').includes('no such program'));
  }),
  scene('GOAL-TO-MAIN-TYPES-UNMEASURED', 'No server can measure types: the walk tries once more, says so and goes on; a type error, a test nobody measured and a missing review still stop it', async () => {
    const r = await walk({ types: [no('no-host', 'aws lane 6/6'), no('no-host', 'aws lane 6/6'), no('no-host')] });
    assert.deepEqual([r.green, r.repaired, r.asked.filter(x => x.startsWith('types')).length, r.rows.find(x => x.node === 'types')!.why?.startsWith('not measured, 2 tries (aws lane 6/6)')], [true, [], 2, true], r.reason);
    const wrong = await walk({ types: [no('no-host'), no('type-error', 'a.ts')] });
    assert.deepEqual([wrong.green, wrong.repaired, wrong.asked.filter(x => x.startsWith('types')).length], [true, ['type-error:repair:same'], 3], 'an answer after the first try counts');
    const tests = await walk({ checks: Array.from({ length: 500 }, () => no('no-host', 'full')) });
    assert.deepEqual([tests.green, tests.rows.find(x => x.node === 'checks')!.code], [false, 'timeout'], 'tests are not passed unmeasured');
  }),
  scene('WALK-GOES-ON-FROM-ITS-LAST-STEP', 'A dead walk writes its step and «the process ended», skips young green gates on the same head once, waits on a running repair, and escalates on a second death', async root => {
    const h1 = 'a'.repeat(40), h2 = 'b'.repeat(40), pr10 = { number: 10, headRefOid: h1, headRefName: 'fleet/walk-resume', updatedAt: '1' };
    const s = await setOpsValue({ key: 'goal-to-main.yaml#runs_at_once', value: '3', by: 'OP', why: 'sim' }, { stateRoot: root }); assert.ok(s.ok, s.error);
    let clock = Date.parse('2026-12-25T12:00:00Z'), nextPid = 200;
    const living = new Map<number, string>();
    const receipt = { gateInputs: 'stable inputs', graphVersion: goalFlowGraphVersion() };
    const ledgerRows = () => existsSync(goalFlowLedger(root)) ? readFileSync(goalFlowLedger(root), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [{ ...JSON.parse(l), ...receipt } as FlowRow & { mode?: string }]; } catch { return []; } }) : [];
    const tick = () => startGoalWalks(root, root, { slug: 'acme/widget' }, ['none'], { prs: () => [pr10], born: p => living.get(p) ?? null, now: () => clock, start: () => { const pid = ++nextPid; living.set(pid, `born-${pid}-${clock}`); return pid; } });
    // 1. First run starts and finishes through types, then its PID is reused by another program (E2).
    assert.deepEqual(tick().started, [10]);
    for (const node of ['implement', 'merge-state', 'checks', 'types']) appendJsonl(goalFlowLedger(root), { mode: 'run', at: new Date(clock += 1_000).toISOString(), pr: 10, head: h1, node, outcome: 'ok', sec: 1 });
    living.set(201, 'another-program-reused-pid');
    clock += 10_000;
    const afterFirstDeath = tick();
    assert.deepEqual([afterFirstDeath.died, afterFirstDeath.started], [[10], [10]], 'reused PID counts as dead and restarts once');
    assert.ok(ledgerRows().some(r => r.pr === 10 && r.node === 'review' && r.outcome === 'died' && r.why === 'the process ended'));
    // 2. Restarted run at the same head skips merge-state, checks, types and starts at review (C1/M1).
    const askedSame: string[] = [];
    const resumed = await runGoalFlow({
      implemented: async () => 10, headOf: async () => h1, gateInputs: async () => 'stable inputs',
      gate: async name => { askedSame.push(name); return { ok: true, evidence: 'pass' }; },
      repair: async () => null, seats: async () => {},
      landed: async () => ({ ok: true, landed: false, evidence: 'done' }), confirm: async () => ({ ok: true, evidence: '' }),
      rows: ledgerRows, record: () => {}, now: () => clock + 60_000, sleep: async () => {},
    }, true);
    assert.deepEqual([resumed.green, askedSame], [true, ['review']], 'skips green gates before review at same head');
    // 3. Second death escalates to a person with the reason and does not restart (M2).
    living.delete(202);
    clock += 10_000;
    const afterSecondDeath = tick();
    assert.deepEqual([afterSecondDeath.died, afterSecondDeath.started], [[10], []]);
    const personRow = ledgerRows().find(r => r.pr === 10 && r.node === 'decide' && r.outcome === 'person');
    assert.ok(personRow && personRow.why?.includes('the process ended'), 'second death goes to a person with the reason');
    assert.deepEqual(tick(), { started: [], walking: 0, died: [] }, 'ended walk is not retried or reported dead again');
    // 4. New head runs every gate; expired rows (> 90 min) also run every gate (C2/M2).
    const askedNew: string[] = [], askedOld: string[] = [];
    await runGoalFlow({ implemented: async () => 10, headOf: async () => h2, gateInputs: async () => 'stable inputs', gate: async n => { askedNew.push(n); return { ok: true, evidence: 'pass' }; }, repair: async () => null, seats: async () => {}, landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }), rows: ledgerRows, record: () => {}, now: () => clock + 60_000, sleep: async () => {} }, true);
    assert.deepEqual(askedNew, ['merge-state', 'checks', 'types', 'review'], 'new head runs every gate');
    await runGoalFlow({ implemented: async () => 10, headOf: async () => h1, gateInputs: async () => 'stable inputs', gate: async n => { askedOld.push(n); return { ok: true, evidence: 'pass' }; }, repair: async () => null, seats: async () => {}, landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }), rows: ledgerRows, record: () => {}, now: () => clock + 91 * 60_000, sleep: async () => {} }, true);
    assert.deepEqual(askedOld, ['merge-state', 'checks', 'types', 'review'], 'aged rows run every gate');
    // 5. Unreadable row for a finished step causes that step to run again (E1).
    const dirE1 = join(root, 'e1');
    appendJsonl(goalFlowLedger(dirE1), { mode: 'run', at: new Date(clock).toISOString(), pr: 11, head: h1, node: 'merge-state', outcome: 'ok', sec: 1 });
    appendFileSync(goalFlowLedger(dirE1), '{corrupt-row\n');
    appendJsonl(goalFlowLedger(dirE1), { mode: 'run', at: new Date(clock).toISOString(), pr: 11, head: h1, node: 'types', outcome: 'ok', sec: 1 });
    const rowsE1 = readFileSync(goalFlowLedger(dirE1), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [{ ...JSON.parse(l), ...receipt } as FlowRow]; } catch { return []; } });
    const askedE1: string[] = [];
    await runGoalFlow({ implemented: async () => 11, headOf: async () => h1, gateInputs: async () => 'stable inputs', gate: async n => { askedE1.push(n); return { ok: true, evidence: 'pass' }; }, repair: async () => null, seats: async () => {}, landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }), rows: () => rowsE1, record: () => {}, now: () => clock + 60_000, sleep: async () => {} }, true);
    assert.deepEqual(askedE1, ['checks', 'review'], 'unreadable checks row runs checks again while readable merge-state and types skip');
    // 6. A repair still running is waited for, not asked again, and stays counted.
    let repairHead = h1, polls = 0;
    const repairRows: FlowRow[] = [
      { at: new Date(clock).toISOString(), pr: 12, head: h1, node: 'implement', outcome: 'ok', sec: 1 },
      { at: new Date(clock).toISOString(), pr: 12, head: h1, node: 'merge-state', outcome: 'ok', sec: 1 },
      { at: new Date(clock).toISOString(), pr: 12, head: h1, node: 'checks', outcome: 'red', code: 'new-failure', why: 'a.test.ts', sec: 1 },
      { at: new Date(clock).toISOString(), pr: 12, head: h1, node: 'decide', outcome: 'repair', code: 'new-failure', step: 'same', sec: 1 },
      { at: new Date(clock).toISOString(), pr: 12, head: h1, node: 'repair', outcome: 'died', why: 'the process ended', sec: 1 },
    ];
    const repairAsked: string[] = [];
    const repairRes = await runGoalFlow({
      implemented: async () => 12,
      headOf: async () => repairHead,
      gate: async () => repairHead === h2 && repairAsked.length === 0 ? no('new-failure', 'b.test.ts') : { ok: true, evidence: 'pass' },
      repair: async (_, r) => { repairAsked.push(`${r.code}:${r.step}`); repairHead = 'c'.repeat(40); return null; },
      seats: async () => {}, landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
      rows: () => repairRows, record: r => { repairRows.push(r); }, now: () => clock,
      sleep: async () => { if (++polls === 1) repairHead = h2; },
    }, true);
    assert.deepEqual([repairRes.green, polls, repairAsked], [true, 1, ['new-failure:other-brain']], 'waits for running repair without re-asking, and counts it toward ladder');
    // 7. A repair whose head never changes times out once without asking the body again.
    let stalledClock = clock, stalledPolls = 0;
    const stalledRows: FlowRow[] = repairRows.slice(0, 5).map(row => ({ ...row, ...receipt })), stalledAsked: string[] = [];
    const stalled = await runGoalFlow({
      implemented: async () => 12,
      headOf: async () => h1,
      gateInputs: async () => 'stable inputs',
      gate: async name => { stalledAsked.push(name); return { ok: true, evidence: 'pass' }; },
      repair: async () => { throw new Error('a running repair must not be asked again'); },
      seats: async () => {}, landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
      rows: () => stalledRows, record: row => { stalledRows.push(row); }, now: () => stalledClock,
      // Cross the repair wait limit while the 90-minute green receipt remains fresh.
      sleep: async () => { stalledPolls++; stalledClock += 5_399_000; },
    }, true);
    assert.deepEqual([stalled.green, stalledPolls, stalledAsked], [true, 1, ['checks', 'types', 'review']], 'a stalled repair wait times out without a duplicate repair request');
  }),
];
