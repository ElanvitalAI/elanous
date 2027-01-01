// HOST-ROOM-HEALS: WATCH measures a server's disk and swap · HEAL takes in one case, lists what could go, sends new work elsewhere
// while it is short, measures again every pass and gives the server its work back. While `clean`
// is 0 it deletes nothing: the list goes to a person.
// 세 얼굴: 관측 = <state>/loop-agents/heal/room.json · 판단 근거 = graphs/policies/host-room.yaml · 수복과 인계 = the inbox case and
//   the world row's `roomHold` (only the one this file wrote is ever lifted here).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { declaredHqHost } from '../hq/declaration.js';
import { failures, recordFailure, recordHealResult } from '../kit/failure-inbox/index.js';
import { liveSsh, type SshPort } from '../kit/host-readiness/live.js';
import { MEM_AVAIL_KB, WORK_DIRS } from '../kit/resource-facts/capacity.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { ROUTE_PURPOSES } from '../kit/resource-facts/route.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { appendOnce } from '../msg/append-once.js';
import { openMsgStore } from '../msg/msg-store.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { recordWorldEventsWith, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { acquireLockAsync, acquireLockSync } from '../storage/file-lock.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { startedHere } from '../version/node-script.js';
import { bringSaved, savedWorkLine, savedWorkTurn, type BringFrom, type SavedTurn } from '../kit/reap/bring-saved.js';
import { oldScreensYes } from '../kit/reap/page-builds-door.js';
import { keptWorkTurn, type HeldAtHq, type KeptWorkTurn } from '../kit/reap/kept-at-hq.js';
import { growRows, type GrowRow } from './disk-grow.js';
import { loadSpotCheckpointPolicy } from '../worker/spot-checkpoint.js';
import { hostPath, hostPathAbsolute } from '../worker/host-layout.js';
import { endedRunStateOn, failedCopiesOn, growsDiskOn, keptWorkOn, leftoverCopiesOn, loadRoomPolicy, namedIn, oldScreensGoOn, rentedWorker, roomClass, savedWorkOn, testFoldersGoOn, type Classed, type RoomPolicy } from './host-room-table.js';

export { loadRoomPolicy, roomClass, stopGb, type RoomPolicy } from './host-room-table.js';

export const ROOM_BY = 'WATCH-ROOM';
const STAGES = ['ok', 'act', 'less', 'stop'] as const;
export type RoomStage = typeof STAGES[number];
/** The last time a host was asked, and the result of the pass before that one. */
export interface TestFolderTurn { at: string; started?: boolean; last?: Record<string, unknown> | null; error?: string }
export interface RoomReading { freeGb: number; totalGb: number; ramGb: number; swapGb: number; availGb: number; leftovers: string[]; biggest: string[]; disks?: { freeGb: number; totalGb: number }[] }
interface Seen { stage: RoomStage; since: string; reading?: RoomReading;
  /** when a person was told of this shortage */ told?: string;
  /** when its list was last asked for, with or without an answer: whose turn it is. `pass.at` is the time of the result it stands with. */ turn?: string;
  /** the finished-folder pass on that host: what it would remove (clean 0) or its last finished run (clean 1) */
  pass?: { at: string; /** when the run the numbers come from ran: a server answers with its previous one while the new one starts */ ranAt?: string;
    removed?: string[]; freedGb?: number; kept?: Record<string, number>; error?: string; /** the pass could not run there, and why */ refused?: string; decision?: string } }
const MIN = 60_000; // not-policy: a minute in ms
const GONE_A_PASS = 5; // not-policy: how many cases of ended servers one pass closes

/** Pure: under this much free disk a host is short. */
export const actGb = (h: Classed, totalGb: number, p: RoomPolicy): number => Math.min(p.classes[roomClass(h)].act_gb, totalGb * p.small_disk_share);
/** The value authorizing this host, or the value that denied it. An unreadable policy is never permission. */
/** `clean: 1` is for the servers we rent: without the facts of this host, or for a machine of our own, it is a no. */
export function cleanDecision(p: RoomPolicy | null, host: string, facts?: Partial<Classed & Pick<HostFact, 'hq'>>): { allowed: boolean; value: string } {
  if (!p) return { allowed: false, value: 'host-room.yaml#clean=unknown' };
  if (namedIn(p.clean_host, host)) return { allowed: true, value: `host-room.yaml#clean_host=${host.replace(/[^a-z0-9.-]/giu, '_')}` };
  if (p.clean === 1) return facts && savedWorkOn({ paid: false, hq: false, ...facts }) ? { allowed: true, value: 'host-room.yaml#clean=1' } : { allowed: false, value: 'host-room.yaml#clean=1 (rented servers only)' };
  return { allowed: false, value: 'host-room.yaml#clean=0' };
}
/** For a door that has only the name. The facts are read only when they decide. */
export const cleanDecisionByName = (p: RoomPolicy | null, host: string): ReturnType<typeof cleanDecision> =>
  cleanDecision(p, host, p?.clean === 1 ? resourceFacts().hosts.find(h => h.host === host) : undefined);
