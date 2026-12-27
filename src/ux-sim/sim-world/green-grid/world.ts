// The world green-grid. S: captains work off chunks of locked cells on servers that come and go; HQ carries, checks a sample elsewhere and keeps the result.
// C: each part has scenes of its own, but nobody saw several troubles at once, on many captains, over a whole chunk. Q: does a cell ever turn green that is
// not, count twice, get lost or wait without an end? A: only the outside is made up here (servers, clock, what a brain answers, which server is taken away).
// The captain (captainHere), the carrying round (carryOnce), the check on another server (checkRound), the next captain (placeNextCaptain, handover@1),
// the seat ledger, the chunk maker and every git object are the real ones.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { chunkEnd, lendLoop, NO_SERVER, type LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { chunkRows } from '../../../kit/fleet-conductor/lend-policy.js';
import { lendSeats, reclaimSeats, renewSeats, residenceOf, returnSeats, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { type CaptainPorts, BodyGone, captainHere } from '../../../kit/grid/captain-live.js';
import { carryChunk, placeNextCaptain } from '../../../kit/grid/carry-live.js';
import { carryingIsOver, carryOnce, checksEnd, goalOfJob, keepCommit, lookScript, lookedAt, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { makeGreenChunk, PROPOSAL_PATH } from '../../../kit/grid/green-chunk.js';
import { lockedHash, type LockedCell } from '../../../kit/grid/green-measure.js';
import { runGreenCommand } from '../../../kit/grid/green-command.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { parse } from 'yaml';
import { OUT_REF, putJson } from '../../../kit/grid/residences.js';
import { assessRow } from '../../../kit/undo-records/assessment.js';
import { measureOnHost, measureProposals, type MeasurementResult, type MeasurePorts, type Proposal } from '../../../kit/undo-records/measure.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import { currentHashes, readUndoStore, rowTextHash } from '../../../kit/undo-records/store.js';

export const T0 = Date.parse('2026-12-24T00:00:00Z'), MIN = 60_000;
export const TROUBLES = ['server-gone', 'half-the-spots', 'server-silent', 'captain-process-dies', 'brain-out', 'late-answers', 'bodies-die', 'answer-lost-on-the-way', 'hq-restarts'] as const;
/** `first-brain-out`: only the first brain of each body is full; in `brain-out` all of them are. Named events only: the seeds draw from TROUBLES. */
export type Trouble = (typeof TROUBLES)[number] | 'first-brain-out';
export interface Size { readonly captains: number; readonly cells: number; readonly hosts: number }
export const SIZES: Readonly<Record<string, Size>> = { five: { captains: 1, cells: 5, hosts: 5 }, twenty: { captains: 1, cells: 20, hosts: 6 }, sixty: { captains: 3, cells: 20, hosts: 12 }, hundredsixty: { captains: 8, cells: 20, hosts: 28 } };
/** What the scene of a cell does when its fix is taken out: `red` = it proves the cell · `green` = it proves nothing · `once` = it is red for the captain and green on any other server. */
type Truth = 'red' | 'green' | 'once';
class Killed extends Error {}
export interface Happened { readonly minute: number; readonly what: Trouble; readonly on: string }
export interface Seen { readonly seed: number; readonly size: string; readonly events: Happened[]; readonly broken: string[]; readonly pieces: number; readonly cells: number; /** cells HQ took as a proposal */ readonly accepted: number; /** … of which the scene proves nothing on another server */ readonly weak: number; /** cells green after the stamping door */ readonly stamped: number; readonly ends: Record<string, number>; readonly minutes: number; readonly captains: number; readonly bodies: number; readonly restarts: number; readonly hqEpochs: readonly number[]; readonly rows: readonly { settled?: string; why?: string }[]; /** minute and place of every captain that began */ readonly begun: { readonly minute: number; readonly at: number; readonly batch: string; readonly on: string }[] }

const dice = (seed: number) => { let a = seed * 0x9E3779B9 >>> 0; return () => { a = a + 0x6D2B79F5 >>> 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
const git = (cwd: string, args: string[], input?: string): string => { const r = spawnSync('git', ['-C', cwd, ...args], { input, encoding: 'utf8', maxBuffer: 1 << 26 }); if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim().slice(-200)}`); return r.stdout.trim(); };
const quietRead = <T>(at: string): T | null => { try { return JSON.parse(readFileSync(at, 'utf8')) as T; } catch { return null; } };
const quietly = (f: () => void): string | null => { try { f(); return null; } catch (e) { return String(e).slice(0, 200); } };
/** One commit through one process. */
const commit = (repo: string, ref: string, from: string | null, message: string, files: Readonly<Record<string, string>>): string => {
  const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  git(repo, ['fast-import', '--quiet', '--force'], `commit ${ref}\ncommitter t <t@t.invalid> 1798070400 +0000\n${data(message)}${from ? `from ${from}\n` : ''}${Object.entries(files).map(([p, s]) => `M 100644 inline ${p}\n${data(s)}`).join('')}\n`);
  return git(repo, ['rev-parse', ref]);
};
const product = (n: number, fixed: boolean): string => `export const cell${n} = {\n  fixed: ${fixed},\n};\n`;
const patchOf = (n: number): string => `diff --git a/src/product/p${n}.ts b/src/product/p${n}.ts\n--- a/src/product/p${n}.ts\n+++ b/src/product/p${n}.ts\n@@ -1,3 +1,3 @@\n export const cell${n} = {\n-  fixed: true,\n+  fixed: false,\n };\n`;
const sceneOf = (cell: string): string => `src/ux-sim/sim-world/gg/${cell}.ts`;
const packOf = (cell: string): string => `src/ux-sim/worlds/packs/gg/${cell}.yaml`;
const numberOf = (cell: string): number => Number(cell.slice(5));

type GridOptions = { /** instead of three at random: what, in which minute, on the server of a captain */ readonly plan?: readonly { readonly what: Trouble; readonly minute: number; readonly minutes?: number }[]; readonly say?: (line: string) => void; readonly oldLists?: boolean; readonly command?: boolean; /** the command with scenes that only look good, one scene for each cell, as in the grid alone */ readonly mixed?: boolean; readonly keep?: boolean };
async function runGridInState(root: string, seed: number, sizeName: string, o: GridOptions): Promise<Seen> {
  const configured = SIZES[sizeName]!, size = o.oldLists ? { ...configured, cells: 1 } : configured, roll = dice(seed * 31 + size.cells * size.captains), pick = <T>(x: readonly T[]): T => x[Math.floor(roll() * x.length)]!, between = (a: number, b: number) => a + Math.floor(roll() * (b - a + 1));
  // The name of a commit decides which cell is measured again, so the time in a commit is always the same one.
  process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = '2026-12-24T00:00:00Z';
  const total = size.captains * size.cells, home = join(root, `gg-${sizeName}-${seed}`), state = join(home, 'state'), ledger = join(state, 'loop-agents', 'fleet-conductor'), repo = (h: string) => join(home, `${h}.git`);
  rmSync(home, { recursive: true, force: true }); mkdirSync(ledger, { recursive: true });
  const w = { now: T0, hosts: Array.from({ length: size.hosts }, (_, i) => `spot-${i + 1}`), gone: new Set<string>(), silent: new Map<string, number>(), brainOut: 0, firstOut: 0, late: 0, dying: 0, lostWord: 0, kill: 0, restarts: 0, epoch: 0 };

  // ── time: whoever waits sleeps here, and the clock goes to the next one that wakes ──
  let sleepers: { at: number; n: number; go: () => void }[] = [], nth = 0;
  const sleep = (ms: number): Promise<void> => new Promise(go => { sleepers.push({ at: w.now + ms, n: nth++, go }); });
  const calm = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise(ok => { setImmediate(ok); }); };

  // ── the repository: every cell has a landed fix ──
  const cells = Array.from({ length: total }, (_, i) => `CELL-${i}`), subject = (cell: string): string => o.command && !o.mixed ? `CELL-${Math.floor(numberOf(cell) / 5) * 5}` : cell, start = repo('hq');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', start]);
  let base = commit(start, 'refs/heads/main', null, 'start', Object.fromEntries(cells.map((_, i) => [`src/product/p${i}.ts`, product(i, false)])));
  for (const i of cells.keys()) base = commit(start, 'refs/heads/main', base, `Fix cell ${i} (#${1000 + i})`, { [`src/product/p${i}.ts`]: product(i, true) });
  const server = (h: string): string => { const at = repo(h); if (!existsSync(at)) { spawnSync('git', ['clone', '-q', '--bare', '--shared', start, at]); git(at, ['config', 'gc.auto', '0']); } return at; };
  const current: LockedCell[] = cells.map(cell => { const c: LockedCell = { cell, rows: [['C1', `${cell} keeps its promise`]], parts: Array.from({ length: o.oldLists ? 1 : Math.min(between(4, 20), o.command ? 2 : 20) }, (_, i) => ({ row: 'C1', part: `part ${i}`, kind: 'promise' as const, event: 'it happens', expect: 'it holds' })), written_by: 'a', second_reader: 'b', at: 'now', sha256: '' }; c.sha256 = lockedHash(c); return c; });
  const locked = o.oldLists ? current.flatMap(c => { const old: LockedCell = { ...c, rows: [['C1', `${c.cell} had an old promise`]], sha256: '' }; old.sha256 = lockedHash(old); return [old, c]; }) : current;
  // How good the scene is that a body writes: most are, some only look so.
  const truths = new Map(cells.map(c => [c, [1, 2, 3].map((): Truth => { if (o.command && !o.mixed) return 'red'; const x = roll(); return o.oldLists || x < 0.8 ? 'red' : x < 0.93 ? 'green' : 'once'; })]));

  // ── measuring: the real one, with a scene that is a line of text ──
  const hashes = new Map<string, ReturnType<typeof currentHashes>>(), trees = new Map<string, ReadonlyMap<string, string>>();
  const measuring = (host: string, captain: boolean): MeasurePorts => ({
    hashes: (at, head, scene, files) => { let k = `${head} ${scene} ${files.join()}`; if (o.command) { let tree = trees.get(head); if (!tree) { tree = new Map(git(at, ['ls-tree', '-r', head]).split('\n').map(line => { const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/u.exec(line); if (!m) throw Error('invalid tree'); return [m[2]!, m[1]!] as const; })); trees.set(head, tree); } const cell = scene.split('/')[1]!, paths = [sceneOf(cell), packOf(cell), ...files]; if (paths.every(p => tree!.has(p))) k = JSON.stringify([scene, paths.map(p => [p, tree!.get(p)])]); } let h = hashes.get(k); if (!h) hashes.set(k, h = currentHashes(at, head, scene, files)); return h; },
    run: (checkout, scene) => {
      const cell = scene.split('/')[1]!, truth = /truth: (\w+)/u.exec(readFileSync(join(checkout, sceneOf(cell)), 'utf8'))![1] as Truth, cut = readFileSync(join(checkout, `src/product/p${numberOf(cell)}.ts`), 'utf8').includes('fixed: false'), red = cut && (truth === 'red' || truth === 'once' && captain);
      return { status: red ? 'red' : 'green', firstRedLine: red ? 'the promise is broken' : '', runId: `${host}-${cut ? 'without' : 'with'}`, numbers: {} };
    } });

  // ── bodies ──
  const pieceOf = new Map<string, WorkEnvelope>(), tried = new Map<string, number>(), on = new Map<string, Set<string>>(), broken: string[] = [], accepted = new Map<string, { envelope: string; head: string; batch: string; rows: readonly Proposal[] }>(); let made = 0;
  const bad = (rule: number, what: string): void => { broken.push(`${rule}: ${what}`); };
  type End = { id: string; state: string; summary: string; reply?: string; answeredBy?: { provider: string; model: string }[] };
  /** null = it died without an answer. It never answers when its server is gone. */
  const body = async (host: string, goal: { id: string; base: string }, next = false): Promise<End | null> => {
    const mine = pieceOf.get(goal.id)!, id = envelopeId(mine), n = made++, here = on.get(host) ?? new Set<string>(); on.set(host, here); here.add(`${n}`);
    if ([...accepted.values()].some(a => a.envelope === id)) bad(2, `piece ${id.slice(0, 8)} got a body although HQ had taken it`);
    if (here.size > 8) bad(4, `${here.size} bodies at once on ${host}, which has room for 8`);
    try {
      if (w.now < w.brainOut || !next && w.now < w.firstOut) { await sleep(MIN); return { id: goal.id, state: 'failed', summary: 'brain relay saturated: codex stayed full' }; }
      await sleep((w.now < w.late ? between(60, 110) : between(12, 45)) * MIN);
      if (w.gone.has(host)) return await new Promise<never>(() => {});
      if (w.now < w.dying) return null;
      if (w.now < w.brainOut) return { id: goal.id, state: 'failed', summary: 'the brain went away in the middle' };
      const t = tried.get(id) ?? 0; tried.set(id, t + 1);
      const asked = mine.measurement!.locked, files: Record<string, string> = {}, rows: Proposal[] = [];
      if (o.oldLists) for (const cell of asked) if (cell.rows[0]?.[1] !== `${cell.cell} keeps its promise`) bad(6, `${cell.cell}: the old contract was sent to measurement`);
      for (const c of asked) {
        files[sceneOf(subject(c.cell))] = `// truth: ${truths.get(c.cell)![Math.min(t, 2)]}\nexport const scene = ${n};\n`; files[packOf(subject(c.cell))] = `schema: 1\nworld: gg\nscenarios:\n  - id: ${subject(c.cell)}\n    module: ${sceneOf(subject(c.cell))}\n`;
        rows.push({ cell: c.cell, row: 'C1', text: c.rows[0]![1], scene: `gg/${subject(c.cell)}`, parts: c.parts.map(p => ({ text: p.part, patch: patchOf(numberOf(subject(c.cell))) })) });
      }
      files[PROPOSAL_PATH] = JSON.stringify({ rows, missing: [] });
      const branch = `body-${n}`, head = commit(server(host), `refs/heads/${branch}`, goal.base, `work ${n}`, files);
      return { id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${head}`, reply: [`GRID_RECEIPT ${id}`, 'D1 proven seen', 'GRID_END'].join('\n'), answeredBy: [{ provider: 'codex', model: 'made-up' }] };
    } finally { here.delete(`${n}`); }
  };

  // ── HQ ──
  const policy = loadFleetConductorPolicy(), remote = new Map<string, { host: string; text?: string; died?: true }>(), captainsOn = new Map<string, { host: string; dead: boolean }>();
  const ports: Partial<ConductorPorts> = {
    clock: () => w.now, hosts: () => w.hosts.filter(h => !w.gone.has(h)), market: () => 'spot' as never, resourceRoom: (_h, _n, _b, b) => ({ cap: 8, left: Math.max(0, 8 - (b?.length ?? 0)), slots: 8 }),
    batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(w.now).toISOString() }),
    sandbox: () => true, preemptible: () => true, goingAway: h => w.gone.has(h), machineEnded: h => w.gone.has(h), accountPin: () => ({ account: null, why: 'made up' }), mail: () => true,
    busyFolders: async (h, own) => w.silent.has(h) ? null : own.filter(f => [...remote].some(([id, r]) => r.host === h && r.text === undefined && !r.died && id.startsWith(`${f}-`))) };
  const d = (): ConductorDeps & { waitTurn: () => Promise<void> } => ({ dir: ledger, now: new Date(w.now), liveNow: () => new Date(w.now), runId: `made-up-${w.epoch}`, policy, ports: ports as ConductorPorts, waitTurn: () => new Promise(resolve => { setImmediate(resolve); }) });
  writeFileSync(join(ledger, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const away = (h: string): boolean => w.gone.has(h) || w.silent.has(h), checks = new Map<string, { at: number; host: string; results: MeasurementResult[] }>();
  const folder = (host: string, dir: string): string => join(home, host, basename(dir));

  const begun: { minute: number; batch: string; host: string; key: string; at: number; book: string }[] = [];
  const startCaptain = (host: string, dir: string, batch: string): void => {
    const at = folder(host, dir), key = `${host}/${basename(dir)}`, old = captainsOn.get(key); if (old) old.dead = true;
    for (const b of begun.filter(x => x.batch === batch && x.host !== host && !w.gone.has(x.host))) {
      const alive = captainsOn.get(b.key), lease = quietRead<{ until: number }>(join(b.book, '..', 'lease.json')); if (alive && !alive.dead && lease && lease.until > w.now) bad(2, `two captains of ${batch} at once: the one on ${b.host} may still work for ${Math.round((lease.until - w.now) / 1000)} s`);
    }
    const me = { host, dead: false }; captainsOn.set(key, me); begun.push({ minute: Math.round((w.now - T0) / MIN), batch, host, key, at: w.now, book: join(at, 'receipts.jsonl') }); const never = new Promise<never>(() => {}), stopped = () => me.dead || w.gone.has(host);
    void captainHere(at, server(host), { keep: true, now: () => w.now, see: async () => new Map(), measurement: measuring(host, true),
      wait: async ms => { await sleep(Math.max(ms, 15_000)); if (stopped()) await never; },
      ...(Object.fromEntries((['batch', 'next'] as const).map(as => [as, async (goal: { id: string; base: string }) => { const end = await body(host, goal, as === 'next'); if (stopped()) await never; if (!end) throw new BodyGone('the batch gave no answer'); return [end]; }])) as never as Pick<CaptainPorts, 'batch' | 'next'>),
    }).then(() => { me.dead = true; }, e => { if (!stopped()) bad(5, `the captain of ${batch} fell over: ${String(e).slice(0, 200)}`); me.dead = true; });
  };

  const portsOf = (book: CarryBook, save: (b: CarryBook) => void): CarryPorts => {
    const unfit = new Set<string>(), hq = start, own = `${book.batch}-captain`, checkBatch = (e: string) => `${book.batch}-check-${e.slice(0, 12)}`;
    const seedTo = (host: string, head: string): boolean => !away(host) && quietly(() => { git(hq, ['push', '-q', server(host), `${head}:refs/heads/capsule-base/${head}`]); }) === null;
    const real: CarryPorts = { root: join(state, 'runs'), now: () => w.now, save, working: () => {}, alive: () => {},
      look: (host, dir, rowsRead) => {
        if (away(host) || !existsSync(folder(host, dir))) return null;
        const seen = lookedAt(spawnSync('sh', ['-c', lookScript(`~/${basename(dir)}`, rowsRead)], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: join(home, host) } }), w.now), c = captainsOn.get(`${host}/${basename(dir)}`);
        return seen && { ...seen, running: !!c && !c.dead };
      },
      put: (host, dir, name, value) => { if (away(host)) return false; const at = folder(host, dir); mkdirSync(join(at, name, '..'), { recursive: true }); putJson(join(at, name), value); return !(w.now < w.lostWord); },
      renew: () => renewSeats(d(), book.captain, book.batch), holdOwn: () => renewSeats(d(), book.captain, own), lend: async (want, without) => (await lendSeats(d(), book.captain, { batch: book.batch, want, until: book.until, without: [residenceOf(book.at), ...without] })).seats,
      back: seats => returnSeats(d(), book.captain, seats), hostOf: (seat, epoch) => seatHost(d(), seat, epoch), ready: h => away(h) ? 'it does not have the start commit of this chunk' : null,
      start: (job, from, to) => { if (away(from) || away(to)) return { no: 'its start did not come' }; const no = quietly(() => { git(hq, ['fetch', '-q', '--no-write-fetch-head', server(from), `+${OUT_REF}${job.name}:refs/grid-carry/${job.name}`]); }), goal = no ? { no } : goalOfJob(hq, book.chunk, job); quietly(() => { git(hq, ['update-ref', '-d', `refs/grid-carry/${job.name}`]); }); return 'no' in goal || seedTo(to, job.goal.base) ? goal : { no: 'its start did not get there' }; },
      bring: (branch, head, from, to, ref) => away(from) || away(to) ? 'the server does not answer' : quietly(() => { const mine = `refs/grid-carry/back-${head}`; git(hq, ['fetch', '-q', '--no-write-fetch-head', server(from), `+refs/heads/${branch}:${mine}`]); git(hq, ['push', '-q', server(to), `${head}:${ref}`]); git(hq, ['update-ref', '-d', mine]); }),
      launch: (host, id, goal) => { if (away(host)) return { ok: false, detail: 'no answer' }; if (remote.has(id)) return { ok: true, detail: 'it runs already' }; const row: { host: string; text?: string; died?: true } = { host }; remote.set(id, row); void body(host, goal).then(end => { if (end) row.text = JSON.stringify({ envelopes: [end] }); else row.died = true; }); return { ok: true, detail: 'started' }; },
      read: (host, id) => { if (away(host)) return { unreachable: 'no answer' }; const r = remote.get(id); return !r ? { died: 'no such batch' } : r.died ? { died: 'killed' } : r.text ?? null; },
      keep: (piece, head) => keepCommit({ git: (...a) => quietly(() => { git(hq, a); }), bytes: () => away(book.at) ? null : 1 }, { from: server(book.at), batch: book.batch, base, piece, head, most: 1 << 20 }),
      machineEnded: h => w.gone.has(h),
      place: (estate, past) => placeNextCaptain(book, estate, [...past, ...Object.values(book.checks ?? {}).flatMap(c => c.host ? [c.host] : [])], unfit, { lend: ask => lendSeats(d(), book.captain, ask), back: seats => returnSeats(d(), book.captain, seats), host: (s, e) => seatHost(d(), s, e), workDir: '~/fleet-work',
        settle: (at, dir, e, places) => {
          if (!e.commits.every(c => seedTo(at, c))) return 'a commit did not get there';
          const f = folder(at, dir); if (existsSync(join(f, 'captain.json'))) return 'a captain was there already'; for (const x of ['in', 'out', 'ask']) mkdirSync(join(f, x), { recursive: true });
          putJson(join(f, 'chunk.json'), { ...e.chunk, places: Math.min(places, e.chunk.places) }); putJson(join(f, 'seats.json'), e.seats); writeFileSync(join(f, 'receipts.jsonl'), e.rows.map(r => `${JSON.stringify(r)}\n`).join('')); for (const j of e.jobs) putJson(join(f, 'out', `${j.name}.json`), j);
          return null;
        } }),
      begin: (host, dir, lease) => { if (away(host)) throw new Error('the server did not say whether it started'); const f = folder(host, dir); for (const x of ['captain.json', 'end.json']) rmSync(join(f, x), { force: true }); putJson(join(f, 'lease.json'), lease); startCaptain(host, dir, book.batch); return true; },
      measured: (host, dir, head) => away(host) ? null : ((f: string) => existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null)(join(folder(host, dir), 'measured', `${head}.json`)),
      lendCheck: async (e, without) => { const got = await lendSeats(d(), book.captain, { batch: checkBatch(e), want: 1, until: checksEnd(book), without: without.map(residenceOf), check: true }); if (!got.seats.length) o.say?.(`${Math.round((w.now - T0) / MIN)} min: no seat for a check: ${got.short}; the captain has ${JSON.stringify(Object.values(readLedger(d()).lent ?? {}).filter(x => x.captain === book.captain).map(x => [x.host, x.places, x.batch.replace(book.batch, '')]))} of ${w.hosts.filter(h => !w.gone.has(h)).length} servers`); return got.seats; }, renewCheck: e => renewSeats(d(), book.captain, checkBatch(e)),
      startCheck: (host, head, rows, attempt) => { if (!seedTo(host, head)) return false; checks.set(`${host} ${head} ${attempt}`, { host, at: w.now + between(2, 12) * MIN, results: measureProposals({ repo: server(host), stateRoot: home, rows, commit: head, noStore: true, server: host }, measuring(host, false)) }); return true; },
      readCheck: (host, head, _rows, attempt) => { const c = checks.get(`${host} ${head} ${attempt}`); return !c ? 'failed' : away(host) || w.now < c.at ? null : c.results; },
      saveProposals: (envelope, head, rows) => { for (const { cell } of rows) { const was = accepted.get(cell); if (was && was.head !== head) bad(2, `${cell} was taken twice, from ${was.head.slice(0, 8)} and ${head.slice(0, 8)}`); accepted.set(cell, { envelope, head, batch: book.batch, rows: rows.filter(r => r.cell === cell) }); } return true; } };
    // HQ restarts: the process ends at one of its next steps, before or after the step was done.
    return new Proxy(real, { get(t, k: keyof CarryPorts) { const f = t[k]; if (typeof f !== 'function' || k === 'now') return f; return (...a: never[]) => { if (w.kill > 0 && --w.kill === 0) { if (k !== 'place' && roll() < 0.5) (f as (...x: never[]) => unknown)(...a); w.restarts++; throw new Killed('HQ restarts'); } return (f as (...x: never[]) => unknown)(...a); }; } });
  };

  // ── the chunks, as the conductor writes them ──
  const lend = policy.grid.lend, books = o.command ? [] : Array.from({ length: size.captains }, (_, i) => {
    const batch = `gg${seed}-${i}`, captain = `${batch}-captain`, { chunk, omitted } = makeGreenChunk({ repo: start, stateRoot: state, base, batch, captain, places: lend.places, names: cells.slice(i * size.cells, (i + 1) * size.cells), busy: [], locked, evidenceOf: c => `landed #${1000 + numberOf(c)}` });
    if (omitted.length) throw new Error(`the chunk maker left cells out: ${JSON.stringify(omitted.slice(0, 3))}`);
    for (const e of chunk.envelopes) pieceOf.set(`${batch}-${envelopeId(e).slice(0, 10)}`, e);
    const book: CarryBook = { batch, captain, at: NO_SERVER, dir: `~/${NO_SERVER}`, until: T0 + lend.minutes * MIN, want: lend.want, chunk: { ...chunk, want: lend.want }, seats: [], running: {}, done: [], turn: 0, captains: 0, leaseUntil: 1 };
    return { book, disk: JSON.stringify(book), ended: 0, notes: [] as string[] };
  });

  // ── troubles: three of them, at any moment ──
  const events: Happened[] = [], plan: { what: Trouble; at: number; minutes?: number }[] = (o.plan?.map(x => ({ ...x, at: T0 + x.minute * MIN + 1000 })) ?? Array.from({ length: 3 }, () => pick(TROUBLES)).map(what => ({ what, at: T0 + between(1, 75) * MIN + between(0, 59) * 1000 }))).sort((a, b) => a.at - b.at);
  const strike = ({ what, minutes }: { what: Trouble; minutes?: number }): void => {
    const live = w.hosts.filter(h => !away(h)), busy = books.filter(b => !b.ended).map(b => b.book.at).filter(h => live.includes(h)), victim = busy.length && (o.plan || roll() < 0.6) ? pick(busy) : live.length ? pick(live) : ''; let on = victim;
    if (what === 'server-gone') { w.gone.add(victim); w.hosts.push(`spot-${w.hosts.length + 1}`); }
    else if (what === 'half-the-spots') { const half = live.filter(() => roll() < 0.5); for (const h of half) w.gone.add(h); on = `${half.length} servers`; void sleep(10 * MIN).then(() => { for (const _ of half) w.hosts.push(`spot-${w.hosts.length + 1}`); }); }
    else if (what === 'server-silent') { const m = minutes ?? between(3, 40); w.silent.set(victim, 1); on = `${victim} for ${m} min`; void sleep(m * MIN).then(() => { w.silent.delete(victim); }); }
    else if (what === 'captain-process-dies') { for (const c of captainsOn.values()) if (c.host === victim) c.dead = true; }
    else if (what === 'hq-restarts' && o.command) { const active = books.filter(b => !b.ended).length; w.epoch++; w.restarts++; on = `HQ epoch ${w.epoch}, ${active} chunks active`; }
    else { const m = minutes ?? between(5, 60), until = w.now + m * MIN; on = `for ${m} min`; if (what === 'brain-out') w.brainOut = until; else if (what === 'first-brain-out') w.firstOut = until; else if (what === 'late-answers') w.late = until; else if (what === 'bodies-die') w.dying = until; else if (what === 'answer-lost-on-the-way') w.lostWord = w.now + between(1, 5) * MIN; else { w.kill = between(1, 12); on = `at step ${w.kill}`; } }
    events.push({ minute: Math.round((w.now - T0) / MIN), what, on }); o.say?.(`${events.at(-1)!.minute} min: ${what} ${on}`);
  };

  // ── HQ makes a round a minute ──
  let round = T0; const late = T0 + (lend.minutes + 60 + (o.command ? lend.againMin : 0)) * MIN, hqEpochs: number[] = [];
  if (o.command) {
    const rules = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/green-command.yaml'), 'utf8')) as { hq_load: number; hour_usd: number; day_usd: number; share: number; door_concurrency: number; door_attempts: number; door_min: number; door_cells: number; steps: Record<string, { chunks: number; cells: number; sample: number }> };
    const steps = Object.entries(rules.steps).map(([n, s]) => ({ step: Number(n), chunks: s.chunks, cells: s.cells, hqLoad: rules.hq_load })), chosen = steps.find(s => s.chunks === size.captains)!;
    const set = await setOpsValue({ key: 'green-command.yaml#width', value: chosen.chunks, by: 'OP', why: 'synthetic command world' }, { stateRoot: state, now: new Date(w.now) }); if (!set.ok) throw Error(set.error);
    const reader = liveLend(d), ended = (): ReturnType<typeof chunkRows> => chunkRows(readLedger(d())), made = new Map<string, ReturnType<typeof makeGreenChunk>>();
    const make = (names: readonly string[], batch: string, captain: string, places: number, taken: readonly string[]) => { const key = JSON.stringify(names), cached = names.some(n => taken.includes(n)) ? undefined : made.get(key), result = cached ?? makeGreenChunk({ repo: start, stateRoot: state, base, batch, captain, places, names, busy: taken, locked, evidenceOf: c => `landed #${1000 + numberOf(subject(c))}` }); if (!taken.some(n => names.includes(n))) made.set(key, result); return { ...result, chunk: { ...result.chunk, batch, captain, places } }; };
    const command = async (): Promise<void> => {
      const rows = ended(), finished = new Set(rows.flatMap(r => Object.keys(r.ended ?? {}))), remaining = cells.filter(c => !finished.has(c));
      await runGreenCommand({ root: state, now: () => w.now, state: () => ({ at: w.now, main: base, yellow: remaining.length, cells: remaining.map(cell => ({ cell, branch: 'find-lines' as const, why: 'not measured', organ: 'product', parts: locked[numberOf(cell)]!.parts.length, proven: 0 })), tookMs: 0, unavailable: [] }),
        ended: () => [], doors: { dir: join(state, 'doors'), now: () => w.now, hosts: () => [], start: () => {}, answer: () => 'gone', store: () => {} }, doorPolicy: { doors: rules.door_concurrency, attempts: rules.door_attempts, doorMs: rules.door_min * MIN, cells: rules.door_cells },
        history: { step: chosen.step, changedAt: T0, outcomes: [], lowered: [], lost: [] }, policy: { sample: rules.steps[String(chosen.step)]!.sample, share: rules.share, stepMax: steps.length }, steps, width: chosen.chunks,
        taken: { running: rows.filter(r => !r.end).map(r => Object.keys(r.goals)), measuring: [], make: names => { const m = make(names, 'probe', 'probe-captain', lend.places, []); return { cells: m.chunk.envelopes.flatMap(e => e.measurement?.locked.map(c => c.cell) ?? []), omitted: m.omitted }; } },
        startFacts: branch => ({ stepMax: chosen.step, valuesError: null, ledgerError: null, hourSpent: 0, daySpent: 0, runningCost: 0, nextCost: 0, hourLimit: rules.hour_usd, dayLimit: rules.day_usd, hqLoad: 0, maxLoad: rules.hq_load, brainRoom: w.now >= w.brainOut, branch, falseAtFloor: false, cause: null }) });
    };
    const lp: LendPorts = { plan: reader.plan, load: () => 0, wait: async ms => { const epoch = w.epoch; await sleep(ms); if (epoch !== w.epoch) throw new Killed('HQ process ended'); }, keepFor: () => true,
      work: async (taken, ask) => {
        if (!ask.plan) return 'no planned work'; const made = make(ask.plan.cells, ask.batch, ask.captain, ask.places, [...taken]);
        for (const e of made.chunk.envelopes) pieceOf.set(`${ask.batch}-${envelopeId(e).slice(0, 10)}`, e);
        return made.chunk.envelopes.length ? { chunk: made.chunk, goals: Object.fromEntries(made.chunk.envelopes.map(e => [envelopeId(e), e.measurement!.locked.map(c => c.cell)])) } : 'the maker omitted every cell';
      },
      carry: async (ask, say, wait) => {
        let holder: (typeof books)[number] | undefined;
        return carryChunk(state, ask, line => { say(line); const note = (line as { note?: string }).note; if (note && holder) holder.notes.push(`${Math.round((w.now - T0) / MIN)}: ${note}`); }, wait, undefined, (_root, book, save) => {
          holder = books.find(b => b.book.batch === ask.batch); if (!holder) { holder = { book, disk: JSON.stringify(book), ended: 0, notes: [] }; books.push(holder); } else holder.book = book;
          return portsOf(book, b => { holder!.disk = JSON.stringify(b); save(b); });
        });
      } };
    let running: Promise<void> | null = null, key = '', nextPlan = T0; const epochs = new Set<number>();
    while (w.now < late || books.some(b => !b.ended && w.now < b.book.until + 60 * MIN)) {   // what was lent late still gets its time
      const wake = sleepers.reduce<number>((n, s) => Math.min(n, s.at), Infinity), trouble = plan[0]?.at ?? Infinity; w.now = Math.min(round, wake, trouble);
      if (trouble === w.now) { strike(plan.shift()!); continue; }
      if (wake <= round) { const due = sleepers.filter(s => s.at <= w.now).sort((a, b) => a.n - b.n); sleepers = sleepers.filter(s => s.at > w.now); for (const s of due) s.go(); await calm(); continue; }
      const rows = ended(); for (const b of books) { const row = rows.find(r => r.batch === b.book.batch); if (row?.end) b.ended ||= Date.parse(row.end.at); }
      if (w.now >= T0 + lend.minutes * MIN && rows.length && rows.every(r => !!r.end) && new Set(rows.flatMap(r => Object.keys(r.ended ?? {}))).size === total && !running) break;
      const next = `${w.now < w.brainOut}:${rows.map(r => `${r.batch}:${!!r.end}`).join(',')}`; if (w.now < late && (next !== key || w.now >= nextPlan)) { await command(); key = next; nextPlan = w.now + 5 * MIN; }
      if (!running) { epochs.add(w.epoch); running = lendLoop(d, lp).then(() => {}, e => { if (!(e instanceof Killed)) bad(5, `the lending window failed: ${String(e).slice(0, 160)}`); }).finally(() => { running = null; }); }
      await calm(); await reclaimSeats(d()); round += MIN;
    }
    const rows = ended(); for (const b of books) { const row = rows.find(r => r.batch === b.book.batch); if (row?.end) b.ended ||= Date.parse(row.end.at); }
    hqEpochs.push(...epochs);
  } else while (books.some(b => !b.ended) && w.now < late) {
    const wake = sleepers.reduce<number>((n, s) => Math.min(n, s.at), Infinity), trouble = plan[0]?.at ?? Infinity; w.now = Math.min(round, wake, trouble);
    if (trouble === w.now) { strike(plan.shift()!); continue; }
    if (wake <= round) { const due = sleepers.filter(s => s.at <= w.now).sort((a, b) => a.n - b.n); sleepers = sleepers.filter(s => s.at > w.now); for (const s of due) s.go(); await calm(); continue; }
    for (const b of books) {
      if (b.ended) continue;
      try { const said = await carryOnce(b.book, portsOf(b.book, x => { b.disk = JSON.stringify(x); })); if (said.note) b.notes.push(`${Math.round((w.now - T0) / MIN)}: ${said.note}`); }
      catch (e) { b.notes.push(`${Math.round((w.now - T0) / MIN)}: ${String(e).slice(0, 200)}`); if (e instanceof Killed) b.book = JSON.parse(b.disk) as CarryBook; }
      if (carryingIsOver(b.book, { now: () => w.now, machineEnded: h => w.gone.has(h) })) b.ended = w.now;
      await calm();
    }
    await reclaimSeats(d()); round += MIN;
  }

  // ── what must hold whatever happened ──
  const ends: Record<string, number> = {}; let captains = 0;
  for (const b of books) {
    captains += b.book.captains ?? 0; const { pieces } = chunkEnd(b.book, 0, w.now, b.book.over ?? 'its time was over'), early = b.ended > 0 && b.ended < b.book.until;
    if (!b.ended) bad(5, `chunk ${b.book.batch} still runs an hour after its time`);
    for (const e of b.book.chunk.envelopes) {
      const id = envelopeId(e), got = pieces.get(id)!, mine = [...accepted].filter(([, a]) => a.batch === b.book.batch && a.envelope === id); ends[got.result] = (ends[got.result] ?? 0) + 1;
      if (mine.length && got.result !== 'taken') bad(3, `piece ${id.slice(0, 8)} of ${b.book.batch} was measured, checked and saved at HQ, and the chunk ends with «${got.result}»`);
      if (got.result === 'taken' && !mine.length) bad(1, `piece ${id.slice(0, 8)} of ${b.book.batch} counts as green and HQ has no checked result of it`);
      if ((got.result === 'open' || got.result === 'again') && early) bad(5, `piece ${id.slice(0, 8)} of ${b.book.batch} is left «${got.result}» ${Math.round((b.book.until - b.ended) / MIN)} minutes before the time was over (${b.book.over ?? ''})`);
      if (got.result === 'open' && !early && (b.book.rows ?? []).some(r => r.envelope === id && r.settled === 'measured')) bad(3, `piece ${id.slice(0, 8)} of ${b.book.batch} was measured and nobody settled it before the time was over`);
    }
  }
  // A captain whose turn has passed settles nothing any more, however late its bodies answer.
  for (const [i, old] of begun.entries()) {
    const next = begun.slice(i + 1).find(b => b.batch === old.batch); if (!next || next.book === old.book || !existsSync(old.book)) continue;
    const after = readFileSync(old.book, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { at?: string; settled: string }).filter(r => r.settled === 'taken' && r.at && Date.parse(r.at) > next.at); if (after.length) bad(2, `the old captain of ${old.batch} on ${old.host} still settled ${after.length} pieces after the next one began`);
  }
  // ── the stamping door: the scenes land, then another server measures every part of every cell again, and only its sealed records make a cell green ──
  const taken = [...accepted.values()].flatMap(a => a.rows), truthOf = (cell: string): Truth => /truth: (\w+)/u.exec(git(start, ['show', `${accepted.get(cell)!.head}:${sceneOf(subject(cell))}`]))![1] as Truth, weak = [...accepted.keys()].filter(c => truthOf(c) !== 'red'); let stamped = 0;
  if (taken.length) {
    const main = commit(start, 'refs/heads/main', base, 'The scenes land', Object.fromEntries([...accepted].flatMap(([cell, a]) => [sceneOf(subject(cell)), packOf(subject(cell))].map(f => [f, `${git(start, ['show', `${a.head}:${f}`])}\n`]))));
    git(start, ['update-ref', 'refs/remotes/origin/main', main]);
    const door = 'the-stamping-server';
    measureOnHost({ repo: start, stateRoot: state, rows: taken, host: door, evidenceOf: c => `landed #${1000 + numberOf(subject(c))}` }, (() => ({ status: 'ok', stderr: '', stdoutTruncated: false, stdout: JSON.stringify(measureProposals({ repo: start, stateRoot: home, rows: taken, commit: main, noStore: true, server: door }, measuring(door, false))) })) as never);
    const store = readUndoStore(state), sealed = sealedOnly(state, store.records).records;
    for (const row of taken) {
      const files = Object.keys(sealed.find(r => r.cell === row.cell)?.productFiles ?? {}); if (!files.length) continue;
      const said = assessRow({ cell: row.cell, id: row.row, textHash: rowTextHash(row.text), scene: row.scene, parts: row.parts.map(p => ({ text: p.text })) }, measuring(door, false).hashes!(start, main, row.scene, files), sealed);
      if (said.proven) { stamped++; if (weak.includes(row.cell)) bad(1, `${row.cell} is green after the stamping door, and its scene proves nothing`); } else if (!weak.includes(row.cell)) bad(3, `${row.cell} was proven and is not green after the stamping door: ${said.cause}`);
    }
  }
  if (o.say) for (const b of books) o.say(`${b.book.batch}: ${b.notes.join(' | ')}`);
  const rows = begun.flatMap(b => existsSync(b.book) ? readFileSync(b.book, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { settled?: string; why?: string }) : []);
  if (!o.keep) rmSync(home, { recursive: true, force: true });
  return { seed, size: sizeName, events, broken: [...new Set(broken)], pieces: books.reduce((n, b) => n + b.book.chunk.envelopes.length, 0), cells: total, accepted: accepted.size, weak: weak.length, stamped, ends, minutes: Math.round((w.now - T0) / MIN), captains, bodies: made, restarts: w.restarts, hqEpochs, rows, begun: begun.map(({ minute, at, batch, host }) => ({ minute, at, batch, on: host })) };
}
export async function runGrid(root: string, seed: number, sizeName: string, o: GridOptions = {}): Promise<Seen> {
  const old = process.env.ELANOUS_STATE_DIR;
  if (o.command) process.env.ELANOUS_STATE_DIR = join(root, `gg-${sizeName}-${seed}`, 'state');
  try { return await runGridInState(root, seed, sizeName, o); }
  finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
}
export const runCommandGrid = (root: string, seed: number): Promise<Seen> => runGrid(root, seed, 'sixty', { command: true, keep: true, plan: [{ what: 'server-gone', minute: 20 }, { what: 'brain-out', minute: 25, minutes: 75 }, { what: 'hq-restarts', minute: 50 }] });
/** A name for a seed that is the same on every machine. */
export const digest = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 12);
