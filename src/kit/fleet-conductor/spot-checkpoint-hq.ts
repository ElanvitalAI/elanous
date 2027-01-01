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
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brokenNames, clearOldNameLocks, fetchMark, packsStepAside } from './checkpoint-roll-up.js';
import { NOTE_SUFFIX, noteForNextBody, readHandoverNote, type HandoverNote } from '../../worker/handover-note.js';
import { parseCheckpointMessage, type SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import type { RunReport } from '../../worker/run-report-outbox.js';
import { mergeEndingReports, watcherEndingReport, type EndingReportRow } from './ending-reports.js';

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
  /** `failed` pulls in a row since `since` · `stuck` = the page of runs names it now */
  hosts: Record<string, { pulledAt: string; ok: boolean; refs?: number; why?: string; failed?: number; since?: string; stuck?: boolean }>;
  goals: Record<string, CheckpointRow>;
  /** when saved work last came in from any server */
  intake?: { at: string };
  /** servers whose machine has ended with a finish of a goal unread, and since when they are asked no more (`goneServers`) */
  gone?: Record<string, string>;
  /** the state the guardian's last letter described (`intakeState`) */
  told?: string;
  missionCopies?: MissionCopies;
  endings?: EndingReportRow[];
  /** Accepted ending events, keyed by server, awaiting a return acknowledgement. */
  endingAcks?: Record<string, RunReport[]>;
}
export const emptyCheckpointState = (): CheckpointState => ({ hosts: {}, goals: {} });

export interface PulledRef { readonly goal: string; readonly head: string; readonly base: string | null; readonly reason: string | null; readonly note?: HandoverNote }
/** a name of the store whose object cannot be read: taken away, and written to `broken-names.jsonl` in the store */
export interface BrokenName { readonly ref: string; readonly head: string }
export interface CheckpointPorts {
  /** fetch every checkpoint ref of one host into the store · the refs now there for that host */
  fetchCheckpoints(host: string): { ok: true; refs: readonly PulledRef[]; reports?: readonly RunReport[]; setAside?: readonly BrokenName[] } | { ok: false; detail: string };
  /** the host has a going-away fact now (guardian-spot-watch) */
  goingAway(host: string): boolean;
  /** the cloud says that this machine ended after `since`: nobody will ever answer there again */
  ended?(host: string, since: string): boolean;
  /** a mission on this host may lose its server: HQ asks the host for a snapshot of its folder before the pull */
  savesMission?(host: string): boolean;
  /** what each snapshot cost · null = the host did not do it */
  saveMissions?(host: string, bodies: readonly { readonly batch: string; readonly goal: string }[]): { readonly copies: readonly CopyLine[]; readonly left: readonly LeftFile[]; readonly late?: boolean } | null;
  /** wall clock ms (the tick budget) */
  clock?(): number;
}
/** the slice of the conductor ledger the pull reads (never written here) */
export interface LedgerView {
  readonly batches: Record<string, { readonly host: string; readonly state: string; readonly at?: string; readonly gateway?: unknown; readonly ship?: boolean; readonly executionPath?: string; readonly goals: readonly string[]; readonly lostAt?: string; readonly finishedAt?: string; readonly outcomes?: readonly { readonly goal: string; readonly cause?: string }[] }>;
  readonly goals: Record<string, { readonly status: string; readonly host?: string; readonly batch?: string; readonly summary?: string; readonly cls?: string; readonly doctored?: readonly { readonly cause: string; readonly way: string }[] }>;
  readonly prereqs?: Readonly<Record<string, unknown>>;
}
export interface PullEvent { readonly kind: string; readonly [k: string]: unknown }

const minutesSince = (now: Date, iso: string | undefined): number => (iso ? (now.getTime() - Date.parse(iso)) / 60_000 : Infinity);

/** CAPSULE-HANDOVER-EDGES: a subagent or child harness body names its work in checkpoint refs on every host, so HQ keeps a copy from every
 *  host — a fixed host nobody may take back can still die. */
export const keepsCheckpoint = (b: { readonly ship?: boolean; readonly executionPath?: string }): boolean =>
  b.ship === true || b.executionPath === 'subagent' || b.executionPath === 'capsule';

/** The hosts to pull now: each host of a placed batch whose bodies keep checkpoints — or one the conductor lost less than `after_lost_min` ago (a host
 *  that answers again still hands over its last checkpoint), or whose batch ended and was not read since (what its bodies left got its names at their end) — due by `every_min` (`notice_every_min` under a going-away fact). */
function caseRecovery(l: LedgerView, s: CheckpointState, receipts: ReadonlySet<string> | undefined, id: string, host: string): boolean {
  const g = l.goals[id], batch = g?.batch ? l.batches[g.batch] : undefined;
  const saved = s.goals[id];
  const needsFinal = !saved || (saved.host === host && !!batch?.finishedAt && Date.parse(saved.at) < Date.parse(batch.finishedAt));
  return !!(g && g.status !== 'done' && needsFinal && g.host === host && g.batch && batch && batch.host === host &&
    ['harvested', 'lost'].includes(batch.state) && batch.goals.includes(id) && receipts?.has(JSON.stringify([g.batch, id])));
}

