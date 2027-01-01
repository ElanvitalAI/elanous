import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFactReader } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairStandingReader } from '../../../kit/fleet-conductor/light-repair.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { goal } from './fleet-place-in-two-minutes.js';
import { world as repairWorld } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'PLACE-PASS-READS-FIRST', START = Date.parse('2026-12-26T05:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A placing pass reads cell history and repair sizes before the ledger turn',
  async run({ universeRoot }) {
    const run = async (name: string, failHistory: boolean) => {
      const dir = join(universeRoot, name, 'loop-agents', 'fleet-conductor'), state = join(universeRoot, name);
      mkdirSync(dir, { recursive: true });
      const ids = Array.from({ length: 200 }, (_, i) => i < 3 ? `LAND-REPAIR-${i + 1}` : `G-${i}`);
      const goals = ids.map(id => ({ ...goal(id, 'verified'), ...(id.startsWith('LAND-REPAIR-') ? { kind: 'land-repair' } : {}) }));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
      const heads = [1, 2, 3].map(n => String(n).repeat(40)), asked: string[] = [], launches: string[] = [], texts: string[] = [], bare = new Set(ids.filter((_, i) => i % 2));
      let clock = START, active = 0, peak = 0, historyReads = 0, single = 0, historyInside = false, diffInside = false;
      const base = loadFleetConductorPolicy();
      const standing = repairStandingReader(state, dir, base, '.', async head => {
        diffInside ||= turnHolder({ dir }) !== null; asked.push(head); peak = Math.max(peak, ++active);
        await Promise.resolve(); active--; clock += 10_000;
        return head === heads[0] ? null : '2\t1\tsrc/a.ts\n';
      });
      const ports: Partial<ConductorPorts> = {
        clock: () => clock, hosts: () => ['h1', 'h2', 'h3'], resourceRoom: (_h, n) => ({ cap: 1, left: Math.max(0, 1 - n), slots: 1 }),
        batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(START).toISOString() }),
        preemptible: () => false, throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
        brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [],
        openPrs: () => heads.map((head, i) => ({ number: i + 1, state: 'OPEN', isDraft: true, headRefOid: head, headRefName: `fleet/p${i + 1}`, baseRefName: 'main', title: 'fleet: repair', body: '', labels: [], isCrossRepository: false, files: [] })) as never,
        cellVersions: () => { single++; if (!failHistory) throw new Error('history read in the turn'); return ['0.4.25', '0.4.24']; },
        cellVersionsMany: cells => { historyReads++; historyInside ||= turnHolder({ dir }) !== null; clock += 120_000; if (failHistory) throw new Error('history unreadable'); return new Map(cells.filter(id => !bare.has(id)).map(id => [id, ['0.4.25', '0.4.24']])); },   // a cell without history is not in the answer
        cellBodies: version => version === '0.4.24' ? new Map(ids.map(id => [id, `older body of ${id}`])) : new Map(),
        repairStanding: standing,
        launch: (_host, _batch, rows) => { launches.push(...rows.map(g => g.id)); texts.push(...rows.map(g => g.goal)); return { ok: true, detail: 'started' }; },
      };
      const d: ConductorDeps = { dir, now: new Date(START), runId: 'sim', policy: base, ports: ports as ConductorPorts };
      await nodeRefill(d, []);
      assert.equal(historyReads, 1);
      assert.equal(historyInside, false);
      assert.equal(diffInside, false);
      assert.equal(asked.length, 3);
      assert.ok(peak > 1 && peak <= base.placement.repairSizeConcurrency);
      assert.equal(standing(1, heads[0]!).lines, null);
      assert.equal(standing(2, heads[1]!).lines, 3);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'repair-sizes.json'), 'utf8'))[heads[1]!], 3);
      assert.ok(launches.length > 0, 'goals start when one head cannot be measured, and when the read of all histories failed');
      assert.ok(texts.some(text => text.includes('older body of ')), 'the pass carries a body from the older board');
      assert.equal(single > 0, failHistory);   // edge: the read of all failed, so each cell is read by itself; a cell without history is not asked about again
      assert.equal(readFileSync(join(dir, 'events.jsonl'), 'utf8').includes('cell-history-ahead'), failHistory);
      return { d, ids, launches };
    };
    await run('read', false);
    await run('unread', true);
    const w = await repairWorld(join(universeRoot, 'repair'), {
      1: { branch: 'fleet/p1', file: 'src/p1.py' }, 2: { branch: 'fleet/p2', file: 'src/p2.py' }, 3: { branch: 'fleet/p3', file: 'src/p3.py' },
    }, undefined, 0);
    const deps = w.d(), tips = [1, 2, 3].map(n => w.tip(`fleet/p${n}`));
    for (let i = 0; i < tips.length; i++) deps.ports.repairFacts!({ pr: i + 1, branch: `fleet/p${i + 1}`, head: tips[i]! });
    const standing = repairStandingReader(w.state, deps.dir, deps.policy, deps.policy.ship.cwd, async head => head === tips[0] ? null : '2\t1\tsrc/a.ts');
    const openPrs = () => [1, 2, 3].map(n => {
      const p = deps.ports.prView(n)!;
      return { number: n, state: p.state, isDraft: true, headRefOid: p.head, headRefName: p.branch, baseRefName: p.base, title: p.title, body: '', labels: [], isCrossRepository: false, files: [] };
    }) as never;
    await runConductorNode('place', { ...deps, deferLaunch: false, ports: { ...deps.ports, openPrs, repairStanding: standing } });
    assert.ok(w.launches.some(row => row.goals.some(g => g.id === 'LAND-REPAIR-2' || g.id === 'LAND-REPAIR-3')), 'a measured repair starts when another head is unknown');
    assert.equal(standing(1, tips[0]!).lines, null);
    const reader = goalFactReader({ cellVersions: () => ['0.4.25', '0.4.24'], cellBodies: v => v === '0.4.24' ? new Map([['moved', 'older body']]) : new Map(), customerNames: () => [] });
    assert.match(reader.text({ id: 'moved', version: '0.4.25' }, 'goal'), /older body/);
    return { ok: true };
  },
}];
