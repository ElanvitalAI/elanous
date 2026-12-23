// SPLIT-CARRIED-TO-HQ — 12-22 828a: a body split its goal, its host knew no HQ, and the finished split was lost with the folder
// («Cannot route ledger write to HQ … found 0»). Real: the split graph, the worker's board port, the conductor's harvest, the door's
// argv, and for `conductor` the `fleet batch` command itself. Replaced: the brain's plan, the scripted repo, the board process, children, the clock.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveCellAdd, loadGoalSizePolicy, type EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { splitOf } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { simCli } from '../../in-process-cli.js';
import { BIG_GOAL, noHqBatchResult } from '../worker/fleet-decompose.js';

export const SCENES = ['no-hq', 'conductor', 'refused', 'foreign-row', 'split-already-in'] as const;
export type Scene = typeof SCENES[number];
const PARENT = 'ENT-LEDGER-UNIFY', KIDS = [`${PARENT}-1`, `${PARENT}-2`], AT = '2026-12-22T07:00:00.000Z';

/** The tree's `fleet batch` run the way the conductor starts it on a hand host: FLEET_BATCH_WORK holds the goals file it names. */
async function conductorBatchResult(root: string): Promise<{ batch: string; launched: number; boardCalls: number }> {
  const tree = join(import.meta.dir, '../../../..'), work = join(root, 'work'), goalsFile = join(work, 'goals.json'), trace = join(root, 'trace'), preload = join(root, 'devices.ts');
  const at = (path: string) => JSON.stringify(join(tree, path)), proof = { kind: 'test', ref: 'src/worker/fleet-decompose.test.ts', status: 'exists' };
  mkdirSync(work, { recursive: true });
  writeFileSync(goalsFile, JSON.stringify([{ id: PARENT, cellId: PARENT, goal: BIG_GOAL.goal, contract: { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim: 'A split goes back to HQ', security4: 'none', proof }], edges: [{ id: 'E1', case: 'HQ is reachable', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'The conductor starts the batch', proof: { kind: 'sim', ref: 'fleet/GOAL-SPLIT-CARRIED-TO-HQ-PROOF-CONDUCTOR', status: 'exists', driver: 'real' } }] } }]));
  writeFileSync(preload, `
    import { appendFileSync } from 'node:fs';
    import { spyOn } from 'bun:test';
    import * as batch from ${at('src/worker/fleet-batch.ts')};
    import * as hq from ${at('src/worker/fleet-hq.ts')};
    import * as supply from ${at('src/kit/brain-supply/index.ts')};
    import * as live from ${at('src/worker/fleet-decompose-live.ts')};
    import { splitWorld } from ${at('src/ux-sim/sim-world/worker/fleet-decompose.ts')};
    const note = what => appendFileSync(${JSON.stringify(trace)}, what + '\\n');
    spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
    spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
    spyOn(supply, 'brainReceiptFor').mockResolvedValue({ ok: true, receipt: { id: 'fake', brain: { model: 'fake' }, env: {}, expiresAt: '', attempts: [] } });
    const ports = live.liveFleetDecomposePorts, world = splitWorld(() => 0.5);
    spyOn(live, 'liveFleetDecomposePorts').mockImplementation(async o => ({ ...world.ports,
      register: (await ports({ ...o, ledger: async () => { note('board'); return { ok: true, out: '' }; } })).register,
      runSubCell: async (...a) => { note('child'); return world.ports.runSubCell(...a); } }));
    spyOn(batch, 'runFleetBatch').mockImplementation(async () => { note('child'); throw new Error('the goal was launched whole'); });
  `);
  const cli = await simCli(['fleet', 'batch', '--goals-file', goalsFile, '--json'], { mode: 'spawn', timeoutMs: 120_000, allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'),
    env: { BUN_OPTIONS: `--preload ${preload}`, FLEET_BATCH_WORK: work } });
  const seen = existsSync(trace) ? readFileSync(trace, 'utf8').split('\n') : [];
  if (!cli.stdout.trim()) throw new Error(`fleet batch gave no result: ${cli.stderr.slice(-600)}`);
  return { batch: cli.stdout, launched: seen.filter(x => x === 'child').length, boardCalls: seen.filter(x => x === 'board').length };
}

