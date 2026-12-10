import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { defaultReceiptLedgerPolicy } from './rollup.js';
import { parsePregateIdentitySwitch, pregateIdentityFields } from './write-identity.js';

const PID = 'a'.repeat(40);
const MB = 'b'.repeat(40);

test('the live switch is on and parses (rollback = flip a key to false)', () => {
  expect(parsePregateIdentitySwitch(readFileSync(defaultReceiptLedgerPolicy, 'utf8'))).toEqual({ record: true, ledgerRow: true });
  expect(parsePregateIdentitySwitch('kinds: [pregate]\n')).toEqual({ record: false, ledgerRow: false });
  expect(() => parsePregateIdentitySwitch('pregate_identity:\n  record: yes-please\n  ledger_row: true\n')).toThrow();
});

test('identity fields: base ⊕ the patch-id of the policy mode ⊕ identities[pr] · unreadable = identityError (never throws)', () => {
  // 출처: 내부 문서 `SMART-RECEIPT` §4.1 (OwnIdentity fixture: one changed file)
  const ok = () => ({ ok: true as const, head: 'c'.repeat(40), mergeBase: MB, patchId: PID, lines: 'x', files: 1 });
  expect(pregateIdentityFields(ok, true, 'c'.repeat(40), 7)).toEqual({ base: MB, patchIdBase: MB, patchIdVerbatim: PID, identities: { '7': { ownDiffId: PID, patchIdVerbatim: PID, base: MB } } });
  expect(pregateIdentityFields(ok, false, 'c'.repeat(40))).toEqual({ base: MB, patchIdBase: MB, patchId: PID });
  // 출처: 내부 문서 `SMART-RECEIPT` §4.1 (an empty own diff = patchId «empty» · no files)
  expect(pregateIdentityFields(() => ({ ok: true, head: 'c'.repeat(40), mergeBase: MB, patchId: 'empty', lines: 'empty', files: 0 }), true, 'c', 7)).toEqual({ base: MB, patchIdBase: MB });
  expect(pregateIdentityFields(() => ({ ok: false, reason: 'head cccccccccccc unreadable' }), true, 'c')).toEqual({ identityError: 'head cccccccccccc unreadable' });
  expect(pregateIdentityFields(() => { throw new Error('boom'); }, true, 'c')).toEqual({ identityError: expect.stringContaining('boom') });
});
