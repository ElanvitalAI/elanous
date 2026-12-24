import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52071', title: 'A refused mission preserves the previous failure attribution',
  async run(ctx) {
    const prior = { stage: 'verify', reason: 'tsc-crash', owner: 'worker-a' };
    const results = [false, true].map(started => {
      const c = rig(join(ctx.universeRoot, `corefix-52071-${ctx.seed}-${started}`), 'RETRY', () => false, {
        hosts: () => ['worker-a'],
        missionAvailable: () => ({ door: 'native', why: 'fixture native mission' }),
        launchMission: () => { calls++; return started ? { ok: true, id: 'mission-1' } : { ok: false, notStarted: true, detail: 'launch refused' }; },
        readMission: () => ({ status: 'running' }),
      });
      let calls = 0;
      const now = new Date('2026-12-23T12:00:00Z'), d = c.d(now), path = join(c.dir, 'ledger.json');
      const ledger = JSON.parse(readFileSync(path, 'utf8'));
      Object.assign(ledger.goals.RETRY, prior);
      writeFileSync(path, JSON.stringify(ledger));
      writeFileSync(join(c.dir, 'execution.json'), JSON.stringify({ run: d.runId, paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
      nodePlace(d);
      const goal = readLedger(d).goals.RETRY!;
      return { calls, status: goal.status, stage: goal.stage ?? null, reason: goal.reason ?? null, owner: goal.owner ?? null };
    });
    const expected = [ { calls: 1, status: 'verified', ...prior }, { calls: 1, status: 'placed', stage: null, reason: null, owner: null } ];
    const failures: string[] = [];
    for (const part of ['C1', 'E1', 'U1']) {
      for (let i = 0; i < results.length; i++) if (JSON.stringify(results[i]) !== JSON.stringify(expected[i])) {
        failures.push(`${part}: ${i ? 'started' : 'refused'} mission expected ${JSON.stringify(expected[i])}, observed ${JSON.stringify(results[i])}`);
      }
    }
    ctx.recorder.event('mission-attribution', { results });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
