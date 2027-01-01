// FLEET-PLACE-IN-TWO-MINUTES — fill a freed seat between two conductor runs, or between two nodes of one.
// S: goals wait verified by the hundreds, yet a seat was filled once per conductor run (every 8.5 min, 3.5 min into it · 12-22 median).
// Q: how does a seat get its next goal within two minutes of being freed, with the same admission, brain and version rules?
// A: a short loop asks the hosts which batches ended (read-only, all hosts at once). Only when one ended, a host gained room, or a new
//    goal is ready while a host has room does it take the ledger turn and run the same nodes: harvest of those batches, autopsy,
//    execution, place. It launches nothing itself.
// 세 얼굴: 관측 = `refill` events (why · freed at · seconds from freed to placed) ⊕ refill.json / 판단 근거 = refillWhy (pure) /
//          수복과 인계 = a pass that finds the ledger taken leaves the work to the next one; the conductor's own place node stays as it was.
import { renewLeasesBetween } from './body-lease.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { endedScript } from './body-ended.js';
import { goalQueueFiles, queuedGoalWrites } from './goal-queue.js';
import { REFILL_FILE } from '../run-table/index.js';
import { isRepairKind } from './index.js';
import { endTurn, standInLine, tryTurn, turnHolder } from './turn.js';
import { askBeforeTurn, atTurn, captainHoldsOver, conductorLockHolder, cutOffLaunches, event, heldHosts, hostBatchRoom, leaveStarters, lightBatchRoom, loadsAtTurn, nodeAutopsy, nodeCheckpoint, nodeExecution, nodeHarvest, nodePlace, nodeVerify, readBeforeTurn, readLedger, readRecoveryBriefs, readyWithoutBrain, runPendingLaunches, saveLedger, takeQueuedGoals, takesSlot, timedDeps, writeGoalRow, type BatchRow, type ConductorDeps, type GoalRow, type LaunchJob } from './graph-nodes.js';
import { reclaimSeats } from './seat-lease.js';
import { preparedStartsSent } from './graph-nodes.js';
import { goalsInChunk } from './lend-policy.js';
import { askLeavingSpots, type LeavingIo } from '../../res-graphs/spot-leaving-ask.js';

export interface RefillPolicy { readonly loopSec: number; readonly everySec: number; readonly roomSec: number; readonly placeBudgetSec: number; readonly turnWaitSec: number; readonly launchWaitSec: number; readonly leavingSec: number; readonly leaseSec: number; readonly probeTimeoutSec: number; readonly probeMaxWaitSec: number; readonly jobsSec: number }
/** What the last pass left behind: the room it saw on each host, the goals it could not place, and the ended batches it has harvested
 *  once (one whose result could not be read then is the conductor's to read, not news every 20 seconds). */
export interface RefillState { readonly at: string; readonly run: string; readonly room: Readonly<Record<string, number>>; readonly left: readonly string[]; readonly more: boolean; readonly tried: readonly string[] }
export interface EndedBatch { readonly id: string; /** when it wrote its result · null = not known */ readonly at: string | null }
export { REFILL_FILE };
export const refillRun = (runId: string): string => `refill-${runId}`;

/** Why a pass is due now · null = nothing changed since the last one, so a host that refused is not asked again and again. */
export function refillWhy(ended: readonly EndedBatch[], room: Readonly<Record<string, number>>, ready: readonly string[], last: RefillState | null, takenBack: readonly string[] = [], queued = 0): string | null {
  if (takenBack.length) return `${takenBack.join(', ')} is taken back`;
  if (ended.length) return `${ended.length} batch(es) ended`;
  if (queued > 0) return `${queued} goal(s) in queue`;
  const open = Object.keys(room).filter(h => room[h]! > 0);
  if (!open.length || !ready.length) return null;
  if (!last) return 'first pass';
  if (last.more) return 'the last pass ran out of time';
  const grew = open.filter(h => room[h]! > (last.room[h] ?? 0));
  if (grew.length) return `new room on ${grew.join(', ')}`;
  const left = new Set(last.left), fresh = ready.filter(id => !left.has(id));
  return fresh.length ? `${fresh.length} new goal(s) ready` : null;
}

