// WORK-PARTS — what visitors sent, for one made page. It is kept beside the page's folder, never in it: a folder given to somebody
// else carries no names or phone numbers. Rows come in two ways: `send` (the page looked at in the app, before it is published; every
// rule but the number of open bookings of one visitor is checked here: only the member server can tell visitors apart) and `receive` (fetched from the member server, which already accepted them; never refused, or a booking
// a visitor was told is made would be lost).
import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { readContent, SLOT, slotsAllowed, slotStart, type Part, type PartContent, type SendAnswer } from './parts.js';

export type EntryState = 'new' | 'confirmed' | 'cancelled';
export type EntryFrom = 'try' | 'page';
export interface Entry {
  readonly id: string; readonly part: string; readonly slots: readonly string[]; readonly content: PartContent; readonly receivedAt: string;
  readonly state: EntryState;
  /** try = put in while looking at the page in the app; page = from the published page. */
  readonly from: EntryFrom;
  /** Another entry already had one of its times when it arrived: the owner has to call somebody. */
  readonly clash: boolean;
}
const ENTRY_ID = /^[\w-]{8,64}$/;
/** The slot row an owner's own block writes. */
const OWNER = '';

export class WorkInbox {
  private readonly db: Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    try { chmodSync(path, 0o600); } catch { /* Windows keeps the folder's own rights */ }
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 4000;');
    this.db.exec(`CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, part TEXT NOT NULL, slots TEXT NOT NULL, content TEXT NOT NULL, received_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new', origin TEXT NOT NULL, clash INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS slots (part TEXT NOT NULL, slot TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (part, slot));
      CREATE TABLE IF NOT EXISTS page_state (id INTEGER PRIMARY KEY CHECK (id = 1), closed INTEGER NOT NULL DEFAULT 0);`);
  }

  close(): void { this.db.close(); }

  isClosed(): boolean {
    const row = this.db.query<{ closed: number }, []>('SELECT closed FROM page_state WHERE id = 1').get();
    return row?.closed === 1;
  }

  setClosed(closed: boolean): void {
    this.db.transaction(() => {
      this.db.query('INSERT INTO page_state (id, closed) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET closed = excluded.closed').run(closed ? 1 : 0);
    }).immediate();
  }

  /** One send from the page in the app: all of its slots or none. The same id again gives the first answer and writes nothing. */
  send(part: Part, input: { readonly id: string; readonly content: unknown; readonly slots: readonly string[] }, now = Date.now()): { answer: SendAnswer; fields?: string[] } {
    if (!ENTRY_ID.test(input.id)) return { answer: 'closed' };
    const read = readContent(part, input.content);
    if (!read.ok) return { answer: 'closed', fields: read.fields };
    return this.db.transaction((): { answer: SendAnswer } => {
      if (this.isClosed()) return { answer: 'closed' };
      if (this.row(input.id)) return { answer: 'done' };
      if (part.kind === 'request') {
        if (input.slots.length || (part.opensAt && now < Date.parse(part.opensAt)) || (part.closesAt && now >= Date.parse(part.closesAt))) return { answer: 'closed' };
        const n = this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM entries WHERE part = ? AND state <> 'cancelled'").get(part.id)!.n;
        if (part.capacity !== null && n >= part.capacity) return { answer: 'closed' };
      } else {
        if (!slotsAllowed(part, read.content, input.slots, now)) return { answer: 'closed' };
        if (this.anyTaken(part.id, input.slots)) return { answer: 'taken' };
      }
      this.put({ id: input.id, part: part.id, slots: input.slots, content: read.content, receivedAt: new Date(now).toISOString() }, 'try', false);
      return { answer: 'done' };
    }).immediate();
  }

  /** One row fetched from the member server. True = it is on the disk now, so the server may delete its copy. Again = true, nothing new. */
  receive(input: { readonly id: string; readonly part: string; readonly slots: readonly string[]; readonly content: PartContent; readonly receivedAt: string }): boolean {
    this.db.transaction(() => {
      if (!this.row(input.id)) this.put(input, 'page', this.anyTaken(input.part, input.slots));
    }).immediate();
    return this.row(input.id) !== null;
  }

  /** Times nobody can take any more. Never whose they are. */
  taken(part: string, now = Date.now()): string[] {
    return this.db.query<{ slot: string }, [string]>('SELECT slot FROM slots WHERE part = ? ORDER BY slot').all(part).map((r) => r.slot).filter((s) => slotStart(s) > now);
  }

  /** The owner's list: the next booking first, requests by the time they came. */
  list(part?: string): Entry[] {
    const rows = (part ? this.db.query<Raw, [string]>('SELECT * FROM entries WHERE part = ?').all(part) : this.db.query<Raw, []>('SELECT * FROM entries').all()).map(entryOf);
    return rows.sort((a, b) => (a.slots[0] && b.slots[0] ? slotStart(a.slots[0]) - slotStart(b.slots[0]) : 0) || a.receivedAt.localeCompare(b.receivedAt));
  }

  /** Cancelling gives the times back. Taking a cancelled one up again works only while its times are still free. */
  setState(id: string, state: EntryState): 'done' | 'taken' | 'missing' {
    return this.db.transaction((): 'done' | 'taken' | 'missing' => {
      const e = this.row(id);
      if (!e) return 'missing';
      if (state === 'cancelled') {
        this.db.query('DELETE FROM slots WHERE part = ? AND entry = ?').run(e.part, id);
        // a booking that had clashed with this one now has its times to itself
        for (const o of this.list(e.part)) if (o.clash && o.id !== id && o.state !== 'cancelled' && o.slots.some((s) => e.slots.includes(s)) && !this.takenByOther(o)) {
          this.hold(o.part, o.slots, o.id);
          this.db.query('UPDATE entries SET clash = 0 WHERE id = ?').run(o.id);
        }
      }
      else if (e.state === 'cancelled') {
        if (this.anyTaken(e.part, e.slots)) return 'taken';
        this.hold(e.part, e.slots, id);
      }
      this.db.query('UPDATE entries SET state = ?, clash = CASE WHEN ? THEN 0 ELSE clash END WHERE id = ?').run(state, state === 'cancelled' || e.state === 'cancelled', id);
      return 'done';
    }).immediate();
  }

  /** The owner closes times (a booking by phone, a break) or opens the ones closed this way. A visitor's booking is not touched. */
  block(part: string, slots: readonly string[], on: boolean): 'done' | 'taken' {
    if (!slots.length || !slots.every((s) => SLOT.test(s))) return 'taken';
    return this.db.transaction((): 'done' | 'taken' => {
      if (!on) { for (const s of slots) this.db.query('DELETE FROM slots WHERE part = ? AND slot = ? AND entry = ?').run(part, s, OWNER); return 'done'; }
      const own = this.db.query<{ slot: string }, [string, string]>('SELECT slot FROM slots WHERE part = ? AND entry = ?').all(part, OWNER).map((r) => r.slot);
      const more = slots.filter((s) => !own.includes(s));
      if (this.anyTaken(part, more)) return 'taken';
      this.hold(part, more, OWNER);
      return 'done';
    }).immediate();
  }

  /** The times the owner closed by hand. */
  blocked(part: string): string[] {
    return this.db.query<{ slot: string }, [string, string]>('SELECT slot FROM slots WHERE part = ? AND entry = ? ORDER BY slot').all(part, OWNER).map((r) => r.slot);
  }

  newCount(): number { return this.db.query<{ n: number }, []>("SELECT count(*) AS n FROM entries WHERE state = 'new'").get()!.n; }

  private row(id: string): Entry | null { const r = this.db.query<Raw, [string]>('SELECT * FROM entries WHERE id = ?').get(id); return r ? entryOf(r) : null; }
  private anyTaken(part: string, slots: readonly string[]): boolean { const q = this.db.query<{ slot: string }, [string, string]>('SELECT slot FROM slots WHERE part = ? AND slot = ?'); return slots.some((s) => q.get(part, s) !== null); }
  private takenByOther(e: Entry): boolean { const q = this.db.query<{ slot: string }, [string, string, string]>('SELECT slot FROM slots WHERE part = ? AND slot = ? AND entry <> ?'); return e.slots.some((s) => q.get(e.part, s, e.id) !== null); }
  private hold(part: string, slots: readonly string[], entry: string): void { const q = this.db.query('INSERT OR IGNORE INTO slots (part, slot, entry) VALUES (?, ?, ?)'); for (const s of slots) q.run(part, s, entry); }
  private put(e: { id: string; part: string; slots: readonly string[]; content: PartContent; receivedAt: string }, from: EntryFrom, clash: boolean): void {
    this.db.query('INSERT INTO entries (id, part, slots, content, received_at, origin, clash) VALUES (?, ?, ?, ?, ?, ?, ?)').run(e.id, e.part, JSON.stringify(e.slots), JSON.stringify(e.content), e.receivedAt, from, clash ? 1 : 0);
    this.hold(e.part, e.slots, e.id);
  }
}

type Raw = { id: string; part: string; slots: string; content: string; received_at: string; state: string; origin: string; clash: number };
const entryOf = (r: Raw): Entry => ({ id: r.id, part: r.part, slots: JSON.parse(r.slots) as string[], content: JSON.parse(r.content) as PartContent, receivedAt: r.received_at, state: r.state as EntryState, from: r.origin as EntryFrom, clash: r.clash === 1 });
