import { expect, test } from 'bun:test';
import { lintPrinciples, loadPrinciplesPolicy, type CellSubject } from './index.js';

const base = loadPrinciplesPolicy();
const fixtureDay = '2026-11-30';
const followingDay = '2026-12-01T00:00:00Z';
const ctx = { now: new Date('2026-11-30T12:00:00Z'), ownerAnswer: (seat: string) => seat === 'RES' ? { guide: 'use another seat' } : null };
// dispatchKind ops: the combinations under test are the cell rules beside the contract (a kind-less cell is a code cell · CELL-DOOR-NO-KIND-MEANS-CODE)
const cell: CellSubject = { subject: 'cell', id: 'COMBO', kind: 'postpub', dispatchKind: 'ops', owner: ' res /role', origin: { by: 'generator', generator: 'example-gen', purpose: 'edge-fu' } };
const rules = (subject: CellSubject, policy = base) => lintPrinciples('cell-door', subject, policy, ctx).map((f) => f.rule).sort();

test('simultaneous violations are independent and a valid synthetic proof clears only live-wait', () => {
  expect(base.problems).toEqual([]);
  expect(rules(cell)).toEqual(['live-wait-done', 'no-edge-fu', 'owner-valid']);
  expect(rules({ ...cell, doneProof: { universe: ' SIM ', command: 'bun test example' } })).toEqual(['no-edge-fu', 'owner-valid']);
});

test('an exception suppresses only its named rule and subject through its expiry date', () => {
  const policy = { ...base, exceptions: [{ rule: 'no-edge-fu', subject: 'example-gen', reason: 'test', expires: fixtureDay }] };
  expect(rules(cell, policy)).toEqual(['live-wait-done', 'owner-valid']);
  expect(rules({ ...cell, origin: { by: 'generator', generator: 'other-gen', purpose: 'edge-fu' } }, policy)).toEqual(['live-wait-done', 'no-edge-fu', 'owner-valid']);
  const expired = lintPrinciples('cell-door', cell, policy, { ...ctx, now: new Date(followingDay) });
  expect(expired.find((finding) => finding.rule === 'no-edge-fu')?.message).toContain(fixtureDay);
  expect(expired.map((finding) => finding.rule).sort()).toEqual(['live-wait-done', 'no-edge-fu', 'owner-valid']);
});
