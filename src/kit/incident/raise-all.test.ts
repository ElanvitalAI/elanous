// INCIDENT-RAISE-BATCH (12-22): one sweep raised about 3,000 supply holes, each with its own fold of the 25 MB ledger — 256 s of a 300 s job.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { incidentReadStats, loadIncidentPolicy, raise, raiseAll, readIncidents, type IncidentIo, type RaiseInput } from './index.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const policy = loadIncidentPolicy().policy!;
function world() {
  const stateRoot = mkdtempSync(join(tmpdir(), 'raise-all-')); roots.push(stateRoot);
  const mails: string[] = []; const fanout: string[] = [];
  const io: IncidentIo = { stateRoot, policy, notify: n => { mails.push(n.key); }, fanout: e => { fanout.push(e.key); } };
  return { io, mails, fanout };
}
const T0 = new Date('2026-12-22T00:00:00Z');
const hole = (i: number): RaiseInput => ({ key: `hole:${i}`, owner: 'TC', by: 'SWEEP', detail: `hole ${i}` });
// Past the flood guard, with repeats of an open key and of the roll-up inside one sweep.
const sweep = [...Array.from({ length: policy.flood.openPerDetectorMax * 3 }, (_, i) => hole(i)), hole(0), hole(0)];

test('a batch leaves the same incidents, counts, mails and outcomes as raising one by one', () => {
  const one = world(); const batch = world();
  for (const at of [T0, new Date(T0.getTime() + 60_000)]) {
    const a = sweep.map(input => raise(one.io, input, at));
    const b = raiseAll(batch.io, sweep, at);
    expect(b.map(r => [r.outcome, r.incident?.key, r.incident?.meta.count])).toEqual(a.map(r => [r.outcome, r.incident?.key, r.incident?.meta.count]));
  }
  expect(new Set(raiseAll(batch.io, sweep, T0).map(r => r.outcome))).toEqual(new Set(['merged', 'flooded']));
  sweep.map(input => raise(one.io, input, T0));
  const facts = (io: IncidentIo) => readIncidents(io).map(i => [i.key, i.state, i.owner, i.meta]);
  expect(facts(batch.io)).toEqual(facts(one.io));
  expect([batch.mails, batch.fanout]).toEqual([one.mails, one.fanout]);
});

test('a repeat sweep of any size reads the ledger once', () => {
  const { io } = world();
  raiseAll(io, sweep, T0);
  const before = incidentReadStats().n;
  raiseAll(io, sweep, new Date(T0.getTime() + 60_000));
  expect(incidentReadStats().n - before).toBe(1);
  expect(raiseAll(io, [], T0)).toEqual([]);
});

test('bad input in a batch is refused alone', () => {
  const { io } = world();
  expect(raiseAll(io, [hole(1), { ...hole(2), key: '' }, hole(3)], T0).map(r => r.outcome)).toEqual(['opened', 'refused', 'opened']);
});
