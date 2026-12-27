// HANDOVER-STOPPED-BODY. S: a server is taken back, and its subagents stop, save and say so. C: a long function of the fleet moved them, beside the
// shared unit handover@1. Q: does this path go through the unit now, with one body for each goal? A: moveServer runs graphs/units/fleet/body-handover.yaml.
// Done-when: A subagent that stopped at step 6 of 10 goes on in one next body on another server, from its saved commit and with its note, within 90 seconds.
// Done-when: Without the handover node in the graph it does not start.
// Done-when: E1 two runs at one moment: one body · E2 no word of a stop, or a copy of an earlier batch: nothing starts and no claim is left · E3 no other server: it waits first in line.
// Done-when: Two goals of one server start at the same time. Each start takes 52 s of the world's clock (12-24 09:03, a real reclaim), and both run elsewhere within 90 s.
// Done-when: A goal that a server refuses is offered to the next one, and a goal that nobody takes does not stop the other.
// Done-when: A start of which nobody knows whether it happened stops that goal only: the other one runs elsewhere within 90 s, no run starts a second body, and later the ledger has it for the harvest.
// Done-when: A server whose move fails stops alone: the work of the next server moves in the same window.
// Done-when: A body does not stand behind another one whose start hangs: after line_sec it goes to the next server.
// The first part uses the real capsule, loop, ledger, placement and git of SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW. The seconds of a real cloud are not measured here.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeResumeElsewhere, readLedger, writeCheckpointState, type BatchRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { BODY_HANDOVER, MOVE_FILE, moveLoop, moveServer, startBeside } from '../../../kit/fleet-conductor/spot-move.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, STOPPED } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';
import { withOwnProcesses } from './own-processes.js';
import { rig } from './spot-edge-conductor.js';
import { run, type Case } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

const REPO = join(import.meta.dir, '../../../..'), ID = 'HANDOVER-STOPPED-BODY', ONE = 'WORK-CELL', TWO = 'OTHER-CELL', A = 'spot-one', B = 'hand-two', C = 'hand-three', D = 'hand-four';
const BASE = 'a'.repeat(40), head = (id: string): string => (id === ONE ? '1' : '2').repeat(40);
interface Row { readonly kind: string; readonly step?: string; readonly work?: string; readonly exit?: string; readonly mine?: boolean; readonly from?: string; readonly ms?: number; readonly why?: string }
const said = (dir: string): Row[] => !existsSync(join(dir, 'events.jsonl')) ? [] : readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Row);
const handovers = (dir: string): Row[] => said(dir).filter(e => e.kind === 'handover');

