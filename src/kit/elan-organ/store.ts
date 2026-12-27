// kit/elan-organ/store — where an organ keeps its board, channel and memory (ELAN-ORGANS). One directory per organ under the
// state root; the hand board is shared by every organ (one O_EXCL lock · kit/tick-lock).
//   <stateRoot>/elan/organs/<id>/state.json          the organ's shared board (units → slot · captain · channel · stats)
//   <stateRoot>/elan/organs/<id>/channel-g<n>.jsonl  the organ channel of generation n (every move = one signal) — removed at
//                                                    dissolution (its count stays in the memory note)
//   <stateRoot>/elan/organs/<id>/memory.jsonl        one memory note per dissolution (kept · the next formation reads the last)
//   <stateRoot>/elan/organs/hand-board.json          hand claims ⊕ open hand requests of every organ
//   <stateRoot>/elan/missing-organs.jsonl            the Elan intelligence contract list (agent = organ:<id>) — `eln elan missing-organs`
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { isPidAlive } from '../../process/pid-liveness.js';
import { processBirthId } from '../../self-dev/run-store.js';
import { acquireTickLock, type LockTaken } from '../tick-lock/index.js';
import { appendJsonl, missingOrgansPath } from '../elan-resident/contract.js';
import type { OrganSpec } from './spec.js';
import { dormantState, emptyBoard, missingRows, organTick, type HandBoard, type OrganFacts, type OrganMemoryNote, type OrganState, type OrganTickDeps, type OrganTickResult } from './tick.js';
import type { OrganEventLine } from './events.js';
import { loadOrganRetryPolicy, type OrganRetryPolicy } from './retry.js';

export class OrganGenerationFenced extends Error {
  constructor() { super('organ generation changed'); }
}

export const organsStateRoot = (stateRoot: string): string => join(stateRoot, 'elan', 'organs');
export const organDir = (stateRoot: string, id: string): string => join(organsStateRoot(stateRoot), id);
export const organStatePath = (stateRoot: string, id: string): string => join(organDir(stateRoot, id), 'state.json');
export const organMemoryPath = (stateRoot: string, id: string): string => join(organDir(stateRoot, id), 'memory.jsonl');
export const organChannelPath = (stateRoot: string, id: string, generation: number): string => join(organDir(stateRoot, id), `channel-g${generation}.jsonl`);
export const handBoardPath = (stateRoot: string): string => join(organsStateRoot(stateRoot), 'hand-board.json');

