import { join } from 'node:path';
import { officePolicy, registerOfficeMember } from '../../../land-graph/win-office.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { openTestMachines } from '../../../kit/test-machines/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63679-PROOF',
  title: 'Office registration makes clones available and protects a reservation',
  async run(ctx) {
    const deps = { ledgerPath: join(ctx.universeRoot, 'office.jsonl'), schema: loadHostTagSchema() };
    const machines = openTestMachines({ root: ctx.universeRoot });
    const policy = officePolicy();
    const register = (active: boolean) => registerOfficeMember('local', 'base', 'clone', active, policy, deps);
    register(true);
    register(true);
    const ids = machines.list().map(row => row.id);
    if (JSON.stringify(ids) !== JSON.stringify(['office:local:clone'])) return simWorldFailure('one registered clone', JSON.stringify(ids));
    const gaps = machines.round({ local: { reachable: true, vms: ['clone'] } }, ['windows']);
    if (gaps.length !== 0) return simWorldFailure('no guardian gaps', JSON.stringify(gaps));
    const held = machines.acquire({ kind: 'windows', purpose: 'review', processor: 'arm64', asker: 'proof-holder' });
    if (!held || held.row.id !== 'office:local:clone') return simWorldFailure('clone reserved by proof-holder', JSON.stringify(held));
    const second = machines.acquire({ kind: 'windows', purpose: 'review', processor: 'arm64', asker: 'proof-other' });
    if (second !== null) return simWorldFailure('second reservation refused', JSON.stringify(second));
    let refusal = '';
    try { register(false); } catch (error) { refusal = String(error); }
    if (!refusal.includes('proof-holder') || machines.list().length !== 1) return simWorldFailure('reserved clone retained with holder named', refusal);
    if (!machines.release(held.row.id, 'proof-holder')) return simWorldFailure('reservation released', 'release returned false');
    register(false);
    if (machines.list().length !== 0) return simWorldFailure('retired clone removed', JSON.stringify(machines.list()));
    ctx.recorder.event('office.registration-proof', { registered: ids, second: null, retained: true, retired: true });
    return { ok: true };
  },
}];
