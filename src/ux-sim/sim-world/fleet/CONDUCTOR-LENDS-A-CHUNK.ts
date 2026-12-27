// CONDUCTOR-LENDS-A-CHUNK — the conductor starts chunks for the grid by itself. The device: servers whose captain says each minute what it settled, and the
// ports of the fleet. Real code: lendLoop with the ledger and its turns, carryOnce with its graph and handover@1, placeNextCaptain and the lent seats, and
// nodeRefill for the ordinary bodies. Time is the scene's own.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadFleetConductorPolicy, readCheckpointState, readLedger, saveLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { carrierLock, lendLoop, type LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { liveLend, takenText } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { chunkRows, type LendPolicy } from '../../../kit/fleet-conductor/lend-policy.js';
import { measuredElsewhere } from '../../../kit/fleet-conductor/measures.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { lendSeats, renewSeats, returnSeats, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { endTurn, tryTurn } from '../../../kit/fleet-conductor/turn.js';
import { placeNextCaptain } from '../../../kit/grid/carry-live.js';
import { carryOnce, type CarryBook, type CarryPorts, type Looked } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { goal } from './fleet-place-in-two-minutes.js';
import { plainWork } from './grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'CONDUCTOR-LENDS-A-CHUNK', T0 = Date.parse('2026-12-24T01:00:00Z'), MIN = 60_000, HOUR = 60 * MIN;
const sha = (n: number): string => n.toString(16).padStart(40, '0');
class Killed extends Error {}

