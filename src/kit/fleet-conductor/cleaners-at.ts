// VANISHED-BODY-IS-SAID: a body that ended without a word has two traces that name who ended it: the time of its last record, and what HQ's
// own cleaners did on that server then (12-24: five bodies, each gone 2 to 7 seconds after a pass of the spot keeper).
// 세 얼굴: 관측 = the cleaners' own ledgers / 판단 근거 = same host, within the window / 수복과 인계 = one line in the letter to the owner; nothing is stopped.
import { readTailRows } from '../pipeline-check/probes.js';

const WINDOW_MS = 3 * 60_000, TAIL = 4_000_000, SHOWN = 4;
/** One ledger of a cleaner: which of its rows ended or could end work on a host. */
export interface CleanerLedger { readonly name: string; readonly file: string; does(row: Record<string, unknown>): string | null }
/** `resRoot` = the spots' ledgers · `stateRoot` = HQ's state. */
export const cleanerLedgers = (resRoot: string, stateRoot: string): CleanerLedger[] => [
  { name: 'spot-workers', file: `${resRoot}/spot-workers/events.jsonl`, does: r => ['spot-pool', 'drain', 'retire', 'terminate', 'going-away'].includes(String(r.kind)) && r.act !== 'want' ? [r.kind, r.act].filter(Boolean).join(' ') : null },
  { name: 'job-overrun', file: `${stateRoot}/job-overrun/ledger.jsonl`, does: r => r.verdict === 'overrun' ? 'overrun' : null },
];
export const lastWordAt = (reason: string): string | null => /last word (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)/.exec(reason)?.[1] ?? null;

/** What the cleaners did on `host` around `at`. A ledger that cannot be read, or does not go back that far, says so: it is not «nobody». */
export function cleanersAt(ledgers: readonly CleanerLedger[], host: string, at: string): string {
  const t = Date.parse(at), near: string[] = [], unread: string[] = [];
  for (const l of ledgers) {
    let rows: Record<string, unknown>[];
    try { rows = readTailRows(l.file, TAIL); } catch { unread.push(l.name); continue; }
    const when = (r: Record<string, unknown>): number => Date.parse(String(r.ts ?? r.at ?? ''));
    const first = rows.map(when).find(Number.isFinite);
    if (first === undefined || first > t - WINDOW_MS) unread.push(l.name);
    for (const r of rows) { const did = r.host === host && Math.abs(when(r) - t) <= WINDOW_MS ? l.does(r) : null; if (did) near.push(`${l.name} (${did}) ${new Date(when(r)).toISOString().slice(11, 19)}Z`); }
  }
  return [near.length ? `on ${host} then: ${near.slice(-SHOWN).join(', ')}` : `no cleaner of HQ is recorded on ${host} then`, ...(unread.length ? [`not read that far back: ${unread.join(', ')}`] : [])].join(' · ');
}