/** What endedScript printed: `<batch> <age in seconds>` a line. The age is the host's own, so its clock may be wrong. */
export function parseEnded(out: string, asked: ReadonlySet<string>): EndedBatch[] {
  return out.split('\n').flatMap(line => {
    const [id, age] = line.trim().split(' ');
    return id && asked.has(id) ? [{ id, at: /^\d+$/.test(age ?? '') ? new Date(Date.now() - Number(age) * 1000).toISOString() : null }] : [];
  });
}
/** One open connection to a host, asked again and again: a look starts no process at HQ. A host that does not answer in time loses its
 *  connection and is asked again after twice the last wait, up to `maxWaitSec`. */
export class HostLine {
  private child: ChildProcess | null = null;
  private waitSec = 0;
  private notBefore = 0;
  private n = 0;
  constructor(private readonly host: string, private readonly o: { argv: readonly string[]; timeoutSec: number; maxWaitSec: number }) {}
  ask(script: string, now = Date.now()): Promise<string | null> {
    if (now < this.notBefore) return Promise.resolve(null);
    if (!this.child) {
      const [ssh, ...args] = this.o.argv.filter(a => a !== '-n'); // -n closes the stdin the questions go through
      this.child = spawn(ssh!, [...args, this.host, 'exec sh'], { stdio: ['pipe', 'pipe', 'ignore'] });
      this.child.stdin!.on('error', () => { /* `close` answers for it */ });
    }
    const child = this.child, end = `== ${++this.n}`;
    return new Promise(done => {
      let out = '';
      const finish = (answer: string | null) => {
        clearTimeout(timer); child.stdout!.off('data', read); child.off('close', gone); child.off('error', gone);
        if (answer === null) { this.close(); this.waitSec = Math.min(this.o.maxWaitSec, Math.max(this.o.timeoutSec, this.waitSec * 2)); this.notBefore = Date.now() + this.waitSec * 1000; }
        else this.waitSec = 0;
        done(answer);
      };
      const read = (chunk: unknown) => { out += String(chunk); const at = out.indexOf(`${end}\n`); if (at >= 0) finish(out.slice(0, at)); };
      const gone = () => finish(null), timer = setTimeout(gone, this.o.timeoutSec * 1000);
      child.stdout!.on('data', read); child.on('close', gone); child.on('error', gone);
      child.stdin!.write(`${script}\necho "${end}"\n`);
    });
  }
  close(): void { this.child?.kill(); this.child = null; }
}
/** The live reader: every host asked at the same time over its own line. A batch in the gateway's queue has no line; `jobs` names the ones
 *  that ended (a command per job at HQ, so every `jobsSec` only). When they ended is not told there. */
export function endedReader(o: { argv: readonly string[]; timeoutSec: number; maxWaitSec: number; work: (id: string) => string;
  jobsSec: number; gateway: (host: string) => boolean; jobs: (ids: string[]) => readonly string[] | null }) {
  const lines = new Map<string, HostLine>(); let jobsAt = 0;
  const read = async (rows: readonly BatchRow[]): Promise<EndedBatch[]> => {
    const hosts = new Map<string, BatchRow[]>();
    const queued = rows.filter(b => b.gateway || o.gateway(b.host));
    for (const b of rows) if (!queued.includes(b)) hosts.set(b.host, [...hosts.get(b.host) ?? [], b]);
    const askJobs = queued.length > 0 && Date.now() - jobsAt >= o.jobsSec * 1000;
    if (askJobs) jobsAt = Date.now();
    const jobs = askJobs ? o.jobs(queued.map(b => b.id)) ?? [] : [];
    for (const [host, line] of lines) if (!hosts.has(host)) { line.close(); lines.delete(host); }
    const direct = (await Promise.all([...hosts].map(async ([host, own]) => {
      if (!lines.has(host)) lines.set(host, new HostLine(host, o));
      return parseEnded(await lines.get(host)!.ask(endedScript(own, o.work)) ?? '', new Set(own.map(b => b.id)));
    }))).flat();
    return [...direct, ...jobs.map(id => ({ id, at: null }))];
  };
  return Object.assign(read, { close: () => { for (const line of lines.values()) line.close(); lines.clear(); } });
}
const readState = (d: ConductorDeps): RefillState | null => { try { return JSON.parse(readFileSync(join(d.dir, REFILL_FILE), 'utf8')) as RefillState; } catch { return null; } };
const roomOf = (live: ConductorDeps): Record<string, number> => {
  // one reading of the facts for all hosts: with one for each question this took 8 s, twice in a pass (12-23)
  const read = live.ports.roomReader?.(), d: ConductorDeps = read ? { ...live, ports: { ...live.ports, resourceRoom: read } } : live;
  const l = readLedger(d), held = heldHosts(d, l);
  return Object.fromEntries(d.ports.hosts(d.policy.placement.purpose).filter(h => !held.has(h) && !d.ports.drain?.(h) && !d.ports.goingAway?.(h))
    // A host too small for one more child harness may still have seats for small bodies.
    .map(h => { const r = hostBatchRoom(d, l, h); return [h, Math.max(r.left, lightBatchRoom(d, l, h, r.placed)?.left ?? 0)]; }));
};
const placedOut = (d: ConductorDeps): BatchRow[] => Object.values(readLedger(d).batches).filter(b => b.state === 'placed' && takesSlot(b) && !b.launching);
/** Did each freed seat get work in this pass? A seat counts as filled by a batch placed on the same host, one for one; a mission that is
 *  not seen running yet, work on another host, and an end without a known time leave it unmeasured (`sec` null). */