type Line = { readonly settled: string; readonly head?: string };
/** `says` = what the captain settles, one line a minute · a piece it never names stays open. */
export function world(root: string, name: string, says: (piece: number) => Line | null, o: { readonly pieces?: number; readonly policy?: Partial<LendPolicy>; readonly resume?: boolean } = {}) {
  const state = join(root, name), dir = join(state, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const pieces = o.pieces ?? 2, base = loadFleetConductorPolicy(), lend: LendPolicy = { ...base.grid.lend, ...o.policy };
  const w = { now: T0, load: 10, lend, hosts: ['desk', 'spot-a', 'spot-b', 'paid'], gone: new Set<string>(), ordinary: [] as string[], begun: [] as { at: string; turn: number }[], seeded: [] as string[], mail: [] as string[], told: '', running: true, silent: false,
    onRound: undefined as ((n: number) => void | Promise<void>) | undefined, making: undefined as (() => void) | undefined, keep: true, nth: 0, cells: 'CELL', chunk: 0, takens: [] as string[][] };
  if (!o.resume) writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries([...Array.from({ length: pieces }, (_, i) => `CELL-${i}`), 'ORDINARY'].map(id => [id, goal(id, 'verified')])), batches: {}, pregates: {} }));
  const ports: Partial<ConductorPorts> = { clock: () => w.now, hosts: (_p, r) => (r ? r.candidates.map(c => c.host) : w.hosts.filter(h => !w.gone.has(h))), market: h => (h === 'desk' ? 'local' : h === 'paid' ? 'paid' : 'spot') as never,
    resourceRoom: (_h, _n, _b, bodies) => ({ cap: 8, left: Math.max(0, 8 - (bodies?.length ?? 0)), slots: 8 }), batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(w.now).toISOString() }),
    sandbox: () => true, preemptible: () => false, goingAway: h => w.gone.has(h), machineEnded: h => w.gone.has(h), busyFolders: async () => [], accountPin: () => ({ account: null, why: 'sim' }), throughput: () => ({ lands: null, target: null }), boards: () => [],
    mail: (_k, _f, _t, text) => { w.mail.push(text); return true; }, brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [], seedResume: (_h, ck) => { w.seeded.push(`${ck.goal} ${ck.head}`); return { ok: true, ref: 'refs/elanous-resume/x' }; },
    launch: (_h, _b, goals) => { w.ordinary.push(...goals.map(g => g.id)); return { ok: true, detail: 'started' }; } };
  const d = (runId = 'lend'): ConductorDeps & { waitTurn: () => Promise<void> } => ({ dir, now: new Date(w.now), liveNow: () => new Date(w.now), runId, policy: { ...base, grid: { ...base.grid, lend: w.lend } }, ports: ports as ConductorPorts, checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))), waitTurn: () => new Promise(resolve => { setImmediate(resolve); }) });
  const bookFile = (batch: string) => join(state, 'loop-agents', 'grid', `${batch}.json`);
  const lines: Record<string, unknown>[] = [];   // the captain's own book; it lives on its server
  const carryPorts = (book: CarryBook, save: CarryPorts['save']): CarryPorts => {
    const unfit = new Set<string>();
    return { root: join(state, 'runs'), now: () => w.now, save, working: () => {}, alive: () => {}, put: () => true, start: () => ({ no: 'no seat elsewhere here' }), bring: () => null, launch: () => ({ ok: false, detail: '' }), read: () => null,
      hostOf: (seat, epoch) => seatHost(d(), seat, epoch), renew: () => renewSeats(d(), book.captain, book.batch), lend: async () => [], back: seats => returnSeats(d(), book.captain, seats), holdOwn: () => renewSeats(d(), book.captain, `${book.batch}-captain`),
      look: (host, _dir, rowsRead): Looked | null => {
        if (!w.begun.length || w.begun.at(-1)!.at !== host || w.gone.has(host) || w.silent) return null;
        const next = w.running ? says(w.nth) : null, e = book.chunk.envelopes[w.nth]; if (next && e) { lines.push({ envelope: envelopeId(e), ...next }); w.nth++; }
        return { rows: lines.slice(rowsRead).map(l => JSON.stringify(l)), out: [], keep: lines.flatMap(l => l.head ? [{ envelope: String(l.envelope), head: String(l.head) }] : []).filter(k => !book.kept?.[k.envelope]?.includes(k.head)), without: [], ended: w.running && !next, running: w.running, quiet: 0 };
      },
      keep: () => ({ ok: true }), machineEnded: h => w.gone.has(h),
      place: (estate, past) => placeNextCaptain(book, estate, past, unfit, { lend: ask => lendSeats(d(), book.captain, ask), back: seats => returnSeats(d(), book.captain, seats), host: (seat, epoch) => seatHost(d(), seat, epoch), settle: () => null, workDir: '~/fleet-work' }),
      begin: (at, _dir, lease) => { w.begun.push({ at, turn: lease.turn }); w.running = true; return true; } };
  };
  let round = 0;
  const p: LendPorts = { plan: () => null, load: () => w.load, wait: async ms => { w.now += ms; }, keepFor: () => w.keep, tell: rows => { w.told = takenText(rows); },
    work: async (taken, ask) => {
      w.takens.push([...taken]); w.making?.();
      const envelopes = Array.from({ length: pieces }, (_, i) => plainWork({ do: `Measure piece ${i} of ${ask.batch}.`, write: [`src/p${i}.ts`] })), free = envelopes.filter((_, i) => !taken.has(`${w.cells}-${i}`)); if (!free.length) return 'every cell has a body';
      return { chunk: { batch: ask.batch, captain: ask.captain, base: sha(1), places: ask.places, tries: 2, envelopes: free }, goals: Object.fromEntries(envelopes.flatMap((e, i) => free.includes(e) ? [[envelopeId(e), [`${w.cells}-${i}`]]] : [])) };
    },
    // carryChunk (../../../kit/grid/carry-live.ts) with the servers of the scene: the same book, the same round, the same wait.
    carry: async (ask, say, wait) => {
      const file = bookFile(ask.batch), book: CarryBook = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as CarryBook : { ...ask, seats: [], running: {}, done: [] };
      const save = (b: CarryBook) => { writeFileSync(`${file}.tmp`, JSON.stringify(b)); renameSync(`${file}.tmp`, file); }, at = carryPorts(book, save);
      for (;;) { const row = await carryOnce(book, at).catch((e: unknown) => ({ note: String(e).slice(0, 300) })); say(row); await w.onRound?.(++round); if (book.over || w.now > book.until) return book; await wait(MIN); }
    } };
  const events = (kind: string) => existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e.kind === kind) : [];
  const loop = () => lendLoop(d, p);
  /** window after window, as the trigger starts them, until the chunk is over */
  const whole = async () => { for (let n = 0; n < 40; n++) { const said = await loop(); if (said.over || !said.batch) return said; w.now += MIN; } throw new Error('the chunk does not end'); };
  /** the captain of the next chunk, with other cells */
  const next = () => { w.cells = `CELL${++w.chunk}`; w.nth = 0; lines.length = 0; w.running = true; w.silent = false; };
  return { w, d, p, loop, whole, next, events, rows: () => chunkRows(readLedger(d())), dir, fill: () => nodeRefill(d(`refill-${w.now}`), []) };
}
const green = (i: number): Line | null => i < 2 ? { settled: i ? 'agreed' : 'taken', head: sha(100 + i) } : null;

