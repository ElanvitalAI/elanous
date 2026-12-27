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

  const issues: string[] = [];
  const report = (ok: boolean, row: string, part: string, expected: unknown, observed: unknown) => { if (!ok) issues.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
  const own = (ok: boolean, expected: unknown, observed: unknown) => {
    report(ok, 'C1', "A pull request repair goal passes the conductor check under its own ID with the original claims.", expected, observed);
    report(ok, 'U1', "When a repair cell takes over the contract of the cell that made the pull request, the pull request repair goal passes the conductor check under its own ID with the original claims.", expected, observed);
  };
  const incident = (ok: boolean, expected: unknown, observed: unknown) => report(ok, 'E1', 'A refusal cause seen on two goals is one incident.', expected, observed);
  // 1. The original's contract really carries the original's id, and the repair goal still passes under its own.
  own(repair.goal === ORIGINAL.goal, ORIGINAL.goal, repair.goal);
  let goals = await tick(T0, [[REPAIR, repair], wrong(WRONG[0]!, 'OTHER')]);
  own(goals[REPAIR]?.status === 'verified', 'verified', { status: goals[REPAIR]?.status, why: goals[REPAIR]?.why });
  const text = contractFromDocument(goals[REPAIR]!.goal!);
  own('value' in text && text.value.goal === REPAIR, REPAIR, 'value' in text ? text.value.goal : text);
  if ('value' in text) own(same([text.value.core, text.value.edges, text.value.universe], [ORIGINAL.core, ORIGINAL.edges, ORIGINAL.universe]), [ORIGINAL.core, ORIGINAL.edges, ORIGINAL.universe], [text.value.core, text.value.edges, text.value.universe]);
  const pieces = await tick(T0, [[PIECE, ORIGINAL]]);
  report(pieces[PIECE]?.status === 'verified', 'C1', 'piece of a split goal', 'verified', { status: pieces[PIECE]?.status, why: pieces[PIECE]?.why });
  const piece = contractFromDocument(pieces[PIECE]!.goal!);
  report('value' in piece && piece.value.goal === PIECE && same(piece.value.core, ORIGINAL.core), 'C1', 'piece answers under its own id with the claims of the whole', { goal: PIECE, core: ORIGINAL.core }, piece);
  // 2. One refused goal is a card, not an incident; the check itself stands for every other kind.
  incident(!!goals[WRONG[0]!]?.rejected && !open().length, { rejected: true, open: [] }, { rejected: !!goals[WRONG[0]!]?.rejected, open: open() });
  // 3. The same cause a second time, on another goal → one incident to TC, and a third refusal joins it.
  const second = await tick(T0 + HOUR, [wrong(WRONG[1]!, 'OP-SOMEBODY-ELSES-CELL')]);
  incident(same(open(), ['TC fleet-goal-refused']) && same(told, ['TC fleet-goal-refused']), { open: ['TC fleet-goal-refused'], told: ['TC fleet-goal-refused'] }, { open: open(), told, why: second[WRONG[1]!]?.why });
  await tick(T0 + 2 * HOUR, [wrong(OTHER, 'OTHER')]);
  incident(open().length === 1 && told.length === 1, { open: 1, told: 1 }, { open: open().length, told: told.length });
  // 4. A quiet day is not proof of recovery: every affected goal must verify.
  await tick(T0 + 27 * HOUR, []);
  if (open().length !== 1) return `quiet day closed an uncorrected incident: ${JSON.stringify(open())}`;
  await tick(T0 + 27 * HOUR, [wrong(WRONG[0]!, WRONG[0]!), wrong(WRONG[1]!, WRONG[1]!), wrong(OTHER, OTHER)]);
  incident(open().length === 0, [], open());
  if (open().length) return `corrected goals did not resolve: ${JSON.stringify(open())}`;
  goals = { ...goals, ...await tick(T0 + 27 * HOUR, [[COUSIN, ORIGINAL]]) };
  incident(!!goals[COUSIN]?.rejected && open().length === 0, { rejected: true, open: [] }, { rejected: !!goals[COUSIN]?.rejected, open: open() });
  // 5. Another cause that names the goal in its text: two documents without the CHILD_RESULT line are one incident, not one each.
  const written = goals[REPAIR]!.goal!;
  const mute = (id: string): [string, GoalContract, string] => [id, { ...ORIGINAL, goal: id }, written.replaceAll(REPAIR, id).replaceAll(`CHILD_RESULT ${id} pr=`, 'the result: pr=')];
  goals = await tick(T0 + 28 * HOUR, [mute('OP-NO-ANSWER-LINE'), mute('SOLO2')]);
  const whys = ['OP-NO-ANSWER-LINE', 'SOLO2'].map(id => goals[id]?.why);
  const expectedWhys = ['OP-NO-ANSWER-LINE', 'SOLO2'].map(id => `goal contract: missing «CHILD_RESULT ${id} pr=»`);
  incident(same(whys, expectedWhys), expectedWhys, whys);
  incident(open().length === 1 && Number(told.length) === 2, { open: 1, told: 2 }, { open: open().length, told: told.length });
  return issues.length ? issues.join('\n') : null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GOAL-OWN-NAME',
  title: 'A PR repair goal answers under its own id with the original claims · a refusal cause seen twice opens one incident',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const wrong = await runRepairGoalOwnName(ctx.universeRoot);
    return wrong ? { ok: false, reason: 'repair goal own name', diff: wrong } : { ok: true };
  },
}];
