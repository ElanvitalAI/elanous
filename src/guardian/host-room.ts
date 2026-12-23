// HOST-ROOM-HEALS: WATCH measures a server's disk and swap · HEAL takes in one case, lists what could go, sends new work elsewhere
// while it is short, measures again every pass and gives the server its work back. While `clean`
// is 0 it deletes nothing: the list goes to a person.
// 세 얼굴: 관측 = <state>/loop-agents/heal/room.json · 판단 근거 = graphs/policies/host-room.yaml · 수복과 인계 = the inbox case and
//   the world row's `roomHold` (only the one this file wrote is ever lifted here).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { declaredHqHost } from '../hq/declaration.js';
import { failures, recordFailure, recordHealResult } from '../kit/failure-inbox/index.js';
import { liveSsh, type SshPort } from '../kit/host-readiness/live.js';
import { policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import { DISK_FREE_KB, MEM_AVAIL_KB, WORK_DIRS } from '../kit/resource-facts/capacity.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { isRoutePurpose, ROUTE_PURPOSES } from '../kit/resource-facts/route.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { appendOnce } from '../msg/append-once.js';
import { openMsgStore } from '../msg/msg-store.js';
import { recordWorldEventsWith, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';

export const ROOM_BY = 'WATCH-ROOM';
const STAGES = ['ok', 'act', 'less', 'stop'] as const;
export type RoomStage = typeof STAGES[number];
type Line = { act_gb: number; less_gb: number; stop_gb: number };
export interface RoomPolicy { classes: Record<'local' | 'fixed' | 'spot', Line>; small_disk_share: number; release_ratio: number;
  swap: { act_ratio: number; less_free_gb: number }; less_stops: string[]; hold_min: number; ask_after_min: number; leftover_after_h: number; probe_ms: number;
  /** 0 = ask what the finished-folder pass would remove · 1 = start that pass */ clean: 0 | 1;
  /** while clean is 0: the one host the pass starts on anyway · '' = none */ clean_host: string; list_every_min: number; list_ms: number;
  /** where folders left by finished tests are removed: '' = nowhere · one host · '*' = every cloud server that stays */ test_folders_host: string; test_folders_every_min: number }
/** The last time a host was asked, and the result of the pass before that one. */
export interface TestFolderTurn { at: string; started?: boolean; last?: Record<string, unknown> | null; error?: string }
export interface RoomReading { freeGb: number; totalGb: number; ramGb: number; swapGb: number; availGb: number; leftovers: string[]; biggest: string[] }
interface Seen { stage: RoomStage; since: string; asked?: boolean; reading?: RoomReading;
  /** when its list was last asked for, with or without an answer: whose turn it is. `pass.at` is the time of the result it stands with. */ turn?: string;
  /** the finished-folder pass on that host: what it would remove (clean 0) or its last finished run (clean 1) */
  pass?: { at: string; /** when the run the numbers come from ran: a server answers with its previous one while the new one starts */ ranAt?: string;
    removed?: string[]; freedGb?: number; error?: string } }
const MIN = 60_000; // not-policy: a minute in ms

export function loadRoomPolicy(stateRoot?: string): RoomPolicy {
  const p = parse(withOpsValuesText('host-room.yaml', readFileSync(join(policiesDir(), 'host-room.yaml'), 'utf8'), { stateRoot })) as RoomPolicy;
  const numbers = [p.small_disk_share, p.release_ratio, p.swap?.act_ratio, p.swap?.less_free_gb, p.hold_min, p.ask_after_min, p.leftover_after_h, p.probe_ms, p.list_every_min, p.list_ms, p.test_folders_every_min,
    ...(['local', 'fixed', 'spot'] as const).flatMap(k => [p.classes?.[k]?.act_gb, p.classes?.[k]?.less_gb, p.classes?.[k]?.stop_gb])];
  if (!numbers.every(n => Number.isFinite(n) && n > 0) || (p.clean !== 0 && p.clean !== 1) || typeof p.clean_host !== 'string' || typeof p.test_folders_host !== 'string' || !Array.isArray(p.less_stops) || !p.less_stops.every(isRoutePurpose)) throw Error('host-room.yaml: every number must be positive, clean 0 or 1, and less_stops must name work kinds');
  for (const [k, c] of Object.entries(p.classes)) if (!(c.stop_gb <= c.less_gb && c.less_gb <= c.act_gb)) throw Error(`host-room.yaml: ${k} needs stop_gb <= less_gb <= act_gb`);
  return p;
}

/** What a server's disk is measured against. `paid` says how it is billed, not what it is: a cloud server marked `billing:owned` reads as unpaid. */
type Classed = Pick<HostFact, 'paid' | 'preemptible' | 'tags'>;
export const roomClass = (h: Classed): keyof RoomPolicy['classes'] =>
  h.preemptible ? 'spot' : h.paid || h.tags?.some(t => t.startsWith('cloud:')) ? 'fixed' : 'local';

/** Pure: under this much free disk a host is short. */
const actGb = (h: Classed, totalGb: number, p: RoomPolicy): number => Math.min(p.classes[roomClass(h)].act_gb, totalGb * p.small_disk_share);
const cleansOn = (p: RoomPolicy, host: string): 0 | 1 => p.clean || (p.clean_host !== '' && p.clean_host === host) ? 1 : 0;

/** Pure: how short of room a host is. A small disk moves only the act line: a job needs the same room on a small disk as on a large one. A stage it is already in ends only `release_ratio` past its line. */
export function roomStage(r: RoomReading, h: Classed, p: RoomPolicy, was: RoomStage = 'ok'): { stage: RoomStage; why: string } {
  const c = p.classes[roomClass(h)], act = actGb(h, r.totalGb, p);
  const line: Record<Exclude<RoomStage, 'ok'>, number> = { act, less: c.less_gb, stop: c.stop_gb };
  const inside = (s: Exclude<RoomStage, 'ok'>) => STAGES.indexOf(was) >= STAGES.indexOf(s);
  const disk = (['stop', 'less', 'act'] as const).find(s => r.freeGb < line[s] * (inside(s) ? p.release_ratio : 1)) ?? 'ok';
  const share = r.ramGb > 0 ? r.swapGb / r.ramGb : 0;
  const swapping = share >= p.swap.act_ratio / (inside('act') ? p.release_ratio : 1);
  const swap: RoomStage = !swapping ? 'ok' : r.availGb < p.swap.less_free_gb * (inside('less') ? p.release_ratio : 1) ? 'less' : 'act';
  const stage = STAGES[Math.max(STAGES.indexOf(disk), STAGES.indexOf(swap))]!;
  const why = [disk !== 'ok' && `disk ${Math.round(r.freeGb)} GB free, line ${Math.round(line[disk])}`,
    swap !== 'ok' && `swap ${Math.round(r.swapGb)} GB of ${Math.round(r.ramGb)} GB memory, ${Math.round(r.availGb)} GB free`].filter(Boolean).join(' · ');
  return { stage, why };
}

/** The size of the same disk DISK_FREE_KB reads: the work folder with the least room. 12-23: / had 104 GB while /data had none. */
const SMALLEST_KB = `for d in ${WORK_DIRS.map(d => `"$HOME${d}"`).join(' ')}; do [ -e "$d" ] && df -Pk "$d" 2>/dev/null | awk 'NR==2 {print $4, $2}'; done | sort -n | awk 'NR==1 {print $2}'`;

/** `vm.swapusage` prints the used amount with its own unit: 512.00K, 48128.00M or 47.00G. An unknown one prints nothing, so the host reads as unmeasured. */
const SWAP_USED_KB = `awk '{u=substr($6,length($6)); m=u=="K"?1:u=="M"?1024:u=="G"?1048576:0; if (m) printf "SWAP %d\\n", $6*m}'`;

/** Read-only. Program names only: a command line can hold a secret. */
const probe = (p: RoomPolicy): string => `echo "FREE $(${DISK_FREE_KB})"; echo "AVAIL $(${MEM_AVAIL_KB})"
echo "TOTAL $(${SMALLEST_KB})"
if [ -r /proc/meminfo ]; then awk '/^MemTotal:/{print "RAM",$2} /^SwapTotal:/{t=$2} /^SwapFree:/{print "SWAP",t-$2}' /proc/meminfo
else echo "RAM $(( $(sysctl -n hw.memsize) / 1024 ))"; sysctl -n vm.swapusage | ${SWAP_USED_KB}; fi
find /var/tmp/ -maxdepth 1 -type d -name 'elanous-gate-remote-*' -mmin +${Math.round(p.leftover_after_h * 60)} 2>/dev/null | sed 's/^/OLD /'
ps -axo rss=,comm= | sort -rn | head -5 | awk '{n=$1; $1=""; printf "BIG %.1f GB%s\\n", n/1048576, $0}'`;

export function parseRoom(out: string): RoomReading | null {
  const rows = out.split('\n').map(l => l.trim()), gb = (k: string) => { const v = rows.find(l => l.startsWith(k + ' '))?.slice(k.length + 1).trim(); return v && /^\d+$/.test(v) ? Number(v) / 2 ** 20 : NaN; };
  const r = { freeGb: gb('FREE'), totalGb: gb('TOTAL'), ramGb: gb('RAM'), swapGb: gb('SWAP'), availGb: gb('AVAIL') };
  const list = (k: string) => rows.filter(l => l.startsWith(k + ' ')).map(l => l.slice(k.length + 1));
  return Object.values(r).every(Number.isFinite) ? { ...r, leftovers: list('OLD'), biggest: list('BIG') } : null;
}

/** The door every hand-folder pass goes through. `--last --detach` starts the pass there and answers with its last receipt; bare = a dry run. */
const passDoor = (clean: 0 | 1, hqHost: string | null, belowGb: number | null): string =>
  `bash -lc "eln hand workspace gc --worktrees --json${clean ? ' --last --detach' : ''}${hqHost && /^[a-z0-9][a-z0-9.-]*$/iu.test(hqHost) ? ` --hq-host ${hqHost}` : ''}${belowGb ? ` --fleet-below-gb ${belowGb}` : ''}"`;
function passOf(out: string, status: number | null, at: string): NonNullable<Seen['pass']> {
  try {
    const a = JSON.parse(out.trim().split('\n').pop() ?? ''), r = a.schema === 'hand-wt-age-answer/1' ? a.last : a;
    if (status === 0 && a.schema === 'hand-wt-age-answer/1' && r === null) return { at };
    if (status === 0 && Array.isArray(r?.removed)) return { at, ...(typeof r.at === 'string' ? { ranAt: r.at } : {}), removed: r.removed, freedGb: Math.round((r.freedBytes ?? 0) / 2 ** 30) };
  } catch { /* named below */ }
  return { at, error: status === null ? 'no answer in time' : `unreadable answer, exit ${status}` };
}

/** What the person is told about deleting: only what a receipt shows. */
const cleaned = (clean: 0 | 1, pass: Seen['pass']): string => !clean ? 'Nothing was deleted.'
  : pass?.removed ? `The last finished clean-up there${pass.ranAt ? ` (${pass.ranAt})` : ''} removed ${pass.removed.length} work folders (${pass.freedGb} GB).`
    : `Clean-up was started there and its result is not known${pass?.error ? `: ${pass.error}` : ' yet'}.`;

export interface RoomDeps { hosts: readonly HostFact[]; ssh: SshPort; ledger?: string; now: () => Date; policy: RoomPolicy; hqHost?: string | null }

const askPass = async (d: RoomDeps, host: string, at: Date, reading: RoomReading | undefined): Promise<NonNullable<Seen['pass']>> => {
  const clean = cleansOn(d.policy, host), h = d.hosts.find(f => f.host === host);
  // Until a host is back above its line, so the pass ends no earlier than the hold does. The list is asked as before: a server whose install
  // does not know the argument yet still answers it.
  const below = clean && h && reading ? Math.ceil(actGb(h, reading.totalGb, d.policy) * d.policy.release_ratio) : null;
  const r = await d.ssh(host, passDoor(clean, d.hqHost ?? null, below), clean ? d.policy.probe_ms : d.policy.list_ms).catch(() => ({ status: null, stdout: '' }));
  return passOf(r.stdout, r.status, at.toISOString());
};

async function askTests(d: RoomDeps, host: string, at: Date): Promise<TestFolderTurn> {
  const r = await d.ssh(host,
    'bash -lc "eln hand workspace gc --test-folders --last --detach --json"', d.policy.probe_ms).catch(() => ({ status: null, stdout: '' }));
  try {
    const a = JSON.parse(r.stdout.trim().split('\n').pop() ?? '');
    if (r.status === 0 && a.schema === 'test-folders-answer/1') return { at: at.toISOString(), started: a.started, last: a.last };
  } catch { /* named below */ }
  return { at: at.toISOString(), error: r.status === null ? 'no answer in time' : `unreadable answer, exit ${r.status}` };
}

/** What could be cleaned on one short server: a slow read (68 s on a full one), so the last step of a run. On 12-23 it stood inside the
 *  room step and pushed five runs past that step's 180 s; the host check behind it never started. A list cut short costs only itself. */
export async function roomList(root: string, d: RoomDeps) {
  const file = join(root, 'loop-agents/heal/room.json'), p = d.policy, at = d.now();
  if (p.clean || !existsSync(file)) return { outcome: 'ok' as const, listed: null };
  const room = JSON.parse(readFileSync(file, 'utf8')) as { hosts: Record<string, Seen>; unmeasured: string[] };
  const save = () => { writeFileSync(file + '.tmp', JSON.stringify(room)); renameSync(file + '.tmp', file); };
  const turn = (h: string): string => room.hosts[h]!.turn ?? room.hosts[h]!.pass?.at ?? '1970-01-01';
  // HQ's own folders belong to the seats that sit there: they are never swept from here.
  const host = Object.keys(room.hosts).filter(h => room.hosts[h]!.stage !== 'ok' && !room.unmeasured.includes(h) && !d.hosts.find(f => f.host === h)?.hq && !cleansOn(p, h)
    && +at - Date.parse(turn(h)) >= p.list_every_min * MIN).sort((a, b) => turn(a).localeCompare(turn(b)))[0];
  if (!host) return { outcome: 'ok' as const, listed: null };
  room.hosts[host]!.turn = at.toISOString(); // its turn is taken now, with or without an answer
  save();
  room.hosts[host]!.pass = await askPass(d, host, at, room.hosts[host]!.reading);
  save();
  return { outcome: 'ok' as const, listed: host, ...(room.hosts[host]!.pass!.error ? { why: room.hosts[host]!.pass!.error } : {}) };
}

export async function roomTick(root: string, d: RoomDeps) {
  const dir = join(root, 'loop-agents/heal'), file = join(dir, 'room.json'), p = d.policy;
  mkdirSync(dir, { recursive: true });
  let last: Record<string, Seen> = {}, tests: Record<string, TestFolderTurn> = {};
  try { const was = JSON.parse(readFileSync(file, 'utf8')); last = was.hosts; tests = was.tests ?? {}; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const hosts = d.hosts.filter(h => h.state === 'active' && h.health !== 'unhealthy' && (h.roles.length > 0 || h.hq));
  const read = await Promise.all(hosts.map(async h => { try { const r = await d.ssh(h.host, probe(p), p.probe_ms); return r.status === 0 ? parseRoom(r.stdout) : null; } catch { return null; } }));
  const at = d.now(), next: Record<string, Seen> = {}, unmeasured: string[] = [], holds = new Map<string, NonNullable<HostFact['roomHold']> | null>();
  hosts.forEach((h, i) => {
    const was = last[h.host], r = read[i];
    if (!r) { unmeasured.push(h.host); if (was) next[h.host] = was; return; } // unknown is not «fine»: a case stays open and an old hold runs out
    const { stage, why } = roomStage(r, h, p, was?.stage), cases = failures(root).filter(f => f.closed === undefined && f.by === ROOM_BY && f.ref === h.host);
    if (stage === 'ok') {
      for (const c of cases) recordHealResult(root, c.id, +at, `host ready ${h.host} room ${Math.round(r.freeGb)} GB free at ${at.toISOString()}`, '', c.count, c.observationRevision ?? 0);
      if (h.roomHold) holds.set(h.host, null);
      return;
    }
    const since = was && was.stage !== 'ok' ? was.since : at.toISOString();
    const seen: Seen = { stage, since, asked: was?.asked, reading: r, pass: was?.pass, turn: was?.turn };
    const id = recordFailure('Host is short of room', { kind: 'disk', ref: h.host, by: ROOM_BY, evidence: JSON.stringify({ stage, why }) }, root, +at, 'observe');
    // HQ keeps the work that only it can do; its own load rules decide the rest.
    const stops = h.hq || stage === 'act' ? [] : stage === 'less' ? p.less_stops : [...ROUTE_PURPOSES];
    if (stops.length && (h.roomHold?.stage !== stage || Date.parse(h.roomHold.until) - +at < p.hold_min * MIN / 2)) holds.set(h.host, { stage, stops, until: new Date(+at + p.hold_min * MIN).toISOString(), why });
    if (!stops.length && h.roomHold) holds.set(h.host, null);
    if (!seen.asked && +at - Date.parse(since) >= p.ask_after_min * MIN) {
      mkdirSync(join(root, 'msg'), { recursive: true });
      const mail = openMsgStore(join(root, 'msg/messages.db'));
      try { appendOnce(mail, `host-room:${id}`, () => ({ from: 'HEAL', to: 'OP', intent: 'request', refs: [`failure:${id}`],
        body: `${h.host} has been short of room since ${since}: ${why}. ${cleaned(cleansOn(p, h.host), seen.pass)} ${seen.pass?.removed && !cleansOn(p, h.host) ? `${seen.pass.removed.length} finished work folders and ` : ''}${r.leftovers.length} old check folders could go, and the largest programs are ${r.biggest.slice(0, 3).join(', ')}. The full list is in ${file}. Deleting needs a yes.` })); }
      finally { mail.close(); }
      seen.asked = true;
    }
    next[h.host] = seen;
  });
  if (holds.size) recordWorldEventsWith(d.ledger ?? resourceLedgerPath(), events => foldWorld(events, at).actors.flatMap(a => {
    const name = a.host ?? a.id.replace(/^(host|vm):/u, '');
    if ((a.kind !== 'host' && a.kind !== 'vm') || !holds.has(name)) return [];
    const roomHold = holds.get(name)!;
    return roomHold || a.meta.roomHold ? [{ event: 'world-actor' as const, at: at.toISOString(), by: 'loop:heal/room', actor: { id: a.id, kind: a.kind, mode: 'owner' as const, host: name, meta: { roomHold } } }] : [];
  }));
  const save = () => {
    writeFileSync(file + '.tmp', JSON.stringify({ at: at.toISOString(), hosts: next, unmeasured, ...(Object.keys(tests).length ? { tests } : {}) }));
    renameSync(file + '.tmp', file);
  };
  save();
  // HQ's own folders belong to the seats that sit there: they are never swept from here.
  if (p.clean || p.clean_host) {
    const short = Object.keys(next).filter(h => cleansOn(p, h) && next[h]!.stage !== 'ok' && !unmeasured.includes(h) && !hosts.find(f => f.host === h)?.hq);
    await Promise.all(short.map(async h => { next[h]!.pass = await askPass(d, h, at, next[h]!.reading); }));
    save();
  }
  // Folders finished tests left go by the clock, not by need. Started there and collected the next time, never waited for.
  if (p.test_folders_host) {
    const due = hosts.filter((h, i) => read[i] && !h.hq && roomClass(h) === 'fixed' && (p.test_folders_host === '*' || p.test_folders_host === h.host)
      && +at - Date.parse(tests[h.host]?.at ?? '1970-01-01') >= p.test_folders_every_min * MIN);
    await Promise.all(due.map(async h => { tests[h.host] = await askTests(d, h.host, at); }));
    if (due.length) save();
  }
  const errors = hosts.length > 0 && unmeasured.length === hosts.length ? 'no working host answered the room check' : null;
  return { outcome: errors ? 'fail' : 'ok', ...(errors ? { why: errors } : {}), short: Object.entries(next).map(([h, s]) => `${h}:${s.stage}`), unmeasured };
}

/** HQ is this machine: no ssh to itself. */
const here = (script: string, timeout: number) => { const startMs = Date.now(), r = spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout }); return { status: r.status, stdout: r.stdout ?? '', stderr: '', startMs, endMs: Date.now() }; };

if (import.meta.main) {
  const hosts = resourceFacts({ fresh: true }).hosts, hq = new Set(hosts.filter(h => h.hq).map(h => h.host));
  const ssh: SshPort = async (host, script, ms) => hq.has(host) ? here(script, ms) : liveSsh(host, script, ms);
  console.log(JSON.stringify(await (process.argv.includes('--list') ? roomList : roomTick)(effectiveInstanceRoot(), { hosts, ssh, now: () => new Date(), policy: loadRoomPolicy(), hqHost: declaredHqHost() })));
}
