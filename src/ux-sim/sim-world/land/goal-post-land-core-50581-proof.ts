// The first report is settled against a different HQ head; a later report must still be retried.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePrBook, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50581-PROOF',
  title: 'Recover a new reported head after an unread HQ lookup',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const id = 'SIM-HEAD', a = 'a'.repeat(40), b = 'b'.repeat(40);
    const summary = (head: string) => `mission PR/head could not be verified: CHILD_RESULT ${id} pr=12345 head=${head}`;
    const now = new Date('2026-12-23T00:00:00Z');
    // Since #56303 the reports are read beside the turn, in the PR book, no longer in the harvest.
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, batches: {}, goals: {
      [id]: { id, title: id, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'failed', attempts: 1, at: now.toISOString(), triedHosts: [], summary: summary(a) },
    } }));
    let view: 'open' | 'unread' = 'open';
    const reads: number[] = [];
    const ports = { prView: () => { reads.push(1); return view === 'unread' ? null : { state: 'OPEN', head: b }; } } as unknown as ConductorPorts;
    const deps = { dir, now, runId: 'first', policy: loadFleetConductorPolicy(), ports };
    await nodePrBook(deps);
    const first = readLedger(deps);
    await nodePrBook({ ...deps, runId: 'repeat' });
    if (Number(reads.length) !== 1) return simWorldFailure(`settled report was asked ${reads.length} times, not once`);
    // A new failed attempt reports B; its HQ read fails, then recovers on the next harvest.
    first.goals[id]!.summary = summary(b);
    first.goals[id]!.attempts = 2;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(first));
    view = 'unread';
    await nodePrBook({ ...deps, runId: 'unread' });
    if (Number(reads.length) !== 2 || readLedger(deps).goals[id]?.pr !== undefined) return simWorldFailure('unread B was skipped or treated as success');
    view = 'open';
    await nodePrBook({ ...deps, runId: 'recovery' });
    const recovered = readLedger(deps).goals[id];
    if (Number(reads.length) !== 3 || recovered?.pr !== 12345) return simWorldFailure('head B was not recovered after HQ returned');
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
    if (!events.includes('unread-pr-reclaimed')) return simWorldFailure('recovery event missing');
    ctx.recorder.event('head-recovered', { pr: recovered.pr, reads: reads.length });
    return { ok: true };
  },
}];
