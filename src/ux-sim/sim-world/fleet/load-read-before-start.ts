// LOAD-READ-BEFORE-START: 12-23 09:23Z, one pass of 11 minutes put seven missions on one 16-core host by the load it had read before the first.
// The load there went to 45. Real: the placement node with the shipped policy, the shipped admission, the guardian's probe and its ledger row.
// Given: two hosts, what their load really is, a start that takes 50 s, and the ssh that answers the probe.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, measureHostLoad, nodePlace, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetResourceRoom } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { missionFact } from '../supervisors/GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const START_MS = 50_000, MIN = 60_000, BUSY = 'worker-busy', CALM = 'worker-calm';
interface Given { /** real load of the busy host after `n` starts there */ load(n: number): number; read: number; ageMin: number; silent?: boolean; hosts?: string[]; goals?: number }
/** One pass of the placement node. A start takes 50 s of the clock; the ledger's load changes only when somebody reads it. */
function pass(root: string, g: Given) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'), policy = loadFleetConductorPolicy(), t0 = Date.now(); mkdirSync(dir, { recursive: true });
  let now = t0;
  const hosts = g.hosts ?? [BUSY], started: Record<string, number> = {}, reads: string[] = [];
  const facts = new Map(hosts.map(host => { const base = missionFact(host, t0), readiness = { ...base.readiness!, passed: [...base.readiness!.passed!, 'data_disk', 'root_disk', 'root_scratch', 'relay_status'] };
    return [host, { ...base, ncpu: 16, load1: host === BUSY ? g.read : 1, loadAt: new Date(t0 - g.ageMin * MIN).toISOString(), memAvailGb: 110, diskFreeMb: 400 * 1024, readiness, capability: healMeasurements(readiness, null) } as HostFact]; }));
  const goals: Ledger['goals'] = {};
  for (let i = 1; i <= (g.goals ?? 12); i++) goals[`CELL-${i}`] = { id: `CELL-${i}`, title: `CELL-${i}`, kind: 'implement', priority: 'P0', version: 'sim', world: 'land', route: 'goal', goal: `Do ${i}`, why: '', done: '', status: 'verified', at: new Date(t0).toISOString(), attempts: 0, triedHosts: [] } satisfies GoalRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'scene', limited: {}, paths: { local: { implement: 'mission' }, spot: { implement: 'mission' } } }));
  const ports = { hosts: () => hosts, clock: () => now, missionAvailable: () => ({ door: 'native', why: 'scene' }),
    batchHost: (host: string) => { const f = facts.get(host)!; return { hostname: host, cpus: 16, load1: f.load1, freeRamMb: 110 * 1024, totalRamMb: 128 * 1024, measuredAt: f.loadAt }; },
    resourceRoom: ((host, n, body, bodies, types) => fleetResourceRoom(host, n, body, now, root, { facts: [...facts.values()], evidence: [...facts.values()], slots: null }, { event() {} }, bodies, types)) as NonNullable<ConductorPorts['resourceRoom']>,
    measureLoad: (host: string) => { reads.push(host); if (g.silent && host === BUSY) return false;
      facts.set(host, { ...facts.get(host)!, load1: host === BUSY ? g.load(started[BUSY] ?? 0) : 1, loadAt: new Date(now).toISOString() }); return true; },
    launchMission: (host: string, id: string) => { started[host] = (started[host] ?? 0) + 1; now += START_MS; return { ok: true, id }; } } as unknown as ConductorPorts;
  nodePlace({ dir, now: new Date(t0), runId: 'scene', ports, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } } });
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, any>);
  return { busy: started[BUSY] ?? 0, calm: started[CALM] ?? 0, reads, holds: (events.filter(e => e.kind === 'place-tick').at(-1)?.holds ?? []) as { why: string; hosts?: string[] }[], said: events.filter(e => e.kind === 'load-read') };
}
const say = (x: unknown) => JSON.stringify(x);
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'SECOND-START-SEES-45': { title: 'The first mission takes the load to 45: the reading is over three minutes old by the second, so the host is read again and takes no more', run: root => {
    const r = pass(root, { read: 2, ageMin: 2.5, load: n => n ? 45 : 2 });
    return (r.busy === 1 && say(r.reads) === say([BUSY]) && r.said[0]?.load === 45) || r; } },
  'CORES-ADD-UP': { title: 'With a fresh reading each start still takes its cores: four free cores hold two missions, not four', run: root => {
    const r = pass(root, { read: 12, ageMin: 0, load: () => 12 });
    return (r.busy === 2 && r.reads.length === 0) || r; } },
  'CALM-HOST-GOES-ON': { title: 'Reading the load again closes only the busy host: the calm one keeps taking work, and neither is asked at every start', run: root => {
    const r = pass(root, { read: 2, ageMin: 2.5, load: n => n ? 45 : 2, hosts: [BUSY, CALM] });
    return (r.busy <= 1 && r.calm >= 4 && r.reads.length < r.busy + r.calm) || r; } },
  'SILENT-HOST': { title: 'A host that does not answer the question gets nothing in this pass and its reason is named, and the other host is served', run: root => {
    const r = pass(root, { read: 2, ageMin: 9, load: () => 2, silent: true, hosts: [BUSY, CALM] });
    return (r.busy === 0 && r.calm >= 4 && r.reads.filter(h => h === BUSY).length === 1 && r.holds.some(h => h.why.includes('did not answer the load question') && h.hosts?.includes(BUSY))) || r; } },
  'ROW-OF-THE-GUARDIAN': { title: 'The reading is the guardian\'s own: it lands in the world ledger and the next question sees it; a host that is away changes nothing', run: root => {
    const ledgerPath = join(root, 'ledger.jsonl'), answer = (load: number) => (() => ({ status: 0, stdout: `16\n${load} 1 1 1/1 1\n${100 * 2 ** 20}\n${400 * 2 ** 20}\n`, stderr: '' })) as unknown as typeof spawnSync;
    mkdirSync(root, { recursive: true });
    const ask = (ssh: typeof spawnSync) => measureHostLoad(BUSY, { ssh, ledgerPath, tailnetPresence: () => 'online', timeoutMs: 5_000 }), load = () => resourceFacts({ ledgerPath }).hosts.find(h => h.host === BUSY)?.load1;
    const first = ask(answer(2)), before = load(), second = ask(answer(45)), after = load();
    const away = ask((() => ({ status: 255, stdout: '', stderr: 'ssh: connect to host worker-busy port 22: Operation timed out' })) as unknown as typeof spawnSync), kept = load();
    return (first && before === 2 && second && after === 45 && !away && kept === 45) || { first, before, second, after, away, kept }; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): string | null => { const r = CASES[name]!.run(root); return r === true ? null : say(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `LOAD-READ-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('load-read', { ok: !red }); return red ? simWorldFailure('a busy host kept taking work, or a calm one stopped', red) : { ok: true }; } }));