const cleansOn = (p: RoomPolicy, host: string, hosts: readonly HostFact[]): 0 | 1 => cleanDecision(p, host, hosts.find(h => h.host === host)).allowed ? 1 : 0;

/** Pure: how short of room a host is. A small disk moves only the act line: a job needs the same room on a small disk as on a large one. A stage it is already in ends only `release_ratio` past its line. */
export function roomStage(r: RoomReading, h: Classed, p: RoomPolicy, was: RoomStage = 'ok'): { stage: RoomStage; why: string } {
  const c = p.classes[roomClass(h)];
  const inside = (s: Exclude<RoomStage, 'ok'>) => STAGES.indexOf(was) >= STAGES.indexOf(s);
  const diskResults = (r.disks ?? [r]).map(d => {
    const line: Record<Exclude<RoomStage, 'ok'>, number> = { act: actGb(h, d.totalGb, p), less: c.less_gb, stop: c.stop_gb };
    const stage: RoomStage = (['stop', 'less', 'act'] as const).find(s => d.freeGb < line[s] * (inside(s) ? p.release_ratio : 1)) ?? 'ok';
    return { stage, freeGb: d.freeGb, line };
  }).sort((a, b) => STAGES.indexOf(b.stage) - STAGES.indexOf(a.stage));
  const selected = diskResults[0]!;
  const disk = selected.stage;
  const share = r.ramGb > 0 ? r.swapGb / r.ramGb : 0;
  const swapping = share >= p.swap.act_ratio / (inside('act') ? p.release_ratio : 1);
  const swap: RoomStage = !swapping ? 'ok' : r.availGb < p.swap.less_free_gb * (inside('less') ? p.release_ratio : 1) ? 'less' : 'act';
  const stage = STAGES[Math.max(STAGES.indexOf(disk), STAGES.indexOf(swap))]!;
  const why = [disk !== 'ok' && `disk ${Math.round(selected.freeGb)} GB free, line ${Math.round(selected.line[disk])}`,
    swap !== 'ok' && `swap ${Math.round(r.swapGb)} GB of ${Math.round(r.ramGb)} GB memory, ${Math.round(r.availGb)} GB free`].filter(Boolean).join(' · ');
  return { stage, why };
}

/** Measure root as well as the work folders, keeping the free/total pair on the same disk. */
const ROOM_DISKS_KB = `for d in / ${WORK_DIRS.map(d => `"$HOME${d}"`).join(' ')}; do if [ -e "$d" ]; then row=$(df -Pk "$d" 2>/dev/null | awk 'NR==2 {print $4, $2}'); [ -n "$row" ] || { echo BROKEN; exit 1; }; echo "$row"; fi; done`;

/** `vm.swapusage` prints the used amount with its own unit: 512.00K, 48128.00M or 47.00G. An unknown one prints nothing, so the host reads as unmeasured. */
const SWAP_USED_KB = `awk '{u=substr($6,length($6)); m=u=="K"?1:u=="M"?1024:u=="G"?1048576:0; if (m) printf "SWAP %d\\n", $6*m}'`;

/** Read-only. Program names only: a command line can hold a secret. */
const probe = (p: RoomPolicy): string => `room=$(${ROOM_DISKS_KB}); smallest=$(printf '%s\\n' "$room" | sort -n | head -1); echo "FREE $(echo "$smallest" | awk '{print $1}')"; echo "AVAIL $(${MEM_AVAIL_KB})"
echo "TOTAL $(echo "$smallest" | awk '{print $2}')"; printf '%s\\n' "$room" | sed 's/^/DISK /'
if [ -r /proc/meminfo ]; then awk '/^MemTotal:/{print "RAM",$2} /^SwapTotal:/{t=$2} /^SwapFree:/{print "SWAP",t-$2}' /proc/meminfo
else echo "RAM $(( $(sysctl -n hw.memsize) / 1024 ))"; sysctl -n vm.swapusage | ${SWAP_USED_KB}; fi
find /var/tmp/ -maxdepth 1 -type d -name 'elanous-gate-remote-*' -mmin +${Math.round(p.leftover_after_h * 60)} 2>/dev/null | sed 's/^/OLD /'
ps -axo rss=,comm= | sort -rn | head -5 | awk '{n=$1; $1=""; printf "BIG %.1f GB%s\\n", n/1048576, $0}'`;

