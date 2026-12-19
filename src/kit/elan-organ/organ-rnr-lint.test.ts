// RNR-LEDGER-SYNC-TC-SPACE — the shipped R&R ledgers agree (liaison-map up · organ.yaml members · agent.yaml space).
// A drift in any of them fails here, at the PR — not at the next rail when the reconciler reopens the old picture.
import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { lintOrganRnr, shippedOrganRnrInput } from './organ-rnr-lint.js';

const REPO = resolve(import.meta.dir, '../../..');

test('shipped liaison-map · organ.yaml · agent.yaml agree on who belongs to OP and TC', () => {
  expect(lintOrganRnr(shippedOrganRnrInput(REPO))).toEqual([]);
});

test('each drift is refused with its code', () => {
  const base = {
    actors: { OP: { kind: 'seat' }, TC: { kind: 'loop', up: 'OP' }, COS: { kind: 'loop', up: 'OP' }, DSP: { kind: 'loop', up: 'TC' }, UX: { kind: 'loop', up: 'TC' } },
    organs: { op: [{ role: 'convener', agent: 'steward-mail' }], tc: [{ role: 'convener', agent: 'tc-super-agent' }, { role: 'supply', agent: 'dsp' }], ux: [{ role: 'convener', agent: 'ux-super-agent' }] },
    agents: [{ id: 'steward-mail', address: 'COS', space: null as string | null }, { id: 'tc-super-agent', address: 'TC', space: 'TC' }, { id: 'dsp', address: 'DSP', space: null as string | null }, { id: 'ux-super-agent', address: 'UX', space: 'UX' }],
  };
  expect(lintOrganRnr(base)).toEqual([]);
  expect(lintOrganRnr({ ...base, organs: { ...base.organs, op: [...base.organs.op, { role: 'supply', agent: 'dsp' }] } }).map(e => e.code)).toEqual(['organ-member-up']);
  expect(lintOrganRnr({ ...base, agents: base.agents.map(a => (a.id === 'dsp' ? { ...a, space: 'OP' } : a)) }).map(e => e.code)).toEqual(['child-space']);
  expect(lintOrganRnr({ ...base, organs: { ...base.organs, tc: [base.organs.tc[0]!] } }).map(e => e.code)).toEqual(['child-not-member']);
  // RNR-LEDGER-SYNC-TC-SPACE r1: agent.yaml repeating the derived space is a duplicate ledger · a liaison loop row nobody runs is refused
  expect(lintOrganRnr({ ...base, agents: base.agents.map(a => (a.id === 'dsp' ? { ...a, space: 'TC' } : a)) }).map(e => e.code)).toEqual(['space-duplicate']);
  expect(lintOrganRnr({ ...base, actors: { ...base.actors, BRD: { kind: 'loop', up: 'TC' } } }).map(e => e.code)).toEqual(['child-no-agent']);
});
