import { expect, test } from 'bun:test';
import { closedComeback, type ComebackInput } from './closed-comeback.js';

const base: ComebackInput = { closedAt: '2026-12-12T00:00:00Z', installedAt: '2026-12-23T00:00:00Z', cause: 'relay-nothing-to-ship', occurrences: 1, landed: false, openPr: false, causes: { retry: ['relay', 'no-cause'], split: ['needs-decompose'], reauthor: ['contract'], hold: ['secret'] } };
test('new install and cause choose a safe way, with repeat and delivery fences', () => {
  expect(closedComeback(base).way).toBe('retry');
  expect(closedComeback({ ...base, installedAt: null }).reason).toBe('install-unmeasured');
  expect(closedComeback({ ...base, installedAt: base.closedAt }).reason).toBe('no-new-install');
  expect(closedComeback({ ...base, lastComebackInstall: base.installedAt! }).reason).toBe('already-this-install');
  expect(closedComeback({ ...base, occurrences: 2 }).reason).toBe('doctor-needed');
  expect(closedComeback({ ...base, occurrences: 2, doctoredAt: '2026-12-13T00:00:00Z' }).way).toBe('retry');
  expect(closedComeback({ ...base, landed: true }).reason).toBe('landed');
  expect(closedComeback({ ...base, openPr: null }).reason).toBe('delivery-unmeasured');
  expect(closedComeback({ ...base, cause: 'needs-decompose' }).way).toBe('split');
  expect(closedComeback({ ...base, cause: 'contract' }).way).toBe('reauthor');
  expect(closedComeback({ ...base, cause: 'secret' }).way).toBe('hold');
});
