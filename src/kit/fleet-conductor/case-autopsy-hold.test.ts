import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, readLedger, takeShipTicketsFromLedger, type ConductorPorts } from './graph-nodes.js';

test('a proved case lets its goal go on from the kept work, without another attempt', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-proof-kept-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = { id: 'HELD', version: 'test', kind: 'implement', world: 'fleet', priority: 'P0', title: 'HELD', done: 'done', route: 'goal', why: '', status: 'autopsy', attempts: 1, at: '2026-12-23T00:00:00Z', triedHosts: [], host: 'host-a', batch: 'batch-a', goal: 'work', summary: 'fatal: No space left on device' }; // 출처: R-TST36 — synthetic failed goal already spent one attempt
    const batch = { id: 'batch-a', host: 'host-a', state: 'harvested', goals: ['HELD'], at: '2026-12-23T00:00:00Z', finishedAt: '2026-12-23T00:05:00Z' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { HELD: goal }, batches: { 'batch-a': batch }, pregates: {} }));
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { HELD: { goal: 'HELD', host: 'host-a', head: 'a'.repeat(40), ref: 'refs/kept/HELD', at: '2026-12-23T00:06:00Z' } } }));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', status: 'closed', proof: 'probe passed', mass: 'count', fleetSources: [JSON.stringify(['batch-a', 'HELD'])] }) + '\n');
    const d = { dir, now: new Date('2026-12-23T01:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports: {} as ConductorPorts };
    const saved = readFileSync(join(dir, 'ledger.json'), 'utf8');
    nodeAutopsy(d);
    expect(readLedger(d).goals.HELD).toMatchObject({ status: 'verified', attempts: 1, goesOn: true }); // 출처: R-TST36 — fixture's one prior attempt is unchanged
    // a case of an earlier run says nothing about this one: the autopsy judges it as any other
    writeFileSync(join(dir, 'ledger.json'), saved);
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', status: 'closed', proof: 'probe passed', mass: 'count', fleetSources: [JSON.stringify(['older-batch', 'HELD'])] }) + '\n');
    nodeAutopsy(d);
    expect(readLedger(d).goals.HELD).toMatchObject({ status: 'verified', attempts: 1 }); // 출처: R-TST36 — infrastructure failure does not count another attempt
    expect(readLedger(d).goals.HELD?.goesOn).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an open case defers its ship ticket until proof without holding unrelated shipments', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-ship-hold-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = (id: string) => ({
      id, version: 'test', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: 'done', route: 'goal', why: '', status: 'ship',
      attempts: 1, // 출처: R-TST36 — synthetic shipped goal already spent one attempt
      at: '2026-12-23T00:00:00Z', triedHosts: [], batch: 'batch-a', ship: { host: 'host-a', branch: `work/${id}` },
    });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { HELD: goal('HELD'), FREE: goal('FREE') }, batches: {}, pregates: {} }));
    const failure = { id: 'case', ref: 'fleet:outcome', status: 'mass', mass: 'count', fleetSources: [JSON.stringify(['batch-a', 'HELD'])] };
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(failure) + '\n');
    const d = { dir, now: new Date('2026-12-23T01:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports: {} as ConductorPorts };
    const ledger = readLedger(d);
    expect(takeShipTicketsFromLedger(d, ledger).map(job => job.goalId)).toEqual(['FREE']);
    expect(ledger.goals.HELD?.ship?.ticket).toBeUndefined();
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failure, status: 'closed', proof: 'probe passed' }) + '\n');
    expect(takeShipTicketsFromLedger(d, ledger).map(job => job.goalId)).toEqual(['HELD']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('autopsy keeps open case work intact while unrelated work goes on', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-autopsy-hold-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = (id: string) => ({ id, version: 'test', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: 'done', route: 'goal', why: '', status: 'autopsy', attempts: 1, at: '2026-12-23T00:00:00Z', triedHosts: [], host: 'host-a', batch: 'batch-a', goal: 'work', summary: 'fatal: No space left on device' }); // 출처: R-TST36 — synthetic failed goal already spent one attempt
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { HELD: goal('HELD'), FREE: goal('FREE') }, batches: {}, pregates: {} }));
    const failure = { id: 'case', kind: 'other', ref: 'fleet:outcome', line: 'failure', count: 229, submitted: 1798060000000, status: 'mass', mass: 'count', fleetSources: [JSON.stringify(['batch-a', 'HELD'])] };
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(failure) + '\n');
    const d = { dir, now: new Date('2026-12-23T01:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports: {} as ConductorPorts };
    nodeAutopsy(d);
    const l = readLedger(d);
    expect(l.goals.HELD).toMatchObject({ status: 'autopsy', attempts: 1, host: 'host-a', goal: 'work' }); // 출처: R-TST36 — initial fixture, work is not rewritten
    expect(l.goals.FREE).toMatchObject({ status: 'verified', attempts: 1 }); // 출처: R-TST36 — initial fixture, infra failures do not spend an attempt
    nodeAutopsy(d);
    expect(readLedger(d).goals.HELD).toMatchObject({ status: 'autopsy', attempts: 1 }); // 출처: R-TST36 — fixture's one prior attempt is unchanged // 출처: R-TST36 — same case, second autopsy
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failure, status: 'closed', proof: 'probe passed' }) + '\n');
    nodeAutopsy(d);
    expect(readLedger(d).goals.HELD).toMatchObject({ status: 'verified', attempts: 1 }); // 출처: R-TST36 — infrastructure failure does not count another attempt // 출처: R-TST36 — proof releases the original one-attempt fixture
  } finally { rmSync(root, { recursive: true, force: true }); }
});
