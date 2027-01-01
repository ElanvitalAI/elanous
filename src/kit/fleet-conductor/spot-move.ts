// SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW — the work of a server that is being taken back goes on elsewhere while that server still runs.
// S: on 12-23 HQ learned of a reclaim once a minute, and a pass over the ledger took 3 minutes at the median and 7 at worst. GCP and Azure
//    say it 30 seconds before. Q: how does the work move within two minutes, without two bodies of one goal?
// A: one open connection per server waits for the notice its own watch writes. Then: no new work there, every body stops, saves and says so
//    in its last copy; HQ takes that copy, asks for the ledger turn first and starts just those goals. Without that word nothing moves early:
//    the old conditions wait. The same connection saves the work each minute, for a server that goes without a notice.
//    A spot without a goal of the fleet has a connection too, so its checks go back in line at once (12-23: 102 s through the minute watch).
//    The turn of a round lasts minutes, so the move does not wait for it: it holds just the goals it moves (moved-goals.ts).
//    A window ends only when the next listener is there: for 41-137 s between two windows nobody listened (5 of 5 on 12-23).
// 세 얼굴: 관측 = `spot-move` events (heard, stopped, handed and placed seconds) ⊕ spot-move.json / 판단 근거 = the word in the last copy and the
//          server count of `move.per_hour` / 수복과 인계 = a bad move stops its own server only: GUARDIAN is told, and the minute nodes have its work.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bodyStopped, NOT_STARTED } from '../../worker/spot-checkpoint.js';
import { askUrgent, endUrgent, withTurn } from './turn.js';
import { handoverHandlers, type HandoverAsk, type SavedWork } from '../handover/index.js';
import { conductorLockHolder, event, markInterrupted, nodeExecution, nodeHarvest, nodeResumeElsewhere, sideStarter, placeOnly, readCheckpointState, readLedger, saveLedger, writeCheckpointState, type BatchRow, type ConductorDeps } from './graph-nodes.js';
import { checkpointRow, type PulledRef } from './spot-checkpoint-hq.js';
import { cloudLine, type CloudLinePolicy } from './cloud-notices.js';
import { defaultGraphsDir } from '../../self-implement/graph-templates.js';
import { copyHosts, noteCopy } from './mission-copy.js';
import { claimGoal, noteMoved, pruneMoved, releaseGoal, isUnsure, noteUnsure } from './moved-goals.js';

export interface MovePolicy { readonly loopSec: number; readonly handoverSec: number; readonly saveSec: number; readonly retrySec: number; readonly afterSec: number; readonly turnSec: number; readonly lineSec: number; readonly silentSec: number; readonly relaySec: number; readonly restart: number; readonly perHour: readonly number[]; readonly goodToWiden: number; readonly aws?: CloudLinePolicy }
export interface SpotNotice { readonly noticeAt: string; readonly goneBy: string; readonly provider?: string }
/** One running body of a server: a mission is stopped and copied by HQ's question, a capsule does both itself. */
export interface SpotBody { readonly batch: string; readonly goal: string; readonly missionId?: string }
interface MoveState { readonly restart: number; readonly step: number; readonly moves: ReadonlyArray<{ readonly at: string; readonly host: string; readonly goals: number; readonly sec: number | null; readonly open?: true; /** the process that moves it */ readonly pid?: number; /** the error that ended it; its server is left to the minute nodes for an hour */ readonly failed?: string }>; }
export const MOVE_FILE = 'spot-move.json';
/** The one listener: who wrote this file last. Every other loop closes its connections and only ends the moves it began. */
export const LISTENER_FILE = 'spot-move-listener.json';
/** Who listens now, and when the queue and each server last answered it: one small file, written over every few seconds. */
export const HEARD_FILE = 'spot-move-heard.json';
export interface Heard { readonly pid: number; readonly since: string; readonly at: string; /** the last answer of the cloud's own queue */ readonly queue: string | null; /** the last answer over each server's connection */ readonly servers: Record<string, string> }
const HEARD_MS = 5000, AGAIN_MS = 600_000; // not-policy: how often it is written · a queue that stays silent gets a new listener once in ten minutes
/** Nobody listens, or the queue has not answered: the minute node starts another listener, and the silent one ends when it sees that. */
export function reviveListener(d: ConductorDeps, silentSec: number, start: () => void, now = Date.now()): string | null {
  let h: Heard, was = 0;
  try { h = JSON.parse(readFileSync(join(d.dir, HEARD_FILE), 'utf8')) as Heard; } catch { return null; }   // no listener of this kind yet
  const old = (at: string | null) => !(now - Date.parse(at ?? h.since) <= silentSec * 1000), why = old(h.at) ? 'listener' : d.policy.move?.aws && old(h.queue) ? 'queue' : null;
  const mark = join(d.dir, `${HEARD_FILE}.revived`);
  try { was = statSync(mark).mtimeMs; } catch { /* never */ }
  if (!why || now - was < (why === 'queue' ? AGAIN_MS : silentSec * 1000)) return null;
  writeFileSync(mark, new Date(now).toISOString()); start();
  event(d, { kind: 'spot-move', step: 'listener-revived', why, pid: h.pid, lastAt: h.at, lastQueue: h.queue });
  return why;
}
const listener = (d: ConductorDeps): number | null => { try { return (JSON.parse(readFileSync(join(d.dir, LISTENER_FILE), 'utf8')) as { pid: number }).pid; } catch { return null; } };
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