export function parseRoom(out: string): RoomReading | null {
  const rows = out.split('\n').map(l => l.trim()), gb = (k: string) => { const v = rows.find(l => l.startsWith(k + ' '))?.slice(k.length + 1).trim(); return v && /^\d+$/.test(v) ? Number(v) / 2 ** 20 : NaN; };
  const r = { freeGb: gb('FREE'), totalGb: gb('TOTAL'), ramGb: gb('RAM'), swapGb: gb('SWAP'), availGb: gb('AVAIL') };
  const list = (k: string) => rows.filter(l => l.startsWith(k + ' ')).map(l => l.slice(k.length + 1));
  const rawDisks = list('DISK');
  const disks = rawDisks.map(row => /^(\d+)\s+(\d+)$/.exec(row)).map(m => m ? { freeGb: Number(m[1]) / 2 ** 20, totalGb: Number(m[2]) / 2 ** 20 } : null);
  if (disks.some(d => !d || !Number.isFinite(d.freeGb) || !Number.isFinite(d.totalGb))) return null;
  return Object.values(r).every(Number.isFinite) ? { ...r, leftovers: list('OLD'), biggest: list('BIG'), ...(rawDisks.length ? { disks: disks as { freeGb: number; totalGb: number }[] } : {}) } : null;
}

/** The door every hand-folder pass goes through. `--last --detach` starts the pass there and answers with its last receipt; bare = a dry run. */
const passDoor = (clean: 0 | 1, hqHost: string | null, belowGb: number | null, value: string): string =>
  `bash -lc "eln hand workspace gc --worktrees --json${clean ? ` --last --detach --allowed-by ${value}` : ''}${hqHost && /^[a-z0-9][a-z0-9.-]*$/iu.test(hqHost) ? ` --hq-host ${hqHost}` : ''}${belowGb ? ` --fleet-below-gb ${belowGb}` : ''}"`;
function passOf(out: string, status: number | null, at: string): NonNullable<Seen['pass']> {
  try {
    const a = JSON.parse(out.trim().split('\n').pop() ?? ''), r = a.schema === 'hand-wt-age-answer/1' ? a.last : a;
    if (status === 0 && a.schema === 'hand-wt-age-answer/1' && r === null) return { at };
    // A pass that could not run removed nothing. Said as «0 folders» it looked like a clean server.
    if (typeof r?.refused === 'string') return { at, ...(typeof r.at === 'string' ? { ranAt: r.at } : {}), refused: r.refused, error: `the clean-up could not run: ${r.refused}` };
    if (status === 0 && Array.isArray(r?.removed)) return { at, ...(typeof r.at === 'string' ? { ranAt: r.at } : {}), removed: r.removed, freedGb: Math.round((r.freedBytes ?? 0) / 2 ** 30), ...(r.kept && typeof r.kept === 'object' ? { kept: r.kept } : {}) };
  } catch { /* named below */ }
  return { at, error: status === null ? 'no answer in time' : `unreadable answer, exit ${status}` };
}

/** What growing the disk gave in this shortage; nothing when it was not tried. */
function grownSaid(row: GrowRow | undefined, since: string): string {
  if (!row || Date.parse(row.at) < Date.parse(since)) return '';
  if (row.outcome === 'capped') return ` Its disk has ${row.volumeGb} GB, the most it may have.`;
  if (row.outcome === 'dearer') return ` Its disk was not grown: ${row.price}.`;
  if (row.outcome === 'error') return ` Growing its disk failed (${row.at}): ${row.error}.`;
  return ` Its disk was to grow at ${row.at}: ${row.outcome}${row.targetGb ? `, ${row.volumeGb} to ${row.targetGb} GB` : ''}${row.price ? ` (${row.price})` : ''}.`;
}

