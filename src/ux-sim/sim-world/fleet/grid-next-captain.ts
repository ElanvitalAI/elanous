// HANDOVER-GRID-CAPTAIN. 12-24 02:32: three captains' servers were deleted and nobody went on with their chunks. Here a captain's server goes away in the
// middle of a chunk, comes back later, stays away without a word, or only the captain ends on it. The next captain goes on, and there is never a second one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, BodyGone, type GridEnd } from '../../../kit/grid/captain-live.js';
import { keepCommit } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { estateOf, lastHead, type Estate } from '../../../kit/grid/next-captain.js';
import type { CaptainPorts } from '../../../kit/grid/captain-live.js';
import { putJson } from '../../../kit/grid/residences.js';
import type { SimWorldScenario } from '../types.js';
import { chunkOf } from './grid-borrows.js';
import { simWorldScenarios as replacementPlace } from './GRID-NEXT-CAPTAIN-GETS-A-PLACE.js';

const MIN = 60_000, MB20 = 20 * 1024 * 1024, HEIR = 'heir-server', CAP = 'cap-server';
const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const rows = (dir: string) => existsSync(join(dir, 'receipts.jsonl')) ? readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { settled: string; envelope: string; head?: string }).filter(r => r.settled !== 'unread') : [];
const ends = async (what: string, ready: () => boolean): Promise<void> => { for (let n = 0; !ready(); n++) { assert.ok(n < 4000, `${what} does not happen`); await new Promise(ok => { setTimeout(ok, 5); }); } };

/** A chunk with a second server for the next captain. HQ moves only the commits and the files the estate names. */
export async function world(root: string, name: string, o: { pieces?: number; want?: number; see?: CaptainPorts['see'] } = {}) {
  const c = await chunkOf(root, name, { pieces: 4, want: 0, hosts: 2, keepMost: MB20, ...o }), at = join(root, name), begun: { at: string; turn: number; now: number }[] = [], heirs: Promise<GridEnd>[] = [], s = { away: false, ended: false, refuse: null as string | null };
  git(at, 'clone', '-q', '--no-hardlinks', join(at, 'start'), HEIR);
  const { look, put, keep } = c.carry;
  Object.assign(c.carry, {
    look: (h: string, d: string, n: number) => h === CAP && s.away ? null : look(h, d, n), put: (h: string, d: string, f: string, v: unknown) => !(h === CAP && s.away) && put(h, d, f, v), keep,
    machineEnded: () => s.ended,
    saves: (h: string) => h === CAP && s.away ? null : git(c.w.repo(h), 'for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', 'refs/elanous-checkpoint/').split('\n').filter(Boolean).map(l => l.split(' ')).map(([work, head]) => ({ work: work!, base: c.w.base, head: head!, note: { plan: 'it was going to do two more' } })),
    keepSaved: (h: string, work: string, head: string) => keepCommit({ git: (...a) => { try { git(c.w.repo('hq'), ...a); return null; } catch (e) { return String(e); } }, bytes: () => 1 }, { from: c.w.repo(h), batch: `fc-${name}`, base: c.w.base, piece: `cut-${work}`, head, most: MB20, ref: `refs/elanous-checkpoint/${work}` }),
    place: async (estate: Estate) => {
      if (s.refuse) return { no: s.refuse };
      for (const h of estate.commits) git(c.w.repo('hq'), 'push', '-q', c.w.repo(HEIR), `${h}:refs/heads/capsule-base/${h}`);
      const dir = join(at, `chunk-${estate.turn}`); for (const d of ['in', 'out', 'ask']) mkdirSync(join(dir, d), { recursive: true });
      putJson(join(dir, 'chunk.json'), estate.chunk); putJson(join(dir, 'seats.json'), estate.seats); writeFileSync(join(dir, 'receipts.jsonl'), estate.rows.map(r => `${JSON.stringify(r)}\n`).join('')); for (const j of estate.jobs) putJson(join(dir, 'out', `${j.name}.json`), j);
      for (const q of estate.questions) putJson(join(dir, 'ask', `${q.envelope}-${q.head}.json`), q);
      return { at: HEIR, dir };
    },
    begin: (on: string, dir: string, lease: { turn: number }) => { begun.push({ at: on, turn: lease.turn, now: c.w.now }); rmSync(join(dir, 'captain.json'), { force: true }); putJson(join(dir, 'lease.json'), lease); heirs.push(c.run(c.tick, dir, on)); return true; },
  });
  return { ...c, w: c.w, s, begun, heirs, at };
}
type W = Awaited<ReturnType<typeof world>>;
/** The first captain works until `when`, and then never says anything again. */
export const cut = async (c: W, when: () => boolean): Promise<void> => { let stop = false, broke: unknown; void c.run(async () => { if (stop || when()) { stop = true; await new Promise(() => {}); } await c.tick(); }).catch(e => { broke = e; }); await ends('the cut', () => { if (broke) throw broke; return stop; }); };
/** Only what a body did at the moment of the cut, and HQ did not have yet, may be done again. */
const oneBodyEach = (c: W, open: number): void => { const all = [...c.w.here, ...c.w.bodies.map(b => b.goal)]; assert.ok(all.length - new Set(all).size <= open, `finished work was done again: ${all.join(' ')}`); };

