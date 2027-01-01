// A-REFUSED-SERVER-NAMES-THE-REAL-REASON (1 Jan 2027 14:00 KST): 133 goals waited beside 11 servers with free room, and every server said the same sentence,
// «the queued work may not run on the host». It stood for any rule that left nothing to start, so nobody could say which rule to mend.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'A-REFUSED-SERVER-NAMES-THE-REAL-REASON';
const at = '2027-01-01T05:00:00.000Z';
const goal = (id: string, more: Partial<GoalRow> = {}): GoalRow => ({ id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P1', route: 'goal',
  done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: `Implement ${id}.`, ...more });

/** One placing pass of the conductor over relay servers: what each server says, what each goal says, and what started. */
function pass(root: string, hosts: string[], goals: GoalRow[]) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
  writeFileSync(join(root, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
  const ports = {
    hosts: () => hosts, preemptible: () => false, prView: () => ({ state: 'OPEN', head: 'a'.repeat(40), branch: 'capsule/sim', isDraft: true }),
    missionAvailable: () => ({ door: 'relay', why: 'scene' }), prepareRelayMission: () => ({ ok: true, url: 'http://sim.invalid' }),
    accountPin: () => ({ account: null, why: 'scene' }), launch: () => ({ ok: true, detail: 'started' }), launchMission: () => ({ ok: true, id: 'sim-mission' }),
  } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir: root, now: new Date(at), policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodePlace(deps);
  const tick = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(e => e.kind === 'place-tick');
  const rows = Object.values(readLedger(deps).goals);
  return { servers: (tick?.hostsOut ?? {}) as Record<string, string>, waits: Object.fromEntries(rows.filter(g => g.status === 'verified').map(g => [g.id, g.wait?.why ?? ''])),
    started: Object.fromEntries(rows.filter(g => g.status === 'placed').map(g => [g.id, g.host])) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A server that takes nothing names the goal in front and the rule that kept it, each server its own',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name);
    const moved = { source: 'moved', destination: 'other', at } as unknown as GoalRow['replacement'];
    const two = pass(root('two'), ['refused', 'moved'], [goal('ONE', { refusedBy: ['refused'], replacement: moved })]);
    const login = pass(root('login'), ['relay'], [goal('NAMED', { missionAgent: 'codex' })]);
    const many = pass(root('many'), ['moved'], [goal('FIRST', { missionAgent: 'codex' }), goal('SECOND', { replacement: moved }), goal('THIRD', { replacement: moved })]);
    const behind = pass(root('behind'), ['relay'], [goal('NAMED', { missionAgent: 'codex' }), goal('PLAIN')]);
    ctx.recorder.event('fleet.refused-server', { two, login, many, behind });
    assert.match(two.servers.moved ?? '', /in front ONE: it is moved away from this server/u);
    assert.doesNotMatch(two.servers.refused ?? '', /moved away/u, 'a server repeats the words of another one');
    assert.match(login.servers.relay ?? '', /in front NAMED: it goes on only as a mission with a login of the server/u);
    assert.equal(login.waits.NAMED, login.servers.relay, 'the goal does not carry the words of the server');
    assert.match(many.servers.moved ?? '', /in front FIRST: it goes on only as a mission.* · 2 behind it: it is moved away from this server/u);
    // Words only: the goal behind the one in front starts as before.
    assert.deepEqual([behind.started, Object.keys(behind.waits)], [{ PLAIN: 'relay' }, ['NAMED']]);
    return { ok: true };
  },
}];