/** What is told about deleting: only what a receipt of this shortage shows. A receipt says nothing about free space: that is measured, or «not measured». */
function cleaned(clean: 0 | 1, s: Seen, tests: Record<string, unknown> | null | undefined): string {
  const pass = s.pass, ours = (at: unknown) => typeof at === 'string' && Date.parse(at) >= Date.parse(s.since);
  const stays = Object.entries(pass?.kept ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([why, n]) => `${n} ${why}`).join(', ');
  const work = pass?.refused ? `The clean-up there could not run${pass.ranAt ? ` (${pass.ranAt})` : ''} and deleted nothing: ${pass.refused}.`
    : !clean ? `Work folders: nothing was deleted, the clean-up is off for this server (${pass?.decision ?? 'host-room.yaml#clean=0'}).${pass?.removed?.length ? ` ${pass.removed.length} finished ones could go.` : ''}`
    : pass?.removed && ours(pass.ranAt) ? `The clean-up there (${pass.ranAt}) removed ${pass.removed.length} work folders.`
      : `The clean-up was started there and has no result since the shortage began${pass?.error ? `: ${pass.error}` : ''}.`;
  const n = typeof tests?.removed === 'number' && ours(tests.endedAt) ? ` Folders of finished tests: ${tests.removed} removed (${tests.endedAt}).` : '';
  return `${work}${n}${stays ? ` What stays, and why: ${stays}.` : ''}`;
}

/** The next step this server does not have yet, as a command. Each only lets a shipped rule act there; when all are on, the server is given no new work.
 *  A machine that is not a rented worker holds a person's work: its command only lists. */
export function nextCommand(p: RoomPolicy, h: HostFact, at: Date): string {
  const until = new Date(+at + 14 * 24 * 60 * MIN).toISOString(); // not-policy: a value set in haste ends by itself
  const add = (key: 'test_folders_host' | 'kept_work_host' | 'ended_run_state_host' | 'failed_copies_host' | 'leftover_copies_host' | 'grow_disk_host') =>
    `eln ops-value set 'host-room.yaml#${key}' '${[p[key], h.host].filter(Boolean).join(',')}' --by OP --why 'short of disk' --until ${until}`;
  if (rentedWorker(h)) {
    if (!testFoldersGoOn(p, h)) return add('test_folders_host');
    if (!keptWorkOn(p, h)) return add('kept_work_host');
    if (!endedRunStateOn(p, h)) return add('ended_run_state_host');
    if (!failedCopiesOn(p, h)) return add('failed_copies_host');
    if (!leftoverCopiesOn(p, h)) return add('leftover_copies_host');
    if (roomClass(h) === 'fixed' && !growsDiskOn(p, h)) return add('grow_disk_host');
    return `eln fleet park ${h.host} --reason 'short of disk'`;
  }
  return `ssh ${h.host} 'eln hand workspace gc --worktrees --json'`;
}

export const whatHelps = (p: RoomPolicy, h: HostFact, at: Date): string => ` What would help: ${nextCommand(p, h, at)} .`
  + (rentedWorker(h) ? '' : ' That command only lists: deleting anything there, or pruning its repository, needs the yes of its owner.');

export interface RoomDeps { hosts: readonly HostFact[]; /** HQ's store of saved work, and where a server keeps its own */ savedFrom?: Pick<BringFrom, 'store' | 'repo' | 'prefix' | 'from' | 'gitSsh' | 'url'>; /** servers the ledger has retired or removed */ left?: readonly HostFact[]; ssh: SshPort; ledger?: string; now: () => Date; policy: RoomPolicy; hqHost?: string | null; hold?: (ids: readonly unknown[], max: number) => Promise<HeldAtHq> }

const askPass = async (d: RoomDeps, host: string, at: Date, reading: RoomReading | undefined): Promise<NonNullable<Seen['pass']>> => {
  const h = d.hosts.find(f => f.host === host), said = cleanDecision(d.policy, host, h), clean = said.allowed ? 1 : 0;
  // Until a host is back above its line, so the pass ends no earlier than the hold does. The list is asked as before: a server whose install
  // does not know the argument yet still answers it.
  const below = clean && h && reading ? Math.ceil(actGb(h, reading.totalGb, d.policy) * d.policy.release_ratio) : null;
  const r = await d.ssh(host, passDoor(clean, d.hqHost ?? null, below, said.value), clean ? d.policy.probe_ms : d.policy.list_ms).catch(() => ({ status: null, stdout: '', stderr: '' }));
  const pass = passOf(r.stdout, r.status, at.toISOString());
  return { ...pass, ...(r.status !== 0 && /unknown option/i.test(r.stderr) ? { error: 'unknown option --allowed-by (older server)' } : {}), decision: said.value };
};

type Room = { at?: string; hosts: Record<string, Seen>; unmeasured: string[]; tests?: Record<string, TestFolderTurn>; screens?: Record<string, TestFolderTurn>; kept?: Record<string, KeptWorkTurn>; saved?: Record<string, SavedTurn> };
/** The list and the room step may write at the same time, each from its own process: read, change and replace are one turn under one lock.
 *  `change` answers what the file holds next, null = leave it. */