const readState = (d: ConductorDeps, p: MovePolicy): MoveState => {
  try { const s = JSON.parse(readFileSync(join(d.dir, MOVE_FILE), 'utf8')) as MoveState; if (s.restart === p.restart) return s; } catch { /* first */ }
  return { restart: p.restart, step: 0, moves: [] };
};
const saveState = (d: ConductorDeps, s: MoveState): void => {
  const path = join(d.dir, MOVE_FILE), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, path);
};
/** May one more server be moved now? The first step is one server an hour, then three, then all of them.
 *  A move that failed is not counted: one server must not keep the work of the others where it is. */
export const mayMove = (s: MoveState, p: MovePolicy, now: number): boolean =>
  !p.perHour[s.step] || s.moves.filter(m => !m.failed && now - Date.parse(m.at) < 3_600_000).length < p.perHour[s.step]!;

const rowsOf = (d: ConductorDeps): BatchRow[] => Object.values(readLedger(d).batches).filter(b => b.state === 'placed' && !b.gateway && !b.adopted && d.ports.preemptible?.(b.host) === true);
export const bodiesOn = (d: ConductorDeps, host: string): Array<SpotBody & { readonly mission: boolean }> => {
  const l = readLedger(d);
  return Object.values(l.batches).filter(b => b.host === host && b.state === 'placed' && !b.gateway && !b.adopted && !b.unread)
    .flatMap(b => b.goals.filter(id => l.goals[id]?.batch === b.id && l.goals[id]?.status === 'placed').map(goal => ({ batch: b.id, goal, mission: b.executionPath === 'mission', ...(b.missionId ? { missionId: b.missionId } : {}) })));
};

/** What HQ fetched of one server goes into the state in one step, so no other writer's row is lost between the read and the write. */
export function noteCopies(d: ConductorDeps, host: string, refs: readonly PulledRef[], now: Date): void {
  const s = readCheckpointState(d), l = readLedger(d);
  for (const ref of refs) {
    const g = l.goals[ref.goal], was = s.goals[ref.goal];
    // a fetch that began before the stop can end after it: the word of the stop is the last one of that body
    if (was?.host === host && bodyStopped(was.reason) && !bodyStopped(ref.reason) && was.at >= (l.batches[g?.batch ?? '']?.at ?? '')) continue;
    if (g?.host !== host || g.status !== 'placed' || (was?.host === host && was.head === ref.head && was.reason === ref.reason)) continue;
    s.goals[ref.goal] = checkpointRow(d.checkpoint!.hq, host, ref, now);
    event(d, { kind: bodyStopped(ref.reason) ? 'checkpoint-notice' : 'checkpoint', host, cell: ref.goal, head: ref.head, reason: ref.reason });
  }
  s.hosts[host] = { pulledAt: now.toISOString(), ok: true, refs: refs.length };
  writeCheckpointState(d, s);
}

