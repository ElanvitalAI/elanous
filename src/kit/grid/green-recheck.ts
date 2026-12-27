// A check belongs to the carrier's book, not to the captain. It survives a new carrier or captain.
import { opsNumber } from '../ops-values/reader.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { MeasurementResult, Proposal } from '../undo-records/measure.js';
import { sampleCells } from './green-chunk.js';
import type { CarryBook, CarryPorts } from './carry.js';
import type { Seat } from './residences.js';

export type Measured = { envelope: string; head: string; results: MeasurementResult[]; whole: string[]; left: unknown[]; proposals: Proposal[] };
export type Check = { head: string; data: Measured; sampled: string[]; tries: number; past: string[]; host?: string; seat?: Seat; at?: number; no?: string; yes?: boolean; saved?: boolean };
const key = (r: { cell: string; row: string; part: string }) => JSON.stringify([r.cell, r.row, r.part]);
const equal = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') { const x = a as Record<string, unknown>, y = b as Record<string, unknown>; return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every(k => Object.hasOwn(y, k) && equal(x[k], y[k])); }
  return a === b;
};
function difference(data: Measured, sampled: string[], second: MeasurementResult[]): string | null {
  const rows = data.proposals.filter(r => sampled.includes(r.cell));
  const expected = rows.flatMap(r => r.parts.map(p => key({ cell: r.cell, row: r.row, part: p.text })));
  const first = data.results.filter(r => sampled.includes(r.record.cell));
  if (!expected.length || new Set(expected).size !== expected.length || first.length !== expected.length || expected.some(k => first.filter(r => key(r.record) === k && r.record.without === 'red').length !== 1)) return 'sample is not fully measured';
  if (second.length !== first.length) return 'sample differs: number of parts';
  for (const a of first) {
    const b = second.filter(r => key(r.record) === key(a.record));
    if (b.length !== 1) return `sample differs: ${key(a.record)} missing or repeated`;
    for (const field of ['scene', 'rowHash', 'patch', 'sceneFiles', 'productFiles', 'without', 'number'] as const)
      if (!equal(a.record[field] ?? null, b[0]!.record[field] ?? null)) return `sample differs: ${key(a.record)} ${field}`;
  }
  return null;
}
/** Called every round, including while the captain is away. No answer is sent for an obsolete head. */
export async function checkRound(book: CarryBook, p: CarryPorts, offers: readonly { envelope: string; head: string }[]): Promise<string | undefined> {
  if (!p.measured || !p.lendCheck || !p.startCheck || !p.readCheck || !p.saveProposals) return undefined;
  const checks = book.checks ??= {}; let note: string | undefined;
  for (const offer of offers) {
    let c: Check | undefined = checks[offer.envelope];
    if (c && c.head !== offer.head) { if (c.seat) await p.back([c.seat]); delete checks[offer.envelope]; p.save(book); c = undefined; }
    if (!c) {
      const data = p.measured(book.at, book.dir, offer.head);
      if (!data || data.envelope !== offer.envelope || data.head !== offer.head || !Array.isArray(data.whole) || !Array.isArray(data.proposals) || !Array.isArray(data.results)) { note = 'measurement could not be read'; continue; }
      let sampled: string[];
      try { sampled = sampleCells(offer.head, data.whole, opsNumber('grid-green-measure.yaml#sample_cells')); } catch { note = 'measurement has an invalid head'; continue; }
      c = checks[offer.envelope] = { head: offer.head, data, sampled, tries: 0, past: [] };
      if (!sampled.length || difference(data, sampled, data.results.filter(r => sampled.includes(r.record.cell)))) c.no = 'sample is not fully measured';
      p.save(book);
    }
  }
  for (const [envelope, c] of Object.entries(checks)) {
    if (c.host && c.seat && !c.no && !c.yes) {
      await p.renewCheck?.(envelope);
      let result: MeasurementResult[] | null | 'failed';
      try { result = p.readCheck(c.host, c.head, c.data.proposals.filter(r => c.sampled.includes(r.cell)), c.tries); } catch { result = 'failed'; }
      if (Array.isArray(result)) { c.no = difference(c.data, c.sampled, result) ?? undefined; c.yes = !c.no; await p.back([c.seat]); delete c.seat; delete c.host; p.save(book); }
      else if (result === 'failed' || p.hostOf(c.seat.seat, c.seat.epoch) !== c.host || p.machineEnded?.(c.host) || p.now() - (c.at ?? 0) > opsNumber('grid-green-measure.yaml#check_timeout_min') * 60_000) {
        c.past.push(c.host); await p.back([c.seat]); delete c.seat; delete c.host; if (c.tries >= opsNumber('grid-green-measure.yaml#check_tries')) c.no = 'the sample could not be measured'; p.save(book);
      }
    }
    if (!c.host && !c.no && !c.yes) {
      const seats = await p.lendCheck(envelope, [book.at, ...c.past]); const seat = seats[0]; if (seats.length > 1) await p.back(seats.slice(1));
      const host = seat && p.hostOf(seat.seat, seat.epoch);
      if (!seat || !host || host === book.at || c.past.includes(host)) { if (seat) await p.back([seat]); note = 'no other server has room for the sample'; continue; }
      c.seat = seat; c.host = host; c.at = p.now(); c.tries++; p.save(book);
      let started = false; try { started = p.startCheck(host, c.head, c.data.proposals.filter(r => c.sampled.includes(r.cell)), c.tries); } catch { /* recover as a failed start */ }
      if (!started) { c.past.push(host); await p.back([seat]); delete c.host; delete c.seat; if (c.tries >= opsNumber('grid-green-measure.yaml#check_tries')) c.no = 'the sample could not be measured'; p.save(book); }
    }
    if ((c.no || c.yes) && offers.some(o => o.envelope === envelope && o.head === c.head)) {
      if (c.yes && !c.saved && !p.saveProposals(envelope, c.head, c.data.proposals.filter(r => c.data.whole.includes(r.cell)))) { note = 'whole proposals could not be saved'; continue; }
      if (c.yes && !c.saved) { c.saved = true; p.save(book); }
      p.put(book.at, book.dir, `kept/${envelope}.json`, { head: c.head, ...(c.no ? { no: redactSecretText(c.no).slice(0, 300) } : {}) });
    }
  }
  return note;
}