export function updateRoom(file: string, change: (now: Room | null) => Room | null): void {
  const release = acquireLockSync(`${file}.lock`, { breakDeadHolder: true, retryBusyMs: 5, maxTries: 1_200 });
  try {
    let now: Room | null = null;
    try { now = JSON.parse(readFileSync(file, 'utf8')) as Room; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const next = change(now);
    if (next) { writeFileSync(`${file}.${process.pid}`, JSON.stringify(next)); renameSync(`${file}.${process.pid}`, file); }
  } finally { release(); }
}

const measureLockOpts = (probeMs: number) => ({
  breakDeadHolder: true,
  staleMs: probeMs + 5_000,
  retryBusyMs: 25,
  maxTries: Math.ceil((probeMs + 5_000) / 25),
});

/** On a rented server more names count, and finished web builds go in the same pass. */
const askTests = (d: RoomDeps, host: string, at: Date, rented: boolean) => askGc(d, host, at, `--test-folders${rented ? ' --rented' : ''}`, 'test-folders-answer/1');
async function askGc(d: RoomDeps, host: string, at: Date, what: string, schema: string): Promise<TestFolderTurn> {
  const r = await d.ssh(host,
    `bash -lc "eln hand workspace gc ${what} --last --detach --json"`, d.policy.probe_ms).catch(() => ({ status: null, stdout: '' }));
  try {
    const a = JSON.parse(r.stdout.trim().split('\n').pop() ?? '');
    if (r.status === 0 && a.schema === schema) return { at: at.toISOString(), started: a.started, last: a.last };
  } catch { /* named below */ }
  return { at: at.toISOString(), error: r.status === null ? 'no answer in time' : `unreadable answer, exit ${r.status}` };
}

/** What could be cleaned on one short server: a slow read in its own process. A list cut short costs only itself. */
export async function roomList(root: string, d: RoomDeps) {
  const file = join(root, 'loop-agents/heal/room.json'), p = d.policy;
  const measureLockPath = `${file}.measure.lock`;
  if (process.env.ELANOUS_ROOM_WAIT_FOR_TICK === '1' && !existsSync(measureLockPath)) {
    const beforeMtime = existsSync(file) ? statSync(file).mtimeMs : 0;
    const deadline = Date.now() + 2_000;
    while (!existsSync(measureLockPath) && Date.now() < deadline) {
      if (existsSync(file) && statSync(file).mtimeMs > beforeMtime) break;
      await new Promise(r => setTimeout(r, 25)); // Give the concurrently started measurement time to acquire its lock.
    }
  }
  if (existsSync(measureLockPath)) {
    const waitLock = await acquireLockAsync(measureLockPath, measureLockOpts(p.probe_ms)).catch(() => null);
    waitLock?.release();
  }
  const at = d.now();
  if (!existsSync(file)) return { outcome: 'ok' as const, listed: null };
  const room = JSON.parse(readFileSync(file, 'utf8')) as { hosts: Record<string, Seen>; unmeasured: string[] };
  // The room step may write the same file while the list is read: only this server's turn and pass are laid into what stands there now.
  const save = (host: string, own: Pick<Seen, 'turn' | 'pass'>) => {
    updateRoom(file, now => { if (!now?.hosts[host]) return null; Object.assign(now.hosts[host]!, own); return now; });
  };
  const turn = (h: string): string => room.hosts[h]!.turn ?? room.hosts[h]!.pass?.at ?? '1970-01-01';
  // HQ's own folders belong to the seats that sit there: they are never swept from here.
  const host = Object.keys(room.hosts).filter(h => room.hosts[h]!.stage !== 'ok' && !room.unmeasured.includes(h) && !d.hosts.find(f => f.host === h)?.hq && !cleansOn(p, h, d.hosts)
    && +at - Date.parse(turn(h)) >= p.list_every_min * MIN).sort((a, b) => turn(a).localeCompare(turn(b)))[0];
  if (!host) return { outcome: 'ok' as const, listed: null };
  save(host, { turn: at.toISOString() }); // its turn is taken now, with or without an answer
  const pass = await askPass(d, host, at, room.hosts[host]!.reading);
  save(host, { pass });
  return { outcome: 'ok' as const, listed: host, ...(pass.error ? { why: pass.error } : {}) };
}

export async function roomTick(root: string, d: RoomDeps) {
  const dir = join(root, 'loop-agents/heal'), file = join(dir, 'room.json'), p = d.policy;
  mkdirSync(dir, { recursive: true });
  const measureLock = await acquireLockAsync(`${file}.measure.lock`, measureLockOpts(p.probe_ms)).catch(() => null);
  let tests: Record<string, TestFolderTurn> = {}, screens: Record<string, TestFolderTurn> = {}, kept: Record<string, KeptWorkTurn> = {}, saved: Record<string, SavedTurn> = {};
  let read: (RoomReading | null)[] = [];
  const hosts = d.hosts.filter(h => h.state === 'active' && h.health !== 'unhealthy' && (h.roles.length > 0 || h.hq));
  let at = d.now();
  const next: Record<string, Seen> = {}, unmeasured: string[] = [];
  const save = () => updateRoom(file, now => {
    // A list read meanwhile wrote its turn and pass: the newer ones stay.
    for (const [h, s] of Object.entries(next)) { const w = now?.hosts[h]; if (!cleansOn(p, h, hosts) && s.stage !== 'ok' && w) { s.turn = w.turn ?? s.turn; s.pass = w.pass ?? s.pass; } }
    return { at: at.toISOString(), hosts: next, unmeasured, ...(Object.keys(tests).length ? { tests } : {}), ...(Object.keys(screens).length ? { screens } : {}), ...(Object.keys(kept).length ? { kept } : {}), ...(Object.keys(saved).length ? { saved } : {}) };
  });
  try {
    let last: Record<string, Seen> = {};
    try { const was = JSON.parse(readFileSync(file, 'utf8')); last = was.hosts; tests = was.tests ?? {}; screens = was.screens ?? {}; kept = was.kept ?? {}; saved = was.saved ?? {}; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    // A server that ended is asked for nothing any more, and its last lines stood here for ever (01-01: 11 names nobody could reach).
    for (const lines of [tests, screens, kept]) for (const name of Object.keys(lines)) if (!d.hosts.some(h => h.host === name)) delete lines[name];
    read = await Promise.all(hosts.map(async h => { try { const r = await d.ssh(h.host, probe(p), p.probe_ms); return r.status === 0 ? parseRoom(r.stdout) : null; } catch { return null; } }));
    at = d.now();
    const holds = new Map<string, NonNullable<HostFact['roomHold']> | null>();
    /** One message to a person who can act, once a shortage: what was tried, what is free, and the one command that would help. An acknowledgement ends
     *  nothing (12-31: 36 were acknowledged in a day and none did anything); only a reading does, by closing the case. */
    const tell = (h: HostFact, s: Seen, id: string, r: RoomReading | null, why: string) => {
      const waited = +at - Date.parse(s.since);
      const cleans = s.stage !== 'stop' && (cleansOn(p, h.host, hosts) === 1 || testFoldersGoOn(p, h)); // its own clean-up names a folder first and removes it an hour later
      if (s.told || waited < (cleans ? Math.max(p.clean_try_min, p.ask_after_min) : p.ask_after_min) * MIN) return;
      const line = r ? Math.ceil(actGb(h, r.totalGb, p) * p.release_ratio) : null;
      mkdirSync(join(root, 'msg'), { recursive: true });
      const mail = openMsgStore(join(root, 'msg/messages.db'));
      try { appendOnce(mail, `host-room:told:${id}:${s.since}`, () => ({ from: 'HEAL', to: p.tell_to, intent: 'request', needsAck: true, refs: [`failure:${id}`, `host:${h.host}`],
        body: `${h.host} has been short of room since ${s.since}: ${why}. `
          + `Free space now: ${r ? `${r.freeGb.toFixed(1)} GB, measured ${at.toISOString()}` : 'not measured'}. ${cleaned(cleansOn(p, h.host, hosts), s, tests[h.host]?.last)}${grownSaid(growRows(root).get(h.host), s.since)}`
          + `${r?.leftovers.length ? ` ${r.leftovers.length} old check folders could go.` : ''}${whatHelps(p, h, at)} This ends with a reading ${line ? `above ${line} GB` : 'above the line'}, not with an acknowledgement. Record: ${file}.` })); }
      finally { mail.close(); }
      s.told = at.toISOString();
    };
    hosts.forEach((h, i) => {
      const was = last[h.host], r = read[i];
      if (!r) { // unknown is not «fine»: a case stays open, an old hold runs out, and who may act is still told
        unmeasured.push(h.host);
        if (!was) return;
        next[h.host] = was;
        const open = was.stage === 'ok' ? undefined : failures(root).find(f => f.closed === undefined && f.by === ROOM_BY && f.ref === h.host);
        if (open) tell(h, was, open.id, null, 'the server did not answer');
        return;
      }
      const { stage, why } = roomStage(r, h, p, was?.stage), cases = failures(root).filter(f => f.closed === undefined && f.by === ROOM_BY && f.ref === h.host);
      if (stage === 'ok') {
        for (const c of cases) recordHealResult(root, c.id, +at, `host ready ${h.host} room ${Math.round(r.freeGb)} GB free at ${at.toISOString()}`, '', c.count, c.observationRevision ?? 0);
        if (h.roomHold) holds.set(h.host, null);
        return;
      }
      const since = was && was.stage !== 'ok' ? was.since : at.toISOString();
      const same = was && was.stage !== 'ok' ? was : undefined;
      const seen: Seen = { stage, since, told: same?.told, reading: r, pass: was?.pass, turn: was?.turn };
      const id = recordFailure('Host is short of room', { kind: 'disk', ref: h.host, by: ROOM_BY, evidence: JSON.stringify({ stage, why }) }, root, +at, 'observe');
      // HQ keeps the work that only it can do; its own load rules decide the rest.
      const stops = h.hq || stage === 'act' ? [] : stage === 'less' ? p.less_stops : [...ROUTE_PURPOSES];
      if (stops.length && (h.roomHold?.stage !== stage || Date.parse(h.roomHold.until) - +at < p.hold_min * MIN / 2)) holds.set(h.host, { stage, stops, until: new Date(+at + p.hold_min * MIN).toISOString(), why });
      if (!stops.length && h.roomHold) holds.set(h.host, null);
      tell(h, seen, id, r, why);
      next[h.host] = seen;
    });
    // A server that ended leaves its case behind, and nothing would ever close it (12-31: 71 of 79 open ones). HEAL closes its other failures; the cases of
    // room are this pass's own. A few each time: every one writes the inbox. A name the ledger does not know is no server that ended.
    const gone = new Map((d.left ?? []).map(h => [h.host, h.state]));
    if (gone.size) for (const c of failures(root).filter(f => f.closed === undefined && f.by === ROOM_BY && gone.has(f.ref ?? '')).slice(0, GONE_A_PASS))
      recordHealResult(root, c.id, +at, `server gone: ${c.ref} is ${gone.get(c.ref!)} in the world ledger`, '', c.count, c.observationRevision ?? 0);
    if (holds.size) recordWorldEventsWith(d.ledger ?? resourceLedgerPath(), events => foldWorld(events, at).actors.flatMap(a => {
      const name = a.host ?? a.id.replace(/^(host|vm):/u, '');
      if ((a.kind !== 'host' && a.kind !== 'vm') || !holds.has(name)) return [];
      const roomHold = holds.get(name)!;
      return roomHold || a.meta.roomHold ? [{ event: 'world-actor' as const, at: at.toISOString(), by: 'loop:heal/room', actor: { id: a.id, kind: a.kind, mode: 'owner' as const, host: name, meta: { roomHold } } }] : [];
    }));
    save();
  } finally {
    measureLock?.release();
  }
  // Preview-only hosts use the separate rotating list; never wait for that slow read in the measurement tick.
  // HQ's own folders belong to the seats that sit there and are never swept from here.
  const short = Object.keys(next).filter(h => next[h]!.stage !== 'ok' && !unmeasured.includes(h) && !hosts.find(f => f.host === h)?.hq && cleansOn(p, h, hosts));
  await Promise.all(short.map(async h => { next[h]!.pass = await askPass(d, h, at, next[h]!.reading); }));
  save();
  // Folders finished tests left go by the clock, and on a short server as often as the list is read. Started there and collected the next time, never waited for.
  if (p.test_folders_host) {
    const due = hosts.filter((h, i) => read[i] && testFoldersGoOn(p, h)
      && +at - Date.parse(tests[h.host]?.at ?? '1970-01-01') >= ((next[h.host]?.stage ?? 'ok') === 'ok' ? p.test_folders_every_min : Math.min(p.test_folders_every_min, p.list_every_min)) * MIN);
    await Promise.all(due.map(async h => { tests[h.host] = await askTests(d, h.host, at, rentedWorker(h)); }));
    if (due.length) save();
  }
  // Old web builds of our own machines, where the value names them. Not `hosts`: one without a role keeps its old screens all the same.
  const oldScreens = d.hosts.filter(h => oldScreensGoOn(p, h) && +at - Date.parse(screens[h.host]?.at ?? '1970-01-01') >= p.test_folders_every_min * MIN);
  await Promise.all(oldScreens.map(async h => { screens[h.host] = await askGc(d, h.host, at, `--page-builds --allowed-by ${oldScreensYes(h.host)}`, 'page-builds-answer/1'); }));
  if (oldScreens.length) save();
  // HQ asks every rented server for the saved work it lacks, the one asked longest ago first, and stops when this pass has given it its time.
  const from = d.savedFrom && p.saved_work_commits && p.saved_work_mb && p.saved_work_sec
    ? { ...d.savedFrom, ssh: d.ssh, askMs: p.probe_ms, limits: { commits: p.saved_work_commits, mb: p.saved_work_mb, ms: p.saved_work_sec * 1000 } } : null;
  if (from && p.saved_work_every_min) {
    const asked = (h: string) => Date.parse(saved[h]?.at ?? '1970-01-01'), since = +d.now();
    // A server that ended is not asked again, and its last figure would stand for ever.
    // Not `hosts`: a server set aside or without a role is not measured for room, and may hold work all the same.
    const all = d.hosts.filter(h => h.state === 'active' && savedWorkOn(h));
    for (const name of Object.keys(saved)) if (!all.some(h => h.host === name)) delete saved[name];
    for (const h of all.filter(x => +at - asked(x.host) >= p.saved_work_every_min! * MIN).sort((a, b) => asked(a.host) - asked(b.host))) {
      if (+d.now() - since > p.saved_work_sec! * 1000) break;
      saved[h.host] = await savedWorkTurn({ ...from, host: h.host, at: d.now() }).catch((e: unknown): SavedTurn => ({ at: d.now().toISOString(), error: e instanceof Error ? e.message.slice(0, 200) : String(e) }));
      save();
    }
  }
  // Finished folders wait for a commit that HQ mostly has. One server after the other: HQ's repository answers for each commit.
  for (const h of p.kept_work_host && p.kept_work_every_min && p.kept_work_names ? hosts.filter((x, i) => read[i] && keptWorkOn(p, x)) : []) {
    if (+at - Date.parse(kept[h.host]?.at ?? '1970-01-01') < p.kept_work_every_min! * MIN) continue;
    kept[h.host] = await keptWorkTurn({ host: h.host, ssh: d.ssh, at, ms: p.probe_ms, max: p.kept_work_names!, ...(d.hold ? { hold: d.hold } : {}),
      ...(from && savedWorkOn(h) ? { bring: (ids: readonly string[]) => bringSaved({ ...from, host: h.host }, ids.map(id => ({ id, name: `left-${id.slice(0, 12)}`, at: 0 }))) } : {}) });
    save();
  }
  const errors = hosts.length > 0 && unmeasured.length === hosts.length ? 'no working host answered the room check' : null;
  return { outcome: errors ? 'fail' : 'ok', ...(errors ? { why: errors } : {}), short: Object.entries(next).map(([h, s]) => `${h}:${s.stage}`), unmeasured };
}

/** HQ is this machine: no ssh to itself. */
const here = (script: string, timeout: number) => { const startMs = Date.now(), r = spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout }); return { status: r.status, stdout: r.stdout ?? '', stderr: '', startMs, endMs: Date.now() }; };