async function handsOn(root: string): Promise<unknown> {
  // 1: the server is gone after two pieces are green. The next captain goes on at once, and does not do them again.
  const one = await world(root, 'gone'); await cut(one, () => rows(one.w.dir).filter(r => r.settled === 'taken').length === 2);
  await one.tick(); const old = one.w.dir, had = rows(old).filter(r => r.settled === 'taken'), before = one.w.here.length; one.s.away = one.s.ended = true; renameSync(one.w.repo(CAP), `${one.w.repo(CAP)}-deleted`); for (const f of ['receipts.jsonl', 'chunk.json', 'keep', 'kept']) rmSync(join(old, f), { recursive: true });
  await one.tick(); assert.deepEqual(one.begun.map(b => [b.at, b.turn]), [[HEIR, 2]], JSON.stringify(one.book));
  const end = await one.heirs[0]!; assert.deepEqual([end.done, end.stuck, end.left.length, one.files(end, HEIR)], [4, 0, 0, 4], JSON.stringify(end));
  for (const r of had) assert.ok(!one.w.here.slice(before).some(id => id.includes(r.envelope.slice(0, 10))), 'a finished piece was done again');
  await one.tick(); assert.equal(one.book.over, 'the captain has ended');
  // … and the piece a body was in the middle of goes on from what that body had saved, with its note. The commit is at HQ though both servers of it are gone.
  const half = await world(root, 'half', { pieces: 1 }), cap = half.w.repo(CAP), id = envelopeId(half.w.work[0]!), work = `fc-half-${id.slice(0, 10)}`, ref = `refs/elanous-checkpoint/${work}`;
  git(cap, 'checkout', '-q', '-b', 'half'); writeFileSync(join(cap, 'src/half.txt'), 'eight of ten steps\n'); git(cap, 'add', '-A'); git(cap, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'eight steps'); const eight = git(cap, 'rev-parse', 'HEAD'); git(cap, 'update-ref', ref, eight);
  let asked = 0; void captainHere(half.w.dir, cap, { keep: true, see: async () => new Map(), now: () => half.w.now, wait: async () => {}, batch: async () => { asked++; return await new Promise(() => {}); } }).catch(() => {}); await ends('the first body', () => asked === 1);
  await half.tick(); half.s.away = half.s.ended = true; renameSync(cap, `${cap}-deleted`); await half.tick(); const done = await half.heirs[0]!;
  assert.deepEqual([done.done, half.w.bases.get(work), git(half.w.repo(HEIR), 'show', `${done.head!}:src/half.txt`)], [1, eight, 'eight of ten steps'], JSON.stringify([done, half.book.saved]));
  assert.match(readFileSync(join(half.book.dir, 'receipts.jsonl'), 'utf8').split('\n').find(l => !l.includes('"settled":"unread"'))!, /"settled":"lost","saved":true.*it was going to do two more/u);
  // 2: nobody knows whether the server is gone. HQ waits until the last lease is over; only then is there a next captain. The old one comes back and has no lease.
  const two = await world(root, 'silent'); await cut(two, () => rows(two.w.dir).some(r => r.settled === 'taken')); await two.tick(); two.s.away = true;
  const last = two.book.leaseUntil!; while (!two.begun.length) await two.tick(); assert.ok(two.begun[0]!.now > last, 'two captains had a lease at the same time');
  two.s.away = false; const w2 = two.w.here.length, back = captainHere(two.w.dir, two.w.repo(CAP), { keep: true, see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'seen' }])), now: () => two.w.now, wait: async () => { await two.tick(); }, batch: async () => { throw new Error('the old captain asked a body'); } });
  const [late, next] = await Promise.all([back, two.heirs[0]!]); assert.deepEqual([late.stopped, next.done, next.stuck], ['lease-lost', 4, 0], JSON.stringify([late, next])); assert.ok(two.w.here.length > w2); oneBodyEach(two, 1);
  // 3: an older turn has no lease, though its folder, its name and its time are right.
  const three = await world(root, 'turn', { pieces: 1 }); putJson(join(three.w.dir, 'lease.json'), { batch: 'fc-turn', captain: 'one', until: three.w.now + 600 * MIN, turn: 1 });
  const stale = await three.run(async () => { putJson(join(three.w.dir, 'lease.json'), { batch: 'fc-turn', captain: 'one', until: three.w.now + 600 * MIN, turn: 2 }); }); assert.deepEqual([stale.done, stale.stopped], [0, 'lease-lost']);
  // 4: two captains in one folder. The later start goes on.
  const four = await world(root, 'both', { pieces: 3 }); let second: Promise<GridEnd> | undefined; const first = await four.run(async () => { if (!second && rows(four.w.dir).some(r => r.settled === 'taken')) second = four.run(); await four.tick(); }), late4 = await second!;
  assert.deepEqual([first.stopped, late4.done], ['lease-lost', 3], JSON.stringify([first, late4]));
  // 5: only the captain ends; its server is well. It goes on in its own folder, and the body that works on another residence is waited for, not doubled.
  const five = await world(root, 'here', { pieces: 6, want: 4 }); await cut(five, () => Object.keys(five.book.running).length > 0); const run5 = Object.values(five.book.running).map(r => r.goal); assert.ok(run5.length > 0);
  const dead = execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).trim(); putJson(join(five.w.dir, 'captain.json'), { run: 'x', pid: Number(dead), turn: 1 }); await five.tick();
  assert.deepEqual(five.begun.map(b => [b.at, b.turn]), [[CAP, 2]]); const end5 = await five.heirs[0]!; assert.deepEqual([end5.done, end5.stuck], [6, 0], JSON.stringify(end5)); for (const g of run5) assert.equal(five.w.bodies.filter(b => b.goal === g).length, 1, `a body that still worked was doubled: ${g} ${JSON.stringify([five.w.bodies, five.moves().filter(m => m.goal === g)])}`);
  // 6: the same body, but the server is gone too. The next captain elsewhere takes the running body over.
  const six = await world(root, 'over', { pieces: 6, want: 4 }); await cut(six, () => Object.keys(six.book.running).length > 0); const run6 = Object.values(six.book.running).map(r => r.goal); six.s.away = six.s.ended = true; await six.tick();
  const end6 = await six.heirs[0]!; assert.deepEqual([end6.done, end6.stuck], [6, 0], JSON.stringify(end6)); for (const g of run6) assert.equal(six.w.bodies.filter(b => b.goal === g).length, 1, `a body that still worked was doubled: ${g} ${JSON.stringify([six.w.bodies, six.moves().filter(m => m.goal === g)])}`);
  // 7: no server has a place. It is said and asked again, and after the last turn HQ gives up with the reason.
  const seven = await world(root, 'none'); await cut(seven, () => true); await seven.tick(); seven.s.away = seven.s.ended = true; seven.s.refuse = 'no seat was lent'; await seven.tick(); assert.deepEqual([seven.begun.length, seven.book.turn ?? 1], [0, 1]);
  seven.book.captains = 4; await seven.tick(); assert.match(seven.book.over!, /^person: it was handed over 3 times/u);
  // … and a full fleet is a wait and no failure: a place comes free later, and the chunk goes on there to its end.
  const wait = await world(root, 'full-then-free'); await cut(wait, () => true); await wait.tick(); wait.s.away = wait.s.ended = true; wait.s.refuse = 'every server is full'; for (let i = 0; i < 3; i++) await wait.tick();
  assert.deepEqual([wait.begun.length, wait.book.over], [0, undefined], 'a full fleet ended the chunk'); wait.s.refuse = null; await wait.tick(); assert.equal(wait.begun.length, 1);
  const free = await wait.heirs[0]!; assert.deepEqual([free.done, free.stuck, free.left.length], [4, 0, 0], JSON.stringify(free));
  // 8: a body that goes away takes nothing off the tries of its piece (one try is all these pieces have), and a piece whose bodies always go away ends.
  const tries = async (name: string, dies: number) => { const c = await world(root, name, { pieces: 1 }); let n = 0; const run = captainHere(c.w.dir, c.w.repo(CAP), { see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'seen' }])), now: () => c.w.now, wait: async () => {}, batch: async g => {
    if (n++ < dies) throw new BodyGone('its server went away'); return [{ id: g.id, state: 'done', summary: '', reply: [`GRID_RECEIPT ${envelopeId(c.w.work[0]!)}`, ...c.w.work[0]!.done.map(d => `${d.id} proven seen`), 'GRID_END'].join('\n') }]; } }), e = await run; return [e.done, e.stuck, n, rows(c.w.dir).map(r => r.settled).join(' ')]; };
  assert.deepEqual(await tries('body', 2), [1, 0, 3, 'lost lost taken']); const always = await tries('always', 99); assert.deepEqual(always.slice(0, 2), [0, 1]); assert.ok(Number(always[2]) <= 5, JSON.stringify(always));
  await remembers(root);
  return { turns: [one, two, five, six].map(c => c.begun.length), waited: Math.round((two.begun[0]!.now - last) / MIN) };
}
/** What a captain needs to know of the ones before it. */
async function remembers(root: string): Promise<void> {
  // 9: the next captain knows how many bodies the ones before it lost: one more is free, the one after it costs the try. The row HQ wrote for the captain itself is no lost body.
  const nine = await world(root, 'lost-before', { pieces: 1 }), piece = envelopeId(nine.w.work[0]!), lostRow = { settled: 'lost', envelope: piece, why: 'its server went away' }; let more = 0;
  writeFileSync(join(nine.w.dir, 'receipts.jsonl'), [lostRow, lostRow, { ...lostRow, saved: true }].map(r => `${JSON.stringify(r)}\n`).join(''));
  const gave = await captainHere(nine.w.dir, nine.w.repo(CAP), { see: async () => new Map(), now: () => nine.w.now, wait: async () => {}, batch: async () => { more++; throw new BodyGone('its server went away'); } });
  assert.deepEqual([gave.stuck, more], [1, 2], `each captain lost as many bodies again: ${JSON.stringify([gave, more])}`);
  // 10: a try handed over `first` and was not green; the next body began there and saved `second`. The next captain goes on from `second`, and never from a save older than `first`.
  const [first, second, older] = ['a', 'b', 'c'].map(x => x.repeat(40)) as [string, string, string], name = `${nine.book.chunk.batch}-${piece.slice(0, 10)}`, goesOn = (base: string, head: string) =>
    lastHead(estateOf({ ...nine.book, kept: { [piece]: [first] }, rows: [{ settled: 'again', envelope: piece, head: first }], saved: { [name]: { work: name, base, head, turn: 1, at: 1 } } } as unknown as typeof nine.book).rows, piece);
  assert.deepEqual([goesOn(first, second), goesOn(nine.w.base, older)], [second, first]);
  // … and HQ, which hears both servers, does not put the older save in the place of the newer one.
  const ten = await world(root, 'two-saves', { pieces: 1 }), work10 = `${ten.book.chunk.batch}-${envelopeId(ten.w.work[0]!).slice(0, 10)}`, save = (base: string, head: string) => ({ work: work10, base, head });
  Object.assign(ten.book, { rows: [{ settled: 'again', envelope: envelopeId(ten.w.work[0]!), head: first }], rowsRead: 1, saved: {} }); let says = save(ten.w.base, older); Object.assign(ten.carry, { saves: () => [says], keepSaved: () => ({ ok: true }) });
  const holds: (string | undefined)[] = []; for (says of [save(ten.w.base, older), save(first, second), save(ten.w.base, older), save(first, 'd'.repeat(40)), save(first, second)]) { await ten.tick(); holds.push(ten.book.saved?.[work10]?.head); }
  assert.deepEqual(holds, [older, second, second, 'd'.repeat(40), 'd'.repeat(40)]);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'HANDOVER-GRID-CAPTAIN', title: 'A captain that goes away is followed by the next one, which goes on where it stopped, and there is never a second one', async run(ctx) {
  try { await replacementPlace[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'replacement-place') }); ctx.recorder.event('grid', { seen: await handsOn(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'nobody goes on after a captain, or two do', diff: String(error instanceof Error ? error.stack ?? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
