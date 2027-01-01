// SEATS-GO-ON-WITHOUT-THE-TURN — a captain keeps or gives back its seats without the ledger's turn.
// S: every seat is a row of the conductor's ledger, and a captain renews its rows every few minutes. C: one process at a time may write the ledger, and
//    on 12-29 it was in use 55% of the time, once for 59 s; a renewal, which changes one number, waited up to 289 s behind it. Q: how does a seat go on
//    while another process holds the ledger in its memory and will write it whole? A: as the moved goals do: one small file per seat, and every read and
//    every write of the ledger takes it in. A loan still needs the turn, since two loans must not get one seat; so do its number and its row.
// Two kinds of file, so that no word is lost and no lock is needed: `.on` = the seat goes on until then, `.back` = it was given back, and that is final.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ledger } from './graph-nodes.js';

interface SeatNote { readonly seat: string; readonly epoch: number; /** the captain may use it until then */ readonly until?: number; /** its server leaves or stands on hold: it ends now */ readonly ends?: true }
const KEEP_MS = 3_600_000; // not-policy: longer than any round that may still hold the old row in its memory
const folder = (dir: string): string => join(dir, 'seat-notes');
const files = (dir: string): string[] => {
  try { return readdirSync(folder(dir)).filter(f => /\.(?:on|back)$/u.test(f)); } catch { return []; /* no note yet */ }
};

function write(dir: string, note: SeatNote, kind: 'on' | 'back'): void {
  const path = join(folder(dir), `${note.seat.replace(/[^\w-]/gu, '_')}-${note.epoch}.${kind}`), tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(folder(dir), { recursive: true });
  writeFileSync(tmp, JSON.stringify(note)); renameSync(tmp, path);
}
export const noteSeatOn = (dir: string, seat: string, epoch: number, until: number, ends: boolean): void => write(dir, { seat, epoch, until, ...(ends ? { ends: true as const } : {}) }, 'on');
export const noteSeatBack = (dir: string, seat: string, epoch: number): void => write(dir, { seat, epoch }, 'back');

/** Takes the notes into a ledger that may not have them yet. The second time changes nothing, and a note never makes a seat. */
export function foldSeatNotes(dir: string, l: Ledger): Ledger {
  if (!l.lent) return l;
  for (const f of files(dir)) {
    let note: SeatNote;
    try { note = JSON.parse(readFileSync(join(folder(dir), f), 'utf8')) as SeatNote; } catch { continue; /* pruned meanwhile */ }
    const row = l.lent[note.seat];
    if (!row || row.epoch !== note.epoch) continue;
    if (f.endsWith('.back')) delete l.lent[note.seat];
    else if (typeof note.until === 'number' && (note.ends || note.until > row.until)) row.until = note.until;
  }
  return l;
}
/** After a save: the ledger on disk has every note that was there before it. */
export function pruneSeatNotes(dir: string, now = Date.now()): void {
  for (const f of files(dir)) try { const p = join(folder(dir), f); if (now - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { force: true }); } catch { /* gone */ }
}