/** The store and the names that HQ's own pull uses. */
function savedFrom(): RoomDeps['savedFrom'] {
  const c = loadSpotCheckpointPolicy(join(policiesDir(), 'spot-checkpoint.yaml'));
  return { store: hostPathAbsolute(c.hq.store), repo: hostPath('repo').replace(/^~\//u, ''), prefix: c.hq.fetchRefPrefix, from: c.capsule.refPrefix, gitSsh: c.hq.gitSsh };
}
/** The hourly line, from the record of the last passes. */
export function savedWorkSaid(root: string, now: Date): string {
  let saved: Room['saved'];
  try { saved = (JSON.parse(readFileSync(join(root, 'loop-agents/heal/room.json'), 'utf8')) as Room).saved; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  return savedWorkLine(saved ?? {}, now);
}

if (startedHere(import.meta) && process.argv.includes('--saved')) console.log(savedWorkSaid(effectiveInstanceRoot(), new Date()));
else if (startedHere(import.meta)) {
  const facts = resourceFacts({ fresh: true }), hosts = facts.hosts, hq = new Set(hosts.filter(h => h.hq).map(h => h.host));
  const ssh: SshPort = async (host, script, ms) => hq.has(host) ? here(script, ms) : liveSsh(host, script, ms);
  // No top-level await: the bundle loads this file with require().
  void (process.argv.includes('--list') ? roomList : roomTick)(effectiveInstanceRoot(), { hosts, left: facts.retiredHosts, ssh, now: () => new Date(), policy: loadRoomPolicy(), savedFrom: savedFrom(), hqHost: declaredHqHost() }).then(r => console.log(JSON.stringify(r)));
}
