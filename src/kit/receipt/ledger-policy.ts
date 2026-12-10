// RECEIPT-LEDGER-ONE — the receipt ledger's declared shape (graphs/policies/receipt-ledger.yaml): where it lives under the
// state root and which kinds its one write door (putReceiptRow · `eln receipt put`) accepts. No literal kind list in code.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultReceiptLedgerPolicy } from './rollup.js';

export interface ReceiptLedgerShape { readonly ledger: string; readonly kinds: readonly string[]; readonly rowFields: readonly string[] }

export function loadReceiptLedgerShape(path = defaultReceiptLedgerPolicy): ReceiptLedgerShape {
  const raw = parse(readFileSync(path, 'utf8')) as { ledger?: unknown; kinds?: unknown; row_fields?: unknown };
  const strings = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && /^[a-z][a-z0-9.-]*$/u.test(x)) ? v as string[] : null;
  const kinds = strings(raw.kinds);
  const rowFields = strings(raw.row_fields);
  if (typeof raw.ledger !== 'string' || !raw.ledger.endsWith('.jsonl') || raw.ledger.startsWith('/') || raw.ledger.includes('..') || !kinds || !rowFields) {
    throw new Error(`invalid receipt ledger shape in ${path} (ledger · kinds · row_fields)`);
  }
  return { ledger: raw.ledger, kinds, rowFields };
}

export const receiptLedgerPath = (stateRoot: string, shape: ReceiptLedgerShape = loadReceiptLedgerShape()): string => join(stateRoot, shape.ledger);
