// LEDGER-INVENTORY-AUDIT-1 — query the seven ledgers and record where each one lives.
// origin/main has no driver: the first replay is the missing-file baseline.
// An id outside the seven keeps the current main result (no row, no size).
import { readdirSync, statSync } from 'node:fs';

export const LEDGER_INVENTORY_CELL = 'LEDGER-INVENTORY-AUDIT-1';

export const LEDGER_IDS = [
  'trigger',
  'land-train',
  'review-results',
  'pregate-green',
  'logs',
  'receipts',
  'memory',
] as const;

export type LedgerId = (typeof LEDGER_IDS)[number];

export interface LedgerSpec {
  readonly id: LedgerId;
  readonly location: string;
  readonly retention: string;
  readonly writer: string;
}

export interface LedgerRoots {
  readonly stateRoot: string;
  readonly seatState: string;
}

export interface LedgerAuditRow {
  readonly id: string;
  readonly location: string;
  readonly retention: string;
  readonly writer: string;
  readonly bytes: number;
  readonly present: boolean;
  readonly query: string;
}

export interface LedgerAudit {
  readonly cell: typeof LEDGER_INVENTORY_CELL;
  readonly rows: readonly LedgerAuditRow[];
  readonly outside: readonly string[];
}

function under(root: string, ...parts: readonly string[]): string {
  return [root, ...parts].join('/');
}

/** Declared shape. Paths are relative to the roots the caller passes. */
export function ledgerSpecs(roots: LedgerRoots): readonly LedgerSpec[] {
  return [
    { id: 'trigger', location: under(roots.stateRoot, 'loop', 'triggers.jsonl'), retention: 'append-only jsonl', writer: 'loop trigger tick' },
    { id: 'land-train', location: under(roots.seatState, 'land-graph', 'train.jsonl'), retention: 'jsonl tail', writer: 'land train compose' },
    { id: 'review-results', location: under(roots.stateRoot, 'review-results'), retention: 'pr json files', writer: 'review verdict write' },
    { id: 'pregate-green', location: under(roots.seatState, 'RES', 'evidence', 'PREGATE-GREEN'), retention: 'receipt directory', writer: 'pregate keep' },
    { id: 'logs', location: under(roots.stateRoot, 'logs', 'logs.db'), retention: 'sqlite append', writer: 'log store' },
    { id: 'receipts', location: under(roots.stateRoot, 'land-graph', 'receipts.jsonl'), retention: 'jsonl one door', writer: 'receipt put' },
    { id: 'memory', location: under(roots.seatState, 'memory'), retention: 'markdown files', writer: 'memory save' },
  ];
}

/** Roots come from the caller. A missing env stays empty instead of building a home path. */
export function defaultLedgerRoots(): LedgerRoots {
  const state = process.env.ELANOUS_STATE_DIR?.trim() ?? '';
  const hq = process.env.ELANOUS_HQ?.trim() ?? '';
  return {
    stateRoot: state,
    seatState: hq.length > 0 ? under(hq, 'seat-state') : '',
  };
}

function measure(path: string): { readonly bytes: number; readonly present: boolean } {
  try {
    const st = statSync(path);
    if (st.isFile()) return { bytes: st.size, present: true };
    if (!st.isDirectory()) return { bytes: 0, present: true };
    let bytes = 0;
    for (const name of readdirSync(path)) {
      const child = measure(under(path, name));
      bytes += child.bytes;
    }
    return { bytes, present: true };
  } catch {
    return { bytes: 0, present: false };
  }
}

/** Real exported handler. Re-running it re-stats the same paths. */
export function auditLedgers(roots: LedgerRoots = defaultLedgerRoots(), ids: readonly string[] = LEDGER_IDS): LedgerAudit {
  const known = new Map(ledgerSpecs(roots).map((spec) => [spec.id, spec]));
  const rows: LedgerAuditRow[] = [];
  const outside: string[] = [];
  for (const id of ids) {
    const spec = known.get(id as LedgerId);
    if (!spec) {
      outside.push(id);
      continue;
    }
    const size = measure(spec.location);
    rows.push({
      id: spec.id,
      location: spec.location,
      retention: spec.retention,
      writer: spec.writer,
      bytes: size.bytes,
      present: size.present,
      query: `stat ${spec.location}`,
    });
  }
  return { cell: LEDGER_INVENTORY_CELL, rows, outside };
}
