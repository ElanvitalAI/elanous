/**
 * BUS-POST-READS-ONLY-NEW — what a post or an ack has to know about the bus, kept in memory and brought up to date from
 * the added lines only.
 *
 * Before: every post parsed the whole stream (32 MB on HQ) under the write lock, and in a space over the line cap once
 * more to find nothing to fold. The daemon's decision cards post every approved digest again on each tick, so this
 * stopped its event loop and made every other writer wait for the lock.
 *
 * Bodies are not kept: only ids, keys, references and a digest of a decision's words.
 */
import { createHash } from 'node:crypto';
import { AddedLines } from './tail.js';

interface Keyed { readonly id: string; readonly type: string; readonly sources: string[] }
interface Decision { readonly seq: number; readonly id: string; readonly words: string }
interface Space {
  lines: number;
  readonly ids: Set<string>;
  readonly byKey: Map<string, Keyed>;
  readonly decisionsByRef: Map<string, Decision[]>;
  /** id → day of each row the rollup may fold. */
  readonly foldable: Map<string, string>;
}
interface Row { id?: unknown; also?: unknown; at?: unknown; type?: unknown; body?: unknown; refs?: unknown; space?: string; source?: unknown; dedupeKey?: unknown; by?: unknown }

const words = (body: string): string => createHash('sha256').update(body.replace(/\s+/gu, ' ').trim().toLowerCase()).digest('hex');

export class BusIndex {
  private readonly stream: AddedLines;
  private readonly ackLog: AddedLines;
  private readonly spaces = new Map<string, Space>();
  private readonly keyed = new Map<string, Keyed>();
  /** space → seat → the highest id it acked. */
  private readonly cursors = new Map<string, Map<string, string>>();
  private seq = 0;
  /** The last item of the whole stream, whatever its space. */
  lastId: string | undefined;

  constructor(streamFile: string, ackFile: string, private readonly spaceOf: (row: { space?: string }) => string, private readonly foldableTypes: ReadonlySet<string>) {
    this.stream = new AddedLines(streamFile);
    this.ackLog = new AddedLines(ackFile);
  }

  /** Take in what was added. Throws when the stream cannot be read; what was known before stays. */
  refresh(): void {
    const { text, restarted } = this.stream.read();
    if (restarted) { this.spaces.clear(); this.keyed.clear(); this.lastId = undefined; }
    for (const row of rows(text)) this.take(row);
  }

  private refreshAcks(): void {
    const { text, restarted } = this.ackLog.read();
    if (restarted) this.cursors.clear();
    for (const a of rows(text)) {
      if (typeof a.id !== 'string' || typeof a.by !== 'string') continue;
      const name = this.spaceOf(a);
      const seats = this.cursors.get(name) ?? this.cursors.set(name, new Map()).get(name)!;
      if (a.id > (seats.get(a.by) ?? '')) seats.set(a.by, a.id);
    }
  }

  has(space: string, id: string): boolean { return this.spaces.get(space)?.ids.has(id) === true; }

  byKey(space: string, key: string): Keyed | undefined { return this.spaces.get(space)?.byKey.get(key); }

  /** The newest decision in `space` that shares a reference with this one and says something else. */
  conflictOf(space: string, refs: readonly string[], body: string): string | undefined {
    const known = this.spaces.get(space)?.decisionsByRef;
    if (!known || refs.length === 0) return undefined;
    const mine = words(body);
    let newest: Decision | undefined;
    for (const ref of refs) {
      const said = known.get(ref) ?? [];
      let at = said.length - 1;
      while (at >= 0 && said[at]!.words === mine) at--;   // from the newest back: a post must stay cheap on a long stream
      const other = said[at];
      if (other && (!newest || other.seq > newest.seq)) newest = other;
    }
    return newest?.id;
  }

  /** Whether a rollup of `space` would fold at least one row, by the rule of rollupLocked: over the cap, before today, seen by every reader. */
  wouldFold(space: string, maxLines: number, today: string, fixedReaders: readonly string[] | null): boolean {
    const s = this.spaces.get(space);
    if (!s || s.lines <= maxLines || s.foldable.size === 0) return false;
    this.refreshAcks();
    const seats = this.cursors.get(space);
    const seen = (fixedReaders ?? [...(seats?.keys() ?? [])]).map((r) => seats?.get(r));
    if (seen.length === 0 || seen.some((id) => id === undefined)) return false;
    const floor = (seen as string[]).reduce((a, b) => (a < b ? a : b));
    for (const [id, day] of s.foldable) if (day < today && id <= floor) return true;
    return false;
  }

  private take(row: Row): void {
    const name = this.spaceOf(row);
    const s = this.spaces.get(name) ?? this.spaces.set(name, { lines: 0, ids: new Set(), byKey: new Map(), decisionsByRef: new Map(), foldable: new Map() }).get(name)!;
    s.lines++;
    if (row.also !== undefined) {
      this.keyed.get(String(row.also))?.sources.push(String(row.source));
      return;
    }
    if (typeof row.id !== 'string' || typeof row.body !== 'string') return;
    this.lastId = row.id;
    s.ids.add(row.id);
    const type = String(row.type);
    if (typeof row.dedupeKey === 'string' && !s.byKey.has(row.dedupeKey)) {
      const keyed: Keyed = { id: row.id, type, sources: typeof row.source === 'string' ? [row.source] : [] };
      s.byKey.set(row.dedupeKey, keyed);
      this.keyed.set(row.id, keyed);
    }
    if (this.foldableTypes.has(type)) s.foldable.set(row.id, String(row.at).slice(0, 10));
    if (type === 'decision' && Array.isArray(row.refs)) {
      const d: Decision = { seq: this.seq++, id: row.id, words: words(row.body) };
      for (const ref of row.refs as string[]) (s.decisionsByRef.get(ref) ?? s.decisionsByRef.set(ref, []).get(ref)!).push(d);
    }
  }
}

function* rows(text: string): Generator<Row> {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: Row | null;
    try { row = JSON.parse(line) as Row | null; } catch { continue; } // a torn line is skipped
    if (row && typeof row === 'object') yield row;
  }
}
