// SPOT-WORK-CHECKPOINT-TO-HQ (0.4.12 P0 · owner GUARDIAN) — the HQ half: pull · store · resume.
//
// S: the spot capsule names its in-flight work as local refs (src/worker/spot-checkpoint.ts) — nothing leaves the spot by itself.
// C: a spot holds no credential, so the only door that works without one is HQ's: HQ's ssh alias to the spot (the same door
//    SPOT-SHIP-VIA-HQ fetches through) and HQ's ssh alias to the next host.
// Q: how does HQ keep that work and hand it to the next host when the spot is taken back?
// A: pull — every `hq.every_min` for each host that runs a placed preemptible batch (every tick for a host with a going-away fact),
//    `git fetch <host>:<fleet repo> +<capsule.ref_prefix>*:<hq.fetch_ref_prefix><host>/*` into the bare store (host layout · objects
//    borrowed from the HQ checkout) and record the newest checkpoint per goal in checkpoints.json. Resume — when the conductor places a
//    goal again after a host fault (cls infra) and the store holds a checkpoint of it from another host, HQ pushes that commit into the
//    next host's fleet checkout (`hq.resume_ref_prefix<goal>`) and the goal text starts with `hq.resume_preface`.
//    Push vs pull: a spot → HQ push needs an HQ credential ON the spot (forbidden); HQ → spot fetch needs nothing on the spot.
// 세 얼굴: 관측 = checkpoints.json (hosts: last pull · goals: newest checkpoint) ⊕ conductor events checkpoint · checkpoint-notice ·
//          checkpoint-pull-failed · resume-seeded · resume-seed-failed / 판단 근거 = the ledger's placed preemptible batches ⊕ the
//          going-away facts ⊕ the checkpoint commit message (reason ⊕ base) / 수복과 인계 = a failed pull is retried next tick · a failed
//          seed places the goal from main as before.
import { copyDue, copyHosts, leftNames, noteCopy, type CopyLine, type LeftFile, type MissionCopies } from './mission-copy.js';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOTE_SUFFIX, noteForNextBody, readHandoverNote, type HandoverNote } from '../../worker/handover-note.js';
import { parseCheckpointMessage, type SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';

export interface CheckpointRow {
  readonly branch?: string; readonly step?: string;
  readonly host: string; readonly goal: string; readonly ref: string; readonly head: string;
  readonly base: string | null; readonly reason: string | null; readonly at: string;
  /** what the body knew at this save (worker/handover-note.ts) */
  readonly note?: HandoverNote;
}
/** the `host` of a row whose commit HQ fetched itself */
export const AT_HQ = 'hq';
export interface CheckpointState {
  safety?: ReturnType<typeof import('../../worker/spot-park.js').spotSafety> & { lost_work: number; missing: string[] };
  /** `failed` pulls in a row since `since` · `stuck` = the page of runs names it now · `told` = the guardian has the letter about it */
  hosts: Record<string, { pulledAt: string; ok: boolean; refs?: number; why?: string; failed?: number; since?: string; told?: boolean; stuck?: boolean }>;
  goals: Record<string, CheckpointRow>;
  missionCopies?: MissionCopies;
}
export const emptyCheckpointState = (): CheckpointState => ({ hosts: {}, goals: {} });

export interface PulledRef { readonly goal: string; readonly head: string; readonly base: string | null; readonly reason: string | null; readonly note?: HandoverNote }
export interface CheckpointPorts {
  /** fetch every checkpoint ref of one host into the store · the refs now there for that host */
  fetchCheckpoints(host: string): { ok: true; refs: readonly PulledRef[] } | { ok: false; detail: string };
  /** the host has a going-away fact now (guardian-spot-watch) */
  goingAway(host: string): boolean;
  /** a mission on this host may lose its server: HQ asks the host for a snapshot of its folder before the pull */
  savesMission?(host: string): boolean;
  /** what each snapshot cost · null = the host did not do it */
  saveMissions?(host: string, bodies: readonly { readonly batch: string; readonly goal: string }[]): { readonly copies: readonly CopyLine[]; readonly left: readonly LeftFile[]; readonly late?: boolean } | null;
  /** wall clock ms (the tick budget) */
  clock?(): number;
}
/** the slice of the conductor ledger the pull reads (never written here) */
export interface LedgerView {
  readonly batches: Record<string, { readonly host: string; readonly state: string; readonly ship?: boolean; readonly executionPath?: string; readonly goals: readonly string[]; readonly lostAt?: string }>;
  readonly goals: Record<string, { readonly status: string; readonly host?: string; readonly batch?: string; readonly summary?: string }>;
}
export interface PullEvent { readonly kind: string; readonly [k: string]: unknown }

const minutesSince = (now: Date, iso: string | undefined): number => (iso ? (now.getTime() - Date.parse(iso)) / 60_000 : Infinity);

/** CAPSULE-HANDOVER-EDGES: a subagent or child harness body names its work in checkpoint refs on every host, so HQ keeps a copy from every
 *  host — a fixed host nobody may take back can still die. */
export const keepsCheckpoint = (b: { readonly ship?: boolean; readonly executionPath?: string }): boolean =>
  b.ship === true || b.executionPath === 'subagent' || b.executionPath === 'capsule';

/** The hosts to pull now: each host of a placed batch whose bodies keep checkpoints — or one the conductor lost less than `after_lost_min` ago (a host
 *  that answers again still hands over its last checkpoint) — due by `every_min` (`notice_every_min` under a going-away fact). */
export function hostsDue(l: LedgerView, s: CheckpointState, p: SpotCheckpointPolicy['hq'], now: Date, ports: Pick<CheckpointPorts, 'goingAway' | 'savesMission'>): string[] {
  const live = (b: LedgerView['batches'][string]): boolean => (keepsCheckpoint(b) || (b.executionPath === 'mission' && (ports.goingAway(b.host) || ports.savesMission?.(b.host) === true))) &&
    (b.state === 'placed' || (b.state === 'lost' && minutesSince(now, b.lostAt) < p.afterLostMin));
  const hosts = [...new Set(Object.values(l.batches).filter(live).map(b => b.host))];
  const due = hosts.filter(h => minutesSince(now, s.hosts[h]?.pulledAt) >= (ports.goingAway(h) ? p.noticeEveryMin : p.everyMin));
  // a host under notice first (its minutes are the shortest), then the one pulled longest ago — a host whose fetch keeps timing out
  // is tried again only after the others had their turn (its pulledAt is written on failure too)
  const last = (h: string): number => { const t = s.hosts[h]?.pulledAt; return t ? Date.parse(t) : 0; };
  return due.sort((a, b) => Number(ports.goingAway(b)) - Number(ports.goingAway(a)) || last(a) - last(b) || a.localeCompare(b));
}

export const checkpointRow = (p: Pick<SpotCheckpointPolicy['hq'], 'fetchRefPrefix'>, host: string, ref: PulledRef, now: Date): CheckpointRow => ({ host,
  branch: parkBranch(ref.goal, ref.head), step: ref.reason ?? 'checkpoint', goal: ref.goal, ref: `${p.fetchRefPrefix}${host}/${ref.goal}`,
  head: ref.head, base: ref.base, reason: ref.reason, at: now.toISOString(), ...(ref.note ? { note: ref.note } : {}) });

/** One pull tick. Mutates `s` · returns the events. A checkpoint is kept only for a goal still placed on that host. */
export function checkpointPass(input: { ledger: LedgerView; state: CheckpointState; policy: SpotCheckpointPolicy['hq']; now: Date; ports: CheckpointPorts }):
  { pulled: string[]; failed: string[]; deferred: string[]; events: PullEvent[] } {
  const { ledger: l, state: s, policy: p, now, ports } = input;
  const clock = ports.clock ?? Date.now;
  const start = clock();
  const events: PullEvent[] = []; const pulled: string[] = []; const failed: string[] = []; const deferred: string[] = [];
  const copies = copyHosts(l, s, p.missionCopy, now, h => ports.savesMission?.(h) === true);
  events.push(...copies.events);
  for (const host of hostsDue(l, s, p, now, { goingAway: ports.goingAway, savesMission: h => copies.hosts.has(h) && copyDue(s, h, p.missionCopy, now) })) {
    if ((clock() - start) / 1000 >= p.budgetSec) { deferred.push(host); continue; }
    // A mission leaves no copy by itself. Under a notice its own last snapshot was asked for already.
    let copied: Omit<Parameters<typeof noteCopy>[3], 'hqSec'> | null = null;
    let left: readonly LeftFile[] = [];
    const asked = clock();
    if (copies.hosts.has(host) && !ports.goingAway(host) && copyDue(s, host, p.missionCopy, now)) {
      const bodies = Object.entries(l.batches).filter(([, b]) => b.host === host && b.state === 'placed' && b.executionPath === 'mission')
        .flatMap(([batch, b]) => b.goals.filter(id => l.goals[id]?.batch === batch && l.goals[id]?.status === 'placed').map(goal => ({ batch, goal })));
      const said = bodies.length ? ports.saveMissions?.(host, bodies) ?? null : null, lines = said?.copies ?? null;
      left = said?.left ?? [];
      if (bodies.length) copied = { late: said?.late === true, ok: lines !== null && !said?.late && lines.length === bodies.length, lines: lines ?? [], goals: bodies.map(x => x.goal) };
    }
    const r = ports.fetchCheckpoints(host);
    if (copied) {
      const row = noteCopy(s, host, now, { ...copied, ok: copied.ok && r.ok, late: r.ok && copied.late, gone: !r.ok && !copied.lines.length, // no answer to either question = the server is gone, the copy was not slow
        hqSec: (clock() - asked) / 1000 });
      events.push({ kind: 'mission-copy', host, ok: row.ok, sec: row.sec, ...(row.late ? { late: true } : {}), bytes: row.bytes, hqSec: row.hqSec, copies: copied.lines.map(x => `${x.goal} ${x.state} ${x.bytes}`),
        // what stayed on the server: every size by kind, and the names
        ...(left.length ? { left: leftNames(left), leftBytes: left.reduce<Record<string, number>>((n, x) => ({ ...n, [x.kind]: (n[x.kind] ?? 0) + x.bytes }), {}) } : {}) });
    }
    const before = s.hosts[host];
    if (!r.ok) {
      const row = before?.ok === false ? before : undefined;   // a row of failures goes on
      s.hosts[host] = { pulledAt: now.toISOString(), ok: false, why: r.detail.slice(0, 200),
        failed: (row?.failed ?? (row ? 1 : 0)) + 1, since: row?.since ?? row?.pulledAt ?? now.toISOString(), ...(row?.told ? { told: true } : {}) };
      failed.push(host);
      events.push({ kind: 'checkpoint-pull-failed', host, detail: r.detail.slice(0, 200) });
      continue;
    }
    s.hosts[host] = { pulledAt: now.toISOString(), ok: true, refs: r.refs.length };
    if ((before?.failed ?? 0) >= p.tellAfterFailures) events.push({ kind: 'checkpoint-pull-back', host, failed: before!.failed, since: before!.since });
    pulled.push(host);
    // a ref the capsule dropped (its work went back to base) drops HQ's row too
    for (const [id, row] of Object.entries(s.goals)) if (row.host === host && !r.refs.some(x => x.goal === id)) { delete s.goals[id]; events.push({ kind: 'checkpoint-dropped', host, cell: id }); }
    for (const ref of r.refs) {
      const g = l.goals[ref.goal];
      // a checkpoint of the goal's current placement — or of the one just lost there, before it is placed again
      if (!g || g.host !== host || (g.status !== 'placed' && g.status !== 'verified')) continue;
      const prev = s.goals[ref.goal];
      if (prev?.host === AT_HQ && g.status === 'verified') continue;   // HQ has the finished commit; this is an earlier copy of it
      if (prev && prev.host === host && prev.head === ref.head) {
        // The latest validated note is authoritative, including its absence. Never retain a stale or rejected note.
        const { note: _previousNote, ...withoutNote } = prev;
        s.goals[ref.goal] = ref.note ? { ...withoutNote, note: ref.note } : withoutNote;
        continue;
      }
      // A note belongs only to the checkpoint it was validated against, never a newer commit.
      s.goals[ref.goal] = checkpointRow(p, host, ref, now);
      const notice = (ref.reason ?? '').startsWith('interruption-notice');
      events.push({ kind: notice ? 'checkpoint-notice' : 'checkpoint', host, cell: ref.goal, head: ref.head, reason: ref.reason, ...(ref.note ? { noted: true } : {}) });
    }
  }
  return { pulled, failed, deferred, events };
}

/** CHECKPOINT-PULL-STUCK-TOLD: the servers whose saved work HQ could not read `tell_after_failures` times in a row (12-24: 63, 47 and 6 times on three
 *  servers, and nobody knew). A server with no work left there has nothing to lose: its failures are forgotten. Placement does not read this. */
export function stuckPulls(l: LedgerView, s: CheckpointState, p: Pick<SpotCheckpointPolicy['hq'], 'tellAfterFailures' | 'afterLostMin'>, now: Date): { host: string; failed: number; since: string; why: string; told: boolean }[] {
  const working = new Set(Object.values(l.batches).filter(b => b.state === 'placed' || (b.state === 'lost' && minutesSince(now, b.lostAt) < p.afterLostMin)).map(b => b.host));
  for (const [host, h] of Object.entries(s.hosts)) if (!h.ok && !working.has(host)) delete s.hosts[host];
  return Object.entries(s.hosts).flatMap(([host, h]) => !h.ok && (h.failed ?? 0) >= p.tellAfterFailures ? [{ host, failed: h.failed!, since: h.since!, why: h.why ?? 'no reason given', told: h.told === true }] : []);
}

/** The checkpoint a re-placed goal resumes from: a host-fault re-place (cls infra) ⊕ a checkpoint taken on ANOTHER host. A goal
 *  promoted to a heavier body continues from the lighter body's work on any host, its own included · so does one whose body was cut. */
export function resumeFor(s: CheckpointState, g: { readonly id: string; readonly cls?: string; readonly promotion?: unknown; readonly goesOn?: boolean }, host: string): CheckpointRow | null {
  const ck = s.goals[g.id];
  // A goal that stopped for earlier work goes on from its own files once that work is on main (graph-nodes.ts recordPrereqs).
  if (ck && (g.goesOn || !g.cls && ck.reason?.startsWith('waits for '))) return ck;
  if (!ck || g.cls !== 'infra' || (ck.host === host && !g.promotion)) return null;
  return ck;
}

export const parkBranch = (id: string, head: string) => `park/${id}/${head.slice(0, 12)}`;

/** The ref HQ seeds on the next host — one per checkpoint head, so a re-seed never overwrites (no forced push). */
export const resumeRefOf = (p: Pick<SpotCheckpointPolicy['hq'], 'resumeRefPrefix'>, ck: Pick<CheckpointRow, 'goal' | 'head'>): string =>
  `${p.resumeRefPrefix}${ck.goal}/${ck.head.slice(0, 12)}`;

/** The goal text of a resumed placement: the preface (filled) ⊕ the goal. */
export function resumeGoalText(p: SpotCheckpointPolicy['hq'], ck: CheckpointRow, text: string): string {
  const fill = p.resumePreface.trim()
    .replaceAll('{reason}', ck.reason ?? 'host lost')
    .replaceAll('{head}', ck.head)
    .replaceAll('{ref}', resumeRefOf(p, ck))
    .replaceAll('{base}', ck.base ?? 'HEAD');
  return [fill, ...(ck.note ? [noteForNextBody(ck.note)] : []), text].join('\n\n');
}

/** Drop the checkpoints of goals that ended (done · failed · carded) — the store refs stay for autopsy until pruned by git. */
export function pruneCheckpoints(s: CheckpointState, l: LedgerView): string[] {
  const out: string[] = [];
  for (const id of Object.keys(s.goals)) {
    const st = l.goals[id]?.status;
    if (!st || st === 'done' || st === 'failed' || st === 'carded') { delete s.goals[id]; out.push(id); }
  }
  return out;
}

// ── live ports (HQ's own ssh alias · the bare store) ──────────────────────────────────────────────────────────────────
const SAFE = /^[A-Za-z0-9._-]+$/;
type Git = (args: readonly string[]) => { status: number | null; stdout: string; stderr: string };
const gitIn = (gitDir: string, p: SpotCheckpointPolicy['hq']): Git => (args) => {
  const r = spawnSync('git', ['--git-dir', gitDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: p.timeoutSec * 1000, env: { ...process.env, GIT_SSH_COMMAND: p.gitSsh } });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr || r.error || '') };
};
const why = (step: string, r: ReturnType<Git>): string => `${step}: ${r.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200) || `exit ${r.status}`}`;

