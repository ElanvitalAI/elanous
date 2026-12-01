// UPDATE-ALL-GRAPH (대표 12-01 09:4x «update all 도 그래프러너로 변환해주세요»): the update-all wave ledger — the state the
// graph's nodes hand to each other and to the NEXT tick. One wave per desired build on this host. A seat whose turn-boundary
// migration was requested and not yet verified stays in `waits` until a tick sees it restarted on the desired build, so a
// run killed by a rail timeout (12-01 09:1x rc 124 · 7 min cap) loses nothing. File: <stateRoot>/els/update-all/wave.json.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CarriedWait, UpdateResultRow } from './update-all.js';

export const WAVE_SCHEMA = 'update-all-wave/1';

export type WavePhase = 'running' | 'waiting' | 'done' | 'failed';

export interface WaveRemoteHost {
  readonly result: UpdateResultRow['result'];
  readonly rows: readonly UpdateResultRow[];
  readonly requested?: number;
  readonly attempts: number;
}

export interface UpdateWave {
  readonly schema: typeof WAVE_SCHEMA;
  /** The desired build this wave moves seats to (set by the enumerate node). */
  desired: string | null;
  installed: string | null;
  actor: string | null;
  actorBasis: string | null;
  sender: string | null;
  launch: 'cli' | 'tick';
  phase: WavePhase;
  reason: string | null;
  startedAt: string;
  updatedAt: string;
  ticks: number;
  railRequestId: string | null;
  install: string | null;
  targets: { local: number; remote: number } | null;
  remote: Record<string, WaveRemoteHost>;
  waits: Record<string, CarriedWait>;
  rows: UpdateResultRow[];
  requested: number | null;
  engineOk: boolean | null;
  rc: number | null;
  incidents: string[];
  /** Single flight: the graph run that holds this wave and its heartbeat. */
  lock: { runId: string; at: string } | null;
}

export function waveLedgerPath(stateRoot: string): string { return join(stateRoot, 'els', 'update-all', 'wave.json'); }

export function newWave(now: Date, launch: 'cli' | 'tick'): UpdateWave {
  const at = now.toISOString();
  return { schema: WAVE_SCHEMA, desired: null, installed: null, actor: null, actorBasis: null, sender: null, launch, phase: 'running',
    reason: null, startedAt: at, updatedAt: at, ticks: 0, railRequestId: null, install: null, targets: null, remote: {}, waits: {},
    rows: [], requested: null, engineOk: null, rc: null, incidents: [], lock: null };
}

/** A wave that does not parse is no wave (the next CLI launch starts a new one; a tick finds nothing to resume). */
export function parseWave(raw: unknown): UpdateWave | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const w = raw as Partial<UpdateWave>;
  if (w.schema !== WAVE_SCHEMA || typeof w.startedAt !== 'string' || !['running', 'waiting', 'done', 'failed'].includes(String(w.phase))) return null;
  if (!w.waits || typeof w.waits !== 'object' || !w.remote || typeof w.remote !== 'object' || !Array.isArray(w.rows)) return null;
  return w as UpdateWave;
}

export interface WaveIo {
  read(): UpdateWave | null;
  write(wave: UpdateWave): void;
}

export function fileWaveIo(stateRoot: string): WaveIo {
  const path = waveLedgerPath(stateRoot);
  return {
    read: () => {
      try { return existsSync(path) ? parseWave(JSON.parse(readFileSync(path, 'utf8'))) : null; } catch { return null; }
    },
    write: (wave) => {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(wave, null, 2)}\n`);
      renameSync(tmp, path);
    },
  };
}

/** Another live run holds the wave (heartbeat fresher than `staleMs`). */
export function heldByOther(wave: UpdateWave | null, runId: string, now: Date, staleMs: number): boolean {
  if (!wave?.lock || wave.lock.runId === runId) return false;
  const at = Date.parse(wave.lock.at);
  return Number.isFinite(at) && now.getTime() - at < staleMs;
}
