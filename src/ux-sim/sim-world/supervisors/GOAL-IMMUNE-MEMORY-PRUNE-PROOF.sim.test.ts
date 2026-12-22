import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadMemoryPolicy, readMemory, recallForSignature, type CaseTreatmentEvent } from '../../../kit/immune/memory-ledger.js';
import pinned from './GOAL-IMMUNE-MEMORY-PRUNE-PROOF.expect.json';

const signature = { zone: 'queue', antigen: 'missing-car', cause: 'unloaded', target: 'fixture' } as const;
const start = Date.parse('2026-12-01T00:00:00Z');
const days = loadMemoryPolicy().idle_dormant_d;
const idle = days * 86_400_000;
function success(action: string, offset = 0): CaseTreatmentEvent {
  return { signature, treatment: { action, target: signature.target, undo: 'drop' },
    at: new Date(start + offset).toISOString(), outcome: 'success' };
}

for (const scene of ['quiet', 'refresh', 'recurrence'] as const) {
  test(`L2 guardian memory pruning — ${scene}`, () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'immune-prune-'));
    try {
      const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const pulse = (offset: number, ...events: CaseTreatmentEvent[]) => runResidentPulse({
        stateRoot, memory, now: new Date(start + offset), treatmentEvents: () => events,
        onlySub: 'keys', probes: () => [], fuelSnapshot: () => null, credentials: () => [],
        scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post: () => 1,
        heavy: () => { throw new Error('Unexpected heavy probe'); }, beat: () => {},
      });
      const cleanups = () => readMemory(stateRoot).filter(row => row.kind === 't-prune');
      pulse(0, success('requeue'), ...(scene === 'refresh' ? [success('retry')] : []));
      pulse(idle - 1);
      expect(cleanups()).toHaveLength(0);
      // Same signature, different actions. Only the refreshed action stays active.
      if (scene === 'refresh') pulse(idle, success('requeue', idle));
      else pulse(idle);
      expect(cleanups()).toMatchObject([{ at: new Date(start + idle).toISOString(),
        body: { lastActivity: new Date(start).toISOString(), idleDays: days, reason: 'idle' } }]);
      let end = idle + 1;
      pulse(end, success('requeue')); // redelivery must not revive or prune twice
      if (scene === 'recurrence') {
        pulse(end, success('requeue', end));
        expect(recallForSignature(signature, stateRoot, start + end).kind).toBe('hit');
        end += idle;
        pulse(end);
      }
      const observed: typeof pinned[typeof scene] = {
        actions: cleanups().map(row => (row.body.treatment as CaseTreatmentEvent['treatment']).action),
        receipts: readMemory(stateRoot).filter(row => row.kind === 't-memory').length,
        recall: recallForSignature(signature, stateRoot, start + end).kind,
      };
      expect(observed).toEqual(pinned[scene]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