/** The bare store, created once, borrowing the HQ checkout's objects (alternates) so a pull moves only new objects. */
export function ensureCheckpointStore(storeAbs: string, objectsFromAbs: string): { ok: true } | { ok: false; detail: string } {
  if (existsSync(join(storeAbs, 'HEAD'))) return { ok: true };
  mkdirSync(storeAbs, { recursive: true });
  const init = spawnSync('git', ['init', '-q', '--bare', storeAbs], { encoding: 'utf8' });
  if (init.status !== 0) return { ok: false, detail: `init: ${String(init.stderr).trim().slice(0, 200)}` };
  const common = spawnSync('git', ['-C', objectsFromAbs, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  if (common.status === 0 && String(common.stdout).trim()) {
    mkdirSync(join(storeAbs, 'objects', 'info'), { recursive: true });
    writeFileSync(join(storeAbs, 'objects', 'info', 'alternates'), `${join(String(common.stdout).trim(), 'objects')}\n`);
  }
  return { ok: true };
}

type Steps<T> = Generator<readonly string[], T, ReturnType<Git>>;
/** fetch `<host>:<repo> +<capsule ref prefix>*:<fetch prefix><host>/*` into the store → the refs with their reason ⊕ base. */
export function liveFetchCheckpoints(host: string, input: Parameters<typeof fetchSteps>[1]): ReturnType<CheckpointPorts['fetchCheckpoints']> {
  const git = gitIn(input.storeAbs, input.policy.hq), steps = fetchSteps(host, input);
  for (let at = steps.next(); ; at = steps.next(git(at.value))) if (at.done) return at.value;
}
/** The same fetch without holding this process: many servers at once. */
export async function liveFetchCheckpointsAsync(host: string, input: Parameters<typeof fetchSteps>[1]): Promise<ReturnType<CheckpointPorts['fetchCheckpoints']>> {
  const p = input.policy.hq, steps = fetchSteps(host, input);
  for (let at = steps.next(); ;) {
    if (at.done) return at.value;
    const args = at.value;
    at = steps.next(await new Promise<ReturnType<Git>>(done => execFile('git', ['--git-dir', input.storeAbs, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: p.timeoutSec * 1000, env: { ...process.env, GIT_SSH_COMMAND: p.gitSsh } },
      (error, stdout, stderr) => done({ status: !error ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr: stderr || String(error ?? '') }))));
  }
}
/** CHECKPOINT-FETCH-ONE-AT-A-TIME: the copy of each minute waits its turn, one git fetch into the store at a time (12-25: three ran side by side all day
 *  on a busy HQ). A server that is `leaving` is fetched at once; one that hears it while it waits is fetched by the stop itself (stopAndSave), which never waits here. A fetch that fails lets the next one go. */
const fetchLines = new Map<string, Promise<unknown>>();
export function liveFetchCheckpointsInLine(host: string, input: Parameters<typeof fetchSteps>[1], leaving: () => boolean): ReturnType<typeof liveFetchCheckpointsAsync> {
  if (leaving()) return liveFetchCheckpointsAsync(host, input);
  const mine = (fetchLines.get(input.storeAbs) ?? Promise.resolve()).then(() => liveFetchCheckpointsAsync(host, input));
  fetchLines.set(input.storeAbs, mine.catch(() => {}));
  return mine;
}
/** CHECKPOINT-STORE-ROLLED-UP: every fetch leaves one pack, and nothing rolled them up (12-26: 1,811 packs of three days; git opened each of them for every
 *  object it looked for, 4 s of CPU per fetch, 190 s of the HQ in 10 minutes, and 1.4 s after one roll-up). So a fetch that finds many starts one, beside it and at
 *  low priority. Only small packs are put together and nothing is thrown away; what the store borrows from HQ stays borrowed. One runs at a time. */
const PACKS = 120; // not-policy: how many packs git still reads without a cost that shows
const ROLL_UP_ENDS_MS = 60 * 60_000; // not-policy: a mark older than this was left by one that died
export function rollUpPacks(storeAbs: string, packs = PACKS): boolean {
  const mark = join(storeAbs, 'roll-up.running');
  try {
    if (readdirSync(join(storeAbs, 'objects', 'pack')).filter(name => name.endsWith('.pack')).length <= packs) return false;
    if (existsSync(mark)) { if (Date.now() - statSync(mark).mtimeMs < ROLL_UP_ENDS_MS) return false; rmSync(mark, { force: true }); }
    writeFileSync(mark, '', { flag: 'wx' });
    const one = spawn('/bin/sh', ['-c', 'nice git --git-dir "$1" -c pack.threads=2 repack -d -l -q --geometric=2 --write-midx; rm -f "$2"', 'roll-up', storeAbs, mark], { detached: true, stdio: 'ignore' });
    one.on('error', () => rmSync(mark, { force: true }));
    one.unref();
    return true;
  } catch { return false; }   // the store works as before, only slower
}

// not-policy: how many refs are named one by one on a command line; more are asked for by their prefix
const MOVED_BY_NAME = 100;
function* fetchSteps(host: string, input: { policy: SpotCheckpointPolicy; storeAbs: string; objectsFromAbs: string; remoteRepo: string;
  /** the git URL of the host's fleet checkout — default `<host>:<repo>` over HQ's ssh alias (a sim passes a local path) */
  url?: (host: string) => string;
  /** more packs than this are rolled up */
  packs?: number }): Steps<ReturnType<CheckpointPorts['fetchCheckpoints']>> {
  if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
  const made = ensureCheckpointStore(input.storeAbs, input.objectsFromAbs);
  if (!made.ok) return made;
  const p = input.policy.hq;
  const ns = `${p.fetchRefPrefix}${host}/`;
  const repo = input.remoteRepo.replace(/^~\//, '');
  // The store borrows the HQ repository's objects, and by default git reads every ref there first (12-23: 87,298 refs, 7.5 s of a 20 s
  // limit on a quiet minute). main alone names enough history; the borrowed objects stay readable either way.
  // CHECKPOINT-NAMES-LIVE-MAIN: origin/main is the one every fetch moves. HQ's own refs/heads/main had stood still for three days, so each new server sent those
  // days again: 83,780 objects in 46 s, past this limit, started over every two minutes (12-23 and 12-24: 283 cut receives, 41 GB). Now 3,534 in 8 s.
  // CHECKPOINT-ONLY-WHAT-MOVED: a fetch that brings nothing still read the whole store first (12-25: 18 s and 2.7 s of CPU for 429 refs of one server, every
  // two minutes for each server). So the server is asked for its names, and only those that moved are fetched, and those that went are dropped.
  const url = input.url ? input.url(host) : `${host}:${repo}`, from = input.policy.capsule.refPrefix;
  const said = yield ['ls-remote', url, `${from}*`];
  if (said.status !== 0) return { ok: false, detail: why('fetch', said) };
  const listed = ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(parent)%00%(contents)%00', ns];   // one call: a host can hold 100+ refs
  let list = yield listed;
  if (list.status !== 0) return { ok: false, detail: why('for-each-ref', list) };
  const there = new Map(said.stdout.split('\n').map(l => l.split('\t')).filter(x => x[1]?.startsWith(from)).map(([head, name]) => [name!.slice(from.length), head!] as const));
  const parts = list.stdout.split('\0'), here = new Map<string, string>();
  for (let i = 0; i + 3 < parts.length; i += 4) here.set(parts[i]!.trimStart().slice(ns.length), parts[i + 1]!);
  const moved = [...there].filter(([name, head]) => here.get(name) !== head).map(([name]) => name), gone = [...here.keys()].some(name => !there.has(name));
  if (moved.length || gone) {
    const fetch = (specs: readonly string[]) => ['-c', 'core.alternateRefsPrefixes=refs/remotes/origin/main refs/heads/main', 'fetch', '-q', ...specs];
    const all = fetch(['--prune', url, `+${from}*:${ns}*`]);
    let f = yield gone || moved.length > MOVED_BY_NAME ? all : fetch([url, ...moved.map(name => `+${from}${name}:${ns}${name}`)]);
    if (f.status !== 0 && /couldn't find remote ref/.test(f.stderr) && !gone) f = yield all;   // it went between the two questions
    if (f.status !== 0) return { ok: false, detail: why('fetch', f) };
    rollUpPacks(input.storeAbs, input.packs);
    list = yield listed;
    if (list.status !== 0) return { ok: false, detail: why('for-each-ref', list) };
  }
  const refs: PulledRef[] = [];
  const cells = list.stdout.split('\0'), notes = new Map<string, { of: string; text: string }>();
  for (let i = 0; i + 3 < cells.length; i += 4) {
    const goal = cells[i]!.trimStart().slice(ns.length), head = cells[i + 1];
    if (!SAFE.test(goal) || !/^[0-9a-f]{40}$/.test(head ?? '')) continue;
    if (goal.endsWith(NOTE_SUFFIX)) { notes.set(goal.slice(0, -NOTE_SUFFIX.length), { of: cells[i + 2]!, text: cells[i + 3]! }); continue; }
    const m = parseCheckpointMessage(cells[i + 3]!);
    refs.push({ goal, head: head!, base: m.base, reason: m.reason });
  }
  // a note counts only for the save it was written on
  return { ok: true, refs: refs.map(r => {
    const left = notes.get(r.goal), note = left?.of === r.head ? readHandoverNote(left.text, r.goal) : null;
    return note ? { ...r, note } : r;
  }) };
}

function isCheckpointBroken(git: Git, storeAbs: string, ck: Pick<CheckpointRow, 'head' | 'base'>): boolean {
  if (!existsSync(storeAbs)) return false;
  const head = git(['cat-file', '-e', `${ck.head}^{commit}`]);
  if (head.status === null) return false;
  if (head.status !== 0) return true;
  if (ck.base) {
    const base = git(['cat-file', '-e', `${ck.base}^{commit}`]);
    if (base.status !== 0) return false;
  }
  const rev = git(['rev-list', '--objects', '--quiet', ck.head, ...(ck.base ? ['--not', ck.base] : [])]);
  return rev.status !== null && rev.status !== 0;
}

/** push the checkpoint commit from the store into the next host's fleet checkout (HQ's ssh · a new ref per head · never forced). */
export function liveSeedResume(host: string, ck: CheckpointRow, input: { policy: SpotCheckpointPolicy; storeAbs: string; remoteRepo: string; url?: (host: string) => string }):
  { ok: true; ref: string } | { ok: false; detail: string; broken?: true } {
  if (!SAFE.test(host) || !SAFE.test(ck.goal) || !/^[0-9a-f]{40}$/.test(ck.head)) return { ok: false, detail: 'unsafe host, goal or head' };
  const ref = resumeRefOf(input.policy.hq, ck);
  const git = gitIn(input.storeAbs, input.policy.hq);
  const url = input.url ? input.url(host) : `${host}:${input.remoteRepo.replace(/^~\//, '')}`;
  const r = git(['push', '-q', url, `${ck.head}:${ref}`, ...(ck.branch ? [`${ck.head}:refs/heads/${parkBranch(ck.goal, ck.head)}`] : [])]);
  if (r.status === 0) {
    // The note is advisory: a transfer failure must never prevent the saved work from starting.
    // A commit-specific ref permits retries without overwriting another body's note.
    // Clear an earlier seed first: a failed or missing transfer must not leave a stale note usable.
    const cleared = git(['push', '-q', url, `:${ref}${NOTE_SUFFIX}`]);
    if (cleared.status === 0 && ck.note) {
      const found = git(['for-each-ref', '--format=%(objectname)%00%(parent)%00%(contents)%00', `${input.policy.hq.fetchRefPrefix}${ck.host}/${ck.goal}${NOTE_SUFFIX}`]);
      const [object, parent, text] = found.stdout.split('\0');
      if (found.status === 0 && /^[0-9a-f]{40}$/.test(object ?? '') && parent === ck.head && text && readHandoverNote(text, ck.goal))
        git(['push', '-q', url, `${object}:${ref}${NOTE_SUFFIX}`]);
    }
    return { ok: true, ref };
  }
  // A door that is shut opens again; work HQ cannot read any more never comes back, on this host or another.
  // Only mark broken when git confirms object loss; timeouts, spawn failures, or unreadable base preserve the checkpoint for retry.
  const gone = isCheckpointBroken(git, input.storeAbs, ck);
  return { ok: false, detail: why('push', r), ...(gone ? { broken: true as const } : {}) };
}
