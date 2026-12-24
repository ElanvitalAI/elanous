import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordMemory, rememberTreatment } from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49593-1', title: 'Failed handoffs retry after the case is recorded', engines: ['graph'],
  async run({ universeRoot: root, seed }) {
    const pr = 18000 + seed, start = Date.parse('2026-12-19T10:00:00Z');
    const queueFile = join(root, 'land-graph', 'train', 'hq-lane.queue'), trainLedger = join(root, 'land-graph', 'train.jsonl');
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    const signature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) } as const;
    const treatment = { action: 'requeue', target: String(pr), undo: 'drop-row' }, sha = 'a'.repeat(40);
    for (let i = 1; i <= 16; i++) recordMemory(rememberTreatment({ signature, treatment, reason: 'verified', simReplaySha: sha },
      { at: new Date(start - i).toISOString(), eventId: `prior-${i}`, result: 'success' }), root);
    writeFileSync(queueFile, '');
    writeFileSync(trainLedger, JSON.stringify({ at: new Date(start).toISOString(), event: 'train.serve-done', cars: [pr], requeued: [pr], landed: [], refused: [], culprits: [] }) + '\n');
    const calls: string[] = []; let fail = true;
    const patrol = (offset: number) => runQueueImmunePatrol({ stateRoot: root, queueFile, trainLedger, now: new Date(start + offset), by: 'fixture', supervisor: 'OP',
      verifyReplay: value => value === sha, alert: key => { calls.push(key); return fail ? null : 1; } });
    mkdirSync(`${queueFile}.intake`);
    for (let i = 1; i <= 3; i++) {
      const result = patrol(i);
      if (result.refused[0]?.reason !== 'requeue-unverified') return simWorldFailure(`Expected unverified write: ${JSON.stringify(result)}`);
    }
    const blocked = patrol(4);
    if (blocked.refused[0]?.reason !== 'repeat-limit') return simWorldFailure(`Expected storm: ${JSON.stringify(blocked)}`);
    fail = false;
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const pulse = (offset: number) => runResidentPulse({ stateRoot: root, now: new Date(start + offset), memory, onlySub: 'patrol',
      probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
      supervisors: () => [], post: (key) => { if (key.startsWith('queue:')) calls.push(key); return 1; },
      heavy: () => { throw new Error('Unexpected external probe'); }, beat: () => {} });
    pulse(5); pulse(6);
    rmdirSync(`${queueFile}.intake`);
    const failure = calls.filter(k => k.endsWith(':failure')), storm = calls.filter(k => k.endsWith(':refused:repeat-limit'));
    return failure.length >= 2 && storm.length === 2 && failure.at(-1) === failure[0]
      ? { ok: true } : simWorldFailure(`Failed handoffs were not retried once: ${JSON.stringify(calls)}`);
  },
}];
