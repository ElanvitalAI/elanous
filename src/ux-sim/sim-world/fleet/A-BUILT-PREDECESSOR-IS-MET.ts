// A-BUILT-PREDECESSOR-IS-MET. S: a cell names the cells that must be there before it. C (1 January): 350 cells were built, their scenes stood on
// main and were expected green, and only the check was open; up to 665 others waited for them and 37 places of the fleet stood empty.
// Q: when does such a cell let the next one go? A: when main has every scene its contract asks for. One missing scene, a scene that main has
// but does not expect green, or a main that cannot be read keeps the next one waiting as before.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { mainSceneIds } from '../../../kit/cell-busy/main-scenes.js';
import { loadFleetConductorPolicy, nodeRead, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-BUILT-PREDECESSOR-IS-MET',
  title: 'A cell goes to the fleet when what it builds on is on main, also before that is checked',
  async run(ctx) {
    const cell = (id: string, predecessors: string[] = [], second?: string): BoardItem => {
      const contract = simCellContract(id), row = contract.core[0]!;
      return { id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', predecessors,
        contract: second ? { ...contract, core: [row, { ...row, id: 'C2', proof: { ...row.proof!, ref: second } }] } : contract } as BoardItem;
    };
    const board = [cell('BUILT'), cell('HALF', [], 'fleet/HALF-SECOND'), cell('RED'), cell('AFTER-BUILT', ['BUILT']), cell('AFTER-RED', ['RED']), cell('AFTER-HALF', ['HALF']), cell('AFTER-BOTH', ['BUILT', 'HALF'])];
    const offered = async (name: string, scenes: () => ReadonlyMap<string, string> | null): Promise<string[]> => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      const ports = { boards: () => ['sim'], boardList: () => board, roster: () => board.map(x => x.id), crossStatus: () => new Map(), throughput: () => ({ lands: 0, target: 30 }),
        mainSubjectsRead: () => ['a commit that names no cell'], mainScenes: scenes, openPrs: () => [], mergedOnMain: () => false, hosts: () => ['host-1', 'host-2'],
        batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }), mail: () => true } as unknown as ConductorPorts;
      await nodeRead({ dir, runId: 'sim', now: new Date('2027-01-01T00:00:00Z'), ports, policy: loadFleetConductorPolicy(), cellBusy: loadCellBusyPolicy() } as ConductorDeps);
      return (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(c => c.id).sort();
    };
    // Main as git answers it: all three cells have a scene in a pack, and main expects RED's to be red.
    const git = (expected: Readonly<Record<string, string>>) => (args: string[]): string => args.at(-1)!.endsWith('packs')
      ? Object.keys(expected).map(id => `main:src/ux-sim/worlds/packs/fleet/made-up.yaml:  - id: ${id}`).join('\n')
      : `main:src/ux-sim/worlds/expect/fleet/made-up.json:${JSON.stringify({ entries: Object.fromEntries(Object.entries(expected).map(([id, expect]) => [`fleet/${id}`, { expect }])) })}`;
    const onMain = mainSceneIds(git({ BUILT: 'green', HALF: 'green', RED: 'red' }), 'main');
    // C1 BUILT is not built again and lets its follower go · E1 one of HALF's two scenes is missing · E2 RED's scene is on main and not green:
    // both are still offered to be built, and what follows them waits
    const read = await offered('read', () => onMain); ctx.recorder.event('predecessor.read', { read });
    assert.deepEqual(read, ['AFTER-BUILT', 'HALF', 'RED'], JSON.stringify(read));
    // U1 the same cell after its scene is expected green
    const repaired = await offered('repaired', () => mainSceneIds(git({ BUILT: 'green', HALF: 'green', RED: 'green' }), 'main'));
    assert.deepEqual(repaired, ['AFTER-BUILT', 'AFTER-RED', 'HALF'], JSON.stringify(repaired));
    // E3 main is not readable: nothing is taken for built
    const unread = await offered('unread', () => null);
    assert.deepEqual(unread, ['BUILT', 'HALF', 'RED'], JSON.stringify(unread));
    return { ok: true };
  },
}];
