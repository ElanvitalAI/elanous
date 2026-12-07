import { expect, test } from 'bun:test';
import { resolveBatonIdentity } from '../../../els/baton-identity.js';

test('ELS-BATON-AMBIGUOUS-IDENTITY: a restored seatless pane and its verified peer resolve to OP', () => {
  expect(resolveBatonIdentity({
    automatic: true,
    credential: { pane: 'restored-pane', seat: 'unknown' },
    peer: { pane: 'restored-pane', seat: 'OP' },
  })).toEqual({ kind: 'resolved', seat: 'OP' });
});

test('automatic reconciliation preserves refusals for conflicting seats and unrelated peers', () => {
  const peer = { pane: 'verified-master', seat: 'OP' };
  const credential = { pane: 'restored-pane', seat: 'CLAUDE-OP' };
  expect(resolveBatonIdentity({ automatic: true, credential, peer, master: peer }))
    .toEqual({ kind: 'resolved', seat: 'OP' });
  expect(resolveBatonIdentity({ automatic: true, credential, peer, master: { ...peer } }))
    .toEqual({ kind: 'ambiguous' });
  expect(resolveBatonIdentity({ automatic: true, credential: { ...credential, seat: 'HAND-TEST' }, peer, master: peer }))
    .toEqual({ kind: 'ambiguous' });
  expect(resolveBatonIdentity({ automatic: false, credential, peer, master: peer }))
    .toEqual({ kind: 'ambiguous' });
});
