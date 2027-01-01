// GRID-CAPTAIN-BORROWS-RESIDENCES: carryOnce (./carry.ts) with HQ's own ssh, git and the ports of the conductor. No server gets a new way, key or name.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleLaunchEnv, liveDeps } from '../fleet-conductor/graph-nodes.js';
import { dispatchRefusal } from '../fleet-conductor/body-environment.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { fleetCheckoutScript, inBash } from '../fleet-conductor/index.js';
import { bodyUniverse, fleetBatchScript } from '../fleet-conductor/remote-fleet-batch.js';
import { bodySeatsEnv } from '../../worker/body-seat.js';
import { captureCurrentUniverse, loadRemoteUniversePolicy } from '../../worker/remote-universe.js';
import { liveSeedRepair, startOnHost } from '../fleet-conductor/light-repair.js';
import { lendSeats, renewSeats, residenceOf, returnSeats, seatHost, type SeatWant } from '../fleet-conductor/seat-lease.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import type { Chunk } from './captain-live.js';
import { envelopeId } from './envelope.js';
import { recallLessons } from './lessons.js';
import { carryingIsOver, carryOnce, checksEnd, goalOfJob, keepCommit, lookScript, lookedAt, MOST, type CarryBook, type CarryPorts } from './carry.js';
import { NOTE_SUFFIX, readHandoverNote } from '../../worker/handover-note.js';
import { loadSpotCheckpointPolicy, parseCheckpointMessage, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';
import { debug } from '../../debug/log.js';
import type { Estate } from './next-captain.js';
import { OUT_REF } from './residences.js';
import { recordWorking } from '../elan-organ/captain-working.js';
import { opsNumber } from '../ops-values/reader.js';
import { measureOnHost } from '../undo-records/measure.js';
import type { execOnHost } from '../host-exec/index.js';
import type { Measured } from './green-recheck.js';
import { countReader, liveReader, readerRules, type ReaderOutside } from './ask-reader.js';
import { lockPartLists, readPartLists, partListErrors } from './part-lists.js';

const HOST = /^[A-Za-z0-9._-]+$/u, DIR = /^~\/[\w./-]+$/u, BRANCH = /^[\w./-]+$/u;
const home = (path: string): string => `"$HOME/${path.replace(/^~\//u, '')}"`;
export interface CarryAsk { readonly at: string; readonly dir: string; readonly batch: string; readonly captain: string; readonly want: number; readonly until: number; readonly chunk: Chunk; readonly shares?: { readonly captainShare: number; readonly allShare: number } }
/** Bodies of a captain may work longer than one command of a batch; the same words as 내부 문서 `UNION-SPEC` §6a. */
const CAPTAIN_ENV = { ELANOUS_WORK_LIMITS: '{"body_wall_min":240,"command_default_sec":600,"command_max_sec":7200,"command_silent_sec":7200}' };
export const nextCaptainWant = (book: Pick<CarryBook, 'batch' | 'until' | 'apart'> & { readonly chunk: Pick<Chunk, 'places'> }, past: readonly string[]): SeatWant => ({ batch: `${book.batch}-captain`, want: book.chunk.places, until: book.until, without: past, nextCaptain: true, ...(book.apart?.length ? { apart: book.apart.map(b => `${b}-captain`) } : {}) });
/** The same placement used by live HQ, with its transport kept behind ports. */
export async function placeNextCaptain(book: CarryBook, estate: Estate, past: readonly string[], unfit: Set<string>, p: {
  lend: (ask: SeatWant) => ReturnType<typeof lendSeats>; back: (seats: readonly { seat: string; epoch: number }[]) => Promise<unknown>;
  host: (seat: string, epoch: number) => string | null; settle: (at: string, dir: string, estate: Estate, places: number) => string | null; workDir: string;
}, tries = 3 /* not-policy: a server that does not answer costs one ssh limit each */): Promise<{ no: string } | { at: string; dir: string; seat: { seat: string; epoch: number } }> {
  const got = await p.lend(nextCaptainWant(book, [...past.map(residenceOf), ...unfit])), [seat, ...rest] = got.seats;
  if (rest.length) await p.back(rest);
  const at = seat && p.host(seat.seat, seat.epoch); if (!seat || !at) return { no: got.short ?? 'no seat was lent' };
  const dir = `${p.workDir}/${book.batch}-t${estate.turn}`, short = Math.max(0, estate.chunk.places - seat.places), want = Math.max(0, book.want - (book.short ?? 0)) + short,
    // ELANS-SIDE-BY-SIDE: places its own server does not have are asked for elsewhere, minute by minute, so that the elans do not wait for each other
    // (12-29: three elans, one place, 11 minutes one after the other).
    no = p.settle(at, dir, short ? { ...estate, chunk: { ...estate.chunk, want } } : estate, seat.places);
  // A server that cannot begin is left out and the next one is asked in the same look, not a round later.
  if (no) { unfit.add(residenceOf(at)); await p.back([seat]); if (tries <= 1) return { no }; const next = await placeNextCaptain(book, estate, past, unfit, p, tries - 1); return 'no' in next ? { no } : next; }
  book.want = want; if (short) book.short = short; else delete book.short;
  return { at, dir, seat: { seat: seat.seat, epoch: seat.epoch } };
}
export function hqReader(root: string, outside?: ReaderOutside, book?: CarryBook, save?: CarryPorts['save']): NonNullable<CarryPorts['reader']> {
  return question => {
    const rules = readerRules();
    if (!rules || (book?.readerTries?.[question.envelope] ?? 0) >= rules.tries) return null;
    const start = liveReader(root, question, outside, event => { if (book) { countReader(book, question, outside?.now ?? Date.now(), event); save?.(book); } });
    if (!start) return null;
    return () => {
      if (book) { const tries = book.readerTries ??= {}; tries[question.envelope] = (tries[question.envelope] ?? 0) + 1; save?.(book); }
      return start();
    };
  };
}

/** A-ROUND-DOES-NOT-WAIT-FOR-ITS-SEAT (12-29: a body answered in 56 s and its answer came after 3 minutes. The round stood behind the renewal of the captain's seat, and that
 *  one stood 119 s behind a placement of the fleet that held the ledger). A seat lives for minutes: it is renewed at a third of its life, beside the round. One that fails is asked again in the next round. */
export function ownSeat(renew: () => Promise<unknown>, lifeMs: number, now: () => number = Date.now): () => Promise<void> {
  let at = -Infinity, asked = false;
  return async () => {
    if (asked || now() - at < lifeMs / 3) return;
    asked = true; const from = now();
    void (async () => { try { await renew(); at = from; } catch (error) { debug.log('kit.grid.carry', 'the seat was not renewed', { why: String(error).slice(0, 200) }, { level: 'warn' }); } finally { asked = false; } })();   // beside the round
  };
}
/** At the end of a chunk its seats go back beside the round too (12-29: an answer that was already here waited 91 s for it). When it does not come through they end by themselves after
 *  the life of a seat. Before the end the round waits: a seat on its way back must not get another body. */
export function seatsBack(give: (seats: { seat: string; epoch: number }[]) => Promise<unknown>, ended: () => boolean): CarryPorts['back'] {
  return async seats => {
    if (!seats.length) return;
    if (!ended()) return give(seats.map(s => ({ seat: s.seat, epoch: s.epoch })));
    void (async () => { try { await give(seats.map(s => ({ seat: s.seat, epoch: s.epoch }))); } catch (error) { debug.log('kit.grid.carry', 'the seats were not given back', { seats: seats.map(s => s.seat), why: String(error).slice(0, 200) }, { level: 'warn' }); } })();
  };
}
export function livePorts(root: string, book: CarryBook, save: CarryPorts['save'], working: CarryPorts['working'], fresh: () => ReturnType<typeof liveDeps> = () => liveDeps({ input: { vars: {} } }), readerOutside?: ReaderOutside): CarryPorts {
  if (!HOST.test(book.at) || !DIR.test(book.dir) || book.dir.includes('..')) throw new Error('the captain needs a plain server name and a folder under ~/');
  const { policy, ports } = fresh(), sh = policy.ship, cwd = sh.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()), limit = sh.timeoutSec * 1000;
  const git = (...args: string[]): string | null => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: limit, env: { ...process.env, GIT_SSH_COMMAND: sh.gitSsh } }); return r.status === 0 ? null : String(r.stderr || r.error || `exit ${r.status}`).trim().slice(-300); };
  const ssh = (host: string, script: string, input = '', most = policy.placement.spawnMaxBufferBytes) => spawnSync('sh', ['-c', `${sh.gitSsh} "$0" "$1"`, host, inBash(script)], { encoding: 'utf8', timeout: limit, input, maxBuffer: most });
  const repo = (host: string): string => `${host}:${policy.placement.remoteRepo.replace(/^~\//u, '')}`, kept = (name: string) => `refs/grid-carry/${name}`;
  const size = (host: string, h: string, not: readonly string[]): number | null => { const r = ssh(host, `GIT_NO_LAZY_FETCH=1 git -C ${home(policy.placement.remoteRepo)} rev-list --objects --disk-usage ${h} --not ${not.join(' ')}`), n = Number(String(r.stdout).trim()); return r.status === 0 && Number.isSafeInteger(n) ? n : null; };
  const SAVED = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(runtimeRoot())).capsule.refPrefix, own = `${book.batch}-captain`, unfit = new Set<string>();
  /** The folder of the next captain, and the commits it goes on from under names of their own. null = all of it is there. */
  const settle = (at: string, dir: string, estate: Estate, places: number): string | null => {
    for (const c of estate.commits) { const r = liveSeedRepair(at, { pr: 0, branch: 'grid', head: c } as Parameters<typeof liveSeedRepair>[1], policy, cwd); if (!r.ok) return `a commit did not get there: ${r.detail}`; }
    const files: Record<string, string> = { 'chunk.json': JSON.stringify({ ...estate.chunk, places: Math.min(places, estate.chunk.places) }), 'seats.json': JSON.stringify(estate.seats), 'receipts.jsonl': estate.rows.map(r => `${JSON.stringify(r)}\n`).join(''), ...Object.fromEntries(estate.jobs.map(j => [`out/${j.name}.json`, JSON.stringify(j)])), ...Object.fromEntries(estate.questions.map(q => [`ask/${q.envelope}-${q.head}.json`, JSON.stringify(q)])) };
    const made = ssh(at, `mkdir -p ${home(dir)}/out ${home(dir)}/in ${home(dir)}/ask && [ ! -e ${home(dir)}/captain.json ]`); if (made.status !== 0) return 'its folder could not be made, or a captain was there already';
    for (const [name, text] of Object.entries(files)) if (ssh(at, `cd ${home(dir)} && cat > '${name}.in' && mv '${name}.in' '${name}'`, text).status !== 0) return `${name} did not get there`;
    return null;
  };
  return {
    root, now: Date.now, save, working, lessonHosts: () => fresh().ports.hosts(policy.placement.purpose), reader: hqReader(root, readerOutside, book, save),
    measured: (host, dir, head) => {
      if (!HOST.test(host) || !DIR.test(dir) || dir.includes('..') || !/^[a-f0-9]{40}$/u.test(head)) return null;
      const max = opsNumber('grid-green-measure.yaml#check_bytes'), r = ssh(host, `head -c ${max + 1} ${home(dir)}/measured/${head}.json`, '', max + 1024);
      if (r.status !== 0 || Buffer.byteLength(r.stdout) > max) return null;
      try { return JSON.parse(r.stdout) as Measured; } catch { return null; }
    },
    lendCheck: async (envelope, without) => (await lendSeats(fresh(), book.captain, { batch: `${book.batch.slice(0, 60)}-check-${envelope.slice(0, 12)}`, want: 1, until: checksEnd(book), without: without.map(residenceOf), check: true })).seats,
    renewCheck: envelope => renewSeats(fresh(), book.captain, `${book.batch.slice(0, 60)}-check-${envelope.slice(0, 12)}`),
    startCheck: (host, head, rows, attempt) => {
      if (!HOST.test(host) || !/^[a-f0-9]{40}$/u.test(head)) return false;
      const seeded = liveSeedRepair(host, { pr: 0, branch: 'grid', head } as Parameters<typeof liveSeedRepair>[1], policy, cwd); if (!seeded.ok) return false;
      let command = ''; try { measureOnHost({ repo: cwd, stateRoot: root, rows, host, evidenceOf: () => undefined, commit: head, noStore: true }, ((request) => { command = request.command; throw Error('prepared'); }) as typeof execOnHost); } catch { /* only prepare the same worker command */ }
      if (!command || !DIR.test(policy.placement.remoteWork) || policy.placement.remoteWork.includes('..')) return false;
      const dir = `${policy.placement.remoteWork}/grid-check-${book.batch}-${head}-${attempt}`, script = `${command} > result.tmp 2> error; s=$?; mv result.tmp result; echo $s > status.tmp; mv status.tmp status`;
      const encoded = Buffer.from(script).toString('base64');
      const r = ssh(host, `mkdir -p ${home(policy.placement.remoteWork)} && if mkdir ${home(dir)} 2>/dev/null; then cd ${home(dir)} && nohup sh -c 'echo ${encoded} | base64 -d | sh' </dev/null >/dev/null 2>&1 & fi`);
      return r.status === 0 || r.status === 255 || !!r.error;
    },
    readCheck: (host, head, rows, attempt) => {
      if (!HOST.test(host) || !/^[a-f0-9]{40}$/u.test(head)) return 'failed';
      const dir = `${policy.placement.remoteWork}/grid-check-${book.batch}-${head}-${attempt}`, max = opsNumber('grid-green-measure.yaml#check_bytes');
      const r = ssh(host, `test -f ${home(dir)}/status || exit 75; test "$(cat ${home(dir)}/status)" = 0 || exit 76; head -c ${max + 1} ${home(dir)}/result`, '', max + 1024);
      if (r.status === 75 || r.status === 255 || r.error) return null;
      if (r.status !== 0 || Buffer.byteLength(r.stdout) > max) return 'failed';
      try { return measureOnHost({ repo: cwd, stateRoot: root, rows, host, evidenceOf: () => undefined, commit: head, noStore: true }, (() => ({ status: 'ok', stdout: r.stdout, stderr: '', stdoutTruncated: false })) as unknown as typeof execOnHost); } catch { return 'failed'; }
    },
    saveProposals: (envelope, head, rows) => {
      try { const dir = join(root, 'loop-agents', 'grid', `${book.batch}-measured`), file = join(dir, `${envelope}-${head}.json`); mkdirSync(dir, { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify({ rows })); renameSync(`${file}.tmp`, file); return true; } catch { return false; }
    },
    savePartLists: (envelope, head, writtenBy, secondReader) => {
      try {
        const piece = book.chunk.envelopes.find(e => envelopeId(e) === envelope && e.kind === 'part-lists'); if (!piece) return false;
        const asked = JSON.parse(piece.do.split('\nCELLS\n')[1]!.split('\n')[0]!) as Parameters<typeof partListErrors>[0];
        const rows = readPartLists(cwd, book.chunk.base, head, asked), file = policy.grid.lend.locked.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
        lockPartLists(file, rows, { writtenBy, secondReader, now: new Date() }); return true;
      } catch { return false; }
    },
    keepGathered: (branch, head) => {
      if (branch !== `grid/${book.batch}` || !BRANCH.test(branch) || branch.includes('..') || !/^[a-f0-9]{40}$/u.test(head)) return { no: 'the gathered branch or head is not valid' };
      return keepCommit({ git, bytes: h => size(book.at, h, [book.chunk.base]) },
        { from: repo(book.at), batch: book.batch, base: book.chunk.base, piece: 'gathered', head, most: sh.repairSeedMaxBytes, ref: `refs/heads/${branch}` });
    },
    keep: (piece, head) => {
      const not = [book.chunk.base, ...book.chunk.envelopes.flatMap(e => e.from && envelopeId(e) === piece ? [e.from.head] : [])];
      return keepCommit({ git, bytes: h => size(book.at, h, not) },
        { from: repo(book.at), batch: book.batch, base: book.chunk.base, piece, head, most: sh.repairSeedMaxBytes });
    },
    // The rule of liveSeedRepair: HQ sends no source of main, so the server has to have it by itself, or to fetch it.
    ready: host => { const r = ssh(host, startOnHost(book.chunk.base, policy)); return r.status === 0 && r.stdout.trim() ? null : `it does not have the start commit of this chunk (${book.chunk.base.slice(0, 12)}), and could not fetch it`; },
    saves: host => {
      const r = ssh(host, `git -C ${home(policy.placement.remoteRepo)} for-each-ref --format='%(refname)%00%(objectname)%00%(parent)%00%(contents)%00' '${SAVED}${book.batch}-*'`); if (r.status !== 0) return null;
      const cells = r.stdout.split('\0'), all: { name: string; head: string; parent: string; text: string }[] = []; for (let i = 0; i + 3 < cells.length; i += 4) all.push({ name: cells[i]!.trimStart().slice(SAVED.length), head: cells[i + 1]!, parent: cells[i + 2]!, text: cells[i + 3]! });
      return all.filter(x => !x.name.endsWith(NOTE_SUFFIX)).flatMap(x => {
        const base = parseCheckpointMessage(x.text).base, left = all.find(n => n.name === `${x.name}${NOTE_SUFFIX}` && n.parent === x.head), note = left && readHandoverNote(left.text, x.name); if (!base) return [];
        const { v: _v, goal: _goal, ...facts } = note ?? { v: 1, goal: '' }; return [{ work: x.name, base, head: x.head, ...(note ? { note: facts } : {}) }];
      });
    },
    keepSaved: (host, work, head) => keepCommit({ git, bytes: h => size(host, h, [book.chunk.base, ...book.chunk.envelopes.flatMap(e => e.from ? [e.from.head] : [])]) }, { from: repo(host), batch: book.batch, base: book.chunk.base, piece: `cut-${work}`, head, most: sh.repairSeedMaxBytes, ref: `${SAVED}${work}` }),
    look: (host, dir, rowsRead) => lookedAt(ssh(host, lookScript(dir, rowsRead), '', MOST.bytes * 2)),
    put: (host, dir, name, value) => /^[\w./-]+$/u.test(name) && ssh(host, `cd ${home(dir)} && cat > '${name}.in' && mv '${name}.in' '${name}'`, JSON.stringify(value)).status === 0,
    renew: () => renewSeats(fresh(), book.captain, book.batch),
    lend: async (want, without) => (await lendSeats(fresh(), book.captain, { batch: book.batch, want, until: book.until, without: [residenceOf(book.at), ...without] })).seats,
    back: seatsBack(seats => returnSeats(fresh(), book.captain, seats), () => !!book.over || !!book.end),
    hostOf: (seat, epoch) => seatHost(fresh(), seat, epoch),
    // The next captain (./next-captain.ts). Its place is a lent seat like any other, so nobody else gets that memory.
    machineEnded: host => ports.machineEnded?.(host, new Date(book.begunAt ?? book.until - 24 * 60 * 60_000).toISOString()) === true,
    holdOwn: ownSeat(() => renewSeats(fresh(), book.captain, own), policy.grid.seatMin * 60_000),
    place: (estate, past) => placeNextCaptain(book, estate, [...past, ...Object.values(book.checks ?? {}).flatMap(c => c.host ? [c.host] : [])], unfit, {
      lend: ask => lendSeats(fresh(), book.captain, ask), back: seats => returnSeats(fresh(), book.captain, seats),
      host: (seat, epoch) => seatHost(fresh(), seat, epoch), settle, workDir: policy.placement.remoteWork,
    }),
    begin: (at, dir, lease) => {
      const own = captureCurrentUniverse(root); if ('error' in own) return own.error; const universe = bodyUniverse(own, root), pin = fresh().ports.accountPin(at); if (pin.wait) return `no brain: ${pin.wait}`;
      const env = { ...bodySeatsEnv(at), ...capsuleLaunchEnv(policy, pin, true), ...CAPTAIN_ENV }, unfit = dispatchRefusal(universe, env); if (unfit) return unfit;
      const script = fleetBatchScript({ universe, workDir: dir, runId: `${book.batch}-t${lease.turn}`, captain: true }, loadRemoteUniversePolicy(), fleetCheckoutScript(policy, undefined, universe.stamp.kind === 'prod' ? universe.stamp.headSha : undefined), env);
      const r = ssh(at, 'bash -l -s', `cd ${home(dir)} && rm -f captain.json end.json && cat > lease.json <<'__LEASE__' || exit 72\n${JSON.stringify(lease)}\n__LEASE__\n${script}\n`);
      // 255 = the line, or no answer in time: it may run.
      if (r.status === 255 || r.error) throw new Error('the server did not say whether it started'); return r.status === 0 ? true : String(r.stderr || `exit ${r.status}`).trim().slice(-200);
    },
    // HQ keeps the name of a commit only while it carries it.
    start: (job, from, to) => {
      const ref = kept(job.name);
      try {
        const got = git('fetch', '-q', '--no-tags', '--no-write-fetch-head', repo(from), `+${OUT_REF}${job.name}:${ref}`) ?? git('merge-base', '--is-ancestor', ref, job.goal.base) ?? git('merge-base', '--is-ancestor', job.goal.base, ref); if (got !== null) return { no: `its start did not come: ${got}` };
        let lessons: ReturnType<typeof recallLessons> = [];
        try { lessons = recallLessons(root, fresh().ports.hosts(policy.placement.purpose)); } catch { /* unavailable memory supplies no lessons */ }
        const goal = goalOfJob(cwd, book.chunk, job, lessons); if ('no' in goal) return goal;
        const r = liveSeedRepair(to, { pr: 0, branch: 'grid', head: job.goal.base } as Parameters<typeof liveSeedRepair>[1], policy, cwd); return r.ok ? goal : { no: `its start did not get there: ${r.detail}` };
      } finally { git('update-ref', '-d', ref); }
    },
    tip: (host, branch, base) => {
      if (!BRANCH.test(branch) || branch.includes('..') || !/^[0-9a-f]{40}$/u.test(base)) return null;
      const r = ssh(host, `cd ${home(policy.placement.remoteRepo)} || exit 255; git rev-parse -q --verify 'refs/heads/${branch}^{commit}' >/dev/null || exit 0; git merge-base --is-ancestor ${base} 'refs/heads/${branch}' && git log -1 --format='%H%n%B' 'refs/heads/${branch}'; exit 0`);
      if (r.status !== 0) return { again: String(r.stderr || `exit ${r.status}`).trim().slice(-200) };
      const [head = '', ...message] = r.stdout.split('\n'); return /^[0-9a-f]{40}$/u.test(head) ? { head, message: message.join('\n') } : null;
    },
    bring: (branch, head, from, to, ref) => {
      if (!BRANCH.test(branch) || branch.includes('..')) return 'its branch has no plain name';
      const mine = kept(`back-${head}`);
      try { return git('fetch', '-q', '--no-tags', '--no-write-fetch-head', repo(from), `+refs/heads/${branch}:${mine}`) ?? git('merge-base', '--is-ancestor', head, mine) ?? git('push', '-q', repo(to), `${head}:${ref}`); }
      finally { git('update-ref', '-d', mine); }
    },
    launch: (host, id, goal) => {
      const d = fresh(), pin = d.ports.accountPin(host); if (pin.wait) return { ok: false, notStarted: true, detail: `no brain: ${pin.wait}` };
      return d.ports.launch(host, id, [goal] as never, capsuleLaunchEnv(policy, pin, true), 'subagent');
    },
    read: (host, id) => ports.readBatch(host, id),
    alive: (host, ids) => { ports.renewLeases?.(host, ids, `${policy.placement.bodyLease.stopMin} ${new Date().toISOString()}`); },
  };
}
/** Carries one chunk until its captain has ended, a round a minute. The book is on disk: a second start goes on where the first stopped. */
// the wait: HQ makes one round a minute, so a captain and its residences are not asked more often
export async function carryChunk(root: string, ask: CarryAsk, say: (row: unknown) => void, wait: (ms: number) => Promise<void> = ms => new Promise(ok => { setTimeout(ok, ms); }), fresh?: () => ReturnType<typeof liveDeps>, makePorts?: (root: string, book: CarryBook, save: CarryPorts['save'], working: CarryPorts['working']) => CarryPorts): Promise<CarryBook> {
  const dir = join(root, 'loop-agents', 'grid'), file = join(dir, `${ask.batch}.json`); if (!/^[\w-]+$/u.test(ask.batch)) throw new Error('a batch needs a plain name');
  mkdirSync(dir, { recursive: true });
  const book: CarryBook = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as CarryBook : { ...ask, seats: [], running: {}, done: [] };
  const save = (b: CarryBook) => { writeFileSync(`${file}.tmp`, JSON.stringify(b)); renameSync(`${file}.tmp`, file); }; save(book);
  const record = recordWorking(root, `grid-${ask.batch}`), working = (hosts: readonly string[]) => { record(new Map(hosts.map(h => [h, 1]))); }; working([book.at, ...Object.values(book.running).map(r => r.host), ...Object.values(book.checks ?? {}).flatMap(c => c.host ? [c.host] : [])]);
  const ports = makePorts ? makePorts(root, book, save, working) : livePorts(root, book, save, working, fresh), minute = 60_000;
  for (;;) {
    const row = await carryOnce(book, ports).catch((e: unknown) => ({ note: String(e).slice(0, 300) }));
    say({ at: new Date().toISOString(), batch: book.batch, seats: book.seats.length, running: Object.keys(book.running).length, ...row });
    if (carryingIsOver(book, ports)) { await ports.back([...book.seats, ...(book.own ? [book.own] : [])]); working([]); return book; }
    // until the next round
    await wait(minute);
  }
}