export function seatsFilled(ended: readonly EndedBatch[], batches: Readonly<Record<string, BatchRow>>, before: ReadonlySet<string>, now: number): Array<{ readonly ended: string; readonly host: string; readonly placed: string | null; readonly sec: number | null }> {
  const fresh = Object.values(batches).filter(b => !before.has(b.id) && b.state === 'placed' && !b.launching && (b.executionPath !== 'mission' || b.missionVerifiedAt));
  return [...ended].sort((a, b) => (a.at ?? '~').localeCompare(b.at ?? '~')).map(e => {
    const own = batches[e.id], host = own?.host ?? '', i = own?.state === 'placed' ? -1 : fresh.findIndex(b => b.host === host), placed = i < 0 ? null : fresh.splice(i, 1)[0]!.id;
    return { ended: e.id, host, placed, sec: placed && e.at ? Math.round((now - Date.parse(e.at)) / 1000) : null };
  });
}
const LEFT_LONG_AGO_MS = 10 * 60_000; // not-policy: a cloud gives 30 s to 2 min; a server that stands this long after its time is not being taken back
/** The servers with a placed batch that are being taken back now. TAKEN-BACK-ONLY-ONCE (12-31): one server stood 90 minutes past its time and still worked. Every
 *  minute began a pass for it, each took 13 to 32 s of the ledger's turn for one more last copy, and no pass brought anything. Past its time the ordinary rounds have it. */
const takenBackOf = (d: ConductorDeps, rows: readonly BatchRow[]): string[] => { const now = d.ports.clock?.() ?? Date.now();
  return [...new Set(rows.filter(b => { const drain = b.gateway ? null : d.ports.drain?.(b.host); return drain?.signal === 'interrupt' && !(Date.parse(drain.time) + LEFT_LONG_AGO_MS <= now); }).map(b => b.host))]; };
/** One question to the cloud about every server with placed work; a server it takes back gets its notice file, which `drain` reads. */
export function askLeaving(d: Pick<ConductorDeps, 'dir' | 'now' | 'runId'>, stateRoot: string, rows: readonly BatchRow[], io?: LeavingIo): void {
  const said = askLeavingSpots(stateRoot, +d.now, rows.filter(b => !b.gateway).map(b => ({ status: 'running' as const, host: b.host })), io);
  if (said && (said.leaving.length || Object.keys(said.notAsked).length)) event(d, { kind: 'cloud-asked', asked: said.asked, leaving: said.leaving, notAsked: said.notAsked });
}
const readyOf = (d: ConductorDeps): string[] => {
  const l = readLedger(d), inChunk = goalsInChunk(l);   // free again when the chunk ends: that is news, so a pass starts for it
  return Object.values(l.goals).filter(g => !inChunk.has(g.id) && (g.status === 'verified' || (g.status === 'routed' && readyWithoutBrain(g, d.policy, d.goalSize)))).map(g => g.id);
};

