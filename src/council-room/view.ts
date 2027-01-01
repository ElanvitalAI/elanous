// COUNCIL-ROOM-VIEW C2 — the `view@1` contract. ONE projection of the ledger feeds the desktop and the PWA, the 2D room (first)
// and the 3D room (second), a replayed meeting and a live one. A surface only draws what this returns; it never adds a line.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCouncilRows, type CouncilRow } from './ledger.js';
import { redactCouncilText } from './redact.js';

export const EMPTY_ROOM_LABEL = '회의 없음';

export type RoomMode = 'replay' | 'live';
export type RoomDimension = '2d' | '3d';
export type RoomSurface = 'desktop' | 'pwa';

export interface RoomOptions {
  readonly mode: RoomMode;
  readonly dimension: RoomDimension;
  readonly surface: RoomSurface;
  /** stages that are red cells on the terrain map right now */
  readonly redCells?: readonly string[];
  /** customer names to mask in every line */
  readonly customers?: readonly string[];
}

export interface RoomSeat { readonly speaker: string; readonly position: readonly number[] }
export interface RoomTurn {
  readonly order: number;
  readonly speaker: string;
  readonly at: string;
  /** the speech bubble; identical to the minutes line of the same order */
  readonly bubble: string;
  /** The red cell, null when known not red, or undefined when red cells are unknown. */
  readonly point: string | null | undefined;
}
export interface RoomView {
  readonly contract: 'view@1';
  readonly mode: RoomMode;
  readonly dimension: RoomDimension;
  readonly surface: RoomSurface;
  readonly status: 'meeting' | 'empty';
  /** `회의 없음` when empty, else '' */
  readonly label: string;
  readonly seats: readonly RoomSeat[];
  readonly turns: readonly RoomTurn[];
  readonly minutes: readonly string[];
}

function line(row: CouncilRow, customers: readonly string[]): string {
  const r = (t: string) => redactCouncilText(t, customers);
  const evidence = row.metrics.map(m => `${r(m.name)} ${m.value}${m.unit ? r(m.unit) : ''}`).join(', ');
  return `${r(row.speaker)}: ${evidence ? `${evidence} — ` : ''}${r(row.prescription)}. ${r(row.owner)}, this one is yours (${r(row.at)}).`;
}

/** 2D seats sit on a row; 3D seats sit on a circle around the table (unit radius). */
function seatPosition(index: number, count: number, dimension: RoomDimension): readonly number[] {
  if (dimension === '2d') return [index, 0];
  const angle = (2 * Math.PI * index) / count;
  return [Math.round(Math.cos(angle) * 1000) / 1000, 0, Math.round(Math.sin(angle) * 1000) / 1000];
}

/** Shipped ledger entry: every surface starts here instead of constructing a parallel set of rows. */
export function buildRoomViewFromLedger(ledgerPath: string, options: RoomOptions): RoomView {
  return buildRoomView(readCouncilRows(ledgerPath), options);
}

export function buildRoomView(rows: readonly CouncilRow[], options: RoomOptions): RoomView {
  const base = { contract: 'view@1' as const, mode: options.mode, dimension: options.dimension, surface: options.surface };
  // An empty ledger or an unknown speaker is no meeting: the room stays empty, nobody is invented.
  if (rows.length === 0 || rows.some(row => !row.speaker.trim())) {
    return { ...base, status: 'empty', label: EMPTY_ROOM_LABEL, seats: [], turns: [], minutes: [] };
  }
  const customers = options.customers ?? [];
  const red = new Set(options.redCells ?? []);
  const speakers = [...new Set(rows.map(row => row.speaker))];
  const minutes = rows.map(row => line(row, customers));
  const turns = rows.map((row, i) => ({ order: i + 1, speaker: redactCouncilText(row.speaker, customers), at: redactCouncilText(row.at, customers),
    bubble: minutes[i]!, point: options.redCells === undefined ? undefined : red.has(row.stage) ? redactCouncilText(row.stage, customers) : null }));
  const seats = speakers.map((speaker, i) => ({ speaker: redactCouncilText(speaker, customers), position: seatPosition(i, speakers.length, options.dimension) }));
  return { ...base, status: 'meeting', label: '', seats, turns, minutes };
}

/** The readable minutes file, generated from the same view. An empty room writes nothing and returns null. */
export function writeMinutesFile(dir: string, view: RoomView): string | null {
  if (view.status !== 'meeting') return null;
  mkdirSync(dir, { recursive: true });
  const stem = `council-minutes-${view.turns[0]!.at.replace(/[^0-9A-Za-z]/gu, '')}`;
  for (let n = 0; ; n++) {
    const path = join(dir, `${stem}${n ? `-${n}` : ''}.md`);
    try {
      writeFileSync(path, `# Council minutes\n\n${view.minutes.map((m, i) => `${i + 1}. ${m}`).join('\n')}\n`, { flag: 'wx' });
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}
