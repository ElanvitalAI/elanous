// SIM-WORLD worker · REPAIR-GOAL-OWN-NAME (0.4.25 P0).
// S: a repair cell takes over the contract of the cell that made the PR, and that contract carries the original cell's id.
// C: the conductor's verify node refused every such goal («goal X does not match LAND-REPAIR-N»): 410 repairs, 12-20 → 12-23, each
//    one a card nobody read.
// Here the REAL repair-cell writer makes the contract and the REAL nodes (write → verify) take it from the ledger:
// the goal answers under its own id with the original's claims and proofs, and a cause that verify repeats becomes one incident.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeVerify, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromDocument, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-23T02:00:00.000Z');
const HOUR = 3_600_000;
const ORIGINAL: GoalContract = { ...simCellContract('BROWSER-DOWNLOAD-RESUMES'), goal: 'BROWSER-DOWNLOAD-RESUMES' };
const REPAIR = 'LAND-REPAIR-91001';
/** two cells of another kind whose contract names a third cell: still refused, for one cause */
const WRONG = ['OP-X', 'OP-Y'];
const OTHER = 'SOLO';
/** the second piece of a goal that was split carries the contract of the whole · a cell that only shares the first words is not a piece */
const PIECE = `${ORIGINAL.goal}-2`, COUSIN = `${ORIGINAL.goal}-FASTER`;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export async function runRepairGoalOwnName(root: string): Promise<string | null> {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const { policy: incidentPolicy } = loadIncidentPolicy();
  const told: string[] = [];
  const io: IncidentIo = { stateRoot: root, policy: incidentPolicy!, notify: n => { told.push(`${n.to} ${n.key.split(':')[0]}`); } };
  const repair = repairCellContract(REPAIR, 91001, 'pregate-red', null, ORIGINAL);
  const wrong = (id: string, goal: string): [string, GoalContract] => [id, { ...simCellContract(id), goal }];
  const ports = {
    boards: () => ['0.4.25'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => [], boardSet: () => true,
    brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: false, detail: 'no host in this scene' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
    prView: () => null, prReady: () => false, mail: () => false, incidents: () => io,
  } as unknown as ConductorPorts;
  const tick = async (at: number, routed: ReadonlyArray<[string, GoalContract, string?]>) => {
    const now = new Date(at);
    const d: ConductorDeps = { now, dir, runId: `sim-${at}`, policy: loadFleetConductorPolicy(), ports };
    const l = readLedger(d);
    for (const [id, contract, goal] of routed) l.goals[id] = { id, version: '0.4.25', kind: id === REPAIR ? 'land-repair' : 'implement', world: 'ops', priority: 'P0', title: `${id} title`, done: `${id} works`,
      route: 'goal', why: 'sim', ...(goal ? { status: 'written', goal } : { status: 'routed' }), attempts: 0, at: now.toISOString(), triedHosts: [], contract } as GoalRow;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
    await nodeWrite(d); nodeVerify(d);
    return readLedger(d).goals;
  };
  const open = () => readIncidents(io).filter(i => i.state !== 'resolved').map(i => `${i.owner} ${i.key.split(':')[0]}`);

  // 1. The original's contract really carries the original's id, and the repair goal still passes under its own.
  if (repair.goal !== ORIGINAL.goal) return `the repair cell no longer carries the original's id (${repair.goal})`;
  let goals = await tick(T0, [[REPAIR, repair], wrong(WRONG[0]!, 'OTHER')]);
  if (goals[REPAIR]?.status !== 'verified') return `repair goal: ${goals[REPAIR]?.status} — ${goals[REPAIR]?.why}`;
  const text = contractFromDocument(goals[REPAIR]!.goal!);
  if (!('value' in text) || text.value.goal !== REPAIR) return 'the repair goal does not answer under its own id';
  if (!same([text.value.core, text.value.edges, text.value.universe], [ORIGINAL.core, ORIGINAL.edges, ORIGINAL.universe])) return 'the repair goal lost the claims or proofs of the original cell';
  const pieces = await tick(T0, [[PIECE, ORIGINAL]]);
  if (pieces[PIECE]?.status !== 'verified') return `piece of a split goal: ${pieces[PIECE]?.status} — ${pieces[PIECE]?.why}`;
  const piece = contractFromDocument(pieces[PIECE]!.goal!);
  if (!('value' in piece) || piece.value.goal !== PIECE || !same(piece.value.core, ORIGINAL.core)) return 'the piece does not answer under its own id with the claims of the whole';
  // 2. One refused goal is a card, not an incident; the check itself stands for every other kind.
  if (!goals[WRONG[0]!]?.rejected || open().length) return `one refusal: ${JSON.stringify({ rejected: goals[WRONG[0]!]?.rejected, open: open() })}`;
  // 3. The same cause a second time, on another goal → one incident to TC, and a third refusal joins it.
  const second = await tick(T0 + HOUR, [wrong(WRONG[1]!, 'OP-SOMEBODY-ELSES-CELL')]);
  if (!same(open(), ['TC fleet-goal-refused']) || !same(told, ['TC fleet-goal-refused'])) return `second refusal: ${JSON.stringify({ open: open(), told, why: second[WRONG[1]!]?.why })}`;
  await tick(T0 + 2 * HOUR, [wrong(OTHER, 'OTHER')]);
  if (open().length !== 1 || told.length !== 1) return `third refusal: ${JSON.stringify({ open: open(), told })}`;
  // 4. A day later nothing is refused for it any more → the next verify closes the incident.
  await tick(T0 + 27 * HOUR, []);
  if (open().length) return `after a quiet day: ${JSON.stringify(open())}`;
  goals = { ...goals, ...await tick(T0 + 27 * HOUR, [[COUSIN, ORIGINAL]]) };
  if (!goals[COUSIN]?.rejected || open().length) return `a cell that is no piece: ${goals[COUSIN]?.status} ${JSON.stringify(open())}`;
  // 5. Another cause that names the goal in its text: two documents without the CHILD_RESULT line are one incident, not one each.
  const written = goals[REPAIR]!.goal!;
  const mute = (id: string): [string, GoalContract, string] => [id, { ...ORIGINAL, goal: id }, written.replaceAll(REPAIR, id).replaceAll(`CHILD_RESULT ${id} pr=`, 'the result: pr=')];
  goals = await tick(T0 + 28 * HOUR, [mute('OP-NO-ANSWER-LINE'), mute('SOLO2')]);
  const whys = ['OP-NO-ANSWER-LINE', 'SOLO2'].map(id => goals[id]?.why);
  if (!same(whys, ['OP-NO-ANSWER-LINE', 'SOLO2'].map(id => `goal contract: missing «CHILD_RESULT ${id} pr=»`))) return `no result line: ${JSON.stringify(whys)}`;
  return open().length === 1 && Number(told.length) === 2 ? null : `two goals without a result line: ${JSON.stringify({ open: open(), told })}`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GOAL-OWN-NAME',
  title: 'A PR repair goal answers under its own id with the original claims · a refusal cause seen twice opens one incident',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const wrong = await runRepairGoalOwnName(ctx.universeRoot);
    return wrong ? { ok: false, reason: 'repair goal own name', diff: wrong } : { ok: true };
  },
}];