async function prepareRefillFactsBeforeTurn(d: ConductorDeps): Promise<{ recovery: Map<string, string>; ports: ConductorDeps['ports'] }> {
  const fromQueue = queuedGoalWrites(d.dir).flatMap(w => w.op === 'launch' || w.op === 'repair' ? [w.row as GoalRow] : []);
  const targets = [...Object.values(readLedger(d).goals), ...fromQueue]
    .filter(g => g.status === 'routed' && readyWithoutBrain(g, d.policy, d.goalSize));
  const recovery = await readRecoveryBriefs(d, new Set(targets.filter(g => g.id.startsWith('FU-RECOVERY-')).map(g => g.id)));
  if (!d.ports.mergedFiles) return { recovery, ports: d.ports };
  const cached = new Map<number, string[] | null>();
  for (const g of targets) {
    if (g.split || isRepairKind(g.kind, d.policy)) continue;
    const text = [g.title, g.done, ...(g.contract?.core.map(r => r.claim) ?? []), ...(g.contract?.edges.flatMap(r => [r.case, r.expect]) ?? [])].join('\n');
    for (const m of text.matchAll(/#(\d{4,6})\b/g)) {
      const pr = Number(m[1]);
      if (!cached.has(pr)) { try { cached.set(pr, d.ports.mergedFiles(pr)); } catch { cached.set(pr, null); } }
    }
  }
  return { recovery, ports: { ...d.ports, mergedFiles: (pr: number) => cached.get(pr) ?? null } };
}

/** One look, and one placement pass when something changed. */
export async function nodeRefill(deps: ConductorDeps, known?: readonly EndedBatch[], takenBack: readonly string[] = []): Promise<Record<string, unknown> & { outcome: string }> {
  const { placeBudgetSec } = deps.policy.refill;
  let d: ConductorDeps = { ...deps, runId: refillRun(deps.runId), policy: { ...deps.policy, placement: { ...deps.policy.placement, placeBudgetSec } } };
  const started = Date.now(), last = readState(d);
  // where the time of a pass goes, step by step
  const steps: Record<string, number> = {};
  let stepAt = started;
  const step = (name: string): void => { const now = Date.now(); steps[name] = (steps[name] ?? 0) + now - stepAt; stepAt = now; };
  const save = (s: Omit<RefillState, 'at' | 'run'>) => {
    const path = join(d.dir, REFILL_FILE), tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), run: d.runId, ...s } satisfies RefillState)); renameSync(tmp, path);
  };
  const out = placedOut(d);
  const ended = (known ?? (out.length ? await d.ports.endedBatches?.(out) ?? [] : [])).filter(b => !last?.tried.includes(b.id));
  const room = roomOf(d);
  const why = refillWhy(ended, room, readyOf(d), last, takenBack, goalQueueFiles(d.dir)) ?? (cutOffLaunches(d, readLedger(d)).length ? 'reconcile cut-off launch' : captainHoldsOver(readLedger(d), d.now).length ? 'the time of a captain is over' : null);
  if (!why) { save({ ...(last ?? { left: [], more: false, tried: [] }), room }); return { outcome: 'none', more: Object.values(readLedger(d).batches).some(b => b.state === 'placed' && b.launching) }; }
  const ids = new Set(ended.map(b => b.id)), ahead = ended.length ? await readBeforeTurn(d, ids) : undefined;
  // REFILL-WAITS-FOR-ITS-TURN (12-23 11:38Z: nine minutes without a pass, 12 seats free. It peeked once, saw a node at work and went away without a
  // word; it got in two or three times an hour). It asks the servers first and stands in line meanwhile. A holder that takes no turns is not waited for.
  const held = conductorLockHolder(d);
  if (held && !held.turns) return { outcome: 'busy', why, holder: held.run };
  step('ended'); d = await askBeforeTurn(d); step('ask');
  const beforeFacts = await prepareRefillFactsBeforeTurn(d);
  step('facts');
  const lineFrom = Date.now(), lineMs = Math.min(deps.policy.refill.turnWaitSec, deps.policy.lock.turnWaitSec) * 1000, line = standInLine(d);
  try { while (!line.next() || !tryTurn(d)) {
    if (Date.now() - lineFrom >= lineMs) {
      const holder = turnHolder(d)?.run ?? 'unknown';
      event(d, { kind: 'refill-late', why, holder, waitedMs: Date.now() - lineFrom });
      return { outcome: 'busy', why, holder };
    }
    await new Promise(r => setTimeout(r, 200)); // the same step as withTurn: the gaps between two nodes are short
  } } finally { line.leave(); }
  let harvestMs: Record<string, number> = {}, before!: Set<string>, place!: Record<string, unknown>, queue!: { taken: unknown[] }, ready = 0, waitedMs = 0, queuedLaunches: LaunchJob[] = [];
  try {
    const holder = conductorLockHolder(d);
    if (holder && !holder.turns) return { outcome: 'busy', why, holder: holder.run };
    waitedMs = Date.now() - started; step('line');
    // RECLAIMED-BODY-GOES-ON: results first, then a last copy of what is unfinished, and the goals go back in line for the placement below
    d = atTurn(d);
    const timed = timedDeps(d), t = timed.d;
    for (const host of takenBack) { nodeHarvest(t, host); step('takenBack'); nodeCheckpoint(t, host, true); step('lastCopy'); }
    if (ended.length && nodeHarvest(ahead ? { ...t, ahead } : t, undefined, ids).outcome === 'failures') { step('harvest'); nodeAutopsy(t); step('autopsy'); } else step('harvest');
    harvestMs = timed.spentMs();
    const l = readLedger(d);
    queue = takeQueuedGoals(d, l);
    const writeDeps: ConductorDeps = { ...d, goalSize: undefined, ports: beforeFacts.ports };
    let wrote = false;
    for (const g of Object.values(l.goals)) {
      if (g.status === 'routed' && readyWithoutBrain(g, d.policy, d.goalSize)) {
        if (writeGoalRow(writeDeps, l, g.id, null, beforeFacts.recovery)) wrote = true;
      }
    }
    if (wrote) saveLedger(d, l);
    const hasWritten = wrote || Object.values(l.goals).some(g => g.status === 'written');
    ready = hasWritten ? ((nodeVerify(d).pass as string[] | undefined)?.length ?? 0) : 0;
    step('verify'); nodeExecution(atTurn(d)); step('plan');
    d = await loadsAtTurn(d); step('loads');
    before = new Set(Object.keys(readLedger(d).batches));
    place = nodePlace({ ...atTurn(d), deferLaunch: d.deferLaunch ?? true });
    queuedLaunches = (place.queuedLaunches as LaunchJob[] | undefined) ?? []; step('place');
  } finally { endTurn(d); }
  const launched = queuedLaunches.length ? await runPendingLaunches(atTurn(d), queuedLaunches, deps.policy.refill.launchWaitSec * 1000) : null;
  step('start');
  const after = roomOf(d), more = ((place.holds ?? []) as Array<{ code: string; goals: number }>).some(h => h.code === 'place-time' && h.goals > 0) || !!launched?.open.length || (!!launched?.failed.length && Object.entries(after).some(([h, n]) => n > 0 && !launched.failed.some(f => f.host === h)));
  const open = new Set(out.map(b => b.id));
  save({ room: after, left: readyOf(d), more, tried: [...(last?.tried ?? []).filter(id => open.has(id)), ...ended.map(b => b.id)] });
  const seats = seatsFilled(ended, readLedger(d).batches, before, Date.now()), secs = seats.flatMap(s => s.sec === null ? [] : [s.sec]);
  step('after');
  const placedGoals = launched ? launched.placed.reduce((n, p) => n + p.goals, 0) : Number(place.goals ?? 0);
  const startedCount = launched ? launched.pending.length + launched.open.length : Number(place.started ?? 0);
  const resultText = launched ? (launched.placed.length ? 'placed' : launched.pending.length ? 'Awaiting mission status' : launched.open.length ? 'Awaiting the start' : launched.failed.map(f => `${f.host}: ${f.detail}`).join(' · ') || 'refused') : String(place.why ?? place.outcome);
  const row = { why, result: resultText.slice(0, 200), ended: ended.map(b => b.id), taken: queue.taken.length, ready, steps, harvestMs, placed: placedGoals, started: startedCount, ...(launched?.open.length ? { open: launched.open } : {}), waitedMs, tookMs: Date.now() - started,
    ...(takenBack.length ? { takenBack } : {}),
    // the KPI: the longest wait of a seat that this pass filled, to the end of the pass
    ...(seats.length ? { seats, freedToPlacedSec: secs.length ? Math.max(...secs) : 'unmeasured' } : {}) };
  event(d, { kind: 'refill', ...row });
  return { outcome: row.placed + row.started ? 'placed' : 'none', more, ...row };
}
/** The trigger's body. Every `leavingSec` the cloud is asked which servers with work it takes back (the minute triggers for that came round every 10 min
 *  on 12-23). It asks the hosts every `everySec` until `loopSec` is used. Room and new goals, which cost HQ a whole ledger read, are
 *  looked at every `roomSec`, at once when a batch ended, and at the next look when a pass ran out of time with work left. */