/** The copy each minute: missions are asked for one (on the servers the copy canary allows), capsules wrote theirs. Nothing waits for it. */
async function save(d: ConductorDeps, host: string): Promise<void> {
  const s = readCheckpointState(d), may = copyHosts(readLedger(d), s, d.checkpoint!.hq.missionCopy, d.now, h => d.ports.preemptible?.(h) === true);
  for (const e of may.events) event(d, e);
  if (may.events.length) writeCheckpointState(d, s);
  const missions = may.hosts.has(host) ? bodiesOn(d, host).filter(b => b.mission) : [];
  const said = await d.ports.saveNow?.(host, missions);
  if (!said) return;
  noteCopies(d, host, said.refs, d.now);
  if (!missions.length) return;
  const after = readCheckpointState(d);
  if (!after.missionCopies) return;
  // hqSec counts waiting in line at HQ; this question runs beside everything else
  noteCopy(after, host, d.now, { ok: said.copies.length === missions.length, lines: said.copies, hqSec: 0, goals: missions.map(b => b.goal) });
  writeCheckpointState(d, after);
}

/** Did this batch end without ever starting this goal? */
export function neverStarted(text: unknown, goal: string): boolean {
  if (typeof text !== 'string') return false;
  try { return (JSON.parse(text.slice(text.indexOf('{'))) as { envelopes: Array<{ id: string; state: string; summary: string }> }).envelopes.some(e => e.id === goal && e.state === 'stopped' && e.summary.endsWith(NOT_STARTED)); } catch { return false; }
}
/** A placement of just these goals on its own copy of the ledger. Who else works on the same cell or files was asked when they were first
 *  placed: reading every open PR again took 26 of 46 seconds on 12-23. */
export const besideRound = (d: ConductorDeps, ledgerFile: string, only: ReadonlySet<string>): ConductorDeps => ({ ...d, ledgerFile, only, cellBusy: undefined, ports: { ...d.ports, openPrs: () => [] } });

interface Beside { readonly handed: string[]; readonly placed: string[] }
type Mover = { readonly own: ConductorDeps; readonly start: ReturnType<typeof sideStarter> };
export const BODY_HANDOVER = join(defaultGraphsDir(), 'units/fleet/body-handover.yaml');

/** The next body of one goal. A start that does not say whether it happened stops this goal only: `noteUnsure` keeps every run away from it. */
async function startOne(d: ConductorDeps, m: Mover, host: string, goal: string, was: string): Promise<true | string> {
  try {
    const said = await m.start(goal, was);
    if (said !== true) return said;
    const after = readLedger(m.own), g = after.goals[goal]!;
    noteMoved(d, goal, was, g, after.batches[g.batch!]!);
    return true;
  } catch (e) {
    if (!noteUnsure(d, goal, was)) return `it did not start: ${String(e).slice(0, 200)}`;
    event(d, { kind: 'spot-move', step: 'start-unsure', host, goals: [goal], why: String(e).slice(0, 300) });
    d.ports.mail(`spot-move-unsure:${goal}@${was}`, d.policy.cards.from, 'GUARDIAN', `[FLEET-CONDUCTOR] ${goal} left ${host}, and its next body may or may not run: ${String(e).slice(0, 300)}. No run starts another one; the harvest asks that server in a few minutes. Everything else goes on. Record: ${join(d.dir, 'events.jsonl')}`);
    throw e;
  }
}

/** HANDOVER-STOPPED-BODY: subagents whose last copy says that they stopped go on through handover@1, side by side, each in one next body. What
 *  happens to one of them does not stop the others. */
