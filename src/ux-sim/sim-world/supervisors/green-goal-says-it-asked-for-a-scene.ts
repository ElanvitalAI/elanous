// GREEN-GOAL-SAYS-IT-ASKED-FOR-A-SCENE — a scene-like done-when is not evidence that product work was not requested.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, sendShipHere, takeShipTickets, writeGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { asksForScenes, scenesOnlyDiff } from '../../../kit/fleet-conductor/light-repair.js';
import { restSteps } from '../../../kit/fleet-conductor/split-harvest.js';
import { goalOf, type GoalFacts } from '../../../kit/grid/green-hands-live.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-GOAL-SAYS-IT-ASKED-FOR-A-SCENE',
  title: 'Product goals cannot claim tests only from their heading',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'ship');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-26T14:00:00Z');
    const goal: GoalRow = { id: 'PRODUCT-CELL', status: 'ship', version: '0.4.29', kind: 'implement', world: 'supervisors', priority: 'P0', title: 'Repair the product', done: 'The scene supervisors/PRODUCT-CELL looks at the flow.', route: 'goal', why: '', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Repair the product and add a scene.', ship: { host: 'h1', branch: 'fleet/product-cell', tries: 0 } };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'PRODUCT-CELL': goal }, batches: {}, pregates: {} }));
    let body = '';
    const ports = { shipToHq: (input: { body: string }) => { body = input.body; return { ok: true as const, pr: 456, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    const [job] = await takeShipTickets(d);
    if (!job) return { ok: false, diff: 'ship ticket missing' };
    await sendShipHere(d, job);
    if (body.includes('Changes: tests only —')) return { ok: false, diff: 'product goal got a tests-only line from its scene-like done-when' };
    const refusal = proofAsks({ body, names: ['PRODUCT-CELL'], cells: [{ id: 'PRODUCT-CELL', kind: 'implement', owner: null }], exemptKinds: [], exemptIds: /$a/u });
    if (refusal?.cell !== 'PRODUCT-CELL') return { ok: false, diff: 'scene-only delivery of product goal was not refused' };

    const proof = { kind: 'sim' as const, ref: 'supervisors/EXAMPLE', status: 'exists' as const };
    const contract: GoalContract = { ...simCellContract('PARENT'), goal: 'PARENT',
      edges: [{ id: 'E1', case: 'The checks of scene supervisors/EXAMPLE stay.', expect: 'pinned', proof }, { id: 'E2', case: 'The product is fixed.', expect: 'fixed', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'A case is sent through the shipped entry.', proof }] };
    const board = { id: 'EXAMPLE', status: 'yellow', title: 'Example', contract };
    const card = { cell: 'EXAMPLE', promise: 'promise', organ: 'fleet', sensitive: false, verdict: 'scene', depth: 'D4', at: [], why: 'check missing', next: 'repair scene', when: 0 };
    const facts = { board: [board], repo: process.cwd(), main: 'HEAD', stampRoot: ctx.universeRoot, view: { named: new Map(), of: () => ({ contract, prs: [] }) } } as unknown as GoalFacts;
    const hand = { id: 'hand', kind: 'scene' as const, cells: ['EXAMPLE'], promises: { EXAMPLE: 'promise' }, at: 0 };
    const authored = goalOf(hand, [card], facts);
    if ('no' in authored || !authored.text.split('\n').includes('Asks for: scenes only')) return { ok: false, diff: 'green scene goal did not declare its scope' };
    const product = goalOf({ ...hand, kind: 'product' }, [card], facts);
    if ('no' in product || product.text.split('\n').includes('Asks for: scenes only')) return { ok: false, diff: 'green product goal declared scenes only' };
    const policy = loadFleetConductorPolicy();
    const simGoal = writeGoal({ id: 'SIM-SCENE-EXAMPLE', version: '0.4.29', priority: 'P0', title: 'Example', done: 'Example works', kind: 'sim-scene', world: 'supervisors' }, 'scene', policy);
    if (!simGoal.split('\n').includes('Asks for: scenes only')) return { ok: false, diff: 'scene-author goal did not declare its scope' };
    // What the shipping hands on: a goal that declares it, with or without cells to measure, and never a product goal.
    for (const [id, text, asked] of [['SCENE-CELL', 'Asks for: scenes only\n', true], ['REPAIR-CELL', 'Repair the product.', undefined]] as const) {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { ...goal, id, goal: text } }, batches: {}, pregates: {} }));
      let given: { scenesAsked?: boolean } | null = null;
      const at: ConductorDeps = { ...d, ports: { shipToHq: (input: { scenesAsked?: boolean }) => { given = input; return { ok: true as const, pr: 457, head: 'b'.repeat(40) }; } } as unknown as ConductorPorts };
      const [ship] = await takeShipTickets(at);
      if (!ship) return { ok: false, diff: `${id}: ship ticket missing` };
      await sendShipHere(at, ship);
      if ((given as { scenesAsked?: boolean } | null)?.scenesAsked !== asked) return { ok: false, diff: `${id}: the shipping was not told what the goal asks for` };
    }
    const scene = 'src/ux-sim/sim-world/supervisors/example.ts';
    if (!scenesOnlyDiff(`A\0${scene}\0M\0src/a.test.ts\0`)) return { ok: false, diff: 'a diff of scenes was not seen as one' };
    for (const other of ['', `D\0${scene}\0`, `A\0${scene}\0M\0src/kit/a.ts\0`]) if (scenesOnlyDiff(other)) return { ok: false, diff: `taken as scenes only: ${JSON.stringify(other)}` };
    if (!asksForScenes('Asks for: scenes only\n') || asksForScenes('# The scene of EXAMPLE looks at what it promises') || asksForScenes('Asks for: scenes only and product')) return { ok: false, diff: 'declaration parser inferred or missed intent' };
    for (const [name, claim, declared] of [['EDGE', 'The checks of scene supervisors/EXAMPLE stay.', true], ['EVENT', 'A case is sent through the shipped entry.', true], ['PRODUCT', 'The product is fixed.', false], ['UNKNOWN', 'Another case.', false]] as const) {
      const steps = restSteps(`REST: ${name} — ${claim}`, { id: 'PARENT', contract }, 4);
      if (!steps || 'error' in steps || steps.length !== 1) return { ok: false, diff: `${name}: the step is missing` };
      const row: GoalRow = { ...goal, id: `PARENT-${name}`, status: 'routed', title: steps[0]!.title, done: claim, contract: { ...simCellContract(`PARENT-${name}`), goal: `PARENT-${name}` }, goal: undefined, ship: undefined, step: { of: 'PARENT', says: 'PARENT is one cell that is done in steps.' }, ...(steps[0]!.scenesOnly ? { scenesOnly: true as const } : {}) };
      const ledger = { goals: { [row.id]: row }, batches: {}, pregates: {} } as unknown as Ledger;
      if (!writeGoalRow(d, ledger, row.id, null)) return { ok: false, diff: `${name}: goal was not written` };
      const text = ledger.goals[row.id]?.goal ?? '';
      if (text.split('\n').includes('Asks for: scenes only') !== declared) return { ok: false, diff: `${name}: declaration did not follow board provenance` };
      if (declared && !text.includes('give board cell')) return { ok: false, diff: `${name}: remaining goal still requested implementation` };
    }
    return { ok: true };
  },
}];