export async function refillLoop(fresh: () => ConductorDeps, p: RefillPolicy, one: typeof nodeRefill = nodeRefill): Promise<Record<string, unknown> & { outcome: string }> {
  const until = Date.now() + p.loopSec * 1000, seen: Record<string, number> = {}, base = fresh();
  let again = false, placed = 0, looks = 0, roomAt = 0, leavingAt = 0, leaseAt = 0, renewed = 0, runsAt = 0, stamp = -1, rows: BatchRow[] = [], lastError: string | undefined;
  try {
    for (;;) {
      looks++;
      try {
        const at = statSync(join(base.dir, 'ledger.json')).mtimeMs;
        if (at !== stamp) { rows = placedOut(base); stamp = at; }
        if (rows.length && Date.now() - leaseAt >= p.leaseSec * 1000) { leaseAt = Date.now(); renewed += await renewLeasesBetween(base, rows); }
        // FLEET-PR-RUNS-START-ON-TIME: only the review-waiver tick started these, and all its windows from 22:03 on 12-23 were folded behind «tick_spawn 4/4».
        if (base.ports.startPrRuns && Date.now() - runsAt >= p.roomSec * 1000) {
          runsAt = Date.now();
          const r = await base.ports.startPrRuns();
          if (r.started.length) event(base, { kind: 'pr-runs', started: r.started, running: r.walking });
        }
        const tried = new Set(readState(base)?.tried), ended = (rows.length ? await base.ports.endedBatches?.(rows) ?? [] : []).filter(b => !tried.has(b.id));
        let back: string[] = [];
        if ((rows.length || base.ports.busyFolders) && Date.now() - leavingAt >= p.leavingSec * 1000) { leavingAt = Date.now(); base.ports.renewRelays?.(); await reclaimSeats(fresh()); base.ports.askLeaving?.(rows); back = takenBackOf(base, rows); }
        if (ended.length || back.length || again || goalQueueFiles(base.dir) > 0 || Date.now() - roomAt >= p.roomSec * 1000) {
          roomAt = Date.now();
          const r = await one(fresh(), ended, back);
          again = r.more === true || (again && r.outcome === 'busy');
          seen[r.outcome] = (seen[r.outcome] ?? 0) + 1; placed += Number(r.placed ?? 0) + Number(r.started ?? 0);
        }
      // 12-23 12:17Z: a pass died on «database is locked» in its first second, and the next one came only with the next look at the room.
      } catch (e) { again = true; lastError = String(e).slice(0, 300); seen.error = (seen.error ?? 0) + 1; }
      if (Date.now() + p.everySec * 1000 >= until) break;
      await new Promise(r => setTimeout(r, p.everySec * 1000));
    }
  } finally { base.ports.endedClose?.(); await preparedStartsSent(); leaveStarters(); }
  const { user, system } = process.cpuUsage();
  return { outcome: seen.error && Object.keys(seen).length === 1 ? 'error' : 'ok', looks, passes: seen, placed, renewed, cpuSec: Math.round((user + system) / 1e6), ...(lastError ? { lastError } : {}) };
}
