import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { loadIncidentPolicy, raise, readIncidents, tick } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-51309-REST-REMAINING', title: 'Case handoff persists through the CLI and informs the climb',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'case-handoff');
    const policy = loadIncidentPolicy().policy;
    assert.ok(policy);
    const io = { stateRoot: root, policy };
    assert.equal(raise(io, { key: 'proof:handoff', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, new Date('2026-12-22T00:00:00Z')).outcome, 'opened');
    const cli = await simCli(['case', 'change-owner', 'proof:handoff', '--owner', 'TC', '--deadline', '2099-01-01T01:00:00Z', '--cause', 'repair handoff'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['case', 'change-owner']], timeoutMs: 60000 });
    assert.equal(cli.exitCode, 0, cli.stderr);
    const read = readIncidents({ stateRoot: root, policy }).find(i => i.key === 'proof:handoff');
    assert.equal(read?.owner, 'TC');
    assert.equal(read?.meta.deadlineAt, '2099-01-01T01:00:00.000Z');
    assert.ok(read?.history.some(h => h.why === 'owner OP → TC: repair handoff'));
    const climbed = tick(io, new Date('2099-01-01T01:00:01Z'));
    assert.ok(climbed.climbed.includes('proof:handoff→OP'));
    assert.ok(readIncidents(io).find(i => i.key === 'proof:handoff')?.history.some(h => h.why.includes('TC did not resolve')));
    return { ok: true };
  },
}];