/** Recover only a role recorded for this exact organ, slot, Elan and completed lifetime. Conflicts remain unknown. */
export function legacyElanRole(stateRoot: string | undefined, row: Readonly<import('../../loop-agent/v5/elan-ledger.js').ElanRow>): string | null {
  if (!stateRoot) return null;
  const organ = /^organ:([A-Za-z0-9_-][A-Za-z0-9_.-]*)$/u.exec(row.owner)?.[1];
  if (!organ || !row.parent?.startsWith(`${row.owner}:`) || !row.endedAt) return null;
  const slot = row.parent.slice(row.owner.length + 1);
  if (!slot) return null;
  const from = Date.parse(row.claimedAt), to = Date.parse(row.endedAt);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  const dir = organDir(stateRoot, organ);
  let files: string[];
  try { files = readdirSync(dir).filter(f => /^events-g\d+\.jsonl$/u.test(f)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  const roles = new Set<string>();
  for (const file of files) for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const event: unknown = JSON.parse(line);
    if (!event || typeof event !== 'object') throw new Error(`invalid organ event: ${file}`);
    const e = event as Record<string, unknown>;
    if (e.v !== 1 || e.type !== 'node.started' || e.organ !== organ || e.elan !== row.id || e.slot !== slot) continue;
    const at = typeof e.at === 'string' ? Date.parse(e.at) : NaN;
    if (at >= from && at <= to && typeof e.dept === 'string' && e.dept.trim()) roles.add(e.dept);
  }
  return roles.size === 1 ? [...roles][0]! : null;
}

const readJson = <T>(p: string): T | null => { if (!existsSync(p)) return null; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(join(p, '..'), { recursive: true }); const tmp = `${p}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(v, null, 1)); renameSync(tmp, p); };

export const readOrganState = (stateRoot: string, id: string): OrganState | null => readJson<OrganState>(organStatePath(stateRoot, id));
export const readHandBoard = (stateRoot: string): HandBoard => readJson<HandBoard>(handBoardPath(stateRoot)) ?? emptyBoard();
export function readOrganMemory(stateRoot: string, id: string): OrganMemoryNote[] {
  const p = organMemoryPath(stateRoot, id);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as OrganMemoryNote]; } catch { return []; } });
}

/** Share the deadline and retry schedule across async ticks and synchronous board writers. */
function* waitForBoardLock(root: string, operation: string, policy: OrganRetryPolicy['lock']): Generator<number, LockTaken> {
  mkdirSync(root, { recursive: true });
  const name = 'hand-board.lock';
  const deadline = performance.now() + policy.waitMs;
  while (true) {
    const lock = acquireTickLock(root, new Date(), { fileName: name });
    if (!lock.held) return lock;
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(`organ board busy during ${operation}: ${name} held by pid ${lock.pid} after ${policy.waitMs}ms`);
    yield Math.min(policy.retryMs, remaining);
  }
}

function takeBoardLock(root: string, operation: string): LockTaken {
  const attempts = waitForBoardLock(root, operation, loadOrganRetryPolicy().lock);
  const sleeper = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  let attempt = attempts.next();
  while (!attempt.done) {
    Atomics.wait(sleeper, 0, 0, attempt.value);
    attempt = attempts.next();
  }
  return attempt.value;
}

/** One tick with its writes: state · board (under the shared lock) · channel signals ·
 *  memory note · missing-organ rows. Returns the pure result. */
export async function runOrganTick(spec: OrganSpec, stateRoot: string, facts: OrganFacts, now: Date, deps: OrganTickDeps = {}, expectedGeneration?: number, expectedPhase?: 'active' | 'dormant'): Promise<OrganTickResult> {
  const retryPolicy = deps.retryPolicy ?? loadOrganRetryPolicy();
  const attempts = waitForBoardLock(organsStateRoot(stateRoot), 'tick', retryPolicy.lock);
  let attempt = attempts.next();
  while (!attempt.done) {
    await Bun.sleep(attempt.value);
    attempt = attempts.next();
  }
  const lock = attempt.value;
  try {
    const prev = readOrganState(stateRoot, spec.id);
    if (deps.triggerWork && prev?.phase === 'active' &&
        (prev.generationOwner || prev.liveUnits || prev.slots.some(s => s.status === 'running'))) {
      throw new Error('Organ generation already in progress');
    }
    if (expectedGeneration !== undefined && ((prev?.generation ?? 0) !== expectedGeneration || (expectedPhase !== undefined && (prev?.phase ?? 'dormant') !== expectedPhase))) throw new OrganGenerationFenced();
    const owner = prev?.phase === 'active' ? prev.generationOwner : undefined;
    const caller = facts.generationOwner;
    const changingOwner = !!owner && !!caller && (owner.host !== caller.host || owner.pid !== caller.pid || owner.start !== caller.start);
    // A locally confirmed dead process may resume without a host census. Never
    // infer a remote process death from a local PID or from missing host facts.
    if (changingOwner && !(owner.host === caller.host && organOwnerGone(owner))) {
      if (facts.hosts?.[owner.host] !== 'down' || facts.hosts?.[caller.host] !== 'up') throw new OrganGenerationFenced();
      const election = await organTick(spec, prev, { ...facts, pending: null }, readHandBoard(stateRoot), now, { retryPolicy });
      const captain = election.state.captain;
      const body = election.state.slots.find(s => s.id === captain?.key)?.body;
      const captainHost = facts.placement?.[body ?? captain?.key ?? ''];
      if (!election.moves.some(m => m.kind === 'elect') || captainHost !== caller.host) throw new OrganGenerationFenced();
    }
    let r = await organTick(spec, prev, facts, readHandBoard(stateRoot), now, { ...deps, retryPolicy });
    writeJson(handBoardPath(stateRoot), r.board);
    const gen = r.note?.generation ?? r.state.generation;
    if (gen > 0) for (const m of r.moves) appendJsonl(organChannelPath(stateRoot, spec.id, gen), { at: now.toISOString(), organ: spec.id, ...m });
    const note = r.note;
    if (note) {
      if (facts.workResults && !note.unitsDone.length) {
        const last = readOrganMemory(stateRoot, spec.id).at(-1);
        if (last && !last.unitsDone.length && last.generation === gen - 1) {
          r = { ...r, missing: [...r.missing, { kpi: 'organ_output', organ: spec.supervisor.ref,
            why: `No output in generations ${last.generation} and ${gen}. Supervisor review required before retry.` }] };
        }
      }
      appendJsonl(organMemoryPath(stateRoot, spec.id), note);
      rmSync(organChannelPath(stateRoot, spec.id, note.generation), { force: true });
    }
    for (const m of missingRows(r)) appendJsonl(missingOrgansPath(stateRoot), { at: now.toISOString(), agent: `organ:${spec.id}`, ...m });
    if (r.state.phase === 'active' && facts.generationOwner) r.state.generationOwner = facts.generationOwner;
    writeJson(organStatePath(stateRoot, spec.id), r.state);
    return r;
  } finally { lock.release(); }
}

/** organ-event@1 lines of generation n (ELAN-ORGAN-LIVE-STARTELAN) — kept after dissolution: it IS the recording the swarm view replays. */
export const organEventsPath = (stateRoot: string, id: string, generation: number): string => join(organDir(stateRoot, id), `events-g${generation}.jsonl`);
export function appendOrganEvent(stateRoot: string, line: { readonly organ: string; readonly gen: number }): void {
  appendJsonl(organEventsPath(stateRoot, line.organ, line.gen), line);
}
export function readOrganEvents(stateRoot: string, id: string, generation: number): Record<string, unknown>[] {
  const p = organEventsPath(stateRoot, id, generation);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
}

export const STALE_ORGAN_OWNER = 'superseded-stale-owner';

export function organOwnerGone(owner: OrganState['generationOwner']): boolean {
  if (!owner || owner.host !== hostname()) return false;
  if (!isPidAlive(owner.pid)) return true;
  const start = owner.start && processBirthId(owner.pid);
  return !!start && start !== owner.start;
}

export function staleOrganOwner(stateRoot: string, state: OrganState, now: Date): boolean {
  if (organOwnerGone(state.generationOwner)) return true;
  let latest = Date.parse(state.lastTickAt ?? state.formedAt ?? '');
  for (const event of readOrganEvents(stateRoot, state.organ, state.generation)) {
    const at = typeof event?.at === 'string' ? Date.parse(event.at) : NaN;
    if (Number.isFinite(at) && (!Number.isFinite(latest) || at > latest)) latest = at;
  }
  return now.getTime() - latest > loadOrganRetryPolicy().generationStaleSeconds * 1000;
}

export function liveOrganRefusal(state: OrganState): string {
  const run = state.generationOwner?.runId ?? `${state.organ}/g${state.generation}`;
  const body = state.slots.find(slot => slot.status === 'running' && slot.body?.startsWith('elan:'))?.body;
  return `Organ ${state.organ} already has an active CLI generation (${run}). Stop it with ${body ? `eln elan stop ${body.slice('elan:'.length)}` : 'Stop here on its owner decision card'}.`;
}

/** A superseded slot can be released only when its own ledger row confirms a normal end. */
export function confirmOrganSlotStopped(slot: import('./tick.js').OrganSlot, organ: string,
  rows: readonly import('../../loop-agent/v5/elan-ledger.js').ElanRow[], requestStop: (id: string, reason: string) => unknown, reason = 'superseded by new mission'): void {
  const known = rows.filter(row => row.parent === `organ:${organ}:${slot.id}` && `elan:${row.id}` === slot.body);
  if (slot.body && !known.length) throw new Error(`cannot confirm termination of ${slot.body} (${slot.id}): ledger row missing`);
  for (const row of known) {
    if (row.state === 'active') {
      if (!requestStop(row.id, reason)) throw new Error(`cannot stop ${row.id}`);
      throw new Error(`waiting for previous Elans to exit: ${row.id}; retry after termination`);
    }
    if (!row.endedAt || (reason !== STALE_ORGAN_OWNER && (row.reason?.startsWith('orphan:') || row.reason?.startsWith('cleanse:')))) {
      throw new Error(`cannot confirm clean termination of ${row.id}: ${row.reason ?? 'no end receipt'}`);
    }
  }
}

/** Select the fate of an active generation while holding the same board lock as a tick. */
function selectOrganGenerationOnce(stateRoot: string, id: string, resume: boolean, now: Date,
  stop: OrganGenerationStop, expected: OrganState | null, staleOnly: boolean,
  selectedOwner?: Omit<NonNullable<OrganState['generationOwner']>, 'runId'> & { runId?: string }): OrganEventLine | null {
  const lock = takeBoardLock(organsStateRoot(stateRoot), 'generation selection');
  try {
    const state = readOrganState(stateRoot, id);
    if (state?.generation !== expected?.generation || state?.phase !== expected?.phase) throw new OrganGenerationFenced();
    if (selectedOwner && (state?.generationOwner?.host !== expected?.generationOwner?.host ||
        state?.generationOwner?.pid !== expected?.generationOwner?.pid || state?.generationOwner?.start !== expected?.generationOwner?.start)) throw new OrganGenerationFenced();
    if (!state || state.phase !== 'active') return null;
    if (staleOnly && !staleOrganOwner(stateRoot, state, now)) throw new Error(liveOrganRefusal(state));
    const reason = staleOnly ? STALE_ORGAN_OWNER : resume ? 'explicit --resume' : 'superseded by new mission';
    const seq = Math.max(0, ...readOrganEvents(stateRoot, id, state.generation).map(e => typeof e.seq === 'number' ? e.seq : 0));
    const line: OrganEventLine = { v: 1, seq: seq + 1, at: now.toISOString(), organ: id, gen: state.generation,
      type: resume ? 'organ.resumed' : 'organ.superseded', reason, say: reason };
    if (!resume) {
      let waiting: Error | null = null;
      for (const slot of state.slots.filter(s => s.status === 'running')) {
        try { stop(slot, state, reason); } catch (e) {
          if (!(e instanceof Error) || !e.message.startsWith('waiting for previous Elans to exit:')) throw e;
          waiting ??= e;
        }
      }
      if (waiting) throw waiting;
      const board = readHandBoard(stateRoot);
      for (const [hand, claim] of Object.entries(board.claims)) if (claim.organ === id) delete board.claims[hand];
      delete board.requests[id];
      const done = Object.entries(state.units).filter(([, unit]) => unit.done).map(([unit]) => unit);
      const left = Object.entries(state.units).filter(([, unit]) => !unit.done).map(([unit]) => unit);
      const note: OrganMemoryNote = { at: now.toISOString(), organ: id, generation: state.generation, formedAt: state.formedAt ?? now.toISOString(),
        reason, unitsDone: done, unitsLeft: left, taskElans: state.runsUsed, resplits: state.stats.resplits, handWaits: state.stats.handWaits,
        reelections: state.stats.reelections, captains: [...state.stats.captains], membersDown: [...state.stats.membersDown],
        verbsRun: { ...state.stats.verbsRun }, signals: state.channel?.signals ?? 0, lesson: reason };
      writeJson(handBoardPath(stateRoot), board);
      appendJsonl(organMemoryPath(stateRoot, id), note);
      rmSync(organChannelPath(stateRoot, id, state.generation), { force: true });
      writeJson(organStatePath(stateRoot, id), { ...dormantState(id), generation: state.generation, lastTickAt: now.toISOString() });
    }
    if (resume && selectedOwner) {
      // Transfer while holding the tick lock: only this selected process may
      // subsequently tick the generation, including before its first write.
      writeJson(organStatePath(stateRoot, id), { ...state, generationOwner: { ...selectedOwner, runId: selectedOwner.runId ?? `${id}/g${state.generation}` } });
    }
    appendOrganEvent(stateRoot, line);
    return line;
  } finally { lock.release(); }
}

export type OrganGenerationStop = (slot: import('./tick.js').OrganSlot, state: OrganState, reason: string) => void;

/** Retry only an acknowledged stop, re-reading the ledger on each attempt. */
export function selectOrganGeneration(stateRoot: string, id: string, resume: boolean, now: Date,
  stop: OrganGenerationStop, sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)), staleOnly = false,
  selectedOwner?: Omit<NonNullable<OrganState['generationOwner']>, 'runId'> & { runId?: string }): OrganEventLine | null | Promise<OrganEventLine | null> {
  const initial = readOrganState(stateRoot, id);
  const confirmed = new Set<string>();
  const confirm: OrganGenerationStop = (slot, state, reason) => {
    const key = `${slot.id}:${slot.body}`;
    if (!confirmed.has(key)) { stop(slot, state, reason); confirmed.add(key); }
  };
  try { return selectOrganGenerationOnce(stateRoot, id, resume, now, confirm, initial, staleOnly, selectedOwner); }
  catch (e) {
    if (!(e instanceof Error) || !e.message.startsWith('waiting for previous Elans to exit:')) throw e;
    const policy = loadOrganRetryPolicy();
    const interval = policy.backoffSeconds * 1000 / policy.maxPerUnit;
    return (async () => {
      let last = e;
      for (let i = 0; i < policy.maxPerUnit; i++) {
        await sleep(interval);
        try { return selectOrganGenerationOnce(stateRoot, id, resume, new Date(), confirm, initial, staleOnly, selectedOwner); }
        catch (err) {
          if (!(err instanceof Error) || !err.message.startsWith('waiting for previous Elans to exit:')) throw err;
          last = err;
        }
      }
      throw new Error(`stop confirmation timed out: ${last.message}`);
    })();
  }
}

/** Persist delivery independently of the blocked decision; a stable ledger ref makes retries idempotent. */
export function markBlockedNotified(stateRoot: string, id: string, generation: number, unit: string, decision: string): void {
  const lock = takeBoardLock(organsStateRoot(stateRoot), 'notification recording');
  try {
    const state = readOrganState(stateRoot, id);
    const retry = state?.units[unit]?.retry;
    if (!state || state.phase !== 'active' || state.generation !== generation || !retry?.blocked) throw new Error('blocked unit changed before notification was recorded');
    retry.notification = decision;
    writeJson(organStatePath(stateRoot, id), state);
  } finally { lock.release(); }
}
