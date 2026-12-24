import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeWrite, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const recovery = 'FU-RECOVERY-incident';
const normal = 'ORDINARY-50313';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50313', title: 'A broken failure inbox does not block ordinary goals',
  async run(ctx) {
    const issues: string[] = [];
    for (const broken of [true, false]) {
      const root = join(ctx.universeRoot, broken ? 'broken-inbox' : 'healthy-inbox');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const row = (id: string) => ({ id, version: '0.4.27', kind: 'implement', world: 'ops', priority: 'P0', title: 'repair', done: 'done', route: 'goal', why: 'w', status: 'routed', attempts: 0, at: '2026-01-01T00:00:00Z', triedHosts: [] });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [recovery]: row(recovery), [normal]: row(normal) }, batches: {}, pregates: {} }));
      const incident = { id: 'incident', kind: 'other', line: 'diagnostic evidence 50313', evidence: 'diagnostic evidence 50313', count: 1, submitted: 1, status: 'new' };
      writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(incident) + '\n' + (broken ? '{partial\n' : ''));
      const calls: string[] = [];
      const ports = { brain: async (prompt: string) => { calls.push(prompt); return 'Implement the requested repair.'; } } as unknown as ConductorPorts;
      const policy = loadFleetConductorPolicy();
      let outcome = 'exception';
      try { outcome = (await nodeWrite({ dir, now: new Date('2026-01-01T00:00:00Z'), runId: 'sim', policy: { ...policy, write: { ...policy.write, perTick: 2, concurrency: 2 } }, ports })).outcome; } catch (e) { outcome = `exception ${String(e)}`; }
      const goals = readLedger({ dir }).goals;
      const actual = { outcome, ordinary: goals[normal]?.status, recovery: goals[recovery]?.status, diagnostic: goals[recovery]?.goal?.includes('diagnostic evidence 50313') ?? false, ordinaryBrain: calls.some(c => c.includes(normal)), recoveryBrain: calls.some(c => c.includes(recovery)) };
      const expected = broken
        ? { outcome: 'ok', ordinary: 'written', recovery: 'routed', diagnostic: false, ordinaryBrain: true, recoveryBrain: false }
        : { outcome: 'ok', ordinary: 'written', recovery: 'written', diagnostic: true, ordinaryBrain: true, recoveryBrain: true };
      for (const part of ['C1', 'E1', 'U1']) {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) issues.push(`${part} ${broken ? 'damaged' : 'healthy'} inbox: expected ordinary=${expected.ordinary}, recovery=${expected.recovery}, diagnostic=${expected.diagnostic}, calls=${+expected.ordinaryBrain}/${+expected.recoveryBrain}, outcome=${expected.outcome}; observed ordinary=${actual.ordinary}, recovery=${actual.recovery}, diagnostic=${actual.diagnostic}, calls=${+actual.ordinaryBrain}/${+actual.recoveryBrain}, outcome=${actual.outcome.startsWith('exception') ? 'exception' : actual.outcome}`);
      }
      ctx.recorder.event('recovery.write', { broken, actual, expected });
    }
    if (issues.length) throw new Error(issues.join('\u2028'));
    return { ok: true };
  },
}];