export async function splitScene(scene: Scene, root: string, random: () => number) {
  const worker = scene === 'conductor' ? await conductorBatchResult(root) : await noHqBatchResult(random);
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [PARENT]: { id: PARENT, title: 'one member ledger', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: 'd', route: 'goal',
    why: '', status: 'placed', attempts: 1, at: AT, triedHosts: [], goal: 'Do it.', batch: 'b', host: 'far' } },
    batches: { b: { id: 'b', host: 'far', goals: [PARENT], at: AT, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'fixed' } } }));
  const board = new Map<string, string>([[PARENT, 'open'], ...(scene === 'split-already-in' ? KIDS.map(k => [k, 'green'] as [string, string]) : [])]);
  const written: { id: string; argv: readonly string[]; launchable: boolean }[] = [];
  const cellAdd = (cell: EdgeCell) => liveCellAdd(cell, loadGoalSizePolicy(), { writeTemp: name => name, spawn: (_bin, argv) => {
    if (scene === 'refused' && cell.id === KIDS[1]) return { status: 1, out: 'refused: no proof world' };
    if (board.has(cell.id)) return { status: 1, out: loadGoalSizePolicy().existsMarker };
    board.set(cell.id, 'open'); written.push({ id: cell.id, argv, launchable: splitOf(cell)?.parent === PARENT });
    return { status: 0, out: '' };
  } });
  const batch = scene === 'foreign-row' ? worker.batch.replaceAll(`"id":"${KIDS[1]}"`, '"id":"OTHER-CELL"') : worker.batch;
  const ports = { mail: () => true, readBatch: () => batch, cellAdd, boardPredecessors: () => true, crossStatus: () => board } satisfies Partial<ConductorPorts>;
  nodeHarvest({ dir, now: new Date(Date.parse(AT) + 600_000), runId: 'sim', policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts });
  const l = readLedger({ dir }), g = l.goals[PARENT]!;
  return { worker: [worker.launched, worker.boardCalls], written: written.map(w => w.id), launchable: written.every(w => w.launchable),
    after: written.at(-1)?.argv.slice(-2), priority: written[0]?.argv.includes('P0') ?? null, waits: l.prereqs?.[PARENT]?.names ?? [], status: g.status, attempts: g.attempts, summary: g.summary ?? '' };
}

export async function redOf(scene: Scene, ctx: SimWorldScenarioContext): Promise<string | null> {
  const r = await splitScene(scene, ctx.universeRoot, ctx.random), written = r.written.join();
  const ok = String(r.worker) === '0,0' && r.attempts === 1 && (
    // The body could write the board itself here. It hands the split back and ends, and its seat is free while the pieces run.
    scene === 'no-hq' || scene === 'conductor' ? written === KIDS.join() && r.launchable && r.priority === true && String(r.after) === `--predecessor,${KIDS[0]}` && r.waits.join() === KIDS.join() && r.status === 'failed'
      : r.waits.length === 0 && (scene === 'refused' ? r.status === 'placed' : r.status === 'autopsy') && (
        scene === 'refused' ? written === KIDS[0] && r.summary.startsWith(`split not registered at HQ: ${KIDS[1]}`)
          : scene === 'foreign-row' ? written === '' && r.summary.includes('OTHER-CELL is not a child of') : written === ''));
  return ok ? null : JSON.stringify(r);
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-SPLIT-CARRIED-TO-HQ-PROOF${scene === 'no-hq' ? '' : `-${scene.toUpperCase()}`}`,
  title: `A split its host could not write reaches the board through HQ: ${scene}`,
  async run(ctx) { const red = await redOf(scene, ctx); return red ? simWorldFailure(red) : { ok: true }; },
}));
