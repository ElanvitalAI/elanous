// COREFIX-52268-1: a relay mission on a spot (resourceBody: 'subagent', noTypecheck: false) keeps its typecheck memory reserve
// when a subsequent spot subagent is considered by admission and refill.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { brainKey, type BrainSpread, type CapsulePin } from '../../../kit/fleet-conductor/account-pin.js';
import { fleetResourceRoom, gatePlacement, typecheckKeepGb } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { fleetInflight, fleetMissionRoom } from '../../../kit/stage-slots/live.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.now() - 3_600_000, GB = 1024;
const ACCOUNTS = [{ payer: 'codex', account: 'a' }, { payer: 'codex', account: 'b' }];

const goal = (n: number, more: Partial<GoalRow> = {}): GoalRow => ({
  id: `G-${n}`, title: `G-${n}`, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
  status: 'verified', at: new Date(AT + n).toISOString(), attempts: 0, triedHosts: [],
  files: [`src/ux-sim/part-${n}.ts`, `src/ux-sim/part-${n}.test.ts`],
  goal: `Synthetic code ${n} in src/ux-sim/part-${n}.ts, shown by src/ux-sim/part-${n}.test.ts`,
  isolationTags: ['verb:make'], ...more,
});

async function setupWorld(root: string, memGb: number, initialGoals: GoalRow[]) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const set = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: root });
  if (!set.ok) throw new Error(JSON.stringify(set));
  const p = loadFleetConductorPolicy();
  const host = 'spot-1';
  const base = missionFact(host, Date.now(), true);
  const readiness = { ...base.readiness!, passed: [...base.readiness!.passed!, 'data_disk', 'root_disk', 'root_scratch', 'relay_status'] };
  const fact: HostFact = { ...base, ncpu: 8, load1: 0, memAvailGb: memGb, diskFreeMb: 120 * GB, readiness, capability: healMeasurements(readiness, null) };
  const inputs = { facts: [fact], evidence: [fact], slots: null }, quiet = { event() {} };
  const missions: string[] = [];

  const resourceRoom: NonNullable<ConductorPorts['resourceRoom']> = (h, n, body, bodies, checksTypes) =>
    fleetResourceRoom(h, n, body, Date.now(), root, inputs, quiet, bodies, checksTypes);
  const hosts: ConductorPorts['hosts'] = (_p, q) =>
    q ? gatePlacement(Date.now(), quiet, root, inputs)({ ...q, purpose: 'ta-launch', kind: 'fleet-batch', action: q.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : [host];

  const ports = {
    hosts,
    resourceRoom,
    preemptible: () => true,
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 31 * GB, freeRamMb: memGb * GB, cpus: 8 }),
    accountPin: (_host: string, spread?: BrainSpread): CapsulePin => {
      const key = (a: { payer: string; account?: string }) => brainKey(a.payer, a.account);
      const pick = ACCOUNTS.find(a => !spread?.full.includes(key(a)));
      return pick ? { account: pick.account, why: 'synthetic', brain: { route: `synthetic-${key(pick)}`, ...pick } } : { account: null, why: 'all full', wait: 'all full' };
    },
    launch: () => ({ ok: true, detail: 'synthetic' }),
    endedBatches: async () => [],
    readBatch: () => null,
    mergedOnMain: () => false,
    mail: () => true,
    missionAvailable: () => ({ door: 'relay', why: 'synthetic' }),
    prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
    launchMission: (_h: string, id: string) => { missions.push(id); return { ok: true, id }; },
    readMission: (_h: string, id: string) => ({ status: 'running', id }),
  } as unknown as ConductorPorts;

  const deps = (): ConductorDeps => ({
    dir, runId: 'corefix-52268', now: new Date(), ports,
    policy: {
      ...p,
      placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 },
      yield: { ...p.yield, subagentShare: 0.4, subagentCodeMax: 20, subagentHostMax: 5, subagentBrainMax: 7 },
    },
  });

  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: Object.fromEntries(initialGoals.map(g => [g.id, g])),
    batches: {},
    pregates: {},
  } satisfies Ledger));

  const addGoal = (g: GoalRow) => {
    const ledger = readLedger({ dir });
    ledger.goals[g.id] = g;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  };

  return { dir, fact, deps, missions, addGoal, ledger: () => readLedger({ dir }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52268-1',
  title: 'Relay mission on a spot keeps its typecheck memory reserve when spot subagents are admitted',
  async run({ universeRoot }): Promise<SimWorldScenarioOutcome> {
    const bad: string[] = [];
    const is = (what: string, got: unknown, want: unknown = true) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    };

    const keepGb = typecheckKeepGb(missionFact('spot-1', Date.now(), true));

    // 1. Tight headroom above typecheckKeepGb (keepGb + 3.5 GiB):
    //    fleetOrder admits the host (child-harness needs 3 GiB above keepGb).
    //    One relay mission (2 GiB, checksTypes=true) is placed, leaving keepGb + 1.5 GiB.
    //    A subsequent spot subagent (2 GiB, checksTypes=false) must NOT be placed because it would consume the mission's typecheck reserve.
    const w1 = await setupWorld(join(universeRoot, 'tight'), keepGb + 3.5, [goal(1, { difficulty: 'hard' })]);
    await runConductorNode('refill', w1.deps());
    is('relay mission launched', w1.missions.length, 1);
    const missionBatch = Object.values(w1.ledger().batches)[0];
    is('relay mission uses subagent resourceBody', missionBatch?.resourceBody, 'subagent');
    is('relay mission executionPath is mission', missionBatch?.executionPath, 'mission');

    w1.addGoal(goal(2));
    await runConductorNode('refill', w1.deps());
    const subagents1 = Object.values(w1.ledger().batches).filter(b => b.executionPath === 'subagent' && b.state === 'placed');
    is('spot subagent refused when only typecheck reserve remains', subagents1.length, 0);
    is('subagent goal remains verified', w1.ledger().goals['G-2']?.status, 'verified');
    is('fleetMissionRoom respects running relay mission reserve',
      fleetMissionRoom([w1.fact], Date.now(), fleetInflight(w1.ledger())), 1);

    // 2. Room for 1 relay mission + 1 spot subagent (keepGb + 4.5 GiB), but NOT a 2nd spot subagent:
    const w2 = await setupWorld(join(universeRoot, 'one-more'), keepGb + 4.5, [goal(1, { difficulty: 'hard' })]);
    await runConductorNode('refill', w2.deps());
    is('w2 relay mission launched', w2.missions.length, 1);
    w2.addGoal(goal(2));
    w2.addGoal(goal(3));
    await runConductorNode('refill', w2.deps());
    const subagents2 = Object.values(w2.ledger().batches).filter(b => b.executionPath === 'subagent' && b.state === 'placed');
    is('exactly 1 spot subagent fits alongside relay mission without touching typecheck reserve', subagents2.length, 1);

    // 3. Control: spot subagent alone on a tight spot (20 GiB < keepGb) still runs multiple spot subagents:
    const w3 = await setupWorld(join(universeRoot, 'subagent-only'), 20, [goal(1), goal(2)]);
    await runConductorNode('refill', w3.deps());
    const subagents3 = Object.values(w3.ledger().batches).filter(b => b.executionPath === 'subagent' && b.state === 'placed');
    is('spot subagents without a running mission still share host without typecheck reserve', subagents3.length, 2);

    return bad.length ? { ok: false, diff: bad.join(' | ') } : { ok: true };
  },
}];
