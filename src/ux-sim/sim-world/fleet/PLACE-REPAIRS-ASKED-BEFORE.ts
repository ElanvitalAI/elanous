// PLACE-REPAIRS-ASKED-BEFORE — what the pull request of a repair changes is read from the remote before the ledger's turn, once for each, and one that
// cannot be read holds up no other.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairFactsAhead } from '../../../kit/fleet-conductor/light-repair.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'PLACE-REPAIRS-ASKED-BEFORE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'The pull requests of waiting repairs are read before the ledger turn, once each',
  async run(ctx) {
    const branches: Record<number, string> = { 11: 'fleet/a', 12: 'fleet/b', 13: 'fleet/c' };
    const w = await world(ctx.universeRoot, Object.fromEntries(Object.entries(branches).map(([n, branch]) => [n, { branch }])));
    const d = w.d(), real = d.ports.repairFacts!, asks: string[] = [];
    Object.assign(d.ports, {
      hosts: () => ['worker-1', 'worker-2', 'worker-3'],
      openPrs: () => Object.keys(branches).map(Number).map(n => { const v = d.ports.prView(n)!; return { number: n, state: v.state, isDraft: v.isDraft, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, body: '', labels: [], isCrossRepository: false }; }),
      repairFacts: (t => {
        asks.push(`${t.pr} ${turnHolder(d) ? 'inside' : 'before'}`);
        if (t.pr === 12) throw new Error('the remote is silent');
        return real(t);
      }) satisfies NonNullable<ConductorPorts['repairFacts']>,
    });
    const out = await runConductorNode('place', { ...d, deferLaunch: false });
    const said = readFileSync(join(d.dir, 'events.jsonl'), 'utf8');
    // C1: each is asked once, and nobody holds the ledger meanwhile.
    assert.deepEqual(asks.sort(), ['11 before', '12 before', '13 before'], `${JSON.stringify(out)} ${said.slice(-1500)}`);
    // E1: the silent one is said to be unread and keeps waiting; the others go to a subagent.
    const unread = said.trim().split('\n').map(x => JSON.parse(x) as { kind: string; pr?: number }).filter(e => e.kind === 'repair-unread').map(e => e.pr);
    assert.deepEqual(unread, [12]);
    assert.ok(w.launches.some(x => x.kind === 'subagent' && x.goals.some(g => /LAND-REPAIR-1[13]/.test(g.id))), JSON.stringify(w.launches.map(x => [x.kind, x.goals.map(g => g.id)])));
    // C2: one that the last turn had to ask about itself is read before the next turn. A head that has moved meanwhile is not.
    const asked: number[] = [], none = { goals: {}, batches: {}, pregates: {} } as unknown as Parameters<typeof repairFactsAhead>[1];
    const ahead = { ...d, dir: join(d.dir, 'c2'), ports: { ...d.ports, repairFacts: (t: { pr: number }) => { asked.push(t.pr); return { files: ['src/a.ts'], conflict: false }; } } } as typeof d;
    const heads: Record<number, string> = { 14: '4'.repeat(40), 15: '5'.repeat(40) }, target = (pr: number) => ({ pr, branch: `fleet/${pr}`, head: heads[pr]! });
    const listed = ((pr: number) => ({ state: 'OPEN', branch: `fleet/${pr}`, head: heads[pr]! })) as unknown as Parameters<typeof repairFactsAhead>[2];
    const first = repairFactsAhead(ahead, none, listed)!;
    assert.deepEqual(asked, []);
    first(target(14)); first(target(14)); first(target(15));
    assert.deepEqual(asked, [14, 15], 'once each in the turn');
    heads[15] = '6'.repeat(40);
    const second = repairFactsAhead(ahead, none, listed)!;
    assert.deepEqual(asked, [14, 15, 14], 'before the turn');
    second(target(14));
    assert.deepEqual(asked, [14, 15, 14]);
    return { ok: true };
  },
}];
