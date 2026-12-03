// kit/elan-organ/store — where an organ keeps its board, channel and memory (ELAN-ORGANS). One directory per organ under the
// state root; the hand board is shared by every organ (one O_EXCL lock · kit/tick-lock).
//   <stateRoot>/elan/organs/<id>/state.json          the organ's shared board (units → slot · captain · channel · stats)
//   <stateRoot>/elan/organs/<id>/channel-g<n>.jsonl  the organ channel of generation n (every move = one signal) — removed at
//                                                    dissolution (its count stays in the memory note)
//   <stateRoot>/elan/organs/<id>/memory.jsonl        one memory note per dissolution (kept · the next formation reads the last)
//   <stateRoot>/elan/organs/hand-board.json          hand claims ⊕ open hand requests of every organ
//   <stateRoot>/elan/missing-organs.jsonl            the Elan intelligence contract list (agent = organ:<id>) — `eln elan missing-organs`
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireTickLock } from '../tick-lock/index.js';
import { appendJsonl, missingOrgansPath } from '../elan-resident/contract.js';
import type { OrganSpec } from './spec.js';
import { emptyBoard, missingRows, organTick, type HandBoard, type OrganFacts, type OrganMemoryNote, type OrganState, type OrganTickDeps, type OrganTickResult } from './tick.js';

export const organsStateRoot = (stateRoot: string): string => join(stateRoot, 'elan', 'organs');
export const organDir = (stateRoot: string, id: string): string => join(organsStateRoot(stateRoot), id);
export const organStatePath = (stateRoot: string, id: string): string => join(organDir(stateRoot, id), 'state.json');
export const organMemoryPath = (stateRoot: string, id: string): string => join(organDir(stateRoot, id), 'memory.jsonl');
export const organChannelPath = (stateRoot: string, id: string, generation: number): string => join(organDir(stateRoot, id), `channel-g${generation}.jsonl`);
export const handBoardPath = (stateRoot: string): string => join(organsStateRoot(stateRoot), 'hand-board.json');

const readJson = <T>(p: string): T | null => { if (!existsSync(p)) return null; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(join(p, '..'), { recursive: true }); const tmp = `${p}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(v, null, 1)); renameSync(tmp, p); };

export const readOrganState = (stateRoot: string, id: string): OrganState | null => readJson<OrganState>(organStatePath(stateRoot, id));
export const readHandBoard = (stateRoot: string): HandBoard => readJson<HandBoard>(handBoardPath(stateRoot)) ?? emptyBoard();
export function readOrganMemory(stateRoot: string, id: string): OrganMemoryNote[] {
  const p = organMemoryPath(stateRoot, id);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as OrganMemoryNote]; } catch { return []; } });
}

/** One tick with its writes: state · board (under the shared lock — busy = this tick runs without hands) · channel signals ·
 *  memory note · missing-organ rows. Returns the pure result. */
export async function runOrganTick(spec: OrganSpec, stateRoot: string, facts: OrganFacts, now: Date, deps: OrganTickDeps = {}): Promise<OrganTickResult> {
  const root = organsStateRoot(stateRoot);
  mkdirSync(root, { recursive: true });
  const lock = acquireTickLock(root, now, { fileName: 'hand-board.lock' });
  const held = !lock.held && 'release' in lock;
  try {
    const prev = readOrganState(stateRoot, spec.id);
    const r = await organTick(spec, prev, held ? facts : { ...facts, hands: null }, readHandBoard(stateRoot), now, deps);
    if (held) writeJson(handBoardPath(stateRoot), r.board);
    const gen = r.note?.generation ?? r.state.generation;
    if (gen > 0) for (const m of r.moves) appendJsonl(organChannelPath(stateRoot, spec.id, gen), { at: now.toISOString(), organ: spec.id, ...m });
    if (r.note) {
      appendJsonl(organMemoryPath(stateRoot, spec.id), r.note);
      rmSync(organChannelPath(stateRoot, spec.id, r.note.generation), { force: true });
    }
    for (const m of missingRows(r)) appendJsonl(missingOrgansPath(stateRoot), { at: now.toISOString(), agent: `organ:${spec.id}`, ...m });
    writeJson(organStatePath(stateRoot, spec.id), r.state);
    return r;
  } finally { if (held) (lock as { release(): void }).release(); }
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