async function handOver(d: ConductorDeps, m: Mover, host: string, goals: readonly string[], since: number, sec: () => number, graph: string): Promise<Beside> {
  const l = readLedger(d), handed: string[] = [], placed: string[] = [], from = new Map<string, string>();
  /** its last copy, when it is of this batch on this server */
  const copyOf = (id: string) => { const c = readCheckpointState(d).goals[id]; return c?.host === host && Date.parse(c.at) >= Date.parse(l.batches[l.goals[id]?.batch ?? '']?.at ?? '') ? c : null; };
  const ports = handoverHandlers<{ readonly goal: string }>({
    now: () => d.ports.clock?.() ?? Date.now(),
    receive: (saved, { work }) => copyOf(work)?.head === saved.head,   // the row is written after HQ fetched the commit
    ended: ({ work }) => bodyStopped(copyOf(work)?.reason) || d.ports.machineEnded?.(host, new Date(since).toISOString()) === true,
    // The seat itself is taken by the placement when it starts.
    place: (_saved, { work }) => d.ports.hosts(d.policy.placement.purpose).some(h => h !== host && !d.ports.drain?.(h) && !d.ports.goingAway?.(h)) ? { goal: work } : null,
    own: ({ work, turn }) => {
      const was = l.goals[work]!.batch!, notice = d.ports.drain?.(host);
      if (!notice || !claimGoal(d, work, was, host)) return null;
      from.set(work, was);
      const now = readLedger(d), b = now.batches[was];   // read again: from the claim on no other run gives this goal a body
      if (now.goals[work]?.batch !== was || now.goals[work]!.status !== 'placed' || b?.state !== 'placed' || b.host !== host || b.unread) return null;
      const copy = readLedger(m.own);
      copy.goals[work] = now.goals[work]!; copy.batches[was] ??= b;
      markInterrupted(m.own, copy, b, b.goals.filter(id => copy.goals[id]?.batch === was && copy.goals[id]?.status === 'placed'), [work], notice, readCheckpointState(d));
      saveLedger(m.own, copy); nodeExecution(m.own); handed.push(work);
      event(d, { kind: 'spot-move', step: 'handed', host, goals: [work], sec: sec(), beside: true });
      return turn + 1;
    },
    start: async (_place, _saved, _turn, { work }) => { const said = await startOne(d, m, host, work, from.get(work)!); if (said === true) placed.push(work); return said; },
    record: row => { event(d, { kind: 'handover', host, ...row }); },
  });
  const one = async (work: string, n: number): Promise<void> => {
    const root = `${m.own.ledgerFile!}.run${n}`; let asked = false;
    try {
      const run = await runGraph(graph, { input: { ask: 'Hand over a stopped body of a server that is taken back', context: { host, work }, prior: {} }, quiet: true, deps: { root, inProcessHandlers: { ...ports,
        'fleet-handover-pick': async () => {
          const c = copyOf(work), evidence = { host };
          if (asked) return { ok: true, outcome: 'done', result: {}, evidence };
          asked = true;
          const turn = l.goals[work]?.attempts ?? 0, saved: SavedWork | null = c?.base ? { work, base: c.base, head: c.head, turn, at: Date.parse(c.at), stopped: bodyStopped(c.reason) } : null;
          return { ok: true, outcome: 'next', result: { work, saved, leaving: { why: 'its server is being taken back', since }, turn } satisfies HandoverAsk as unknown as Record<string, unknown>, evidence };
        } } } });
      if (run.status !== 'done') throw new Error(`${run.path.at(-1) ?? 'start'}: ${run.nodes.at(-1)?.error ?? run.status}`);
    } catch (e) { event(d, { kind: 'spot-move', step: 'handover-stopped', host, goals: [work], why: String(e).slice(0, 300) }); }   // nothing is lost: the ledger's turn places it
    finally { rmSync(root, { recursive: true, force: true }); }
  };
  const { runGraph } = await import('../../graph-runner/runner.js');
  try { await Promise.all(goals.map(one)); }
  finally { for (const [id, was] of from) releaseGoal(d, id, was); }   // not placed: the ledger's turn puts it first in line
  return { handed, placed };
}

/** Missions, and goals whose batch ended before they began. The old way beside the unit; a later piece moves them into it. */
async function restBeside(d: ConductorDeps, m: Mover, host: string, goals: readonly string[], sec: () => number): Promise<Beside> {
  const l = readLedger(d), from = new Map(goals.flatMap(id => { const g = l.goals[id]; return g?.batch && g.status === 'placed' && claimGoal(d, id, g.batch, host) ? [[id, g.batch] as const] : []; }));
  if (!from.size) return { handed: [], placed: [] };
  const placed: string[] = [];
  try {
    const now = readLedger(d), copy = readLedger(m.own);   // read again: from the claim on no other run gives these goals a body
    for (const [id, was] of from) { copy.goals[id] = now.goals[id]!; if (now.batches[was]) copy.batches[was] ??= now.batches[was]!; }
    saveLedger(m.own, copy);
    const handed = nodeResumeElsewhere({ ...m.own, only: new Set(from.keys()) }, host, true).moved as string[];
    event(d, { kind: 'spot-move', step: 'handed', host, goals: handed, sec: sec(), beside: true });
    if (handed.length) nodeExecution(m.own);
    await Promise.all(handed.map(async id => { if (await startOne(d, m, host, id, from.get(id)!).catch(() => false) === true) placed.push(id); }));
    return { handed, placed };
  } finally { for (const [id, was] of from) releaseGoal(d, id, was); }
}

