// HARVEST-CHORES-OUTSIDE-THE-TURN — the harvest writes its results in its turn; the notes in the cells about what is left over and the registration of new pull
// requests, each a command to a board or to GitHub, come after it, and what others wrote meanwhile stays.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { endTurn, tryTurn, turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HARVEST-CHORES-OUTSIDE-THE-TURN', NOW = new Date('2026-12-23T12:00:00Z'), head = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'The harvest leaves the ledger free while it writes to the cells and registers pull requests',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const rest = 'REST: HOST-GATE — a host with a live job is never retired', other = 'REST: ROW-NAME — a missing row is named in the report';
    const proof = { kind: 'sim', ref: `fleet/${CELL}`, status: 'exists' };
    const row = (id: string, text: string) => ({ ...goal(id, 'done'), rest: text, contract: { contract: 'goal-contract@1', goal: id, sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'one rule', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'no host', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'a synthetic host', proof }] } });
    writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { A: row('A', rest), B: row('B', rest), C: row('C', rest) }, batches: {}, pregates: {} }));
    const inside: string[] = [], added: string[] = [], reviews: number[] = [];
    let wrote = false;
    const look = (what: string): void => { if (turnHolder({ dir })) inside.push(what); };
    // Another writer takes the free turn while the chores run: a new body of B left another piece, and somebody queued pull request 202.
    const beside = (): void => {
      if (wrote) return;
      wrote = true;
      const me = { dir, runId: 'refill-x' };
      assert.ok(tryTurn(me), 'the ledger is free while the chores run');
      const l = readLedger({ dir });
      l.goals.B!.rest = other;
      l.goals.NEW = goal('NEW', 'verified') as never;
      l.pregates['202'] = { pr: 202, state: 'red', tried: ['h'], requeues: 0, head, at: NOW.toISOString() } as never;
      writeFileSync(ledgerPath({ dir }), JSON.stringify(l));
      endTurn(me);
    };
    const draft = new Map([[201, true], [202, true]]);
    const ports = {
      pieceNote: (fits: (c: { id: string }) => boolean) => { const id = ['A', 'B', 'C'].find(x => fits({ id: x }))!; look(`cell ${id}`); beside(); if (id === 'C') throw new Error('the board is closed'); added.push(id); return id; }, crossStatus: () => new Map(['A', 'B', 'C'].map(id => [id, 'yellow'])),
      proposalSnapshot: () => [...draft].map(([number, isDraft]) => ({ number, state: 'OPEN', title: 'work', headRefName: `fleet/${number}`, baseRefName: 'main', headRefOid: head, isDraft, isCrossRepository: false, createdAt: '2026-12-23T11:50:00Z', changedFiles: 3, body: 'What changed.' })),
      prView: (n: number) => { look(`view ${n}`); return { state: 'OPEN', isDraft: draft.get(n)!, head, branch: `fleet/${n}`, base: 'main', title: 'work', body: 'What changed.', changedFiles: 3 }; },
      deltaReview: (n: number) => { look(`review ${n}`); reviews.push(n); return true; }, prReady: (n: number) => { look(`ready ${n}`); draft.set(n, false); return true; },
      mergedOnMain: () => false, boardList: async () => [], mail: () => { look('mail'); throw new Error('the post is closed'); }, notify: () => true,
    } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, policy: loadFleetConductorPolicy(), runId: 'sim', now: NOW, ports };
    const out = await runConductorNode('harvest', d);
    const said = readFileSync(join(dir, 'events.jsonl'), 'utf8'), l = readLedger(d);
    // C1: every command ran with the ledger free, and what came of it is written down.
    assert.notEqual(out.outcome, 'error');
    assert.deepEqual(inside, [], said.slice(-1500));
    assert.ok(added.includes('A') && reviews.includes(201), said.slice(-1500));
    assert.deepEqual([l.goals.A!.rest === l.goals.A!.restRegistered, l.goals.A!.steps?.length], [true, 1]);
    assert.equal(l.pregates['201']?.state, 'queued');
    assert.equal(turnHolder({ dir }), null);
    // E1: what another writer put there meanwhile stays: B's new piece, the new goal, and the row of 202.
    assert.equal(l.goals.B!.rest, other);
    assert.ok(l.goals.NEW);
    assert.equal(l.pregates['202']!.state, 'red');
    // E2: a board and a post that break do not take the pull requests with them, and the piece it did not take stays for the next tick.
    assert.equal(l.goals.C!.rest, rest);
    assert.ok(said.includes('the post is closed'));
    return { ok: true };
  },
}];
