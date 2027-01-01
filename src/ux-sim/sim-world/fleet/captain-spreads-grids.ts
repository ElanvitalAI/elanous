// CAPTAIN-SPREADS-GRIDS — one order runs on several servers with several captains and comes back as one result.
// The servers are clones in folders and the bodies are made up. The job, the captains, the lending of places, the round of HQ and the handover are the real ones.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { branchHead, captainHere, goalOf, joinMain, type HowBody } from '../../../kit/grid/captain-live.js';
import { carryOnce, carryingIsOver, keepCommit, lookScript, lookedAt, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import { placeNextCaptain } from '../../../kit/grid/carry-live.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { nextWidth, runJob, splitJob, type JobPorts, type JobRow } from '../../../kit/grid/job.js';
import { cutPorts } from '../../../kit/grid/job-live.js';
import { KEEP_REF, putJson } from '../../../kit/grid/residences.js';
import { resolveCapsuleIsolation } from '../../../worker/capsule-isolation.js';
import { loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lendSeats, renewSeats, returnSeats, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import type { SimWorldScenario } from '../types.js';
import { chunkOf } from './grid-borrows.js';
import { plainWork } from './grid-work-envelope.js';

const MIN = 60_000, T0 = Date.parse('2026-12-28T00:00:00Z');
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const nap = (ms: number) => new Promise<void>(ok => { setTimeout(ok, ms); });
export interface Body { readonly file: string; readonly host: string; readonly batch: string }

export function world(root: string, markets: Record<string, string>, o: { full?: boolean; /** the reply of a body that answers in words */ says?: (e: WorkEnvelope, b: Body) => Promise<string>; /** what that body names as its proof */ proof?: string | ((e: WorkEnvelope) => string); /** ports around those of a chunk */ ports?: (live: CarryPorts, book: CarryBook) => CarryPorts; blocked?: (b: Body) => boolean; /** a piece whose condition only a reader can judge, and what the reader of a chunk says */ reads?: { readonly file: string; readonly says: (batch: string) => string }; act?: (b: Body, w: { books: CarryBook[]; now: number; bodies: Body[]; finished: Body[]; repo: (at: string) => string }, goal: ReturnType<typeof goalOf>, how?: HowBody) => Promise<boolean | { readonly state: string; readonly summary: string }> } = {}) {
  const hosts = Object.keys(markets), hq = join(root, 'hq'), repo = (h: string) => h === 'hq' ? hq : join(root, h, 'repo');
  mkdirSync(join(hq, 'src'), { recursive: true }); git(hq, 'init', '-q', '-b', 'main'); writeFileSync(join(hq, 'src/start.txt'), 'start\n'); git(hq, 'add', '.'); git(hq, 'commit', '-qm', 'base');
  const base = git(hq, 'rev-parse', 'HEAD'); for (const h of hosts) { mkdirSync(join(root, h)); git(root, 'clone', '-q', '--no-hardlinks', hq, repo(h)); }
  const dir = join(root, 'state', 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const w = { now: T0, books: [] as CarryBook[], bodies: [] as Body[], finished: [] as Body[], places: [] as string[], checks: 0, captains: [] as Promise<unknown>[], base, repo };
  const ports: Partial<ConductorPorts> = {
    clock: () => w.now, hosts: (_p, r) => r ? r.candidates.map(c => c.host) : hosts, market: h => (markets[h] ?? 'spot') as never,
    resourceRoom: (_h, _n, _b, bodies) => ({ cap: o.full ? 0 : 8, left: o.full ? 0 : Math.max(0, 8 - (bodies?.length ?? 0)), slots: 8 }),
    batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(w.now).toISOString() }),
    sandbox: () => true, preemptible: () => false, goingAway: () => false, machineEnded: () => false, busyFolders: async () => [], accountPin: () => ({ account: null, why: 'sim' }),
    throughput: () => ({ lands: null, target: null }), boards: () => [], mail: () => true, brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [], launch: () => ({ ok: true, detail: 'started' }),
  };
  const deps = (): ConductorDeps => ({ dir, now: new Date(w.now), liveNow: () => new Date(w.now), runId: 'sim', policy: loadFleetConductorPolicy(), ports: ports as ConductorPorts });
  const body = (host: string, batch: string, work: readonly WorkEnvelope[]) => async (goal: ReturnType<typeof goalOf>, how?: HowBody) => {
    // Pieces on one file come as one goal: the body does them one after the other, with a commit and a receipt each.
    const mine = work.filter(x => goal.goal.includes(envelopeId(x))), file = mine[0]!.write[0]!, me: Body = { file, host, batch }; w.bodies.push(me);
    if (o.says) { const e = mine[0]!, reply = await o.says(e, { ...me, file: how?.kind ?? '' }); return [{ id: goal.id, state: 'done', summary: '', reply: `GRID_RECEIPT ${envelopeId(e)}\n${e.done.map(d => `${d.id} proven ${typeof o.proof === 'function' ? o.proof(e) : o.proof ?? 'src/start.txt:1 start'}`).join('\n')}\nanswer ${reply}\nGRID_END`, answeredBy: [{ provider: 'sim', model: 'maker' }], sessionId: `s${w.bodies.length}` }]; }
    const acted = o.act ? await o.act(me, w, goal, how) : true;
    if (acted !== true) return [{ id: goal.id, ...(acted || { state: 'failed', summary: 'the body could not do it' }) }];
    const branch = goal.id, folder = join(root, host, `${branch}-${w.bodies.length}`); git(repo(host), 'worktree', 'add', '-q', '-B', branch, folder, goal.base); mkdirSync(dirname(join(folder, file)), { recursive: true });
    const old = spawnSync('git', ['show', `${goal.base}:${file}`], { cwd: folder, encoding: 'utf8' }), receipts: string[] = []; let text = old.status === 0 ? old.stdout : '';
    for (const e of mine) { writeFileSync(join(folder, file), text += `${e.do}\n`); git(folder, 'add', '.'); const receipt = `GRID_RECEIPT ${envelopeId(e)}\nD1 proven written\nGRID_END`; receipts.push(receipt); git(folder, 'commit', '-qm', `${e.do}\n\n${receipt}`); }
    w.finished.push(me);
    if (o.blocked?.(me)) return [{ id: goal.id, state: 'failed', summary: 'incomplete blocked · handoff none (blocked)', reply: receipts.join('\n'), answeredBy: [{ provider: 'sim', model: 'maker' }], sessionId: `s${w.bodies.length}` }];
    return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}\n${receipts.join('\n')}`, answeredBy: [{ provider: 'sim', model: 'maker' }], sessionId: `s${w.bodies.length}` }];
  };
  const home = (h: string, d: string) => join(root, h, d.replace(/^~\//u, ''));
  const carry: JobPorts['carry'] = async (chunk, ask) => {
    const book: CarryBook = { batch: chunk.batch, captain: chunk.captain, at: 'no-server-yet', dir: '~/no-server-yet', until: ask.until, want: ask.want, chunk, seats: [], running: {}, done: [], turn: 0, captains: 0, leaseUntil: 1, ...(ask.apart.length ? { apart: ask.apart } : {}), ...(ask.without.length ? { past: ask.without } : {}), ...ask.had };
    w.books.push(book); const own = `${book.batch}-captain`, unfit = new Set<string>(), run = (...a: string[]): string | null => { const r = spawnSync('git', a, { cwd: hq, encoding: 'utf8' }); return r.status === 0 ? null : r.stderr; };
    const keepAs = (ref: string | undefined, piece: string, head: string) => keepCommit({ git: run, bytes: () => 1 }, { from: repo(book.at), batch: book.batch, base, piece, head, most: 1e6, ...(ref ? { ref } : { ref: `${KEEP_REF}${piece}` }) });
    let live: CarryPorts = {
      root: join(root, 'state'), now: () => w.now, save: () => {}, working: () => {}, renew: async () => [], lend: async () => [], back: seats => returnSeats(deps(), book.captain, seats), hostOf: () => null, start: () => ({ no: 'no seat elsewhere' }), bring: () => null, launch: () => ({ ok: false, detail: '' }), read: () => null, alive: () => {},
      look: (h, d, n) => { const r = spawnSync('sh', ['-c', lookScript(d, n)], { encoding: 'utf8', env: { ...process.env, HOME: join(root, h) } }); return lookedAt(r, w.now); },
      put: (h, d, name, value) => { try { putJson(join(home(h, d), name), value); return true; } catch { return false; } },
      keep: (piece, head) => keepAs(undefined, piece, head), keepGathered: (branch, head) => keepAs(`refs/heads/${branch}`, 'gathered', head), holdOwn: () => renewSeats(deps(), book.captain, own),
      place: (estate, past) => placeNextCaptain(book, estate, past, unfit, { lend: a => lendSeats(deps(), book.captain, a), back: s => returnSeats(deps(), book.captain, s), host: (s, e) => seatHost(deps(), s, e), workDir: '~/work',
        settle: (at, d, est) => { for (const c of est.commits) if (c !== base) git(hq, 'push', '-q', repo(at), `${c}:refs/heads/kept/${c}`); for (const f of ['in', 'out', 'ask']) mkdirSync(join(home(at, d), f), { recursive: true }); putJson(join(home(at, d), 'chunk.json'), est.chunk); writeFileSync(join(home(at, d), 'receipts.jsonl'), est.rows.map(r => `${JSON.stringify(r)}\n`).join('')); return null; } }),
      begin: (at, d, lease) => { w.places.push(at); putJson(join(home(at, d), 'lease.json'), lease);
        w.captains.push(captainHere(home(at, d), repo(at), { keep: true, now: () => w.now, wait: () => nap(3), see: async (_, e, head) => new Map(e.done.map(x => [x.id, { state: !head ? 'red' as const : o.reads?.file === e.write[0] ? 'said' as const : 'green' as const, by: 'simulated look' }])), batch: body(at, book.batch, chunk.envelopes) })); return true; },
    };
    if (o.reads) live = { ...live, reader: q => async () => ({ state: 'done', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} ${o.reads!.says(book.batch)}`).join('\n')}\nGRID_END`, answeredBy: [{ provider: 'agy', model: 'fixture' }], sessionId: `reader-${book.batch}-${q.head}` }) };
    if (ask.cutAfterMin !== undefined) live = cutPorts(live, book, ask.cutAfterMin);
    if (o.ports) live = o.ports(live, book);
    for (let n = 0; ; n++) { assert.ok(n < 600, `${book.batch} never ends: ${JSON.stringify(book).slice(0, 600)}`); await carryOnce(book, live); if (carryingIsOver(book, live)) return book; w.now += MIN / 4; await nap(5); }
  };
  const p: JobPorts = { now: () => w.now, carry, join: (one, other) => { const j = joinMain(hq, other, one); return j && !j.conflicts.length ? j.start : null; }, check: async head => { w.checks++; return { ok: !!head, why: 'looked at the whole' }; } };
  /** The time of every lease passes, and the captains that were cut off end by themselves before their folders go. */
  const over = async (): Promise<void> => { w.now += 48 * 60 * MIN; await Promise.allSettled(w.captains); };
  return { w, p, over };
}
export const piece = (file: string, text: string): WorkEnvelope => plainWork({ do: text, write: [file], inputs: [], limits: { minutes: 30, gb: 2, tries: 2 }, done: [{ id: 'D1', text: `${file} holds «${text}»`, show: ['own'] }] });
/** The short form of a row, for a red line. */
const brief = (r: JobRow): string => JSON.stringify([r.pieces.map(x => [x.do, x.batch, x.result, x.why?.slice(0, 90)]), r.shape?.why.slice(0, 200), r.head?.slice(0, 7), r.doubled, r.noCause, r.replaced, r.cut, r.check, r.minutes]);
export const jobOf = (name: string, base: string, envelopes: readonly WorkEnvelope[], captains: number, minutes = 120) => ({ name, base, envelopes, captains, places: 1, want: 0, tries: 2, minutes });

async function spreads(root: string, seed: number): Promise<unknown> {
  const files = ['a', 'b', 'c', 'd'].map((_, i, all) => `src/${all[(i + seed) % all.length]!}.txt`), work = files.map(f => piece(f, `make ${f}`));
  // C1: two servers, four bodies, one commit, one look at the whole. The uncut run is what the cut one is compared with.
  const plain = world(join(root, 'plain'), { desk: 'local', spot: 'spot', paid: 'paid' }), one = await runJob(jobOf('plain', plain.w.base, work, 2), plain.p);
  assert.deepEqual([one.ok, one.captains, one.servers, one.ended, one.doubled, one.noCause, plain.w.bodies.length, plain.w.checks], [true, 2, 2, 4, 0, 0, 4, 1], brief(one));
  const result = (w: typeof plain.w, head: string | null) => files.map(f => git(w.repo('hq'), 'show', `${head}:${f}`));
  assert.deepEqual(result(plain.w, one.head), files.map(f => `make ${f}`));
  // C3: a local place is used before a spot, and a spot before a paid server.
  assert.deepEqual([...plain.w.places].sort(), ['desk', 'spot']);
  // C2: the first captain's server goes after one of its pieces is finished. That piece stays, the result is the same, and nothing finished is done again.
  // The other captain is still at work when the replacement is placed: once it has ended, its server is free again and may be taken (12-31: a yield between
  // two nodes of a graph let it end first, and the scene was red although no two captains stood together).
  const cut = world(join(root, 'cut'), { desk: 'local', spot: 'spot', paid: 'paid' }, { act: async (b, w) => { const mine = w.books.find(x => x.batch === b.batch)!; if (b.batch.endsWith('-c2') && b.file === mine.chunk.envelopes[1]!.write[0]) for (let n = 0; cut.w.places.length < 3; n++) { assert.ok(n < 4000, 'the lost captain is never replaced'); await nap(5); } if (b.batch.endsWith('-c1') && b.file === mine.chunk.envelopes[1]!.write[0] && b.host === cut.w.places.find(h => h === mine.at) && !mine.cut) for (let n = 0; !mine.cut; n++) { assert.ok(n < 4000, 'the server is never cut'); await nap(5); } return true; } });
  const two = await runJob({ ...jobOf('cut', cut.w.base, work, 2), cutAfterMin: 60 }, cut.p);
  assert.deepEqual([two.ok, two.ended, two.doubled, two.replaced, two.cut?.finishedBefore], [true, 4, 0, 1, 1], brief(two)); assert.deepEqual(result(cut.w, two.head), result(plain.w, one.head));
  const kept = cut.w.books[0]!.chunk.envelopes[0]!.write[0]; assert.equal(cut.w.bodies.filter(b => b.file === kept).length, 1, 'a finished piece was done again'); assert.equal(new Set(cut.w.places).size, 3, 'two captains stood on one server');
  // C4: a piece fails twice. It goes out once more in another shape, elsewhere, with its reason, and inside the time of the job.
  const bad = files[seed % 4]!, again = world(join(root, 'again'), { desk: 'local', spot: 'spot', paid: 'paid' }, { act: async b => b.file !== bad || b.batch.includes('-r') }), three = await runJob(jobOf('again', again.w.base, work, 2), again.p);
  assert.deepEqual([three.ok, three.ended, three.doubled, again.w.bodies.filter(b => b.file === bad).length], [true, 4, 0, 3], brief(three)); assert.match(three.shape!.why, new RegExp(`make ${bad}`, 'u')); assert.ok(three.minutes <= 120);
  const badAttempts = again.w.bodies.filter(b => b.file === bad);
  assert.equal(again.w.books.length, 3, 'C4: two initial books and one reshaped book');
  assert.deepEqual(badAttempts.map(b => b.batch.includes('-r')), [false, false, true], 'C4: two initial failures precede the reshaped attempt');
  assert.deepEqual(three.pieces.filter(x => x.envelope === envelopeId(work[files.indexOf(bad)]!)).map(x => [x.result, x.batch]), [['taken', badAttempts[2]!.batch]], 'C4: the bad piece finishes in the reshaped batch');
  // … a piece that is done, and whose reader could not decide, is read again on the other server: nobody makes it a second time (12-29: three were).
  const read = world(join(root, 'read'), { desk: 'local', spot: 'spot', paid: 'paid' }, { reads: { file: bad, says: batch => batch.includes('-r') ? 'yes src/start.txt:1' : 'unsure the reason is not here' } }), reread = await runJob(jobOf('read', read.w.base, work, 2), read.p);
  assert.deepEqual([reread.ok, reread.ended, reread.doubled, read.w.bodies.filter(b => b.file === bad).length, reread.pieces.filter(x => x.result === 'agreed').length], [true, 4, 0, 1, 1], brief(reread)); assert.match(reread.shape!.why, /the reason is not here/u); assert.deepEqual(result(read.w, reread.head), result(plain.w, one.head));
  // … a reader that says no sends a body on from the commit that is there, and a second no ends the piece with its reason.
  const denied = world(join(root, 'no'), { desk: 'local', spot: 'spot', paid: 'paid' }, { reads: { file: bad, says: () => 'no the page says something else' } }), refused = await runJob(jobOf('no', denied.w.base, work, 2), denied.p);
  assert.deepEqual([refused.ok, refused.ended, refused.noCause], [false, 3, 0], brief(refused)); assert.match(refused.pieces.find(x => x.result === 'open')!.why!, /something else/u);
  // … and a piece that never works ends the job with its reason. The shape changes only once.
  const never = world(join(root, 'never'), { desk: 'local', spot: 'spot' }, { act: async b => b.file !== bad }), four = await runJob(jobOf('never', never.w.base, work, 2), never.p);
  assert.deepEqual([four.ok, four.ended, four.noCause, never.w.books.length, never.w.checks], [false, 3, 0, 3, 0], brief(four));
  // E1: two pieces on one file stay in one grid, one after the other.
  const same = [piece('src/same.txt', 'first'), piece('src/other.txt', 'other'), piece('src/same.txt', 'second')], shared = world(join(root, 'same'), { desk: 'local', spot: 'spot' }), five = await runJob(jobOf('same', shared.w.base, same, 2), shared.p);
  assert.equal(five.ok, true, brief(five)); assert.equal(new Set(shared.w.bodies.filter(b => b.file === 'src/same.txt').map(b => b.host)).size, 1); assert.deepEqual(git(shared.w.repo('hq'), 'show', `${five.head}:src/same.txt`).split('\n').sort(), ['first', 'second']);
  // E2: no server has room. The job waits, starts nobody, and says why.
  const none = world(join(root, 'none'), { desk: 'local' }, { full: true }), six = await runJob(jobOf('none', none.w.base, work, 2, 10), none.p);
  assert.deepEqual([six.ok, six.ended, six.noCause, none.w.bodies.length], [false, 0, 0, 0], brief(six)); assert.match(six.pieces[0]!.why!, /no captain got a place/u);
  // It widens 1, 3, 8, and only when nine of ten pieces of the width before ended with a result.
  const row = (captains: number, ended: number) => ({ kind: 'union-job', captains, whole: 10, ended }), wide = (...rows: ReturnType<typeof row>[]) => nextWidth(rows, [1, 3, 8], 0.9);
  assert.deepEqual([wide(), wide(row(1, 8)), wide(row(1, 9)), wide(row(1, 9), row(3, 8)), wide(row(1, 9), row(3, 9))], [1, 1, 3, 3, 8]); assert.equal(splitJob(work, 8).length, 4);
  // A body that did its work and then ended «blocked» names no commit. Its branch carries the receipt, and the captain takes it from there; a branch without a receipt is none.
  const blocked = world(join(root, 'blocked'), { desk: 'local', spot: 'spot' }, { blocked: b => b.file === bad }), seven = await runJob(jobOf('blocked', blocked.w.base, work, 2), blocked.p);
  assert.deepEqual([seven.ok, seven.ended, blocked.w.bodies.length], [true, 4, 4], brief(seven)); assert.equal(branchHead(blocked.w.repo('hq'), { id: 'main', base: blocked.w.base }, ['x']), null);
  await assert.rejects(runJob({ ...jobOf('bare', plain.w.base, [plainWork({ inputs: [], done: [{ id: 'D1', text: 'it is good' }] })], 1) }, plain.p), /must say what shows it/u);
  // … also when that body stood on another server than its captain: HQ looks at the branch there and brings it home, so nobody does the work again.
  for (const receipt of [true, false]) {
    const away = await chunkOf(root, receipt ? 'away' : 'away-bare', { pieces: 4, want: 4, hosts: 2, see: async (_, e, head) => new Map(e.done.map(d => [d.id, { state: head ? 'green' as const : 'red' as const, by: 'simulated look' }])) }), { launch } = away.carry, once = new Set<string>();
    Object.assign(away.carry, {
      launch: (host: string, id: string, goal: { id: string; goal: string; base: string }) => {
        const said = launch(host, id, goal as never), one = (JSON.parse(away.w.ends.get(id)!) as { envelopes: { id: string; summary: string; reply: string }[] }).envelopes[0]!; if (once.has(goal.id)) return said; once.add(goal.id);
        const head = one.summary.split('..')[1]!, at = away.w.repo(host); git(at, 'branch', '-f', goal.id, receipt ? git(at, 'commit-tree', `${head}^{tree}`, '-p', goal.base, '-m', `the work\n\n${one.reply}`) : head);
        away.w.ends.set(id, JSON.stringify({ envelopes: [{ ...one, state: 'failed', summary: 'incomplete blocked · handoff none (blocked)' }] })); return said;
      },
      tip: (host: string, branch: string, from: string) => { const at = away.w.repo(host), r = spawnSync('git', ['log', '-1', '--format=%H%n%B', `refs/heads/${branch}`], { cwd: at, encoding: 'utf8' }); if (r.status !== 0) return null; git(at, 'merge-base', '--is-ancestor', from, `refs/heads/${branch}`); const [head, ...m] = r.stdout.split('\n'); return { head: head!, message: m.join('\n') }; },
    });
    // The captain takes only what it has a commit for.
    const end = await away.run(), out = away.w.bodies.length; assert.ok(out > 0, 'no body stood on another server');
    if (receipt) assert.deepEqual([end.done, end.stuck, away.w.here.length + out], [4, 0, 4], JSON.stringify([end.left, away.moves().slice(-4)]));
    else assert.ok(end.done < 4, 'a branch without a receipt counts');
  }
  // What the first real tries showed (12-28): an answer in words is a kind the ladder knows, and a piece nobody can check by a run is not «there already».
  const words = goalOf({ batch: 'w', base: plain.w.base }, [plainWork({ verb: 'research', gives: 'data', write: [], inputs: [], done: [{ id: 'D1', text: 'the fact' }] })]); assert.notEqual(resolveCapsuleIsolation(words.isolationTags, () => undefined).level, 'L3');
  for (const x of [plain, cut, again, read, denied, never, shared, none, blocked]) await x.over();
  return { servers: one.servers, cut: two.cut, shape: three.shape, minutes: two.minutes };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CAPTAIN-SPREADS-GRIDS', title: 'One job runs on several servers with several captains and comes back as one result', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await spreads(ctx.universeRoot, ctx.seed) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the job does not come back as one result', diff: String(error instanceof Error ? `${error.message} ${error.stack?.split('\n').find(l => l.includes('captain-spreads')) ?? ''}` : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