/** The goals that may start elsewhere now do so beside the round that holds the ledger, all at the same time, on one copy of it. A subagent that
 *  stopped goes through handover@1. */
export async function startBeside(d: ConductorDeps, host: string, goals: readonly string[], since: number, sec: () => number, graph = BODY_HANDOVER): Promise<Beside> {
  if (!goals.length) return { handed: [], placed: [] };
  const l = readLedger(d), s = readCheckpointState(d), interrupted = d.ports.drain?.(host)?.signal === 'interrupt';
  const stopped = goals.filter(id => { const b = l.batches[l.goals[id]?.batch ?? ''], c = s.goals[id]; return interrupted && b?.executionPath !== 'mission' && !b?.unread && !!c?.base && c.host === host; });
  const ledgerFile = join(d.dir, 'moved', `${process.pid}-${host}.ledger`), own = besideRound(d, ledgerFile, new Set(goals)), m: Mover = { own, start: sideStarter(own, d.policy.move!.lineSec) };
  try {
    mkdirSync(join(d.dir, 'moved'), { recursive: true });
    saveLedger(own, l);
    const all = await Promise.allSettled([stopped.length ? handOver(d, m, host, stopped, since, sec, graph) : { handed: [], placed: [] }, restBeside(d, m, host, goals.filter(id => !stopped.includes(id)), sec)]);
    for (const r of all) if (r.status === 'rejected') throw r.reason;
    const done = all.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
    return { handed: done.flatMap(r => r.handed), placed: done.flatMap(r => r.placed) };
  } finally {
    for (const f of [ledgerFile, `${ledgerFile}.execution`, `${ledgerFile}.${process.pid}.tmp`]) rmSync(f, { recursive: true, force: true });
    pruneMoved(d.dir);
  }
}

