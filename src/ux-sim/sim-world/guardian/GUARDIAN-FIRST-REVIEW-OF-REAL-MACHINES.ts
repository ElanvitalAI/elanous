// What the first review after the install does with the machines of the night of 12-28 (machines-of-1228.json: roles, billing and the highest load
// per core of that evening's window, without names). Nothing is written to a registry: every wanted write and card is only noted down.
// The second part puts the cases of the CEO's order next to each other: an idle local machine gets implementation whatever its other role is.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMachineReview, type MachineReviewRow } from '../../../guardian/machine-review.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { HostWrite, HostWritePlan } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';
import machines from './machines-of-1228.json';

interface Machine { host: string; roles: string[]; tags: string[]; paid: boolean; preemptible: boolean; hq: boolean; health: string | null; ncpu: number | null; loadPerCore: number | null }

/** The first review of `list` after the old one ran two hours before, and what it wanted to write and to send. */
function firstReview(root: string, list: readonly Machine[], testMachines: () => { id: string; carrier?: string }[]) {
  const now = new Date(Date.UTC(2026, 11, 28, 17, 0)), dir = join(root, 'loop-agents', 'guardian');
  mkdirSync(dir, { recursive: true });
  const at = (min: number) => new Date(+now - min * 60_000).toISOString();
  // The record as the old review left it: its own four fields and the samples of the pulses since then.
  const samples = Object.fromEntries(list.map(m => [m.host, [120, 110, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10].map(min => ({ at: at(min), reachable: m.loadPerCore !== null,
    load1: m.loadPerCore === null ? null : m.loadPerCore * (m.ncpu ?? 1), ncpu: m.ncpu, memAvailGb: m.loadPerCore === null ? null : 20 }))]));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ kpiHistory: [], ticks: 1, machineReview: { at: at(120), pending: [], holds: {}, rows: [] }, machineReviewSamples: samples }));
  const facts = list.map(m => ({ ...m, paidApproved: m.paid, registryHealth: m.health ?? 'ready', health: 'healthy', state: 'active', priority: 1, source: 'ledger' }) as unknown as HostFact);
  const writes: string[] = [], cards: string[] = [];
  const { ran, state } = runMachineReview(root, now, list.map(m => ({ host: m.host, reachable: m.loadPerCore !== null, load1: m.loadPerCore === null ? null : m.loadPerCore * (m.ncpu ?? 1), ncpu: m.ncpu, memAvailGb: m.loadPerCore === null ? null : 20 })), {
    facts: () => facts, events: () => [], waiting: () => ({}), testMachines,
    write: (w: HostWrite) => { writes.push(`${w.host} ${JSON.stringify((w as { addTags?: string[] }).addTags ?? w.op)}`); return { result: 'applied' } as HostWritePlan; },
    post: (key: string) => { cards.push(key.split(':')[1]!); return 1; },
  });
  assert.equal(ran, true, 'the first pulse must review: two hours have passed');
  return { writes, cards, rows: Object.fromEntries(state.rows.map(row => [row.host, row])) as Record<string, MachineReviewRow> };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-FIRST-REVIEW-OF-REAL-MACHINES',
  title: 'The first review gives implementation to every local machine with room and touches nothing else',
  async run(ctx) {
    const real = firstReview(join(ctx.universeRoot, 'real'), machines as Machine[], () => [{ id: 'laptop-1' }]);
    ctx.recorder.event('guardian.first-review', { writes: real.writes, cards: real.cards, rows: Object.values(real.rows).map(r => [r.host, r.decision, r.window.maxLoadPerCore, r.reason.slice(0, 80)]) });
    // local-1 did only tests, with room; local-2 and local-3 have implementation already; local-4 is the headquarters; local-5 and -6 have no role.
    assert.deepEqual(real.writes, ['local-1 ["role:hand"]']);
    assert.deepEqual(real.cards, [], 'no paid machine stood idle that evening');

    const local = (host: string, more: Partial<Machine> = {}): Machine => ({ host, roles: ['test'], tags: ['role:test'], paid: false, preemptible: false, hq: false, health: 'ready', ncpu: 16, loadPerCore: 0.1, ...more });
    const role = (name: string) => ({ roles: [name], tags: [`role:${name}`] });
    const list = [local('tests'), local('reviews', role('review')), local('gate', role('gate')), local('half-busy', { loadPerCore: 0.9 }), local('busy', { loadPerCore: 1.3 }), local('unseen', { loadPerCore: null }),
      local('standby', { health: 'standby' }), local('head', { hq: true }), local('laptop'), local('carrier'), local('windows', { tags: ['role:test', 'os:windows'] }), local('release', role('release-host')), local('nobody', { roles: [], tags: [] })];
    const cases = firstReview(join(ctx.universeRoot, 'cases'), list, () => [{ id: 'laptop' }, { id: 'a-guest', carrier: 'carrier' }]);
    assert.deepEqual(cases.writes.map(w => w.split(' ')[0]).sort(), ['gate', 'half-busy', 'reviews', 'tests'], 'every local machine of the fleet with room, and only those');
    assert.deepEqual(cases.cards, []);
    assert.match(cases.rows.laptop!.reason, /laptop or test machine/u);

    // Without the ledger's list nobody knows which machine is a person's laptop: none is lent.
    const blind = firstReview(join(ctx.universeRoot, 'blind'), list, () => { throw new Error('not readable'); });
    assert.deepEqual(blind.writes, []);
    assert.match(blind.rows.tests!.reason, /could not be read/u);
    return { ok: true };
  },
}];
