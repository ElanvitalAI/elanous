import { expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorTestDir } from './conductor-test-dir.js';
import { loadFleetConductorPolicy, nodePrBook, readLedger, type ConductorPorts } from './graph-nodes.js';

test('settled head A does not suppress head B after an unread HQ view', async () => {
  const dir = conductorTestDir('settled-head-');
  try {
    const a = 'a'.repeat(40), b = 'b'.repeat(40), id = 'SIM-HEAD';
    const summary = (head: string) => `mission PR/head could not be verified: CHILD_RESULT ${id} pr=12345 head=${head}`;
    const now = new Date('2026-12-23T00:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, batches: {}, goals: {
      [id]: { id, title: id, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'failed', attempts: 1, at: now.toISOString(), triedHosts: [], summary: summary(a) },
    } }));
    let view: 'mismatch' | 'unread' | 'open' = 'mismatch';
    let reads = 0;
    const ports = { prView: () => { reads++; return view === 'unread' ? null : { state: 'OPEN', head: b }; } } as unknown as ConductorPorts;
    const deps = { dir, now, runId: 'head-a', policy: loadFleetConductorPolicy(), ports };
    await nodePrBook(deps);
    let ledger = readLedger(deps);
    expect(ledger.goals[id]!.unreadPrSettled).toBe(`12345@${a}`);
    await nodePrBook({ ...deps, runId: 'same-a' });
    expect(reads).toBe(1);
    ledger = readLedger(deps);
    ledger.goals[id]!.summary = summary(b);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    view = 'unread';
    await nodePrBook({ ...deps, runId: 'b-unread' });
    expect(readLedger(deps).goals[id]!.pr).toBeUndefined();
    expect(reads).toBe(2);
    view = 'open';
    await nodePrBook({ ...deps, runId: 'b-retry' });
    expect(reads).toBe(3);
    expect(readLedger(deps).goals[id]!.pr).toBe(12345);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('unread-pr-reclaimed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