/** One server that is being taken back. Resolves when none of its goals waits any more or its time is over. */
export async function moveServer(fresh: () => ConductorDeps, p: MovePolicy, host: string, notice: SpotNotice): Promise<{ readonly handed: string[]; readonly placed: string[]; readonly left: string[] }> {
  const clock = () => fresh().ports.clock?.() ?? Date.now(), said = Date.parse(notice.noticeAt), sec = () => Math.round((clock() - said) / 1000);
  const start = fresh(), heardSec = sec(), handed: string[] = [], placed: string[] = [];
  start.ports.noteNotice?.(host, notice);   // from here no placement picks this server
  const all = bodiesOn(start, host);
  event(start, { kind: 'spot-move', step: 'heard', host, goneBy: notice.goneBy, heardSec, goals: all.map(b => b.goal) });
  let copiedSec: number | null = null;
  const timings = new Map(all.map(b => [b.goal, { notice: heardSec, copied: null as number | null, stopped: null as number | null, placed: null as number | null }]));
  try { for (;;) {
    const d = fresh(), open = () => bodiesOn(d, host).filter(b => !isUnsure(d, b.goal, b.batch)), waiting = open();   // an unsure one waits for the harvest
    if (!waiting.length) break;
    const told = (): string[] => { const s = readCheckpointState(d), l = readLedger(d);
      return waiting.filter(b => { const c = s.goals[b.goal]; return c?.host === host && c.at >= l.batches[b.batch]!.at && bodyStopped(c.reason); }).map(b => b.goal); };
    const missions = waiting.filter(b => b.mission && !told().includes(b.goal));
    // 12-24 09:03: HQ had the word of the stop after 45 s, and one more look at the server took 10 s for nothing.
    const known = told().length === waiting.length, got = known ? null : await d.ports.stopAndSave?.(host, missions);
    if (got) noteCopies(d, host, got.refs, new Date(clock()));
    const off = d.ports.machineEnded?.(host, notice.noticeAt) === true;
    // a batch that wrote its result can still have a tool at work: nodeResumeElsewhere asks its folders
    const wrote = !!got && !told().length && !off ? waiting.flatMap(b => { const text = b.mission ? null : d.ports.readBatch(host, b.batch); return typeof text === 'string' ? [{ goal: b.goal, text }] : []; }) : [], over = wrote.length > 0;
    for (const b of waiting) {
      const row = timings.get(b.goal), c = readCheckpointState(d).goals[b.goal];
      if (!row || !c || c.host !== host || c.at < readLedger(d).batches[b.batch]!.at) continue;
      row.copied ??= sec();
      if (bodyStopped(c.reason) || off) row.stopped ??= sec();
    }
    const late = clock() > Date.parse(notice.goneBy);   // its time is over: the old conditions decide
    const copied = waiting.filter(b => { const c = readCheckpointState(d).goals[b.goal]; return !b.mission && !!c?.base && c.host === host && Date.parse(c.at) >= Date.parse(readLedger(d).batches[b.batch]?.at ?? ''); }).map(b => b.goal);
    if (copied.length || told().length || off || over || late) {
      copiedSec ??= sec();
      const ready = copied.filter(id => bodyStopped(readCheckpointState(d).goals[id]?.reason) || off);
      const quick = await startBeside({ ...d, now: new Date(clock()) }, host, [...new Set([...ready, ...told(), ...wrote.filter(w => neverStarted(w.text, w.goal)).map(w => w.goal)])], said, sec);
      handed.push(...quick.handed); placed.push(...quick.placed);
      for (const id of quick.placed) { const row = timings.get(id); if (row) row.placed ??= sec(); }
      if (!open().length) break;
      // A copied body is not ready to move until it stopped or its server went off.
      if (!late && !told().length && !off && copied.length && !wrote.some(w => neverStarted(w.text, w.goal))) {
        endUrgent(start);
      } else {
      askUrgent(start);   // kept until the turn was ours
      // short, then the way beside the round is tried again: a goal that another run held a moment ago, or a seat that is free now
      const r = await withTurn(start, Math.min(p.turnSec, p.retrySec * 5) * 1000, () => {
        const lock = conductorLockHolder(d), now = { ...d, now: new Date(clock()) };
        if (lock && !lock.turns) return null;
        if (told().length < waiting.length) nodeHarvest(now, host);   // a finished one is a result, not work to move
        const moved = nodeResumeElsewhere(now, host, true).moved as string[];
        event(d, { kind: 'spot-move', step: 'handed', host, goals: moved, sec: sec() });
        if (moved.length) { nodeExecution(now); placeOnly(now, new Set(moved)); }
        const l = readLedger(now);
        return { moved, placed: moved.filter(id => l.goals[id]?.status === 'placed' && l.goals[id]?.host !== host) };
      });
      if (r.ok) endUrgent(start);
      if (r.ok && r.value) { handed.push(...r.value.moved); placed.push(...r.value.placed); for (const id of r.value.placed) { const row = timings.get(id); if (row) row.placed ??= sec(); } }
      else event(d, { kind: 'spot-move', step: 'ledger-busy', host, sec: sec(), ...(r.ok ? {} : { holder: r.late }) });
      }
    }
    if (!open().length || late && clock() > Date.parse(notice.goneBy) + p.afterSec * 1000) break;
    // a body needs a moment to stop, and a minute node can hold the ledger
    await new Promise(r => setTimeout(r, p.retrySec * (late ? 5000 : 1000)));
  } } finally { endUrgent(start); }
  const end = fresh(), left = bodiesOn(end, host).map(b => b.goal);
  for (const [cell, row] of timings) event(end, { kind: 'reclaimed-timing', host, cell, ...row });
  event(end, { kind: 'spot-move', step: 'done', host, heardSec, copiedSec, sec: sec(), handed, placed, left });
  return { handed, placed, left };
}

/** The trigger's body: watches every running spot, and every server with work that a cloud can take back, until `loopSec` is used. Then `next`
 *  starts a listener for the time until the next window, and this one goes on until that listener is there. */
