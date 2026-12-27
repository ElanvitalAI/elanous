// FLEET-PLACE-IN-TWO-MINUTES — a freed seat waited for the next conductor run and then for its reading and writing (12-22 · median 8.5 min).
// Fake device = the fleet's ports (one or two hosts with one seat each, a launch that is recorded, the hosts' answer to «which batches
// ended»), an ssh stand-in and an `eln` stand-in. Real code = runConductorNode with its ledger turns, nodeRefill → nodeHarvest /
// nodeAutopsy / nodeExecution / nodePlace, takeLock, withConductorLock, endedReader with the shared endedScript, refillLoop ⊕ the real fleet-conductor.yaml.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { conductorLockHolder, loadFleetConductorPolicy, readLedger, releaseLock, runConductorNode, takeLock, type BatchRow, type ConductorDeps, type ConductorPorts, type GoalRow, type GoalStatus } from '../../../kit/fleet-conductor/graph-nodes.js';
import { endedReader, nodeRefill, refillLoop, refillRun, seatsFilled, type EndedBatch } from '../../../kit/fleet-conductor/refill.js';
import { endTurn, tryTurn, turnHolder, turnPath } from '../../../kit/fleet-conductor/turn.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-22T07:00:00Z');
const CONTRACT: GoalContract = { contract: 'goal-contract@1', edges: [], edges_none_reason: 'stand-in goal', sim: { device: 'fleet', status: 'exists' },
  core: [{ id: 'C1', claim: 'The write succeeds', security4: 'none', proof: { kind: 'sim', ref: 'fleet/FLEET-PLACE-IN-TWO-MINUTES', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a test write', proof: { kind: 'sim', ref: 'fleet/FLEET-PLACE-IN-TWO-MINUTES', status: 'exists' } }] };
export const goal = (id: string, status: GoalStatus, batch?: string) => ({ id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'd', route: 'goal' as const, why: '',
  status, attempts: 0, at: new Date(T0).toISOString(), triedHosts: [], goal: `${id} text\n\n${contractDocumentBlock(CONTRACT)}\n`, files: [`src/${id}.ts`], ...(batch ? { batch, host: 'h1' } : {}) });
export const batchRow = (id: string, goals: string[], host = 'h1') => ({ id, host, goals, at: new Date(T0 - 1_800_000).toISOString(), state: 'placed', executionPath: 'capsule', account: null });

export function world(root: string, name: string, o: { goals: GoalRow[]; batches: ReturnType<typeof batchRow>[]; hosts?: string[] }) {
  const dir = join(root, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const seen = { launched: [] as string[], ids: [] as string[], ended: [] as string[], refuse: false, asks: 0 };
  const hosts = o.hosts ?? ['h1'];
  const ports = {
    hosts: (_: string, r?: { candidates: Array<{ host: string }> }) => r ? r.candidates.map(c => c.host) : hosts,
    resourceRoom: (_: string, inflight: number) => ({ cap: 1, left: Math.max(0, 1 - inflight), slots: 1 }),
    batchHost: () => ({ hostname: 'h', cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000 }), preemptible: () => false,
    throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'sim' }), mail: () => true, brain: async () => 'brief',
    endedBatches: async (rows: readonly BatchRow[]) => { seen.asks++; return rows.filter(b => seen.ended.includes(b.id)).map((b): EndedBatch => ({ id: b.id, at: new Date(Date.now() - 5_000).toISOString() })); },
    readBatch: (_: string, id: string) => seen.ended.includes(id) ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: readLedger({ dir }).batches[id]!.goals.map(g => ({ id: g, state: 'failed', summary: 'tests failed' })) }) : null,
    launch: (host: string, id: string, goals: Array<{ id: string }>) => { seen.ids.push(id); mkdirSync(join(dir, 'batches'), { recursive: true }); writeFileSync(join(dir, 'batches', `${id}.prompt.txt`), ''); if (seen.refuse) return { ok: false, detail: 'refused by the host' };
      seen.launched.push(`${host}:${goals.map(g => g.id).join('+')}`); return { ok: true, detail: 'ok' }; },
  } as unknown as ConductorPorts;
  const policy = loadFleetConductorPolicy();
  const d = (runId: string, min = 0): ConductorDeps => ({ dir, ports, policy: { ...policy, lock: { ...policy.lock, turnWaitSec: 2 } }, now: new Date(T0 + min * 60_000), runId });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(o.goals.map(g => [g.id, g])), batches: Object.fromEntries(o.batches.map(b => [b.id, b])), pregates: {} }));
  const events = (kind: string) => { try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>).filter(e => e.kind === kind); } catch { return []; } };
  return { dir, seen, d, events, goals: () => readLedger({ dir }).goals, refill: (min = 0) => runConductorNode('refill', d('tick', min)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PLACE-IN-TWO-MINUTES',
  title: 'a freed seat gets its next goal while a conductor run is still on its way, and the ledger never has two writers',
  async run(ctx) {
    const pol = loadFleetConductorPolicy();
    if (pol.refill.everySec > 30 || pol.refill.placeBudgetSec > 120) return simWorldFailure('the refill looks or places too slowly for two minutes');
    const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 400)}`);

    // C1 · a run is on its way (its read node is done, the slow ones are ahead) and the only seat is taken
    const w = world(ctx.universeRoot, 'c1', { goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'verified'), goal('G-3', 'verified')], batches: [batchRow('B1', ['G-1'])] });
    await runConductorNode('read', w.d('main'));
    if (conductorLockHolder({ dir: w.dir })?.run !== 'main') return fail('the run does not hold its lock');
    let r = await w.refill();
    if (r.outcome !== 'none' || w.seen.launched.length) return fail('a full host was given work', r);
    w.seen.ended = ['B1'];
    r = await w.refill(1);
    if (r.outcome !== 'placed' || w.seen.launched.join() !== 'h1:G-2') return fail('the freed seat stayed empty during the run', { r, launched: w.seen.launched });
    if (w.goals()['G-1']!.status === 'placed' || w.goals()['G-2']!.status !== 'placed') return fail('the ledger does not show the change', w.goals());
    const row = w.events('refill').at(-1);
    if (typeof row?.freedToPlacedSec !== 'number' || row.freedToPlacedSec < 5 || row.freedToPlacedSec > 60) return fail('the time from freed to placed is not told', row);
    // the run goes on from the refill's ledger, not over it · its own place keeps its own plan
    for (const node of ['route', 'verify', 'execution']) await runConductorNode(node, w.d('main', 2));
    w.seen.ended = []; await runConductorNode('refill', w.d('tick', 2));
    writeFileSync(join(w.dir, 'execution.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(w.dir, 'execution.json'), 'utf8')) as object, run: refillRun('tick') }));
    await runConductorNode('place', w.d('main', 2));
    if ((JSON.parse(readFileSync(join(w.dir, 'execution.json'), 'utf8')) as { run: string }).run !== 'main') return fail('the run placed with the refill\'s plan');
    if (w.goals()['G-2']!.status !== 'placed' || w.seen.launched.length !== 1) return fail('the run lost or repeated the refill\'s placement', w.seen.launched);
    const report = await runConductorNode('report', w.d('main', 3));
    if (report.placedNow !== 1 || conductorLockHolder({ dir: w.dir })) return fail('the report misses the refill\'s placement or keeps the lock', report);
    ctx.recorder.event('refill:during-run', { row });

    // C1b · the slow lists are read before the turn, once, by the refill and by the run's own place · a busy ledger is waited for, and said
    const lists = world(ctx.universeRoot, 'c1b', { goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'verified')], batches: [batchRow('B1', ['G-1'])] }), read: string[] = [];
    let nodeHolds = false;
    const slow = <T>(name: string, value: T) => (): T => { read.push(`${name} ${turnHolder(lists) && !nodeHolds ? 'inside' : 'before'}`); return value; };
    Object.assign(lists.d('main').ports, { openPrs: slow('prs', []), openRepairs: slow('repairs', []), mainScenes: slow('scenes', new Map()) });
    const before = 'prs before,repairs before,scenes before';
    lists.seen.ended = ['B1'];
    const holder = { dir: lists.dir, runId: 'main' };
    if (!tryTurn(holder)) return fail('the free turn was refused');
    nodeHolds = true;
    r = await lists.refill();
    if (r.outcome !== 'busy' || r.holder !== 'main' || lists.seen.launched.length || lists.events('refill-late').length !== 1) return fail('a refill that never got its turn did not say who held it', r);
    read.length = 0;
    setTimeout(() => { endTurn(holder); nodeHolds = false; }, 500);   // the node ends while the refill stands in line
    r = await lists.refill();
    if (r.outcome !== 'placed' || read.join() !== before) return fail('the refill read a list inside its turn', { r, read });
    read.length = 0;
    await runConductorNode('place', lists.d('main', 1));
    if (read.join() !== before) return fail('the place node read a list inside its turn', read);

    // C2 · one writer: a node at work, a holder that takes no turns, and the other way round
    const x = world(ctx.universeRoot, 'c2', { goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'verified')], batches: [batchRow('B1', ['G-1'])] });
    x.seen.ended = ['B1'];
    const node = { dir: x.dir, runId: 'main' };
    if (!tryTurn(node) || tryTurn(node)) return fail('a turn was given twice');
    r = await x.refill();
    if (r.outcome !== 'busy' || x.seen.launched.length) return fail('the refill wrote during a node', r);
    let late = await runConductorNode('route', x.d('other'));
    if (late.outcome !== 'error' || x.events('turn-late').length !== 1) return fail('a node wrote without its turn', late);
    const waiting = runConductorNode('route', x.d('main'));
    setTimeout(() => endTurn(node), 300);
    late = await waiting;
    if (late.outcome === 'error') return fail('a node did not wait for its turn', late);
    if (!takeLock(x.d('checkpoint')).ok) return fail('the free lock was refused');
    r = await x.refill();
    if (r.outcome !== 'busy' || r.holder !== 'checkpoint' || turnHolder(x)) return fail('the refill wrote beside a holder that takes no turns', r);
    releaseLock(x.d('checkpoint'));
    const refill = { dir: x.dir, runId: refillRun('tick') };
    tryTurn(refill);
    const locked = takeLock(x.d('checkpoint')), outside = withConductorLock(x.dir, 'elan', new Date(T0), 30, () => 1);
    if (locked.ok || outside.ok || conductorLockHolder(x)) return fail('a lock was given while the refill writes', { locked, outside });
    if ((await runConductorNode('read', x.d('next'))).outcome !== 'busy') return fail('a run began over a refill');
    endTurn(refill);
    // a writer killed while it holds the turn holds nothing any more
    const code = `const { tryTurn } = await import(${JSON.stringify(new URL('../../../kit/fleet-conductor/turn.js', import.meta.url).pathname.replace(/js$/, 'ts'))}); tryTurn(${JSON.stringify({ dir: x.dir, runId: 'killed' })}); process.kill(process.pid, 'SIGKILL');`;
    const killed = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
    if (killed.signal !== 'SIGKILL' || !readFileSync(turnPath(x), 'utf8').includes('"killed"')) return fail('the killed writer left no turn behind', killed);
    r = await x.refill();
    if (r.outcome !== 'placed' || x.seen.launched.join() !== 'h1:G-2') return fail('a dead holder kept the seat empty', r);

    // C4 · the failure stop of the run's own placement holds here too: 1 of 2 goals failed within the hour → places; 2 of 3 → nothing leaves
    const recent = (id: string, status: GoalStatus) => ({ ...goal(id, status), progressAt: new Date(T0).toISOString() });
    for (const [name, failed, placed] of [['at the limit', 1, 'h1:G-2'], ['above', 2, '']] as const) {
      const v = world(ctx.universeRoot, `c4-${failed}`, { goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'verified'), recent('D-1', 'done'), ...['F-1', 'F-2'].slice(0, failed).map(id => recent(id, 'failed'))], batches: [batchRow('B1', ['G-1'])] });
      v.seen.ended = ['B1'];
      await v.refill(1);
      if (v.seen.launched.join() !== placed || v.events('wave-paused').length !== failed - 1) return fail(`failure stop, ${name}`, { launched: v.seen.launched, g: v.goals()['G-1'] });
    }

    // E1 · a host that refuses is not asked every 20 seconds; new room elsewhere is used at once, under a new batch name
    const y = world(ctx.universeRoot, 'e1', { goals: [goal('G-1', 'verified'), goal('G-2', 'verified')], batches: [] });
    y.seen.refuse = true;
    await y.refill(); await y.refill(); await y.refill();
    if (y.seen.ids.length !== 1) return fail(`a refusing host was asked ${y.seen.ids.length} times`);
    y.seen.refuse = false;
    y.d('tick').ports.hosts = ((_: string, q?: { candidates: Array<{ host: string }> }) => q ? q.candidates.map(c => c.host) : ['h1', 'h2']) as ConductorPorts['hosts'];
    await y.refill();
    if (!y.seen.launched.some(l => l.startsWith('h2:'))) return fail('new room was not used', y.seen);
    if (new Set(y.seen.ids).size !== y.seen.ids.length) return fail('two launches share a batch name', y.seen.ids);

    // an ended batch whose result cannot be read is tried once; the conductor's own harvest has it from there
    const u = world(ctx.universeRoot, 'e1b', { goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'verified')], batches: [batchRow('B1', ['G-1'])] });
    u.seen.ended = ['B1']; u.d('t').ports.readBatch = () => null;
    await u.refill(); await u.refill(); await u.refill();
    if (u.events('refill').length !== 1) return fail(`an unreadable result was harvested ${u.events('refill').length} times`);

    // C5 · the number that judges the refill: a seat counts only when work was placed on its own host. Nothing placed, another host, a
    // mission nobody saw running, an unread result and an unknown end time stay «unmeasured»
    const none = world(ctx.universeRoot, 'c5', { goals: [goal('G-1', 'placed', 'B1')], batches: [batchRow('B1', ['G-1'])] });
    none.seen.ended = ['B1']; await none.refill(1);
    const empty = none.events('refill').at(-1);
    if (empty?.freedToPlacedSec !== 'unmeasured' || none.seen.launched.length) return fail('a seat that stayed empty has a time', empty);
    const rows = (...bs: Array<Record<string, unknown>>) => Object.fromEntries(bs.map(b => [b.id as string, b])) as unknown as Record<string, BatchRow>;
    const secOf = (fresh: Record<string, unknown>, at: string | null = new Date(T0 - 30_000).toISOString(), state = 'harvested') =>
      seatsFilled([{ id: 'B1', at }], rows({ ...batchRow('B1', ['G']), state }, fresh), new Set(['B1']), T0)[0]!.sec;
    const next = batchRow('N', ['G-2']), secs = [secOf(next), secOf({ ...next, host: 'h2' }), secOf({ ...next, executionPath: 'mission', missionVerifiedAt: null }), secOf(next, undefined, 'placed'), secOf(next, null)];
    if (JSON.stringify(secs) !== '[30,null,null,null,null]') return fail('a time was told for a seat that was not filled', secs);

    // C6 · a batch in the gateway's queue: its end is seen in the look and its seat is filled by the same harvest and place
    const gw = world(ctx.universeRoot, 'c6', { goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'verified')], batches: [{ ...batchRow('B1', ['G-1']), gateway: true } as ReturnType<typeof batchRow>] });
    let jobAsks = 0;
    const queue = endedReader({ argv: ['false'], timeoutSec: 0.5, maxWaitSec: 60, work: id => id, jobsSec: 60, gateway: () => false, jobs: ids => { jobAsks++; return ids; } });
    gw.seen.ended = ['B1']; gw.d('t').ports.endedBatches = queue;
    r = await gw.refill(1);
    if (r.outcome !== 'placed' || gw.seen.launched.join() !== 'h1:G-2') return fail('the end of a gateway batch was not seen', { r, launched: gw.seen.launched });
    await queue([{ id: 'B2', host: 'h1', gateway: true } as unknown as BatchRow]); queue.close();
    if (jobAsks !== 1) return fail(`the gateway's queue was asked ${jobAsks} times in a minute`);

    // C7 · a pass that ran out of time goes on at the next look, also when the ledger was busy meanwhile, not at the next look at the room
    const q = world(ctx.universeRoot, 'c7', { goals: [goal('G-1', 'verified'), goal('G-2', 'verified')], batches: [], hosts: ['h1', 'h2'] }), outcomes: string[] = [];
    let budget = -1;   // a reserved start takes no time, so a budget of 0 would still place both goals
    await refillLoop(() => { const d = q.d('t'); return { ...d, policy: { ...d.policy, refill: { ...pol.refill, placeBudgetSec: budget, turnWaitSec: 0.2 } } }; }, { ...pol.refill, loopSec: 1.5, everySec: 0.2, roomSec: 3600 }, async (d, known) => {
      const held = outcomes.length === 1 && tryTurn({ dir: q.dir, runId: 'node' });
      const out = await nodeRefill(d, known); if (held) endTurn({ dir: q.dir, runId: 'node' });
      outcomes.push(out.outcome); budget = 90; return out; });
    if (outcomes.slice(1).join() !== 'busy,placed' || q.events('refill')[1]?.why !== 'the last pass ran out of time' || q.seen.launched.length !== 2) return fail('work left by a pass waited for the next look at the room', { outcomes, launched: q.seen.launched, last: q.events('refill') });

    // C7b · a pass that died in its first second (12-23 21:17 «database is locked») is made again at the next look, and says where it died
    const died = world(ctx.universeRoot, 'c7b', { goals: [goal('G-1', 'verified')], batches: [] }), hostsOf = died.d('t').ports.hosts, results: string[] = [];
    let dies = true;
    died.d('t').ports.hosts = (...args) => { if (dies && turnHolder(died)) { dies = false; throw new Error('database is locked'); } return hostsOf(...args); };
    await refillLoop(() => died.d('t'), { ...pol.refill, loopSec: 1.5, everySec: 0.2, roomSec: 3600 }, async (d, known) => { const out = await nodeRefill(d, known); results.push(out.outcome); return out; });
    const broken = died.events('place-tick').find(e => e.reason === 'placement error') as { at?: string[] } | undefined;
    if (dies || died.seen.launched.join() !== 'h1:G-1' || turnHolder(died) || !broken?.at?.length) return fail('a pass that died was not made again at the next look', { dies, results, launched: died.seen.launched, broken });

    // C7c · the board that was locked: a reader waits for the moment another process holds it, and a board that stays unread costs only its own answer
    const boardDir = join(ctx.universeRoot, 'board', 'release'), boardFile = join(boardDir, 'features.sqlite'); mkdirSync(boardDir, { recursive: true });
    const boardHolder = spawn(process.execPath, ['-e', `const { Database } = require('bun:sqlite'); const db = new Database(${JSON.stringify(boardFile)}, { create: true });
      db.exec("CREATE TABLE assignments (feature_id TEXT, status TEXT); INSERT INTO assignments VALUES ('G-9', 'green'); BEGIN EXCLUSIVE"); console.log('held'); setTimeout(() => db.exec('COMMIT'), 500);`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((ok, no) => { boardHolder.stdout.once('data', () => ok()); boardHolder.once('exit', c => no(new Error(`the holder of the board ended with ${c}`))); });
    let boardStatus: string | undefined, unread = '';
    try { boardStatus = crossVersionStatusMap(join(ctx.universeRoot, 'board')).get('G-9'); } catch (e) { unread = String(e); }
    if (boardStatus !== 'green') return fail('a reader did not wait for a board held for half a second', { boardStatus, unread });
    const blind = world(ctx.universeRoot, 'c7c', { goals: [goal('G-1', 'verified')], batches: [] });
    blind.d('t').ports.crossStatus = () => { throw new Error('database is locked'); };
    r = await blind.refill();
    if (r.outcome !== 'placed' || blind.seen.launched.join() !== 'h1:G-1' || !blind.events('board-statuses-unread').length) return fail('an unread board stopped the whole placement', { r, launched: blind.seen.launched });

    // C8 · 12-23 16:05: a pass that ran out of time said «0 goals need a host» with 79 waiting, and the spots left. The free seat takes one goal next pass, the rest need a host
    const spent = world(ctx.universeRoot, 'c8', { goals: ['G-1', 'G-2', 'G-3'].map(id => goal(id, 'verified')), batches: [], hosts: ['h1'] }), ld = spent.d('t');
    await nodeRefill({ ...ld, policy: { ...ld.policy, refill: { ...pol.refill, placeBudgetSec: -1 } } });
    const need = JSON.parse(readFileSync(join(spent.dir, 'place-stuck.json'), 'utf8')) as { placeable: number; ids: string[] };
    const left = Object.values(readLedger(ld).goals).filter(g => g.status === 'verified').length;
    if (need.ids.length || need.placeable !== left - (spent.seen.launched.length ? 0 : 1) || need.placeable < 2) return fail('goals beyond the free seats are no demand after a pass that ran out of time', { need, left, launched: spent.seen.launched });

    // E2 · the look at the hosts itself, with a real shell behind each connection: no process per look, a silent host is asked less often
    const home = join(ctx.universeRoot, 'home'), missions = join(home, '.elanous/agent-missions'), spawned = join(home, 'spawned'); mkdirSync(missions, { recursive: true });
    const put = (batch: string, file: string, text = '') => { mkdirSync(join(home, 'work', batch), { recursive: true }); writeFileSync(join(home, 'work', batch, file), text); };
    const mission = (id: string, status: string) => writeFileSync(join(missions, `${id}.json`), JSON.stringify({ missionId: id, prompt: 'the last one said {"x":1,"status":"running"}', status }));
    const ssh = join(home, 'ssh'); writeFileSync(ssh, `#!/bin/sh\necho "$1" >> '${spawned}'\n[ "$1" = silent ] && exec sleep 30\nHOME='${home}' exec sh -c "$2"\n`); chmodSync(ssh, 0o755);
    put('B-done', 'batch.rc', '0'); put('B-runs', 'batch.pid', '1'); put('M-start-failed', 'failed'); put('M-receipt', 'receipt.json', '{"id":"bb-9","missionId":"bb-9"}');
    mission('aa-1', 'running'); mission('bb-2', 'completed'); mission('bb-9', 'failed');
    const m = (id: string, missionId?: string, host = 'h1') => ({ ...batchRow(id, ['G'], host), executionPath: 'mission', missionId }) as unknown as BatchRow;
    const asked = [batchRow('B-done', ['G']), batchRow('B-runs', ['G'])].map(b => b as unknown as BatchRow).concat(m('M-runs', 'aa-1'), m('M-done', 'bb-2'), m('M-unknown', 'cc-3'), m('M-start-failed'), m('M-receipt'), m('M-silent', 'bb-4', 'silent'));
    const look = endedReader({ argv: [ssh, '-n'], timeoutSec: 0.5, maxWaitSec: 60, work: id => `"$HOME"/'work/${id}'`, jobsSec: 60, gateway: () => false, jobs: () => [] });
    const names = async () => (await look(asked)).filter(e => e.at !== null).map(e => e.id).sort().join();
    if (await names() !== 'B-done,M-done,M-receipt,M-start-failed') return fail('the look at the hosts is wrong', await look(asked));
    const long = Date.now() / 1000 - 100; utimesSync(join(home, 'work/B-done/batch.rc'), long, long);
    const ageSec = (Date.now() - Date.parse((await look(asked)).find(e => e.id === 'B-done')?.at ?? '')) / 1000;
    if (!(ageSec >= 98 && ageSec < 130)) return fail('the age of an end is wrong', ageSec);
    mission('aa-1', 'completed');
    if (await names() !== 'B-done,M-done,M-receipt,M-runs,M-start-failed') return fail('the second look missed the batch that ended');
    await names(); look.close();
    if (readFileSync(spawned, 'utf8').trim().split('\n').sort().join() !== 'h1,silent') return fail('a look started a process', readFileSync(spawned, 'utf8'));

    // E3 · the loop looks again with fresh facts, survives a pass that throws, and ends with its time
    let n = 0;
    const loop = await refillLoop(() => w.d(`t${n}`), { loopSec: 1, everySec: 0.2, roomSec: 0.1, placeBudgetSec: 1, turnWaitSec: 1, launchWaitSec: 5, leavingSec: 1, leaseSec: 1, probeTimeoutSec: 1, probeMaxWaitSec: 1, jobsSec: 1 }, async d => { if (n++ === 1) throw new Error('one bad pass'); return { outcome: d.runId === 't0' ? 'placed' : 'none', placed: d.runId === 't0' ? 2 : 0 }; });
    if (loop.outcome !== 'ok' || loop.placed !== 2 || n < 3 || !String(loop.lastError).includes('one bad pass')) return fail('the loop', loop);
    return { ok: true };
  },
}];