/** ONLY-A-LIVING-SERVER-IS-ASKED: the servers that only hold the last commit of a finished body whose case is still open. On 12-31 four of them had been
 *  retired for up to three days and were asked 25 times an hour each; every pull failed, and none was ever given up. */
function finishedOn(l: LedgerView, s: CheckpointState, receipts: ReadonlySet<string> | undefined): Map<string, { readonly at: string; readonly cells: string[] }> {
  const out = new Map<string, { at: string; cells: string[] }>();
  for (const b of Object.values(l.batches)) if (keepsCheckpoint(b)) for (const id of b.goals) if (caseRecovery(l, s, receipts, id, b.host)) {
    const row = out.get(b.host) ?? { at: b.at ?? '', cells: [] };
    if (Date.parse(b.at ?? '') > Date.parse(row.at)) row.at = b.at!;
    row.cells.push(id); out.set(b.host, row);
  }
  return out;
}
/** Of those, the ones whose machine has ended. They are asked no more, and their goals are named once: `lost` = HQ has no copy, `older` = HQ has an earlier one. */
export function goneServers(l: LedgerView, s: CheckpointState, now: Date, ended: CheckpointPorts['ended'], receipts?: ReadonlySet<string>): { readonly hosts: ReadonlySet<string>; readonly anew: { host: string; lost: string[]; older: string[] }[] } {
  const all = finishedOn(l, s, receipts), hosts = new Set([...all].filter(([host, x]) => ended?.(host, x.at) === true).map(([host]) => host));
  const anew = [...hosts].filter(host => !s.gone?.[host]).map(host => {
    const cells = all.get(host)!.cells;
    return { host, lost: cells.filter(id => !s.goals[id]), older: cells.filter(id => s.goals[id]) };
  });
  s.gone = Object.fromEntries([...hosts].map(host => [host, s.gone?.[host] ?? now.toISOString()]));
  if (!hosts.size) delete s.gone;
  return { hosts, anew };
}
/** A server that does not answer is not gone: after `tell_after_failures` it is asked half as often each time, never less than once in `slow_max_min`. */
export const askAgainMin = (p: Pick<SpotCheckpointPolicy['hq'], 'everyMin' | 'tellAfterFailures' | 'slowMaxMin'>, failed: number): number =>
  failed < p.tellAfterFailures ? p.everyMin : Math.min(p.slowMaxMin, Math.max(1, p.everyMin) * 2 ** (failed - p.tellAfterFailures + 1));

export function hostsDue(l: LedgerView, s: CheckpointState, p: SpotCheckpointPolicy['hq'], now: Date, ports: Pick<CheckpointPorts, 'goingAway' | 'savesMission'>, recoveryReceipts?: ReadonlySet<string>): string[] {
  const readSince = (b: LedgerView['batches'][string]): boolean => { const h = s.hosts[b.host]; return h?.ok === true && Date.parse(h.pulledAt) >= Date.parse(b.finishedAt ?? ''); };
  const live = (b: LedgerView['batches'][string]): boolean => (keepsCheckpoint(b) || (b.executionPath === 'mission' && (ports.goingAway(b.host) || ports.savesMission?.(b.host) === true))) &&
    (b.state === 'placed' || (b.state === 'lost' && minutesSince(now, b.lostAt) < p.afterLostMin) || (b.state === 'harvested' && minutesSince(now, b.finishedAt) < p.afterLostMin && !readSince(b)));
  const working = new Set(Object.values(l.batches).filter(live).map(b => b.host));
  const hosts = [...new Set([...working, ...[...finishedOn(l, s, recoveryReceipts).keys()].filter(h => !s.gone?.[h])])];
  const due = hosts.filter(h => minutesSince(now, s.hosts[h]?.pulledAt) >= (ports.goingAway(h) ? p.noticeEveryMin : working.has(h) ? p.everyMin : askAgainMin(p, s.hosts[h]?.failed ?? 0)));
  // a host under notice first (its minutes are the shortest), then the one pulled longest ago — a host whose fetch keeps timing out
  // is tried again only after the others had their turn (its pulledAt is written on failure too)
  const last = (h: string): number => { const t = s.hosts[h]?.pulledAt; return t ? Date.parse(t) : 0; };
  return due.sort((a, b) => Number(ports.goingAway(b)) - Number(ports.goingAway(a)) || last(a) - last(b) || a.localeCompare(b));
}