export async function moveLoop(fresh: () => ConductorDeps, p: MovePolicy, next?: () => void, self = process.pid): Promise<Record<string, unknown> & { outcome: string }> {
  const until = Date.now() + p.loopSec * 1000, watched = new Set<string>(), moving = new Map<string, Promise<void>>(), saved = new Map<string, number>(), saving = new Set<string>(), asked = new Map<string, number>();
  const base = fresh(); let stamp = -1, busy: string[] = [], spots: string[] = [], spotsAt = 0, hosts: string[] = [], called = false, marked = false, queueAt: string | null = null, heardAt = 0, moves = 0, saves = 0, closed = false, lastError: string | undefined;
  const since = new Date().toISOString(), answered = new Map<string, string>();
  const fault = (e: unknown): void => { lastError = String(e).slice(0, 300); };
  const move = (host: string, notice: SpotNotice): void => {
    if (closed || moving.has(host) || Date.now() - (asked.get(host) ?? 0) < 10_000) return;   // a server past the hourly number is looked at again after 10 s
    const d = fresh(), s = readState(d, p), now = d.ports.clock?.() ?? Date.now();
    asked.set(host, Date.now());
    if (!bodiesOn(d, host).length || !mayMove(s, p, now)) return;
    if (s.moves.some(m => m.failed && m.host === host && now - Date.parse(m.at) < 3_600_000)) return;   // the minute nodes have it
    if (s.moves.some(m => m.open && m.host === host && m.pid !== undefined && m.pid !== self && alive(m.pid))) return;   // the listener before this one moves it
    moves++;
    // its place in the hour is taken before it starts, so two servers at the same moment are two
    const at = new Date(now).toISOString();
    saveState(d, { ...s, moves: [...s.moves, { at, host, goals: 0, sec: null, open: true as const, pid: self }].slice(-200) });
    moving.set(host, moveServer(fresh, p, host, notice).then(r => {
      const was = readState(d, p), sec = r.placed.length ? Math.round(((d.ports.clock?.() ?? Date.now()) - Date.parse(notice.noticeAt)) / 1000) : null;
      const all = was.moves.flatMap(m => m.at !== at || m.host !== host ? [m] : r.handed.length ? [{ at, host, goals: r.handed.length, sec }] : []);   // nothing was moved: its place is free again
      const good = all.filter(m => m.sec !== null).length, step = Math.min(p.perHour.length - 1, Math.floor(good / p.goodToWiden));
      saveState(d, { ...was, moves: all, step });
    }).catch(e => {
      fault(e);
      // This server only. Its other goals are for the minute nodes; every other server is moved as before.
      const was = readState(d, p), why = String(e).slice(0, 300);
      saveState(d, { ...was, moves: was.moves.map(m => m.at === at && m.host === host ? { at, host, goals: 0, sec: null, failed: why } : m) });
      d.ports.mail(`spot-move-failed:${host}`, d.policy.cards.from, 'GUARDIAN', `[FLEET-CONDUCTOR] moving the work of ${host}, which is being taken back, ended with an error: ${why}. The minute nodes have that server; every other server is moved as before.`);
      event(d, { kind: 'spot-move', step: 'failed', host, why });
    }));
  };
  /** A notice was heard. Its server gets nothing new from here, also when nothing of the fleet is on it or the hour's number is used. */
  const hear = (host: string, n: SpotNotice): void => {
    if (closed || listener(base) !== self) return;
    const d = fresh();
    if (d.ports.drain?.(host)?.signal !== 'interrupt') {
      d.ports.noteNotice?.(host, n);
      if (!bodiesOn(d, host).length) event(d, { kind: 'spot-move', step: 'heard', host, goneBy: n.goneBy, heardSec: Math.round(((d.ports.clock?.() ?? Date.now()) - Date.parse(n.noticeAt)) / 1000), goals: [] });
    }
    move(host, n);
    d.ports.handJobs?.(host);
  };
  saveState(base, readState(base, p));   // the trigger's goal is this file
  const mark = join(base.dir, LISTENER_FILE), queue = p.aws && base.ports.awsNotices?.(p.aws);
  /** From here the listener before this one ends. Its connections are the only ones until those of this one are open: at 18:03 on 12-23 the copies
   *  of the first pass came first, and for 58 s most servers had nobody who listened. A notice of that moment is still on its server. */
  const begin = (): void => {
    marked = true; writeFileSync(`${mark}.${self}.tmp`, JSON.stringify({ pid: self, at: new Date().toISOString() })); renameSync(`${mark}.${self}.tmp`, mark);
    if (queue) void cloudLine(queue, p.aws!, { open: () => !closed && listener(base) === self, say: (step, sec) => event(fresh(), { kind: 'cloud-line', cloud: 'aws', step, sec }), answered: () => { queueAt = new Date().toISOString(); }, take: n => {
    const host = base.ports.spotOf?.(n.instanceId);
    if (!host) return true;   // not a running spot of ours
    if (closed || listener(base) !== self) return false;
    if (n.kind === 'interrupt') hear(host, { noticeAt: n.at, goneBy: new Date(Date.parse(n.at) + p.aws!.noticeSec * 1000).toISOString(), provider: 'aws' });
    else { base.ports.noteAdvice?.(host, n.at, p.aws!.adviceMin); event(fresh(), { kind: 'cloud-line', cloud: 'aws', step: 'advice', host, at: n.at }); }
    return true;
    } }).catch(fault);
  };
  try {
    while (Date.now() < until + (called ? p.handoverSec * 1000 : 0) && (!marked || listener(base) === self)) {
      if (next && !called && Date.now() >= until - p.handoverSec * 1000) { called = true; try { next(); } catch (e) { fault(e); } }
      try {
        const at = statSync(join(base.dir, 'ledger.json')).mtimeMs;
        if (at !== stamp) { busy = [...new Set(rowsOf(base).map(b => b.host))]; stamp = at; }
        if (Date.now() - spotsAt >= 10_000) { spotsAt = Date.now(); spots = [...base.ports.runningSpots?.() ?? []]; }
        hosts = [...new Set([...busy, ...spots])];
        let copying = false;
        for (const host of hosts) {
          const known = base.ports.drain?.(host);   // the cloud's answer to HQ, or a notice of an earlier loop
          if (known?.signal === 'interrupt') { move(host, { noticeAt: new Date(known.at).toISOString(), goneBy: known.time }); continue; }
          if (!watched.has(host) && base.ports.noticeLine) {
            watched.add(host);
            void base.ports.noticeLine(host, () => { answered.set(host, new Date().toISOString()); }).then(n => { if (n) hear(host, n); }).catch(fault).finally(() => watched.delete(host));
          }
          // one copy a pass: each reads the whole ledger, and no notice is heard meanwhile
          if (marked && !copying && busy.includes(host) && !saving.has(host) && Date.now() - (saved.get(host) ?? 0) >= p.saveSec * 1000) {
            copying = true; saved.set(host, Date.now()); saving.add(host); saves++;
            void save(fresh(), host).catch(fault).finally(() => saving.delete(host));
          }
        }
      } catch (e) { fault(e); }
      if (!marked) begin();
      if (Date.now() - heardAt >= HEARD_MS && listener(base) === self) try {
        heardAt = Date.now(); const path = join(base.dir, HEARD_FILE);
        writeFileSync(`${path}.${self}.tmp`, JSON.stringify({ pid: self, since, at: new Date().toISOString(), queue: queueAt, servers: Object.fromEntries(hosts.flatMap(h => answered.has(h) ? [[h, answered.get(h)!]] : [])) } satisfies Heard, null, 1));
        renameSync(`${path}.${self}.tmp`, path);
      } catch (e) { fault(e); }
      // the open connections bring the notice; this only looks which servers have work
      await new Promise(r => setTimeout(r, Math.min(1000, p.retrySec * 500)));
    }
    closed = true; queue?.close?.(); base.ports.endedClose?.();   // the next listener has its own connections
    // a notice heard from here on is the next window's, which waits for its move
    await Promise.all(moving.values());
    saveState(base, readState(base, p));
  } finally { closed = true; queue?.close?.(); base.ports.endedClose?.(); }
  return { outcome: 'ok', watched: hosts.length, moves, saves, ...(lastError ? { lastError } : {}) };
}
