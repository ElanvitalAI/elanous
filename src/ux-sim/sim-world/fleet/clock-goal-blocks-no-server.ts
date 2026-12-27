// CLOCK-GOAL-BLOCKS-NO-SERVER (12-25 22:24 KST): one asked goal whose clock had run out stood first on every server. It may go on only on a
// server with a GitHub login, an asked goal never had the server's door read, and so nothing at all was placed while 100 goals could go.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = '2026-12-25T13:24:00.000Z';
type Door = 'native' | 'relay' | 'unread';

/** Where each goal went: the clock goal stands first, two ordinary goals behind it. */
function place(root: string, doors: Record<string, Door>, asked: boolean) {
  mkdirSync(root, { recursive: true });
  const row = (id: string, more: Partial<GoalRow>): GoalRow => ({ id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P1', route: 'goal',
    done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: `Implement ${id}.`, ...more });
  const clock = row('CLOCK', { priority: 'P0', at: '2026-12-25T11:30:00.000Z', attempts: 1, clockResume: true, clockResumeAt: at,
    clockHead: { pr: 50005, head: 'a'.repeat(40), branch: 'capsule/clock' }, ...(asked ? { askRunId: 'sim-ask' } : {}) });
  writeFileSync(join(root, 'ledger.json'), JSON.stringify({ goals: { CLOCK: clock, ONE: row('ONE', {}), TWO: row('TWO', {}) }, batches: {}, pregates: {} }));
  writeFileSync(join(root, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
  const went: Record<string, string> = {};
  const ports = {
    hosts: () => Object.keys(doors), preemptible: () => false, prView: () => ({ state: 'OPEN', head: 'a'.repeat(40), branch: 'capsule/clock', isDraft: true }),
    missionAvailable: (host: string) => { if (doors[host] === 'unread') throw new Error('SSH failed'); return { door: doors[host], why: 'scene' }; },
    prepareRelayMission: () => ({ ok: true, url: 'http://sim.invalid' }),
    accountPin: () => ({ account: null, why: 'scene' }), launch: () => ({ ok: true, detail: 'started' }), launchMission: () => ({ ok: true, id: 'sim-mission' }),
  } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir: root, now: new Date(at), policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodePlace(deps);
  const l = readLedger(deps);
  for (const g of Object.values(l.goals)) if (g.status === 'placed') went[g.id] = `${g.host}:${l.batches[g.batch!]?.executionPath}`;
  return { went, left: l.goals.CLOCK?.clockResume === true, wait: l.goals.CLOCK?.wait?.why ?? '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOCK-GOAL-BLOCKS-NO-SERVER',
  title: 'A goal that only a server with a GitHub login may go on with takes no turn from the other servers',
  async run(ctx) {
    const at = (name: string) => join(ctx.universeRoot, name);
    const relayOnly = place(at('relay'), { a: 'relay', b: 'relay' }, true);
    const both = place(at('both'), { a: 'relay', b: 'native' }, true);
    const plain = place(at('plain'), { a: 'relay', b: 'relay' }, false);
    const unread = place(at('unread'), { a: 'unread', b: 'relay' }, true);
    ctx.recorder.event('fleet.clock-goal', { relayOnly, both, plain, unread });
    if (relayOnly.went.CLOCK || !relayOnly.went.ONE || !relayOnly.went.TWO) return simWorldFailure('servers without a login took nothing: ' + JSON.stringify(relayOnly));
    if (!relayOnly.left || !relayOnly.wait.includes('GitHub login')) return simWorldFailure('the goal does not say what it waits for: ' + JSON.stringify(relayOnly));
    if (both.went.CLOCK !== 'b:mission' || !both.went.ONE) return simWorldFailure('the server with a login did not go on with it: ' + JSON.stringify(both));
    if (plain.went.CLOCK || !plain.went.ONE || !plain.went.TWO) return simWorldFailure('the same goal without an ask blocks: ' + JSON.stringify(plain));
    if (unread.went.CLOCK || !unread.went.ONE) return simWorldFailure('a server whose door could not be read: ' + JSON.stringify(unread));
    return { ok: true };
  },
}];
