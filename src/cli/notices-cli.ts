import { explainNotice } from '../notices/notice-door.js';
import { NoticeLedger } from '../notices/notice-ledger.js';

/** Look up one notice row by key and format its delivery/answer explanation. */
export function explainNoticeKey(key: string, ledgerPath?: string): { ok: boolean; text: string } {
  const ledger = new NoticeLedger(ledgerPath);
  try {
    const row = ledger.get(key);
    if (!row) return { ok: false, text: `No notice found for key: ${key}` };
    return { ok: true, text: explainNotice(row) };
  } finally {
    ledger.close();
  }
}
