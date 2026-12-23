// GRID-CAPTAIN-BORROWS-RESIDENCES: carryOnce (./carry.ts) with HQ's own ssh, git and the ports of the conductor. No server gets a new way, key or name.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleLaunchEnv, liveDeps } from '../fleet-conductor/graph-nodes.js';
import { liveSeedRepair } from '../fleet-conductor/light-repair.js';
import { lendSeats, renewSeats, residenceOf, returnSeats, seatHost } from '../fleet-conductor/seat-lease.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import type { Chunk } from './captain-live.js';
import { carryOnce, goalOfJob, lookScript, lookedAt, MOST, type CarryBook, type CarryPorts } from './carry.js';
import { OUT_REF } from './residences.js';

const HOST = /^[A-Za-z0-9._-]+$/u, DIR = /^~\/[\w./-]+$/u, BRANCH = /^[\w./-]+$/u;
const home = (path: string): string => `"$HOME/${path.replace(/^~\//u, '')}"`;
export interface CarryAsk { readonly at: string; readonly dir: string; readonly batch: string; readonly captain: string; readonly want: number; readonly until: number; readonly chunk: Chunk }
export function livePorts(book: CarryBook, save: CarryPorts['save'], fresh: () => ReturnType<typeof liveDeps> = () => liveDeps({ input: { vars: {} } })): CarryPorts {
  if (!HOST.test(book.at) || !DIR.test(book.dir) || book.dir.includes('..')) throw new Error('the captain needs a plain server name and a folder under ~/');
  const { policy, ports } = fresh(), sh = policy.ship, cwd = sh.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()), limit = sh.timeoutSec * 1000;
  const git = (...args: string[]): string | null => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: limit, env: { ...process.env, GIT_SSH_COMMAND: sh.gitSsh } }); return r.status === 0 ? null : String(r.stderr || r.error || `exit ${r.status}`).trim().slice(-300); };
  const ssh = (host: string, script: string, input = '', most = policy.placement.spawnMaxBufferBytes) => spawnSync('sh', ['-c', `${sh.gitSsh} "$0" "$1"`, host, script], { encoding: 'utf8', timeout: limit, input, maxBuffer: most });
  const repo = (host: string): string => `${host}:${policy.placement.remoteRepo.replace(/^~\//u, '')}`, kept = (name: string) => `refs/grid-carry/${name}`;
  return {
    now: Date.now, save,
    look: (host, dir) => lookedAt(ssh(host, lookScript(dir), '', MOST.bytes * 2)),
    put: (host, dir, name, value) => /^[\w./-]+$/u.test(name) && ssh(host, `cd ${home(dir)} && cat > '${name}.in' && mv '${name}.in' '${name}'`, JSON.stringify(value)).status === 0,
    renew: () => renewSeats(fresh(), book.captain, book.batch),
    lend: async (want, without) => (await lendSeats(fresh(), book.captain, { batch: book.batch, want, until: book.until, without: [residenceOf(book.at), ...without] })).seats,
    back: seats => returnSeats(fresh(), book.captain, seats.map(s => ({ seat: s.seat, epoch: s.epoch }))),
    hostOf: (seat, epoch) => seatHost(fresh(), seat, epoch),
    // HQ keeps the name of a commit only while it carries it.
    start: (job, from, to) => {
      const ref = kept(job.name);
      try {
        const got = git('fetch', '-q', '--no-tags', '--no-write-fetch-head', repo(from), `+${OUT_REF}${job.name}:${ref}`) ?? git('merge-base', '--is-ancestor', ref, job.goal.base) ?? git('merge-base', '--is-ancestor', job.goal.base, ref); if (got !== null) return { no: `its start did not come: ${got}` };
        const goal = goalOfJob(cwd, book.chunk, job); if ('no' in goal) return goal;
        const r = liveSeedRepair(to, { pr: 0, branch: 'grid', head: job.goal.base } as Parameters<typeof liveSeedRepair>[1], policy, cwd); return r.ok ? goal : { no: `its start did not get there: ${r.detail}` };
      } finally { git('update-ref', '-d', ref); }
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
export async function carryChunk(root: string, ask: CarryAsk, say: (row: unknown) => void, wait: (ms: number) => Promise<void> = ms => new Promise(ok => { setTimeout(ok, ms); })): Promise<CarryBook> {
  const dir = join(root, 'loop-agents', 'grid'), file = join(dir, `${ask.batch}.json`); if (!/^[\w-]+$/u.test(ask.batch)) throw new Error('a batch needs a plain name');
  mkdirSync(dir, { recursive: true });
  const book: CarryBook = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as CarryBook : { ...ask, seats: [], running: {}, done: [] };
  const save = (b: CarryBook) => { writeFileSync(`${file}.tmp`, JSON.stringify(b)); renameSync(`${file}.tmp`, file); }; save(book);
  const ports = livePorts(book, save), minute = 60_000;
  for (;;) {
    const row = await carryOnce(book, ports).catch((e: unknown) => ({ note: String(e).slice(0, 300) }));
    say({ at: new Date().toISOString(), batch: book.batch, seats: book.seats.length, running: Object.keys(book.running).length, ...row });
    if (book.over || Date.now() > book.until && !Object.keys(book.running).length) return book;
    // until the next round
    await wait(minute);
  }
}
