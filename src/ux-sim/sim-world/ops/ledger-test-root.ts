import { tmpdir } from 'node:os';
import { refuseProductionLedgerWriteInTest } from '../../../harness/ledger-write-guard.js';

/** Pick a scratch root outside the production ledger guard, without assuming an OS path. */
export function ledgerTestRoot(): string {
  const current = tmpdir();
  if (!refuseProductionLedgerWriteInTest(current, 'ledger-simulation')) return current;
  const names = ['TMPDIR', 'TMP', 'TEMP'] as const;
  const saved = names.map(name => process.env[name]);
  try {
    for (const name of names) delete process.env[name];
    const fallback = tmpdir();
    if (refuseProductionLedgerWriteInTest(fallback, 'ledger-simulation')) throw new Error('No safe temporary directory for the ledger simulation');
    return fallback;
  } finally {
    names.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
}
