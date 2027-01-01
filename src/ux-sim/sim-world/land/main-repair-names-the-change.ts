import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { gitAt } from '../../../git-fs/smart-run.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, openRepairFiles, nodePlace, readLedger, ledgerPath, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';
import { LINE, TEST, world } from './main-repair-named-fixture.js';

/** Read the deliberate product change from the fixture's main history, rather than putting its answer in the scene. */
function behaviourMarker(repo: ReturnType<typeof world>): string {
  const history = gitAt(repo.cwd)(['log', '-S', LINE, '--format=%s', repo.main, '--', 'product.ts']);
  const number = /\(#([1-9]\d*)\)$/.exec(history.stdout.trim())?.[1];
  return number ? `Behaviour changed by: #${number} — product.ts — ${LINE}` : 'Behaviour changed by: none found';
}

/** The goal is made from the failing test and the repository evidence before the marker is handed to the repair gate. */
function repairGoal(repo: ReturnType<typeof world>, policy: ReturnType<typeof loadFleetConductorPolicy>): string {
  const marker = behaviourMarker(repo);
  return writeGoal({ id: 'SIM-MAIN', version: 'sim', priority: 'P1', title: 'red test', done: 'green', world: 'ops', kind: 'main-red' }, `repair failing test ${TEST}`, policy, marker);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'MAIN-REPAIR-NAMES-THE-CHANGE', title: 'The repair looks for deliberate behaviour and repairs the product when none was found',
  async run(ctx) {
    const goal = writeGoal({ id: 'SIM-MAIN', version: 'sim', priority: 'P1', title: 'red test', done: 'green', world: 'ops', kind: 'main-red' }, 'repair', loadFleetConductorPolicy());
    const words = ["git log -S'<the product text the test speaks of>' -- <product files the test imports>", 'git log -- <file>', 'Behaviour changed by: #<number> — <product file> — <the changed line, as it stands on main>', 'Behaviour changed by: none found', 'repair the product, never the test'];
    const product = world(join(ctx.universeRoot, 'product'), 'product');
    const changed = world(join(ctx.universeRoot, 'changed'));
    const productMarker = behaviourMarker(product);
    const changedMarker = behaviourMarker(changed);
    const productRepairGoal = repairGoal(product, loadFleetConductorPolicy());
    const changedRepairGoal = repairGoal(changed, loadFleetConductorPolicy());
    const open = [{ number: 73, branch: 'fleet/main-red-x', head: changed.head, draft: true, body: 'failure: product.test.ts > old case; also other.test.ts > another case' }];
    const files = openRepairFiles(open, []);
    const dir = join(ctx.universeRoot, 'place', 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const id = 'SIM-SECOND-REPAIR', at = '2026-12-25T00:00:00Z', contract = simCellContract(id);
    const row = { id, title: id, version: 'sim', kind: 'main-red', external: true, world: 'fleet', priority: 'P0', route: 'goal', why: 'sim', repairKey: 'sim', status: 'verified', at, attempts: 0, triedHosts: [], done: 'green', goal: `Task: {"ref":"product.test.ts > new case"}\n\n${contractDocumentBlock(contract)}` } as unknown as GoalRow;
    writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
    const policy = loadFleetConductorPolicy(); let launched = false;
    const d = { dir, runId: 'sim', now: new Date('2026-12-25T00:01:00Z'), policy, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null,
      mail: () => true, openRepairs: () => open, missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
      launch: () => { launched = true; return { ok: true }; }, launchMission: () => { launched = true; return { ok: true, id: 'm' }; },
    } } as unknown as ConductorDeps;
    nodePlace(d); const held = readLedger({ dir }).goals[id];
    const history = gitAt(product.cwd)(['log', '--format=%s', product.main, '--', 'product.ts']);
    const productRefusal = product.refuse(productMarker);
    const changedRefusal = changed.refuse(changedMarker);
    const concreteGoals = productRepairGoal.includes('repair failing test product.test.ts > number') && changedRepairGoal.includes('repair failing test product.test.ts > number') && productRepairGoal.includes(productMarker) && changedRepairGoal.includes(changedMarker) && productMarker === 'Behaviour changed by: none found' && changedMarker === 'Behaviour changed by: #42 — product.ts — export const number = 2;';
    const ok = words.every(s => goal.includes(s)) && history.status === 0 && !/\(#\d+\)/.test(history.stdout) && product.refuse('Behaviour changed by: none found') === null && changed.refuse('Behaviour changed by: none found')?.kind === 'test-changed' && files.get('product.test.ts') === 73 && files.get('other.test.ts') === 73 && !files.has('another.test.ts') && !launched && held?.wait?.why?.includes('#73');
    const added = concreteGoals && productRefusal === null && changedRefusal === null && changed.refuse('Behaviour changed by: none found')?.kind === 'test-changed';
    return ok && added ? { ok: true } : { ok: false, reason: 'repair instruction, concrete history marker, none-found gate, or same-file placement is wrong', diff: JSON.stringify({ missing: words.filter(s => !goal.includes(s)), productMarker, changedMarker, productGoal: productRepairGoal, changedGoal: changedRepairGoal, productRefusal, changedRefusal, product: product.refuse('Behaviour changed by: none found'), test: changed.refuse('Behaviour changed by: none found'), launched, wait: held?.wait }) };
  } }];
