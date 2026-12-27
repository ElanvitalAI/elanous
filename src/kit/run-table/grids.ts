// The HQ copy of each grid book is independent: a broken book must not hide its neighbours.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { envelopeId, type WorkEnvelope } from '../grid/envelope.js';
import type { CarryBook } from '../grid/carry.js';
import { readRunTable, type RunTablePolicy } from './index.js';

export interface GridPiece { id: string; work: string; state: 'waiting' | 'done' | 'stuck' | 'running' | 'unknown'; why: string | null }
export interface GridView { batch: string; captain: string; pieces: GridPiece[]; minutes: number | null; money: number | null; unread: string[] }
export interface Grids { grids: GridView[]; unread: string[] }

/** HQ-only augmentation; the shared run table remains safe for desktop imports. */
export function readGridRunTable(root: string, now: Date, policy?: RunTablePolicy) {
  return { ...readRunTable(root, now, policy), grids: readGrids(root) };
}

export function readGrids(root: string): Grids {
  const dir = join(root, 'loop-agents', 'grid'), grids: GridView[] = [], unread: string[] = [];
  let files: string[];
  try { files = readdirSync(dir).filter(f => f.endsWith('.json')).sort(); }
  catch (e) { return { grids, unread: [`grid books could not be read: ${String(e)}`] }; }
  for (const file of files) {
    try {
      const b = JSON.parse(readFileSync(join(dir, file), 'utf8')) as CarryBook;
      if (typeof b.batch !== 'string' || typeof b.captain !== 'string' || !Array.isArray(b.chunk?.envelopes) || !b.running || typeof b.running !== 'object') throw new Error('invalid grid book');
      const missing: string[] = [];
      if (!Array.isArray(b.rows)) missing.push('captain receipts could not be read');
      const latest = new Map<string, Record<string, unknown>>();
      for (const row of Array.isArray(b.rows) ? b.rows : []) {
        if (!row || typeof row !== 'object' || typeof row.envelope !== 'string' || typeof row.settled !== 'string') { missing.push('a captain receipt could not be read'); continue; }
        latest.set(row.envelope, row);
      }
      const running = new Set(Object.values(b.running).flatMap(r => r.job?.pieces ?? []));
      const pieces = b.chunk.envelopes.map((e: WorkEnvelope): GridPiece => {
        const id = envelopeId(e), row = latest.get(id), settled = row?.settled;
        const state = settled === 'taken' || settled === 'already' ? 'done' : running.has(id) ? 'running' : settled === 'stuck' ? 'stuck' : settled === 'unread' && (row?.view === 'waiting' || row?.view === 'running') ? row.view : 'unknown';
        return { id, work: e.do, state, why: typeof row?.why === 'string' ? row.why : null };
      });
      const turns = Number.isSafeInteger(b.turn) && b.turn! > 0 && b.turn! <= 10000 ? b.turn! : b.turn === undefined ? 1 : null;
      const times = turns === null ? [] : Array.from({ length: turns }, (_, i) => b.endMinutes?.[String(i + 1)]);
      const valid = times.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0);
      const minutes = turns !== null && valid.length === turns ? valid.reduce((sum, n) => sum + n, 0) : null;
      if (turns === null || valid.length !== turns) missing.push('minutes could not be read for every captain turn');
      // Each row is a separate receipt, not the latest state for an envelope. Missing
      // amounts must not turn a partial sum into an apparently complete total.
      const ids = new Set(pieces.map(p => p.id));
      const amounts = Array.isArray(b.rows) ? b.rows.map(row =>
        row && typeof row === 'object' && typeof row.envelope === 'string' && ids.has(row.envelope) && typeof row.settled === 'string'
          && typeof row.money === 'number' && Number.isFinite(row.money) && row.money >= 0 ? row.money : null) : [];
      const total = amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
      const money = amounts.length > 0 && amounts.every(amount => amount !== null) && Number.isFinite(total) ? total : null;
      if (money === null) missing.push('money could not be read from attributable receipts');
      grids.push({ batch: b.batch, captain: b.captain, pieces, minutes, money, unread: missing });
    } catch (e) { unread.push(`${file} could not be read: ${String(e)}`); }
  }
  return { grids, unread };
}