async function oneBodyForOneGoal(root: string): Promise<void> {
  // The goals of the chunk get no ordinary body while it runs, and the others do. The conductor's turn is free while the chunk is made and carried.
  const a = world(root, 'reserve', green); let free = 0;
  a.w.making = () => { const other = a.d('round'); assert.ok(tryTurn(other), 'the ledger is held while the chunk is made'); free++; endTurn(other); };
  a.w.onRound = async n => { if (n === 1) { const other = a.d('round'); assert.ok(tryTurn(other), 'the ledger is held while the captain is started'); free++; endTurn(other); await a.fill(); } };
  const said = await a.whole() as { over?: Record<string, unknown> };
  assert.deepEqual([free, a.w.ordinary], [2, ['ORDINARY']]);
  assert.deepEqual(a.w.begun.map(b => b.turn), [1], 'one captain');
  assert.deepEqual([said.over!.pieces, said.over!.results, said.over!.green, said.over!.read, said.over!.captains], [2, 2, 1, 1, 1]);
  assert.equal(Object.keys(readLedger(a.d()).lent ?? {}).length, 0, 'every seat went back');
  assert.match(a.w.told, new RegExp(`CELL-0\t끝남\t${sha(100)}\n`, 'u'));
  // The other way: a goal got an ordinary body while the chunk was made. Nothing starts, and the next try leaves it out.
  const b = world(root, 'other-way', green); b.w.making = () => { b.w.making = undefined; const l = readLedger(b.d()); l.goals['CELL-0']!.status = 'placed'; saveLedger(b.d(), l); };
  assert.match(String((await b.loop()).waits), /CELL-0 got an ordinary body/u); assert.deepEqual([b.rows(), b.w.begun], [[], []]);
  b.w.now += MIN; await b.loop(); assert.deepEqual([b.w.takens.at(-1), Object.keys(b.rows()[0]!.goals)], [['CELL-0'], ['CELL-1']]);
  // A goal somebody asked for measures CELL-0: the same, before the chunk is made and while it is made. Its own cell is free for it, the other one is the grid's.
  const asks = (w: ReturnType<typeof world>) => { const l = readLedger(w.d()); l.goals.ASK = { ...goal('ASK', 'routed'), askRunId: 'ask-1', terms: { measures: { cells: ['CELL-0'], board: '1', roster: true, why: 'open', left: true } } } as never; saveLedger(w.d(), l); };
  const c = world(root, 'asked', green); c.w.making = () => { c.w.making = undefined; asks(c); };
  assert.match(String((await c.loop()).waits), /CELL-0 is measured by ask-1 meanwhile/u); assert.deepEqual([c.rows(), c.w.begun], [[], []]);
  c.w.now += MIN; await c.loop(); assert.deepEqual([c.w.takens.at(-1), Object.keys(c.rows()[0]!.goals)], [['CELL-0'], ['CELL-1']]);
  assert.match(String(measuredElsewhere(readLedger(c.d()), { cells: ['CELL-1'] } as never)), /CELL-1 by grid chunk/u);
}

