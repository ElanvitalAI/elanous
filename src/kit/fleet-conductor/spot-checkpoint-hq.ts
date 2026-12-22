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
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCheckpointMessage, type SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';

export interface CheckpointRow {
  readonly branch?: string; readonly step?: string;
  readonly host: string; readonly goal: string; readonly ref: string; readonly head: string;
  readonly base: string | null; readonly reason: string | null; readonly at: string;
}
export interface CheckpointState {
  safety?: ReturnType<typeof import('../../worker/spot-park.js').spotSafety> & { lost_work: number; missing: string[] };
  hosts: Record<string, { pulledAt: string; ok: boolean; refs?: number; why?: string }>;
  goals: Record<string, CheckpointRow>;
}
export const emptyCheckpointState = (): CheckpointState => ({ hosts: {}, goals: {} });

export interface PulledRef { readonly goal: string; readonly head: string; readonly base: string | null; readonly reason: string | null }
export interface CheckpointPorts {
  /** fetch every checkpoint ref of one host into the store · the refs now there for that host */
  fetchCheckpoints(host: string): { ok: true; refs: readonly PulledRef[] } | { ok: false; detail: string };
  /** the host has a going-away fact now (guardian-spot-watch) */
  goingAway(host: string): boolean;
  /** wall clock ms (the tick budget) */
  clock?(): number;
}
/** the slice of the conductor ledger the pull reads (never written here) */
export interface LedgerView {
  readonly batches: Record<string, { readonly host: string; readonly state: string; readonly ship?: boolean; readonly executionPath?: string; readonly goals: readonly string[]; readonly lostAt?: string }>;
  readonly goals: Record<string, { readonly status: string; readonly host?: string; readonly batch?: string }>;
}
export interface PullEvent { readonly kind: string; readonly [k: string]: unknown }

const minutesSince = (now: Date, iso: string | undefined): number => (iso ? (now.getTime() - Date.parse(iso)) / 60_000 : Infinity);

/** CAPSULE-HANDOVER-EDGES: a subagent or child harness body names its work in checkpoint refs on every host, so HQ keeps a copy from every
 *  host — a fixed host nobody may take back can still die. */
export const keepsCheckpoint = (b: { readonly ship?: boolean; readonly executionPath?: string }): boolean =>
  b.ship === true || b.executionPath === 'subagent' || b.executionPath === 'capsule';

/** The hosts to pull now: each host of a placed batch whose bodies keep checkpoints — or one the conductor lost less than `after_lost_min` ago (a host
 *  that answers again still hands over its last checkpoint) — due by `every_min` (`notice_every_min` under a going-away fact). */
export function hostsDue(l: LedgerView, s: CheckpointState, p: SpotCheckpointPolicy['hq'], now: Date, ports: Pick<CheckpointPorts, 'goingAway'>): string[] {
  const live = (b: LedgerView['batches'][string]): boolean => (keepsCheckpoint(b) || (b.executionPath === 'mission' && ports.goingAway(b.host))) &&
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
  head: ref.head, base: ref.base, reason: ref.reason, at: now.toISOString() });

/** One pull tick. Mutates `s` · returns the events. A checkpoint is kept only for a goal still placed on that host. */
export function checkpointPass(input: { ledger: LedgerView; state: CheckpointState; policy: SpotCheckpointPolicy['hq']; now: Date; ports: CheckpointPorts }):
  { pulled: string[]; failed: string[]; deferred: string[]; events: PullEvent[] } {
  const { ledger: l, state: s, policy: p, now, ports } = input;
  const clock = ports.clock ?? Date.now;
  const start = clock();
  const events: PullEvent[] = []; const pulled: string[] = []; const failed: string[] = []; const deferred: string[] = [];
  for (const host of hostsDue(l, s, p, now, ports)) {
    if ((clock() - start) / 1000 >= p.budgetSec) { deferred.push(host); continue; }
    const r = ports.fetchCheckpoints(host);
    if (!r.ok) {
      s.hosts[host] = { pulledAt: now.toISOString(), ok: false, why: r.detail.slice(0, 200) };
      failed.push(host);
      events.push({ kind: 'checkpoint-pull-failed', host, detail: r.detail.slice(0, 200) });
      continue;
    }
    s.hosts[host] = { pulledAt: now.toISOString(), ok: true, refs: r.refs.length };
    pulled.push(host);
    // a ref the capsule dropped (its work went back to base) drops HQ's row too
    for (const [id, row] of Object.entries(s.goals)) if (row.host === host && !r.refs.some(x => x.goal === id)) { delete s.goals[id]; events.push({ kind: 'checkpoint-dropped', host, cell: id }); }
    for (const ref of r.refs) {
      const g = l.goals[ref.goal];
      // a checkpoint of the goal's current placement — or of the one just lost there, before it is placed again
      if (!g || g.host !== host || (g.status !== 'placed' && g.status !== 'verified')) continue;
      const prev = s.goals[ref.goal];
      if (prev && prev.host === host && prev.head === ref.head) continue;
      s.goals[ref.goal] = checkpointRow(p, host, ref, now);
      const notice = (ref.reason ?? '').startsWith('interruption-notice');
      events.push({ kind: notice ? 'checkpoint-notice' : 'checkpoint', host, cell: ref.goal, head: ref.head, reason: ref.reason });
    }
  }
  return { pulled, failed, deferred, events };
}

