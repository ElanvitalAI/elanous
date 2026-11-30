// kit/work-pull/stimulus-learning — WORK-STIMULUS-PULL skill reinforcement store (Bonabeau·Theraulaz 1998).
//
// Each completed cell by (seat, area) increments that hand's area completion count, lowering its response threshold
// for that area on subsequent pulls (max(min, initial - completions * skill_step)).
// Persisted atomically to `<stateRoot>/steward/stimulus-learning.json` (fail-open on read/write) with an in-memory
// implementation for deterministic tests and simulations.
// 세 얼굴: 관측 = `<stateRoot>/steward/stimulus-learning.json` (seat → area → count) ⊕ work-next row threshold ·
//          판단 근거 = exact completion counts keyed by (seat, area) ·
//          수복과 인계 = unreadable file starts from empty counts (never blocks a claim).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Fact } from '../../fed-state/ledger.js';
import { handWorkEvents } from '../../fed-state/work-event.js';

export interface StimulusLearningRecord {
  readonly seat: string;
  readonly area: string;
  readonly cellId: string;
  readonly at?: string;
}

export interface StimulusLearningStore {
  /** Number of completed cells for `(seat, area)`. */
  count(seat: string, area: string): number;
  /** Record one completed cell (idempotent per `seat|cellId` so replayed done events never double-count). */
  recordCompletion(input: StimulusLearningRecord): { readonly count: number; readonly recorded: boolean };
  /** Read-only snapshot of seat → area → count. */
  snapshot(): Readonly<Record<string, Readonly<Record<string, number>>>>;
}

interface PersistedLearning {
  version: 1;
  counts: Record<string, Record<string, number>>;
  seenCells: Record<string, string>;
}

const norm = (s: string): string => s.trim().toUpperCase();
const seenKey = (seat: string, cellId: string): string => `${norm(seat)}|${cellId.trim().toUpperCase()}`;

export const stimulusLearningPath = (stateRoot: string): string => join(stateRoot, 'steward', 'stimulus-learning.json');

function emptyState(): PersistedLearning {
  return { version: 1, counts: Object.create(null) as Record<string, Record<string, number>>, seenCells: Object.create(null) as Record<string, string> };
}

function createStore(read: () => PersistedLearning, write: (state: PersistedLearning) => void): StimulusLearningStore {
  return {
    count(seatRaw, areaRaw) {
      const seat = norm(seatRaw);
      const area = norm(areaRaw) || 'GENERAL';
      const state = read();
      const val = state.counts[seat]?.[area];
      return typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    },
    recordCompletion(input) {
      const seat = norm(input.seat);
      const area = norm(input.area) || 'GENERAL';
      const key = seenKey(seat, input.cellId);
      const state = read();
      if (Object.prototype.hasOwnProperty.call(state.seenCells, key)) {
        return { count: state.counts[seat]?.[area] ?? 0, recorded: false };
      }
      const seatMap = state.counts[seat] ?? (state.counts[seat] = Object.create(null) as Record<string, number>);
      const next = (seatMap[area] ?? 0) + 1;
      seatMap[area] = next;
      state.seenCells[key] = input.at ?? new Date().toISOString();
      write(state);
      return { count: next, recorded: true };
    },
    snapshot() {
      const state = read();
      const out: Record<string, Record<string, number>> = {};
      for (const [seat, areas] of Object.entries(state.counts)) {
        out[seat] = { ...areas };
      }
      return out;
    },
  };
}

/** Deterministic in-memory learning store for simulations and unit tests. */
export function inMemoryLearningStore(): StimulusLearningStore {
  let mem = emptyState();
  return createStore(
    () => mem,
    (next) => { mem = next; },
  );
}

/** File-backed learning store (`<stateRoot>/steward/stimulus-learning.json`, atomic rename, fail-open). */
export function fileLearningStore(stateRoot: string): StimulusLearningStore {
  const path = stimulusLearningPath(stateRoot);
  const read = (): PersistedLearning => {
    try {
      if (!existsSync(path)) return emptyState();
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PersistedLearning> | null;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.counts !== 'object' || parsed.counts === null) return emptyState();
      const state = emptyState();
      for (const [seat, areas] of Object.entries(parsed.counts)) {
        if (!areas || typeof areas !== 'object' || Array.isArray(areas)) continue;
        const map = Object.create(null) as Record<string, number>;
        for (const [area, n] of Object.entries(areas)) {
          if (typeof n === 'number' && Number.isFinite(n) && n >= 0) map[norm(area)] = Math.floor(n);
        }
        state.counts[norm(seat)] = map;
      }
      if (parsed.seenCells && typeof parsed.seenCells === 'object' && !Array.isArray(parsed.seenCells)) {
        for (const [k, v] of Object.entries(parsed.seenCells)) {
          if (typeof v === 'string') state.seenCells[k] = v;
        }
      }
      return state;
    } catch {
      return emptyState();
    }
  };
  const write = (state: PersistedLearning): void => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      renameSync(tmp, path);
    } catch {
      /* fail-open: learning persistence never blocks work */
    }
  };
  return createStore(read, write);
}

/** Fold `done` events from fed-state facts into a learning store (deduped by seat × cell). */
export function seedLearningFromFacts(
  store: StimulusLearningStore,
  facts: readonly Fact[],
  areaOfCell: (cellId: string) => string,
): number {
  let added = 0;
  for (const ev of handWorkEvents(facts)) {
    if (ev.event !== 'done') continue;
    const res = store.recordCompletion({ seat: ev.seat, area: areaOfCell(ev.cell), cellId: ev.cell, at: ev.ts });
    if (res.recorded) added++;
  }
  return added;
}