/** Two subagents of one batch on a server that is taken back. Both stopped at step 6 of 10, and HQ has their commits. */
function world(dir: string, o: { readonly copiedAgoMs?: number; readonly start?: (host: string, goal: string) => Promise<{ ok: boolean; detail: string; unsure?: true }>; /** the world's clock runs so many times faster */ readonly fast?: number; /** the server of the second goal; it is taken back too */ readonly two?: string; /** the move of this server fails */ readonly breaks?: string } = {}) {
  const now = Date.now(), clock = (): number => now + (Date.now() - now) * (o.fast ?? 1), starts: string[] = []; const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)), notice = { noticeAt: new Date(now - 2000).toISOString(), goneBy: new Date(now + 60_000).toISOString() };
  const gone = [A, o.two], mails: string[] = [];
  const r = rig(dir, ONE, h => gone.includes(h), {
    mail: (key: string) => { mails.push(key); return true; }, machineEnded: (h: string) => { if (h === o.breaks) throw new Error('the look at this server broke'); return false; },
    drain: (h: string) => gone.includes(h) ? { signal: 'interrupt', at: now - 2000, time: notice.goneBy } as unknown as ReturnType<NonNullable<ConductorPorts['drain']>> : null,
    goingAway: (h: string) => gone.includes(h), fetchCheckpoints: () => ({ ok: false, detail: 'not asked here' }), seedResume: (_h: string, ck: { goal: string }) => ({ ok: true, ref: `park/${ck.goal}` }), stopAndSave: async () => ({ refs: [] }),
    ...(o.fast ? { clock } : {}),
    ...(o.start ? { launch: ((host: string, _batch: string, goals: Array<{ id: string }>) => { starts.push(`${goals.map(g => g.id).join()} on ${host}`); return o.start!(host, goals[0]!.id); }) as unknown as ConductorPorts['launch'] } : {}),
  } as unknown as Partial<ConductorPorts>, policy);
  r.hosts = [A, B, C, D];   // one seat each
  const deps = (runId = 'move') => ({ ...r.d(new Date()), runId }), l = readLedger(deps());
  l.goals[TWO] = { ...l.goals[ONE]!, id: TWO, title: TWO };
  for (const id of [ONE, TWO]) Object.assign(l.goals[id]!, { status: 'placed', host: A, batch: 'b1' });
  l.batches.b1 = { id: 'b1', host: A, at: new Date(now - 60_000).toISOString(), goals: [ONE, TWO], state: 'placed', executionPath: 'capsule' } as unknown as BatchRow;
  if (o.two) { Object.assign(l.goals[TWO]!, { host: o.two, batch: 'b2' }); l.batches.b2 = { ...l.batches.b1!, id: 'b2', host: o.two, goals: [TWO] }; l.batches.b1 = { ...l.batches.b1!, goals: [ONE] }; }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  const at = new Date(now - (o.copiedAgoMs ?? 0)).toISOString();
  writeCheckpointState(deps(), { hosts: Object.fromEntries(gone.flatMap(h => h ? [[h, { pulledAt: at, ok: true }]] : [])), goals: Object.fromEntries([ONE, TWO].map(id => [id, { host: id === TWO && o.two || A, goal: id, ref: `refs/x/${id}`, branch: `park/${id}`, head: head(id), base: BASE, reason: `${STOPPED} action=terminate`, at, note: { v: 1 as const, goal: id, plan: 'step 6 of 10 is done' } }])) });
  const claims = (): string[] => existsSync(join(dir, 'moved')) ? readdirSync(join(dir, 'moved')) : [];
  return { r, deps, notice, claims, starts, mails, since: now - 2000 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A subagent that stopped for the notice of its server goes on in one next body, through the shared handover unit',
  run: ctx => withOwnProcesses(ctx, import.meta.path, async () => {
    const at = (name: string): string => join(ctx.universeRoot, name);
    const real = async (name: string, c: Case) => ({ out: await run(at(name), { capsule: true, ...c }), rows: handovers(join(at(name), 'fleet')) });

    const plain = await real('plain', {});
    assert.deepEqual([plain.out.to, plain.out.files, plain.out.doubles, plain.out.stopped], [['spot-two'], ['minute-1', 'minute-2'], 0, 1]);
    assert.deepEqual(plain.rows.map(x => [x.work, x.exit, x.mine]), [[ONE, 'moved', true]]);
    assert.match(plain.rows[0]!.from!, /^[0-9a-f]{40}$/); assert.ok(plain.rows[0]!.ms! < 90_000);

    // E1: another run holds the goal for five seconds, and a round holds the ledger all the time.
    const two = await real('two-runs', { round: true });
    assert.deepEqual([two.out.to, two.out.doubles], [['spot-two'], 0]);
    assert.deepEqual([two.rows[0]!.mine, two.rows.at(-1)!.mine, two.rows.filter(x => x.exit === 'moved' && x.mine).length], [false, true, 1]);

    // E2: the last copy does not say that the body stopped.
    const silent = await real('silent', { refuses: true });
    assert.deepEqual(silent.out.to, []); assert.ok(silent.rows.every(x => x.exit === 'waits'));

    // E3: nobody has room. The goal waits first in line, and the next try starts it (the scene of the notice checks the line).
    const full = await real('full', { full: true });
    assert.deepEqual([full.out.to, full.out.doubles, [...new Set(full.rows.map(x => `${x.exit}: ${x.why}`))]], [['hand-three'], 0, ['waits: no place is free']]);

    // Two bodies of one batch, on the shipped path. Each start takes 52 s, so one after the other they would need 104.
    let out = 0, peak = 0;
    const pair = world(at('pair'), { fast: 10, start: async () => { peak = Math.max(peak, ++out); await new Promise(r => setTimeout(r, 5200)); out--; return { ok: true, detail: 'launched' }; } });
    const p = { ...pair.deps().policy.move!, retrySec: 0.05, afterSec: 1, turnSec: 1 };
    const moved = await moveServer(() => pair.deps(), p, A, pair.notice), rows = handovers(pair.r.dir), told = JSON.stringify(said(pair.r.dir).filter(e => ['handover', 'side-start', 'spot-move'].includes(e.kind)));
    assert.deepEqual([[...moved.placed].sort(), moved.left, [...pair.starts].sort(), peak], [[TWO, ONE].sort(), [], [`${ONE} on ${B}`, `${TWO} on ${C}`].sort(), 2], told);
    assert.deepEqual(rows.map(x => [x.work, x.exit, x.from]).sort(), [[ONE, 'moved', head(ONE)], [TWO, 'moved', head(TWO)]].sort());
    assert.ok(rows.every(x => x.ms! >= 52_000 && x.ms! < 90_000), told);
    const after = readLedger(pair.deps());
    assert.deepEqual([after.batches.b1!.state, new Set([ONE, TWO].map(id => after.goals[id]!.batch)).size, Object.values(after.batches).filter(b => b.state === 'placed').length], ['lost', 2, 2]);

    // The next body is told where the first one stood, and a server that refuses is not the end: the goal goes to the next one.
    const refused = world(at('refused'), { start: async host => ({ ok: host !== B, detail: 'no' }) });
    const went = await startBeside(refused.deps(), A, [ONE, TWO], refused.since, () => 0);
    assert.deepEqual([[...went.placed].sort(), refused.starts.filter(x => !x.endsWith(B)).length, new Set(refused.starts).size, refused.starts.length], [[ONE, TWO].sort(), 2, 3, 3]);
    const note = world(at('note')); await startBeside(note.deps(), A, [ONE, TWO], note.since, () => 0);
    assert.equal(note.r.launches.length, 2);
    for (const { goals: [g] } of note.r.launches) assert.ok(g!.goal.includes('step 6 of 10 is done') && g!.goal.includes(head(g!.id)), `the next body of ${g!.id} was not told where the first one stood`);

    // Nobody takes one of them: the other moves all the same, and the one that is left has no claim, so the ledger's turn may have it.
    const alone = world(at('alone'), { start: async (_host, id) => ({ ok: id === ONE, detail: 'no' }) });
    assert.deepEqual([(await startBeside(alone.deps(), A, [ONE, TWO], alone.since, () => 0)).placed, alone.claims(), readLedger(alone.deps()).goals[TWO]!.batch], [[ONE], [`${ONE}@b1.json`], 'b1']);

    // The same without the node: nothing starts and nothing is held.
    const bare = world(at('bare')), graph = join(at('bare'), 'no-handover.yaml');
    const text = readGraphFile(BODY_HANDOVER) as { nodes: { node_id: string; call?: string }[]; edges: { from: string }[] }, gone = text.nodes.find(n => n.call?.startsWith('handover@'))!.node_id;
    const without = JSON.stringify({ ...text, nodes: text.nodes.filter(n => n.node_id !== gone), edges: text.edges.filter(e => e.from !== gone) }).replaceAll(`"next":"${gone}"`, '"next":"pick"');
    assert.ok(!without.includes('handover@1') && !without.includes('"handover"')); writeFileSync(graph, without); writeFileSync(join(at('bare'), 'recipes.yaml'), '{}\n');
    assert.deepEqual([await startBeside(bare.deps(), A, [ONE, TWO], bare.since, () => 0, graph), bare.r.launches, bare.claims(), said(bare.r.dir).filter(e => e.step === 'handover-stopped')], [{ handed: [], placed: [] }, [], [], []]);

    // E2: a copy that is older than the batch says nothing about this body.
    const old = world(at('old'), { copiedAgoMs: 120_000 });
    assert.deepEqual([await startBeside(old.deps(), A, [ONE], old.since, () => 0), old.r.launches, old.claims()], [{ handed: [], placed: [] }, [], []]);
    assert.equal(handovers(old.r.dir)[0]!.exit, 'waits');

    // One of two starts does not say whether it happened, after 52 s. That goal stops; the other one is elsewhere in time, and nothing is switched off.
    const lost = world(at('lost'), { fast: 10, start: async (_host, id) => { await new Promise(r => setTimeout(r, 5200)); return id === ONE ? { ok: false, unsure: true, detail: 'no answer' } : { ok: true, detail: 'launched' }; } });
    const half = await moveServer(() => lost.deps(), p, A, lost.notice), seen = handovers(lost.r.dir);
    assert.deepEqual([half.placed, half.left, seen.map(x => [x.work, x.exit]).sort(), lost.claims().sort(), lost.starts.length, lost.mails], [[TWO], [ONE], [[ONE, 'person'], [TWO, 'moved']].sort(), [`${ONE}@b1.json`, `${TWO}@b1.json`].sort(), 2, [`spot-move-unsure:${ONE}@b1`]]);
    assert.ok(seen.find(x => x.work === TWO)!.ms! < 90_000, JSON.stringify(seen));
    const other = lost.deps('minute'); nodeResumeElsewhere({ ...other, only: new Set([ONE]) }, A, true); await startBeside(other, A, [ONE], lost.since, () => 0);
    assert.deepEqual([lost.starts.length, readLedger(other).goals[ONE]!.batch, readLedger(other).goals[TWO]!.host !== A], [2, 'b1', true]);
    const claim = join(lost.r.dir, 'moved', `${ONE}@b1.json`), mine = JSON.parse(readFileSync(claim, 'utf8')) as { at: string; batch: { id: string } };
    writeFileSync(claim, JSON.stringify({ ...mine, at: new Date(Date.now() - 180_000).toISOString() }));   // 출처: one minute past the two that a start may take
    const later = readLedger(other).goals[ONE]!; assert.deepEqual([later.batch, later.status, later.host !== A], [mine.batch.id, 'placed', true]);   // the harvest asks that server

    // Two servers are taken back in one window of one server an hour (the second is looked at again after 10 s), and the move of the first one fails. The second one's work moves, and the failure is told once.
    const broken = world(at('broken'), { two: D, breaks: A }), move = { ...p, loopSec: 12, saveSec: 60, perHour: [1] }, end = await moveLoop(() => broken.deps(), move);
    const state = JSON.parse(readFileSync(join(broken.r.dir, MOVE_FILE), 'utf8')) as { moves: Array<{ host: string; goals: number; failed?: string }> };
    assert.deepEqual([broken.r.launches.map(x => x.goals.map(g => g.id).join()), state.moves.map(m => [m.host, m.goals, !!m.failed]).sort(), broken.mails], [[TWO], [[A, 0, true], [D, 1, false]].sort(), [`spot-move-failed:${A}`]], JSON.stringify(end));
    const kept = readLedger(broken.deps()).goals; assert.deepEqual([kept[ONE]!.batch, kept[TWO]!.status, [B, C].includes(kept[TWO]!.host!)], ['b1', 'placed', true]);

    // Two leaving servers choose the same next one, and the first start there hangs. The second body goes to another server, and does not wait for the end of it.
    let ends = 0; const line = world(at('line'), { two: D, start: async host => { if (host === B) { await new Promise(r => setTimeout(r, 3000)); ends = Date.now(); } return { ok: true, detail: 'launched' }; } });
    const short = (): ReturnType<typeof line.deps> => { const d = line.deps(); return { ...d, policy: { ...d.policy, move: { ...p, lineSec: 0.3 } } }; }; let secondAt = 0;
    const [slow, next] = await Promise.all([startBeside(short(), A, [ONE], line.since, () => 0), startBeside(short(), D, [TWO], line.since, () => 0).then(x => { secondAt = Date.now(); return x; })]);
    const waits = said(line.r.dir).filter(e => e.kind === 'side-start') as unknown as Array<{ goal: string; tries: number; lineMs: number }>, row = waits.find(x => x.goal === TWO)!;
    assert.deepEqual([slow.placed, next.placed, [...line.starts].sort(), row.tries, row.lineMs >= 300 && row.lineMs < 1500, secondAt < ends], [[ONE], [TWO], [`${ONE} on ${B}`, `${TWO} on ${C}`].sort(), 2, true, true], JSON.stringify(waits));
    ctx.recorder.event('handover.stopped', { ms: rows.map(x => x.ms), pair: moved.placed.length });
    return { ok: true };
  }),
}];