export const checkpointRow = (p: Pick<SpotCheckpointPolicy['hq'], 'fetchRefPrefix'>, host: string, ref: PulledRef, now: Date): CheckpointRow => ({ host,
  branch: parkBranch(ref.goal, ref.head), step: ref.reason ?? 'checkpoint', goal: ref.goal, ref: `${p.fetchRefPrefix}${host}/${ref.goal}`,
  head: ref.head, base: ref.base, reason: ref.reason, at: now.toISOString(), ...(ref.note ? { note: ref.note } : {}) });

/** One pull tick. Mutates `s` · returns the events. A checkpoint is kept only for a goal still placed on that host. */
export function checkpointPass(input: { ledger: LedgerView; state: CheckpointState; policy: SpotCheckpointPolicy['hq']; now: Date; ports: CheckpointPorts; keep?: ReadonlySet<string>; recoveryReceipts?: ReadonlySet<string> }):
  { pulled: string[]; failed: string[]; deferred: string[]; events: PullEvent[] } {
  const { ledger: l, state: s, policy: p, now, ports } = input;
  const clock = ports.clock ?? Date.now;
  const start = clock();
  const events: PullEvent[] = []; const pulled: string[] = []; const failed: string[] = []; const deferred: string[] = [];
  const copies = copyHosts(l, s, p.missionCopy, now, h => ports.savesMission?.(h) === true);
  events.push(...copies.events);
  for (const x of goneServers(l, s, now, ports.ended, input.recoveryReceipts).anew) events.push({ kind: 'checkpoint-server-gone', ...x });
  for (const host of hostsDue(l, s, p, now, { goingAway: ports.goingAway, savesMission: h => copies.hosts.has(h) && copyDue(s, h, p.missionCopy, now) }, input.recoveryReceipts)) {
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
    let r: ReturnType<CheckpointPorts['fetchCheckpoints']>;
    try { r = ports.fetchCheckpoints(host); }
    catch (error) { r = { ok: false, detail: `fetch threw: ${String(error)}` }; }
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
        failed: (row?.failed ?? (row ? 1 : 0)) + 1, since: row?.since ?? row?.pulledAt ?? now.toISOString() };
      failed.push(host);
      events.push({ kind: 'checkpoint-pull-failed', host, detail: r.detail.slice(0, 200) });
      continue;
    }
    if (r.reports?.length) {
      try {
        mergeEndingReports(s.endings ??= [], r.reports);
        const pending = (s.endingAcks ??= {})[host] ??= [];
        for (const row of s.endings ?? []) for (const report of row.events) {
          if (r.reports.some(item => item.eventId === report.eventId && JSON.stringify(item) === JSON.stringify(report)) &&
              !pending.some(item => item.eventId === report.eventId && JSON.stringify(item) === JSON.stringify(report))) pending.push(report);
        }
      } catch (error) { events.push({ kind: 'ending-report-invalid', host, detail: String(error).slice(0, 200) }); }
    }
    for (const x of r.setAside ?? []) events.push({ kind: 'checkpoint-name-broken', host, ref: x.ref, head: x.head });
    s.hosts[host] = { pulledAt: now.toISOString(), ok: true, refs: r.refs.length };
    if ((before?.failed ?? 0) >= p.tellAfterFailures) events.push({ kind: 'checkpoint-pull-back', host, failed: before!.failed, since: before!.since });
    pulled.push(host);
    // a ref the capsule dropped (its work went back to base) drops HQ's row too
    for (const [id, row] of Object.entries(s.goals)) if (row.host === host && !input.keep?.has(id) && !waits(row) && !r.refs.some(x => x.goal === id)) { delete s.goals[id]; events.push({ kind: 'checkpoint-dropped', host, cell: id }); }
    for (const ref of r.refs) {
      const g = l.goals[ref.goal];
      // a checkpoint of the goal's current placement — or of the one just lost there, before it is placed again
      if (!g || g.host !== host || (g.status !== 'placed' && g.status !== 'verified' && !caseRecovery(l, s, input.recoveryReceipts, ref.goal, host))) continue;
      const prev = s.goals[ref.goal];
      if (prev?.host === AT_HQ && g.status === 'verified') continue;   // HQ has the finished commit; this is an earlier copy of it
      if (prev && prev.host === host && prev.head === ref.head) {
        // The latest validated note is authoritative, including its absence. Never retain a stale or rejected note.
        const { note: _previousNote, ...withoutNote } = prev;
        const confirmed = caseRecovery(l, s, input.recoveryReceipts, ref.goal, host) ? { ...withoutNote, at: now.toISOString() } : withoutNote;
        s.goals[ref.goal] = ref.note ? { ...confirmed, note: ref.note } : confirmed;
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
export function stuckPulls(l: LedgerView, s: CheckpointState, p: Pick<SpotCheckpointPolicy['hq'], 'tellAfterFailures' | 'afterLostMin'>, now: Date, recoveryReceipts?: ReadonlySet<string>): { host: string; failed: number; since: string; why: string }[] {
  const working = new Set(Object.values(l.batches).filter(b => b.state === 'placed' || (b.state === 'lost' && minutesSince(now, b.lostAt) < p.afterLostMin) || (keepsCheckpoint(b) && !s.gone?.[b.host] && b.goals.some(id => caseRecovery(l, s, recoveryReceipts, id, b.host)))).map(b => b.host));
  for (const [host, h] of Object.entries(s.hosts)) if (!h.ok && !working.has(host)) delete s.hosts[host];
  return Object.entries(s.hosts).flatMap(([host, h]) => !h.ok && (h.failed ?? 0) >= p.tellAfterFailures ? [{ host, failed: h.failed!, since: h.since!, why: h.why ?? 'no reason given' }] : []);
}

/** NO-SAVED-WORK-IS-TOLD: on 12-29 no saved work came in from any server for 14 hours. The guardian had 115 letters, each about one server, and a server whose
 *  work had not moved counted as read. So the whole intake is watched as well: bodies run, and nothing came in for `tell_no_intake_min` minutes. */
export function noIntake(l: LedgerView, s: CheckpointState, p: Pick<SpotCheckpointPolicy['hq'], 'tellNoIntakeMin'>, events: readonly PullEvent[], now: Date): { minutes: number; servers: number; failed: number; why: string } | null {
  const servers = new Set(Object.values(l.batches).filter(b => b.state === 'placed' && !b.gateway && keepsCheckpoint(b)).map(b => b.host));
  if (!servers.size) { delete s.intake; return null; }
  if (!s.intake || events.some(e => e.kind === 'checkpoint' || e.kind === 'checkpoint-notice')) { s.intake = { at: now.toISOString() }; return null; }
  const minutes = minutesSince(now, s.intake.at);
  if (minutes < p.tellNoIntakeMin) return null;
  const bad = [...servers].flatMap(h => s.hosts[h]?.ok === false ? [s.hosts[h]!.why ?? ''] : []);
  if (!bad.length) return null;   // every server was read and had nothing new: its bodies wrote nothing, and nothing is lost
  return { minutes: Math.floor(minutes), servers: servers.size, failed: bad.length, why: bad[0]! };
}

/** The whole state of the intake in one word, so that one letter tells it: nothing comes in · one, several or all servers cannot be read, and why. A cause is
 *  compared without the names of servers, references and numbers in it. '' = all is well. */
export function intakeState(stuck: readonly { readonly host: string; readonly why: string }[], servers: number, dry: boolean): string {
  if (dry) return 'nothing-comes-in';
  if (!stuck.length) return '';
  const cause = (x: { host: string; why: string }): string => x.why.replaceAll(x.host, 'S').replace(/refs\/\S+/g, 'R').replace(/\b[0-9a-f]{40}\b/g, 'O').replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 100);
  return `${stuck.length >= servers ? 'all' : stuck.length === 1 ? 'one' : 'several'}: ${[...new Set(stuck.map(cause))].sort().join(' | ')}`;
}

/** The checkpoint a re-placed goal resumes from: a host-fault re-place (cls infra) ⊕ a checkpoint taken on ANOTHER host. A goal
 *  promoted to a heavier body continues from the lighter body's work on any host, its own included · so does one whose body was cut. */
export function resumeFor(s: CheckpointState, g: { readonly id: string; readonly cls?: string; readonly promotion?: unknown; readonly goesOn?: boolean }, host: string): CheckpointRow | null {
  const ck = s.goals[g.id];
  // A goal that stopped for earlier work goes on from its own files once that work is on main (graph-nodes.ts recordPrereqs).
  if (ck && (g.goesOn || !g.cls && waits(ck))) return ck;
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

/** The saved work of a goal that waits for another cell (graph-nodes.ts recordPrereqs). Its row says `failed`, or is gone while the board holds
 *  the cell, and it is no ended goal: the next body goes on from these files. */
const waits = (ck: CheckpointRow | undefined): boolean => ck?.reason?.startsWith('waits for ') === true;

/** Drop the checkpoints of goals that ended (done · failed · carded) — the store refs stay for autopsy until pruned by git. */
export function pruneCheckpoints(s: CheckpointState, l: LedgerView, keep: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const id of Object.keys(s.goals)) {
    if (keep.has(id)) continue;
    const g = l.goals[id], st = g?.status;
    if (waits(s.goals[id]) && (!st || st === 'failed' && l.prereqs?.[id])) continue;
    const outcomeCause = g?.batch ? l.batches[g.batch]?.outcomes?.find(o => o.goal === id)?.cause : undefined;
    // Keep the completed work of a carded missing-proof-evidence goal until RUN-DOCTOR's partial triage runs.
    if (st === 'carded' && (g?.cls === 'missing-proof-evidence' || outcomeCause === 'missing-proof-evidence') && !g?.doctored?.some(d => d.way === 'partial')) continue;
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

const FETCH_CLEANUP_LEDGER = 'fetch-cleanup.jsonl';
type OpenState = 'open' | 'closed' | 'unknown';

function fileOpenState(file: string): OpenState {
  const lsof = spawnSync('lsof', ['-t', '--', file], { encoding: 'utf8' });
  if (lsof.status === 0 && String(lsof.stdout).trim()) return 'open';
  if (lsof.status === 1 && !String(lsof.stdout).trim() && !String(lsof.stderr).trim()) return 'closed';
  if (lsof.error) {
    const fuser = spawnSync('fuser', ['--', file], { encoding: 'utf8' });
    if (fuser.status === 0 && String(fuser.stdout).trim()) return 'open';
    if (fuser.status === 1 && !String(fuser.stdout).trim() && !String(fuser.stderr).trim()) return 'closed';
  }
  return 'unknown';
}

/** Remove only stale, closed temporary packs left by an interrupted fetch; unread checks preserve the file. */
export function cleanInterruptedFetches(storeAbs: string, now = Date.now()): readonly { name: string; bytes: number }[] {
  const packDir = join(storeAbs, 'objects', 'pack'), removed: { name: string; bytes: number }[] = [];
  let names: string[];
  try { names = readdirSync(packDir); } catch { return removed; }
  for (const name of names) {
    if (!/^tmp_pack_.{6}$/.test(name)) continue;
    const file = join(packDir, name);
    let size: number, mtimeMs: number;
    try {
      const stat = statSync(file);
      if (!stat.isFile()) continue;
      size = stat.size; mtimeMs = stat.mtimeMs;
    } catch { continue; }
    // source: graphs/policies/spot-checkpoint.yaml — the cell's stale-pack window.
    if (now - mtimeMs < 24 * 60 * 60 * 1000 || fileOpenState(file) !== 'closed') continue;
    try {
      rmSync(file);
      appendFileSync(join(storeAbs, FETCH_CLEANUP_LEDGER), `${JSON.stringify({ at: new Date(now).toISOString(), name: join('objects', 'pack', name), bytes: size })}\n`);
      removed.push({ name, bytes: size });
    } catch { /* an unreadable or racing file is preserved on the next pass */ }
  }
  return removed;
}

type Steps<T> = Generator<readonly string[], T, ReturnType<Git>>;
const ASIDE_MS = 100, ASIDE_TRIES = 100; // not-policy: a server that leaves waits ten seconds for the packs, never longer
/** fetch `<host>:<repo> +<capsule ref prefix>*:<fetch prefix><host>/*` into the store → the refs with their reason ⊕ base. */
export function liveFetchCheckpoints(host: string, input: Parameters<typeof fetchSteps>[1]): ReturnType<CheckpointPorts['fetchCheckpoints']> {
  const git = gitIn(input.storeAbs, input.policy.hq), steps = fetchSteps(host, input);
  const run = (args: readonly string[]): ReturnType<Git> => {
    if (!args.includes('fetch')) return git(args);
    const end = fetchMark(input.storeAbs);   // the mark first: a swap that starts now sees it and waits
    for (let i = 0; i < ASIDE_TRIES && packsStepAside(input.storeAbs); i++) Bun.sleepSync(ASIDE_MS); // wait-reason: packs step aside for a moment
    try { return git(args); } finally { end(); }
  };
  for (let at = steps.next(); ; at = steps.next(run(at.value))) if (at.done) return at.value;
}
/** The same fetch without holding this process: many servers at once. */
export async function liveFetchCheckpointsAsync(host: string, input: Parameters<typeof fetchSteps>[1]): Promise<ReturnType<CheckpointPorts['fetchCheckpoints']>> {
  const p = input.policy.hq, steps = fetchSteps(host, input);
  for (let at = steps.next(); ;) {
    if (at.done) return at.value;
    const args = at.value, fetches = args.includes('fetch');
    const end = fetches ? fetchMark(input.storeAbs) : () => {};   // the mark first: a swap that starts now sees it and waits
    if (fetches) for (let i = 0; i < ASIDE_TRIES && packsStepAside(input.storeAbs); i++) await new Promise(go => setTimeout(go, ASIDE_MS)); // wait-reason: packs step aside for a moment
    at = steps.next(await new Promise<ReturnType<Git>>(done => {
      // EOF means the caller stopped waiting. Freeze each parent before looking up its children, including those in a different process group.
      // Kill leaves first, then the original group, so the watcher is not killed before it reaches a detached descendant.
      const watch = `exec 3<&0; git "$@" </dev/null & gitpid=$!; stop_tree() { kill -STOP "$1" 2>/dev/null; for kid in $(ps -eo pid=,ppid= | awk -v parent="$1" '$2 == parent { print $1 }'); do stop_tree "$kid"; done; kill -KILL "$1" 2>/dev/null; }; (IFS= read -r unused || { stop_tree "$gitpid"; kill -KILL -$$; }) <&3 & watcher=$!; wait "$gitpid"; status=$?; kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null; exit "$status"`;
      const unix = process.platform !== 'win32';
      const gitArgs = ['--git-dir', input.storeAbs, ...args];
      const env = { ...process.env, GIT_SSH_COMMAND: p.gitSsh };
      const child = unix
        ? spawn('sh', ['-c', watch, 'checkpoint-git', ...gitArgs], { detached: true, env, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn('git', gitArgs, { detached: false, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [], err: Buffer[] = [];
      let bytesOut = 0, bytesErr = 0, failure = '';
      const kill = () => { try { if (unix) child.stdin?.destroy(); else child.kill('SIGKILL'); } catch { /* already gone */ } };
      const collect = (chunks: Buffer[], which: 'out' | 'err', chunk: Buffer) => {
        const size = which === 'out' ? (bytesOut += chunk.length) : (bytesErr += chunk.length);
        if (size > 64 * 1024 * 1024) { failure = 'git output exceeded maxBuffer'; kill(); } else chunks.push(chunk);
      };
      child.stdout.on('data', (chunk: Buffer) => collect(out, 'out', chunk));
      child.stderr.on('data', (chunk: Buffer) => collect(err, 'err', chunk));
      child.on('error', error => { failure = String(error); });
      // Wait only for the configured git timeout; stop ssh and git descendants with git.
      const timer = setTimeout(() => { failure = 'git timed out'; kill(); }, p.timeoutSec * 1000);
      child.on('close', code => { clearTimeout(timer); done({ status: failure ? null : code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() || failure }); });
    }).finally(end));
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
 *  low priority. Only small packs are put together, and an object is never left to HQ's repository alone (checkpoint-roll-up.ts). One runs at a time. */
const PACKS = 120; // not-policy: how many packs git still reads without a cost that shows
const ROLL_UP_ENDS_MS = 60 * 60_000; // not-policy: a mark older than this was left by one that died
export function rollUpPacks(storeAbs: string, packs = PACKS, namesFrom = 0): boolean {
  const mark = join(storeAbs, 'roll-up.running');
  try {
    if (readdirSync(join(storeAbs, 'objects', 'pack')).filter(name => name.endsWith('.pack')).length <= packs) return false;
    if (existsSync(mark)) { if (Date.now() - statSync(mark).mtimeMs < ROLL_UP_ENDS_MS) return false; rmSync(mark, { force: true }); }
    writeFileSync(mark, '', { flag: 'wx' });
    const one = spawn('nice', [process.execPath, join(import.meta.dir, 'checkpoint-roll-up.ts'), storeAbs, mark, String(namesFrom)], { detached: true, stdio: 'ignore' });
    one.on('error', () => rmSync(mark, { force: true }));
    one.unref();
    return true;
  } catch { return false; }   // the store works as before, only slower
}

/** A-PULL-READS-NO-OTHER-NAME: git reads every name of a repository twice in each fetch into it. The store had 49,200 of them, one file each (12-31: 43 s for nine
 *  commits against a limit of 20 s, started over each time: 63 pulls cut in six hours). So the fetch runs in an empty repository that shares the objects of the
 *  store: it takes seconds, however many names there are. */
export function besideStore(storeAbs: string): { ok: true; dir: string } | { ok: false; detail: string } {
  const dir = join(storeAbs, 'beside.git');
  try {
    if (existsSync(join(dir, 'HEAD'))) return { ok: true, dir };
    mkdirSync(join(dir, 'refs', 'heads'), { recursive: true });
    if (!existsSync(join(dir, 'objects'))) symlinkSync(join('..', 'objects'), join(dir, 'objects'));
    writeFileSync(join(dir, 'config'), '[include]\n\tpath = ../config\n[core]\n\trepositoryformatversion = 0\n\tbare = true\n');   // the settings of the store count here too
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/none\n');   // the last one: with it the folder is a repository
    return { ok: true, dir };
  } catch (e) { const said = e instanceof Error ? e.message : String(e); return { ok: false, detail: `beside: ${said.slice(0, 200)}` }; }
}
const BROKEN_AT_ONCE = 20; // not-policy: more than this is no lost object but a store that cannot be read; its names stay
/** The repository the store borrows from can be read. Without it every name looks broken. */
const lenderThere = (storeAbs: string): boolean => {
  const list = join(storeAbs, 'objects', 'info', 'alternates');
  return !existsSync(list) || readFileSync(list, 'utf8').split('\n').filter(Boolean).every(dir => existsSync(join(dir, 'pack')));
};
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
  const reportFrom = 'refs/elanous-report/', reportNs = `refs/spot-report/${host}/`;
  const said = yield ['ls-remote', url, `${from}*`, `${reportFrom}*`];
  if (said.status !== 0) return { ok: false, detail: why('fetch', said) };
  const listed = ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(parent)%00%(contents)%00', ns];   // one call: a host can hold 100+ refs
  // ONE-BROKEN-SAVE-STOPS-NO-OTHER: git refuses every fetch while one name of the store points to nothing. Such a name is taken away and written down; the server
  // still has the work under that name, so the same fetch brings it again.
  const setAside: BrokenName[] = [];
  const mended = function* (r: ReturnType<Git>): Steps<boolean> {
    // On a Mac git can end by a signal and say nothing when the object of a name is gone (2.54 and 2.56, 12-30). `brokenNames` then says whether it is that.
    const cutOff = r.status === null && !r.stderr;
    if (r.status === 0 || !(cutOff || /\b(bad|missing) object\b/.test(r.stderr)) || !lenderThere(input.storeAbs)) return false;
    const broken = brokenNames(input.storeAbs, ns) ?? [];
    if (!broken.length || broken.length > BROKEN_AT_ONCE) return false;
    for (const x of broken) {
      appendFileSync(join(input.storeAbs, 'broken-names.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...x })}\n`);
      if ((yield ['update-ref', '-d', x.ref, x.head]).status === 0) setAside.push(x);
    }
    return true;
  };
  let list = yield listed;
  if (yield* mended(list)) list = yield listed;
  if (list.status !== 0) return { ok: false, detail: why('for-each-ref', list) };
  const there = new Map(said.stdout.split('\n').map(l => l.split('\t')).filter(x => x[1]?.startsWith(from)).map(([head, name]) => [name!.slice(from.length), head!] as const));
  const parts = list.stdout.split('\0'), here = new Map<string, string>();
  for (let i = 0; i + 3 < parts.length; i += 4) here.set(parts[i]!.trimStart().slice(ns.length), parts[i + 1]!);
  const moved = [...there].filter(([name, head]) => here.get(name) !== head).map(([name]) => name), gone = [...here.keys()].filter(name => !there.has(name));
  // The commits by their ids, from the repository beside the store. Git's own check sees them whole before a name points to one.
  // `mended` has no place behind this fetch: the repository beside the store holds no name, so a broken one cannot stop it. The list above mends this server's own.
  const beside = besideStore(input.storeAbs);
  if (!beside.ok) return beside;
  // Over ssh and a local path git runs this command there. A git daemon takes the name of a service only and refuses the whole request; it gives commits by id anyway.
  const byCommand = url.startsWith('git://') ? [] : ['--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack'];
  const fetch = (ids: Iterable<string>) => ['--git-dir', beside.dir, '-c', 'core.alternateRefsPrefixes=refs/remotes/origin/main refs/heads/main', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
    'fetch', '-q', '--no-tags', '--no-write-fetch-head', ...byCommand, url, ...new Set(ids)];
  const name = (lines: readonly string[]): ReturnType<Git> => {
    const set = () => { const r = spawnSync('git', ['--git-dir', input.storeAbs, 'update-ref', '--stdin'], { encoding: 'utf8', input: `${lines.join('\n')}\n`, timeout: p.timeoutSec * 1000 }); return { status: r.status, stdout: '', stderr: String(r.stderr || r.error || '') }; };
    const r = set();
    return r.status !== 0 && /lock file may be stale|\.lock'?: File exists/.test(r.stderr) && clearOldNameLocks(input.storeAbs, ns) ? set() : r;
  };
  if (moved.length || gone.length) {
    if (moved.length) {
      const f = yield fetch(moved.map(x => there.get(x)!));
      rollUpPacks(input.storeAbs, input.packs, p.packNamesFrom);   // a fetch that failed left a pack as well (12-29: 2,600 of them, 23 GB)
      if (f.status !== 0) {
        cleanInterruptedFetches(input.storeAbs);
        return { ok: false, detail: why('fetch', f) };
      }
    }
    const n = name([...gone.map(x => `delete ${ns}${x}`), ...moved.map(x => `update ${ns}${x} ${there.get(x)}`)]);
    if (n.status !== 0) return { ok: false, detail: why('update-ref', n) };
    list = yield listed;
    if (list.status !== 0) return { ok: false, detail: why('for-each-ref', list) };
  }
  const reportNames = said.stdout.split('\n').map(line => line.split('\t')).filter(pair => pair[1]?.startsWith(reportFrom));
  let reports: RunReport[] = [];
  if (reportNames.length) {
    // Asked like the saved work: only what moved (before, every pull fetched every report again and read all names of the store for it).
    const known = yield ['for-each-ref', '--format=%(refname) %(objectname)', reportNs];
    const has = new Map(known.stdout.split('\n').map(l => l.trim().split(' ')).filter(x => x[1]).map(([ref, head]) => [ref!.slice(reportNs.length), head!] as const));
    const fresh = reportNames.map(([head, ref]) => [ref!.slice(reportFrom.length), head!] as const).filter(([ref, head]) => has.get(ref) !== head);
    const came = !fresh.length || ((yield fetch(fresh.map(([, head]) => head))).status === 0 && name(fresh.map(([ref, head]) => `update ${reportNs}${ref} ${head}`)).status === 0);
    if (came) {
      const messages = yield ['for-each-ref', '--format=%(contents)%00', reportNs];
      if (messages.status === 0) {
        reports = messages.stdout.split('\0').flatMap(text => {
          try { const value = JSON.parse(text.trim()) as RunReport; return value && typeof value === 'object' ? [value] : []; }
          catch { return []; }
        });
      }
    }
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
  return { ok: true, ...(reports.length ? { reports } : {}), ...(setAside.length ? { setAside } : {}), refs: refs.map(r => {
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

/** RESUME-BASE-BY-COMMIT: the launch check reads the start commit in headquarters' own repository, and saved work stands only in the store. */
export function liveResumeAtHq(ck: CheckpointRow, input: { policy: SpotCheckpointPolicy; storeAbs: string; hqRepoAbs: string }): { ok: true } | { ok: false; detail: string; broken?: true } {
  if (!SAFE.test(ck.goal) || !/^[0-9a-f]{40}$/.test(ck.head)) return { ok: false, detail: 'unsafe goal or head' };
  const name = `${input.hqRepoAbs}\0${ck.head}`;
  if (atHq.has(name)) return { ok: true };
  if (gitIn(input.hqRepoAbs, input.policy.hq)(['cat-file', '-e', `${ck.head}^{commit}`]).status !== 0) {
    const git = gitIn(input.storeAbs, input.policy.hq), kept = git(['push', '-q', input.hqRepoAbs, `${ck.head}:${resumeRefOf(input.policy.hq, ck)}`]);
    if (kept.status !== 0) return { ok: false, detail: `headquarters could not take the saved commit: ${why('push', kept)}`, ...(isCheckpointBroken(git, input.storeAbs, ck) ? { broken: true as const } : {}) };
  }
  atHq.add(name);
  return { ok: true };
}
/** The same, while this process goes on with its other work (12-29: one such push took 69 s). */
export async function liveFetchToHq(ck: CheckpointRow, input: { policy: SpotCheckpointPolicy; storeAbs: string; hqRepoAbs: string }): Promise<{ ok: true } | { ok: false; detail: string; broken?: true }> {
  const { hq } = input.policy, ask = (dir: string, args: string[]): Promise<ReturnType<Git>> => new Promise(answer => execFile('git', ['--git-dir', dir, ...args],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: hq.timeoutSec * 1000, env: { ...process.env, GIT_SSH_COMMAND: hq.gitSsh } },
    (error, stdout, stderr) => answer({ status: !error ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr: stderr || String(error ?? '') })));
  if (SAFE.test(ck.goal) && /^[0-9a-f]{40}$/.test(ck.head) && !atHq.has(`${input.hqRepoAbs}\0${ck.head}`) && (await ask(input.hqRepoAbs, ['cat-file', '-e', `${ck.head}^{commit}`])).status !== 0) {
    const kept = await ask(input.storeAbs, ['push', '-q', input.hqRepoAbs, `${ck.head}:${resumeRefOf(hq, ck)}`]);
    if (kept.status !== 0) return { ok: false, detail: `headquarters could not take the saved commit: ${why('push', kept)}`, ...(isCheckpointBroken(gitIn(input.storeAbs, hq), input.storeAbs, ck) ? { broken: true as const } : {}) };
  }
  return liveResumeAtHq(ck, input);   // it is there now: one short look, and noted
}
const atHq = new Set<string>();   // seen there by this process; a commit with a ref does not go away

/** push the checkpoint commit from the store into the next host's fleet checkout (HQ's ssh · a new ref per head · never forced). */
export function liveSeedResume(host: string, ck: CheckpointRow, input: { policy: SpotCheckpointPolicy; storeAbs: string; remoteRepo: string; url?: (host: string) => string; hqRepoAbs?: string }):
  { ok: true; ref: string } | { ok: false; detail: string; broken?: true } {
  if (!SAFE.test(host) || !SAFE.test(ck.goal) || !/^[0-9a-f]{40}$/.test(ck.head)) return { ok: false, detail: 'unsafe host, goal or head' };
  const ref = resumeRefOf(input.policy.hq, ck);
  const git = gitIn(input.storeAbs, input.policy.hq);
  const url = input.url ? input.url(host) : `${host}:${input.remoteRepo.replace(/^~\//, '')}`;
  const r = git(['push', '-q', url, `${ck.head}:${ref}`, ...(ck.branch ? [`${ck.head}:refs/heads/${parkBranch(ck.goal, ck.head)}`] : [])]);
  if (r.status === 0) {
    const here = input.hqRepoAbs ? liveResumeAtHq(ck, { policy: input.policy, storeAbs: input.storeAbs, hqRepoAbs: input.hqRepoAbs }) : null;
    if (here && !here.ok) return { ok: false, detail: here.detail };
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