/** The checkpoint a re-placed goal resumes from: a host-fault re-place (cls infra) ⊕ a checkpoint taken on ANOTHER host. A goal
 *  promoted to a heavier body continues from the lighter body's work on any host, its own included. */
export function resumeFor(s: CheckpointState, g: { readonly id: string; readonly cls?: string; readonly promotion?: unknown }, host: string): CheckpointRow | null {
  const ck = s.goals[g.id];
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
  return `${fill}\n\n${text}`;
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
  const r = spawnSync('git', ['--git-dir', gitDir, ...args], { encoding: 'utf8', timeout: p.timeoutSec * 1000, env: { ...process.env, GIT_SSH_COMMAND: p.gitSsh } });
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

/** fetch `<host>:<repo> +<capsule ref prefix>*:<fetch prefix><host>/*` into the store → the refs with their reason ⊕ base. */
export function liveFetchCheckpoints(host: string, input: { policy: SpotCheckpointPolicy; storeAbs: string; objectsFromAbs: string; remoteRepo: string;
  /** the git URL of the host's fleet checkout — default `<host>:<repo>` over HQ's ssh alias (a sim passes a local path) */
  url?: (host: string) => string }):
  ReturnType<CheckpointPorts['fetchCheckpoints']> {
  if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
  const made = ensureCheckpointStore(input.storeAbs, input.objectsFromAbs);
  if (!made.ok) return made;
  const p = input.policy.hq;
  const git = gitIn(input.storeAbs, p);
  const ns = `${p.fetchRefPrefix}${host}/`;
  const repo = input.remoteRepo.replace(/^~\//, '');
  const f = git(['fetch', '-q', '--prune', input.url ? input.url(host) : `${host}:${repo}`, `+${input.policy.capsule.refPrefix}*:${ns}*`]);
  if (f.status !== 0) return { ok: false, detail: why('fetch', f) };
  const list = git(['for-each-ref', '--format=%(refname) %(objectname)', ns]);
  if (list.status !== 0) return { ok: false, detail: why('for-each-ref', list) };
  const refs: PulledRef[] = [];
  for (const line of list.stdout.split('\n').filter(Boolean)) {
    const [name, head] = line.split(' ');
    const goal = name!.slice(ns.length);
    if (!SAFE.test(goal) || !/^[0-9a-f]{40}$/.test(head ?? '')) continue;
    const m = parseCheckpointMessage(git(['log', '-1', '--format=%B', head!]).stdout);
    refs.push({ goal, head: head!, base: m.base, reason: m.reason });
  }
  return { ok: true, refs };
}

/** push the checkpoint commit from the store into the next host's fleet checkout (HQ's ssh · a new ref per head · never forced). */
export function liveSeedResume(host: string, ck: CheckpointRow, input: { policy: SpotCheckpointPolicy; storeAbs: string; remoteRepo: string; url?: (host: string) => string }):
  { ok: true; ref: string } | { ok: false; detail: string; broken?: true } {
  if (!SAFE.test(host) || !SAFE.test(ck.goal) || !/^[0-9a-f]{40}$/.test(ck.head)) return { ok: false, detail: 'unsafe host, goal or head' };
  const ref = resumeRefOf(input.policy.hq, ck);
  const r = gitIn(input.storeAbs, input.policy.hq)(['push', '-q', input.url ? input.url(host) : `${host}:${input.remoteRepo.replace(/^~\//, '')}`, `${ck.head}:${ref}`, ...(ck.branch ? [`${ck.head}:refs/heads/${parkBranch(ck.goal, ck.head)}`] : [])]);
  if (r.status === 0) return { ok: true, ref };
  // A door that is shut opens again; work HQ cannot read any more never comes back, on this host or another.
  const gone = gitIn(input.storeAbs, input.policy.hq)(['rev-list', '--objects', '--quiet', ck.head, ...(ck.base ? ['--not', ck.base] : [])]).status !== 0 && existsSync(input.storeAbs);
  return { ok: false, detail: why('push', r), ...(gone ? { broken: true as const } : {}) };
}