async function onceAfterARestart(root: string): Promise<void> {
  for (const [name, at] of [['before-the-captain', 0], ['after-the-captain', 1]] as const) {
    const a = world(root, name, green), carry = a.p.carry; let dies = true;
    Object.assign(a.p, { carry: async (...x: Parameters<LendPorts['carry']>) => { if (dies && !at) { dies = false; throw new Killed(); } return carry(...x); } }); if (at) a.w.onRound = n => { if (n === at) throw new Killed(); };
    await assert.rejects(a.loop(), Killed); assert.equal(a.rows().filter(r => !r.end).length, 1, 'the chunk stays reserved');
    a.w.now += MIN; await a.fill(); assert.deepEqual(a.w.ordinary, ['ORDINARY']);
    await a.whole(); assert.deepEqual([a.w.begun.map(b => b.turn), a.rows().length], [[1], 1], `${name}: the captain started once`);
  }
  // Two runs at the same moment: one carries. A carrier that is killed leaves nothing that has to be cleaned up.
  const b = world(root, 'two-runs', green), both = await Promise.all([b.loop(), b.loop()]);
  assert.deepEqual([both.filter(x => x.waits === 'another process carries the chunk').length, b.w.begun.length], [1, 1]);
  const dir = join(root, 'killed'), child = spawn(process.execPath, ['-e', `const { carrierLock } = await import(${JSON.stringify(join(import.meta.dir, '../../../kit/fleet-conductor/lend-chunk.ts'))}); if (!carrierLock(${JSON.stringify(dir)})) process.exit(3); console.log('held'); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((ok, no) => { child.stdout.once('data', () => ok()); child.once('exit', c => no(new Error(`exit ${c}`))); });
  assert.equal(carrierLock(dir), null, 'two carry at once'); const gone = new Promise(ok => { child.once('exit', ok); }); child.kill('SIGKILL'); await gone;
  const free = carrierLock(dir); assert.ok(free, 'a dead carrier keeps the lock'); free();
}

async function captainDies(root: string): Promise<void> {
  // Its server goes away in the middle: the next captain comes on another server, and the piece that was green stays green.
  const a = world(root, 'captain-dies', green); a.w.onRound = n => { if (n === 2) a.w.gone.add(a.w.begun[0]!.at); };
  const said = await a.whole() as { over?: Record<string, unknown> };
  assert.deepEqual([a.w.begun.map(b => b.turn), new Set(a.w.begun.map(b => b.at)).size, said.over!.results, said.over!.captains], [[1, 2], 2, 2, 2]);
}

async function stops(root: string): Promise<void> {
  const stopped = async (w: ReturnType<typeof world>, what: RegExp) => { w.next(); const n = w.w.begun.length, s = await w.loop(); assert.match(String(s.stopped), what); assert.equal(w.w.begun.length, n); assert.ok(w.w.mail.some(m => what.test(m)), 'a fault is told'); };
  const goes = async (w: ReturnType<typeof world>) => { w.next(); const n = w.w.begun.length; assert.ok((await w.whole()).over); assert.equal(w.w.begun.length, n + 1); };
  // Fewer results than half: an hour later one chunk tries again by itself.
  const few = world(root, 'few', i => i < 3 ? { settled: i ? 'stuck' : 'agreed' } : null, { pieces: 3 }); await few.whole(); await stopped(few, /gave 1 results for 3 pieces/u);
  few.w.now += 61 * MIN; await goes(few);
  // No captain for ten minutes.
  const away = world(root, 'away', green); away.w.onRound = n => { if (n === 1) { away.w.silent = true; } if (n === 13) away.w.silent = false; };
  const end = await away.whole() as { over?: { awayMin: number; results: number } }; assert.ok(end.over!.awayMin >= 10 && end.over!.results === 2, JSON.stringify(end)); await stopped(away, /had no captain for \d+ minutes/u);
  away.w.now += 61 * MIN; away.w.onRound = undefined; await goes(away);
  // HQ above its load: nine minutes are nothing, ten stop it, and it goes on when the load is lower.
  const load = world(root, 'load', green, { policy: { atOnce: 0 } }); load.w.load = 95; await load.loop(); load.w.now += 9 * MIN; assert.match(String((await load.loop()).waits), /at_once is 0/u);
  load.w.lend = { ...load.w.lend, atOnce: 1 }; load.w.now += MIN; await stopped(load, /more than 80 load/u); load.w.load = 20; await goes(load);
  // One goal in two places: only a person starts it again.
  const twice = world(root, 'twice', green); twice.w.onRound = n => { if (n === 2) { const l = readLedger(twice.d()); l.goals['CELL-1']!.status = 'placed'; saveLedger(twice.d(), l); } }; await twice.whole(); twice.w.onRound = undefined;
  twice.w.now += 30 * HOUR; await stopped(twice, /one goal in two places: CELL-1/iu); { const l = readLedger(twice.d()); l.goals['CELL-1']!.status = 'verified'; saveLedger(twice.d(), l); }
  twice.w.now += 30 * HOUR; await stopped(twice, /one goal in two places/iu); twice.w.lend = { ...twice.w.lend, restart: twice.w.lend.restart + 1 }; await goes(twice);
}

async function waitsWithoutAFault(root: string): Promise<void> {
  // The value is set to 0 while a chunk runs: that one ends as usual, and no new one starts.
  const off = world(root, 'off', green); off.w.onRound = n => { if (n === 1) off.w.lend = { ...off.w.lend, atOnce: 0 }; };
  assert.equal(((await off.whole()) as { over?: { results: number } }).over!.results, 2); off.next(); assert.match(String((await off.loop()).waits), /at_once is 0/u); assert.equal(off.w.begun.length, 1);
  // The day is full: said once, and not as a fault. The next day goes on.
  const day = world(root, 'day', green, { policy: { perDay: 2 } }); for (let i = 0; i < 2; i++) { day.next(); await day.whole(); }
  for (let i = 0; i < 3; i++) { day.next(); assert.match(String((await day.loop()).waits), /the day is full: 2 of 2/u); day.w.now += MIN; }
  assert.deepEqual([day.events('chunk-waits').length, day.events('chunk-stop').length, day.w.mail.length], [1, 0, 0]);
  day.w.now += 24 * HOUR; day.next(); assert.ok((await day.whole()).over);
  // No server has a place: after twenty minutes the goals are free, the chunk is none of the day, and the grid is not judged by it.
  const none = world(root, 'no-place', green, { policy: { perDay: 1 } }), hosts = none.w.hosts; none.w.hosts = []; const said = await none.whole() as { over?: { noPlace?: true } };
  assert.ok(said.over!.noPlace && none.w.begun.length === 0 && none.w.now - T0 <= 25 * MIN); none.w.hosts = hosts; await none.fill(); assert.ok(none.w.ordinary.includes('CELL-0'), 'its goals are free');
  { const l = readLedger(none.d()); for (const g of ['CELL-0', 'CELL-1']) l.goals[g]!.status = 'done'; saveLedger(none.d(), l); } none.w.now += 21 * MIN; assert.ok((await none.whole()).over);
}

async function nothingIsThrownAway(root: string): Promise<void> {
  // The time is over with one piece open and its commit at HQ. The goal goes back to the ordinary placement, and its body starts from that commit.
  const a = world(root, 'late', i => i === 0 ? { settled: 'again', head: sha(77) } : { settled: 'unread' }, { pieces: 1, policy: { minutes: 15 } }); a.w.keep = false;
  await assert.rejects(async () => { for (let i = 0; i < 9; i++) { await a.loop(); a.w.now += MIN; } }, /has no name for the next body yet/u);
  await a.fill(); assert.ok(!a.w.ordinary.includes('CELL-0'), 'it started from main while its commit was not there'); a.w.keep = true;
  await a.whole(); const g = readLedger(a.d()).goals['CELL-0']!; assert.deepEqual([g.status, g.goesOn, readCheckpointState(a.d()).goals['CELL-0']?.head], ['verified', true, sha(77)]);
  await a.fill(); assert.ok(a.w.ordinary.includes('CELL-0'), 'no pass starts for a goal that came back'); assert.deepEqual(a.w.seeded, [`CELL-0 ${sha(77)}`]);
}

async function whatIsNotKnown(root: string): Promise<void> {
  // The work cannot be made: told once as a fault, nothing is reserved, and the next minute that can make it goes on.
  const bad = world(root, 'bad-work', green); let breaks = true; bad.w.making = () => { if (breaks) throw new Error('a piece is refused'); };
  for (let i = 0; i < 2; i++) { assert.match(String((await bad.loop()).stopped), /could not be made: .*a piece is refused/u); bad.w.now += MIN; }
  assert.deepEqual([bad.rows(), bad.events('chunk-stop').length], [[], 1]); breaks = false; assert.ok((await bad.whole()).over);
  // The real port of the work: without the list of cells there is no work, and an unread list of what runs elsewhere is not an empty one.
  const a = world(root, 'live-port', green), seat = join(root, 'seat-state'), was = process.env.ELANOUS_SEAT_STATE; mkdirSync(join(seat, 'OP/plans'), { recursive: true }); process.env.ELANOUS_SEAT_STATE = seat;
  try {
    const live = liveLend(() => a.d()), ask = { batch: 'b', captain: 'c', places: 1, pieces: 1 };
    assert.match(String(await live.work(new Set(), ask)), /nobody gave the grid cells yet/u);
    writeFileSync(join(seat, 'OP/plans/green-cells-for-grid.txt'), 'CELL-0\n'); assert.match(String(await live.work(new Set(), ask)), /measured elsewhere is not known/u);
    writeFileSync(join(seat, 'OP/plans/green-cells-being-measured.txt'), 'CELL-0\n'); assert.match(String(await live.work(new Set(), ask)), /every cell on the list is measured or has a body/u);
    // No plan of the green command yet: the list goes on. A plan that cannot be read lends nothing.
    assert.equal(live.plan!(), null); mkdirSync(join(root, 'live-port/loop-agents/grid'), { recursive: true }); writeFileSync(join(root, 'live-port/loop-agents/grid/green-command-plan.json'), 'half a pl'); assert.match(String(live.plan!()), /plan unavailable/u);
  } finally { if (was === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = was; }
}

async function theRecipeStarts(root: string): Promise<void> {
  // The command line of the recipe in a real process, as a graph starts it: it reads its context, finds no list of cells, and says so.
  const a = world(root, 'recipe', green), state = join(root, 'recipe'), own = join(root, 'recipe-context.json'), seat = join(root, 'recipe-seats'), repo = join(import.meta.dir, '../../../..'); mkdirSync(seat);
  writeFileSync(own, JSON.stringify({ runId: 'recipe', input: { vars: { stateRoot: state } } }));
  const line = (parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>)['fleet-conductor-lend']!.command;
  const ran = spawnSync('sh', ['-c', line], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_GRAPH_DIR: join(repo, 'graphs/triggers'), ELANOUS_GRAPH_CONTEXT: own, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seat } });
  const said = JSON.parse(ran.stdout.trim().split('\n').at(-1) || '{}') as Record<string, unknown>;
  assert.deepEqual([ran.status, said.outcome], [0, 'ok'], ran.stdout + ran.stderr); assert.match(String(said.waits), /nobody gave the grid cells yet/u); assert.deepEqual(a.rows(), []);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: CELL, title: 'The conductor starts one chunk at a time by itself; no goal has two bodies, a restart starts nothing twice, and each stop goes away with its cause', async run(ctx) {
  for (const part of [oneBodyForOneGoal, onceAfterARestart, captainDies, stops, waitsWithoutAFault, nothingIsThrownAway, whatIsNotKnown, theRecipeStarts]) { await part(ctx.universeRoot); ctx.recorder.event('row', { part: part.name, result: 'ok' }); }
  return { ok: true };
} }];
