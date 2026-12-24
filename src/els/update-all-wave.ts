// UPDATE-ALL-GRAPH (대표 12-01 09:4x «update all 도 그래프러너로 변환해주세요»): the update-all wave ledger — the state the
// graph's nodes hand to each other and to the NEXT tick. One wave per desired build on this host. A seat whose turn-boundary
// migration was requested and not yet verified stays in `waits` until a tick sees it restarted on the desired build, so a
// run killed by a rail timeout (12-01 09:1x rc 124 · 7 min cap) loses nothing. File: <stateRoot>/els/update-all/wave.json.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFileLockSync } from '../storage/file-lock.js';
import type { BuildCounts, CarriedWait, UpdateResultRow } from './update-all.js';
import { appendAuditSafe, AUDIT_KEEP } from '../kit/audit-ledger/index.js';

export interface UpdateAllWaveHistory {
  waveId: string;
  startedAt: string;
  rc: number | null;
  reason: string | null;
  rows: { target: string; ok: boolean; cause: string | null }[];
  causeCounts: Record<string, number>;
}

export function readUpdateAllWaveHistory(stateRoot: string, limit: number): UpdateAllWaveHistory[] {
  if (!Number.isFinite(limit) || limit < 1) return [];
  const path = join(stateRoot, 'els', 'update-all', 'history.jsonl');
  const records: UpdateAllWaveHistory[] = [];
  for (let generation = AUDIT_KEEP; generation >= 0; generation--) {
    let text: string;
    try { text = readFileSync(generation ? `${path}.${generation}` : path, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      try {
        const value = JSON.parse(line);
        if (value && value.schema === 'update-all-wave-history/1' && typeof value.waveId === 'string'
          && typeof value.startedAt === 'string' && (value.rc === null || typeof value.rc === 'number')
          && (value.reason === null || typeof value.reason === 'string') && Array.isArray(value.rows)
          && value.rows.every((row: any) => row && typeof row.target === 'string' && typeof row.ok === 'boolean'
            && (row.cause === null || typeof row.cause === 'string'))
          && value.causeCounts && typeof value.causeCounts === 'object' && !Array.isArray(value.causeCounts)
          && Object.values(value.causeCounts).every(count => typeof count === 'number')) records.push(value);
      } catch { /* skip malformed or incomplete lines */ }
    }
  }
  return records.slice(-Math.floor(limit));
}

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
  startBuildCounts?: BuildCounts;
  endBuildCounts?: BuildCounts;
  installed: string | null;
  actor: string | null;
  actorBasis: string | null;
  sender: string | null;
  launch: 'cli' | 'tick';
  phase: WavePhase;
  reason: string | null;
  backgroundId?: string;
  expectedDesired?: string;
  installWait?: { desired: string; since: string };
  waveId?: string;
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
  return { schema: WAVE_SCHEMA, waveId: randomUUID(), desired: null, installed: null, actor: null, actorBasis: null, sender: null, launch, phase: 'running',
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

export interface PendingMigration {
  id: string;
  target: string;
  sender: string;
  enqueuedAt?: string;
  waitReason?: string;
  waitAt?: string;
}
export interface WaveIo {
  pending?(): PendingMigration | null;
  notePending?(id: string, waitReason: string, at: string): void;
  acknowledge?(id: string, reason?: string): void;
  read(): UpdateWave | null;
  write(wave: UpdateWave): void;
}

export function fileWaveIo(stateRoot: string): WaveIo & { enqueue(sender: string, target: string): void } {
  const path = waveLedgerPath(stateRoot);
  const file = join(dirname(path), 'pending.json');
  const pending = (): PendingMigration | null => {
    if (!existsSync(file)) return null;
    const row = JSON.parse(readFileSync(file, 'utf8'));
    return row.pending === 'yes' ? row : null;
  };
  const publish = (row: object) => {
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(row));
    renameSync(tmp, file);
  };
  const historyPath = join(dirname(path), 'history.jsonl');
  const read = (): UpdateWave | null => {
    try { return existsSync(path) ? parseWave(JSON.parse(readFileSync(path, 'utf8'))) : null; } catch { return null; }
  };
  const archive = (wave: UpdateWave | null): void => {
    if (!wave || (wave.phase !== 'done' && wave.phase !== 'failed')) return;
    // Before waveId existed, startedAt was the ledger identity.
    const waveId = wave.waveId ?? wave.startedAt;
    if (readUpdateAllWaveHistory(stateRoot, Number.MAX_SAFE_INTEGER).some(row => row.waveId === waveId)) return;
    const rows = wave.rows.map(row => ({ target: row.tab, ok: row.result === 'updated' || row.result === 'skipped' || row.result === 'skipped-unreachable', cause: row.cause ?? null }));
    const causeCounts: Record<string, number> = Object.create(null);
    for (const row of rows) if (row.cause !== null) causeCounts[row.cause] = (causeCounts[row.cause] ?? 0) + 1;
    if (!appendAuditSafe(historyPath, 'update-all-wave-history/1',
      { waveId, startedAt: wave.startedAt, rc: wave.rc, reason: wave.reason, rows, causeCounts })) {
      throw new Error(`update-all history append failed: ${historyPath}; retry after repairing the ledger`);
    }
  };
  return {
    read, pending,
    enqueue(sender: string, target: string) {
      mkdirSync(dirname(path), { recursive: true });
      withFileLockSync(file + '.lock', () => publish({ id: randomUUID(), pending: 'yes', target, sender, enqueuedAt: new Date().toISOString() }), { breakDeadHolder: true });
    },
    notePending(id: string, waitReason: string, at: string) {
      withFileLockSync(file + '.lock', () => {
        const cur = pending();
        if (cur?.id === id) publish({ ...cur, waitReason, waitAt: at });
      }, { breakDeadHolder: true });
    },
    acknowledge(id: string, reason?: string) {
      withFileLockSync(file + '.lock', () => {
        if (pending()?.id === id) publish({ pending: 'no', id, closedAt: new Date().toISOString(), ...(reason ? { closedReason: reason } : {}) });
      }, { breakDeadHolder: true });
    },
    write: (wave) => {
      mkdirSync(dirname(path), { recursive: true });
      withFileLockSync(`${path}.lock`, () => {
        archive(read());
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, `${JSON.stringify(wave, null, 2)}\n`);
        renameSync(tmp, path);
        archive(wave);
      }, { breakDeadHolder: true });
    },
  };
}

/** Another live run holds the wave (heartbeat fresher than `staleMs`). */
export function heldByOther(wave: UpdateWave | null, runId: string, now: Date, staleMs: number): boolean {
  if (!wave?.lock || wave.lock.runId === runId) return false;
  const at = Date.parse(wave.lock.at);
  return Number.isFinite(at) && now.getTime() - at < staleMs;
}
