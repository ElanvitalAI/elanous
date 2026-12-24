import { afterEach, expect, test } from 'bun:test';
import { mainReceiptForLanded, type MainReceiptProof } from './receipt-rules.js';

const head = 'a'.repeat(40), measuredOn = 'b'.repeat(40);
const environment = { ...process.env };
afterEach(() => { process.env = { ...environment }; });
const base = { receipt: { pr: 1527, head, measuredOn, servers: ['alpha', 'beta'], tests: ['src/a.test.ts'] },
  pr: 1527, head, cell: 'MAIN-RECEIPT-KEEPS-EVERY-PART',
  proof: { pr: 1527, head, landing: head, measuredOn, ancestor: true, reverted: false, files: [
    { path: 'src/a.test.ts', currentPath: 'src/a.test.ts', test: true, added: true, exists: true, lostAssertions: [], retainedLines: 1, replacements: [] },
    { path: 'src/a.ts', currentPath: 'src/a.ts', test: false, added: true, exists: true, lostAssertions: [], retainedLines: 1, replacements: [] },
  ] } satisfies MainReceiptProof };

test('main receipt decisions name every independent refusal and keep legacy rules', () => {
  expect(mainReceiptForLanded(base)).toEqual({ accepted: true, reason: 'accepted' });
  const refused = (patch: Partial<Parameters<typeof mainReceiptForLanded>[0]>, reason: string) => expect(mainReceiptForLanded({ ...base, ...patch })).toEqual({ accepted: false, reason });
  refused({ proof: { ...base.proof, ancestor: false } }, 'main-receipt-landing-missing');
  refused({ proof: { ...base.proof, reverted: true } }, 'main-receipt-reverted');
  refused({ receipt: { ...base.receipt, servers: ['alpha'] } }, 'main-receipt-servers');
  refused({ receipt: { ...base.receipt, tests: [] } }, 'main-receipt-test-not-run');
  expect(mainReceiptForLanded({ ...base, securityPaths: ['auth:src/auth/a.ts'] })).toEqual({ accepted: false, reason: 'main-receipt-security-path' });
  expect(mainReceiptForLanded({ ...base, excluded: true })).toEqual({ accepted: false, reason: 'main-receipt-excluded-cell' });
  for (const cellContext of ['security review', 'real device', 'src/customer/record.ts', 'billing changes', 'deletion'])
    expect(mainReceiptForLanded({ ...base, cellContext })).toEqual({ accepted: false, reason: 'main-receipt-excluded-cell' });
  for (const [index, patch, reason] of [
    [0, { exists: false }, 'main-receipt-test-deleted'],
    [0, { lostAssertions: [{ text: 'expect(a).toBe(1)' }] }, 'main-receipt-assertion-lost'],
    [1, { retainedLines: 0 }, 'main-receipt-part-lost'],
  ] as const) {
    const files = base.proof.files.map((f, n) => n === index ? { ...f, ...patch } : f);
    refused({ proof: { ...base.proof, files } }, reason);
  }
  expect(mainReceiptForLanded({ ...base, receipt: { head } })).toEqual({ accepted: true, reason: 'legacy' });
});

test('replacement must name this exact cell; a same-cell added file still cannot disappear', () => {
  const replacement = { commit: measuredOn, title: base.cell, body: '' };
  const files = base.proof.files.map(f => ({ ...f, retainedLines: 0, replacements: [replacement], lostAssertions: f.test ? [{ text: 'expect(a)', replacement }] : [] }));
  expect(mainReceiptForLanded({ ...base, proof: { ...base.proof, files } })).toEqual({ accepted: true, reason: 'accepted' });
  for (const title of ['OTHER-CELL', `${base.cell}-EXTRA`]) {
    const wrong = files.map(f => ({ ...f, replacements: [{ ...replacement, title }], lostAssertions: [] }));
    expect(mainReceiptForLanded({ ...base, proof: { ...base.proof, files: wrong } })).toEqual({ accepted: false, reason: 'main-receipt-part-lost' });
  }
  expect(mainReceiptForLanded({ ...base, proof: { ...base.proof, files: files.map(f => f.test ? f : { ...f, exists: false }) } })).toEqual({ accepted: false, reason: 'main-receipt-part-lost' });
});


test('one retained product line cannot hide another loss, and each loss needs its own same-cell removal', () => {
  const check = (lostLines: NonNullable<import('./receipt-rules.js').MainFileProof['lostLines']>) => mainReceiptForLanded({ ...base,
    proof: { ...base.proof, files: base.proof.files.map(f => f.test ? f : { ...f, lostLines }) } });
  const lost = { line: 2, text: 'export const second = 2;' };
  expect(check([lost])).toEqual({ accepted: false, reason: 'main-receipt-part-lost', detail: 'src/a.ts:2: export const second = 2;' });
  const replacement = { commit: measuredOn, title: base.cell, body: '' };
  expect(check([{ ...lost, replacement }])).toEqual({ accepted: true, reason: 'accepted' });
  expect(check([{ ...lost, replacement }, { line: 3, text: 'another();' }]).accepted).toBe(false);
});

test('own scenes must survive and appear in the measured receipt scope', () => {
  const proof = { ...base.proof, files: base.proof.files.map(f => ({ ...f, scenes: [{ id: 'judge/OWN', exists: true }] })) };
  expect(mainReceiptForLanded({ ...base, proof })).toEqual({ accepted: false, reason: 'main-receipt-scene-not-run' });
  expect(mainReceiptForLanded({ ...base, proof, receipt: { ...base.receipt, scenes: ['judge/OWN'] } })).toEqual({ accepted: true, reason: 'accepted' });
  const missing = { ...proof, files: proof.files.map(f => ({ ...f, scenes: [{ id: 'judge/OWN', exists: false }] })) };
  expect(mainReceiptForLanded({ ...base, proof: missing })).toEqual({ accepted: false, reason: 'main-receipt-part-lost', detail: 'src/a.test.ts: judge/OWN' });
});
