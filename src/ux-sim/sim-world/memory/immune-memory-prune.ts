// IMMUNE-MEMORY-PRUNE — Prune obsolete immune treatment records and emit cleanup summary row
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import {
  loadMemoryPolicy,
  readMemory,
  recallForSignature,
  type CaseTreatmentEvent,
} from '../../../kit/immune/memory-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_IDLE_DAYS = 90;
const DAY_MS = 86_400_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-MEMORY-PRUNE',
    title: 'Prune obsolete immune treatment records and emit cleanup summary row',
    async run(ctx) {
      const { universeRoot: stateRoot, seed, recorder } = ctx;
      const start = Date.parse('2026-12-01T00:00:00Z');
      const policy = loadMemoryPolicy();
      if (policy.idle_dormant_d !== EXPECTED_IDLE_DAYS) {
        return simWorldFailure(
          `expected idle_dormant_d=${EXPECTED_IDLE_DAYS}, got ${policy.idle_dormant_d}`,
        );
      }
      const idleMs = EXPECTED_IDLE_DAYS * DAY_MS;

      const sigShared = {
        zone: 'queue',
        antigen: 'missing-car',
        cause: 'unloaded',
        target: `shared-${seed}`,
      } as const;
      const sigObsolete = {
        zone: 'queue',
        antigen: 'stuck-car',
        cause: 'stale-lease',
        target: `obsolete-${seed}`,
      } as const;

      const success = (
        signature: typeof sigShared | typeof sigObsolete,
        action: string,
        offsetMs = 0,
      ): CaseTreatmentEvent => ({
        signature,
        treatment: { action, target: signature.target, undo: 'drop' },
        at: new Date(start + offsetMs).toISOString(),
        outcome: 'success',
      });

      const memory = fileMemory(stateRoot, {
        agent: GUARDIAN_ID,
        supervisor: GUARDIAN_SUPERVISOR,
        demoters: GUARDIAN_DEMOTERS,
      });

      const pulse = (offsetMs: number, ...events: CaseTreatmentEvent[]) =>
        runResidentPulse({
          stateRoot,
          memory,
          now: new Date(start + offsetMs),
          treatmentEvents: () => events,
          onlySub: 'keys',
          probes: () => [],
          fuelSnapshot: () => null,
          credentials: () => [],
          scanSecrets: () => [],
          refreshFuel: () => {},
          supervisors: () => [],
          post: () => 1,
          heavy: () => {
            throw new Error('Unexpected heavy probe');
          },
          beat: () => {},
        });

      const cleanups = () => readMemory(stateRoot).filter(row => row.kind === 't-prune');

      // 1. Seed initial treatments on both signatures.
      pulse(0, success(sigShared, 'requeue'), success(sigShared, 'retry'), success(sigObsolete, 'requeue'));

      // 2. Just before 90d idle threshold: nothing pruned, both signatures active.
      pulse(idleMs - 1);
      if (cleanups().length !== 0) {
        return simWorldFailure(`expected 0 cleanups before idle threshold, got ${cleanups().length}`);
      }
      if (recallForSignature(sigObsolete, stateRoot, start + idleMs - 1).kind !== 'hit') {
        return simWorldFailure('obsolete signature should still hit before idle threshold');
      }

      // 3. At 90d: refresh `retry` on sigShared; leave `requeue` on both signatures obsolete.
      pulse(idleMs, success(sigShared, 'retry', idleMs));

      const obsoleteAfterFirstPrune = recallForSignature(sigObsolete, stateRoot, start + idleMs);
      if (obsoleteAfterFirstPrune.kind !== 'miss') {
        return simWorldFailure(`expected obsolete signature to be miss after prune, got ${obsoleteAfterFirstPrune.kind}`);
      }
      const sharedAfterFirstPrune = recallForSignature(sigShared, stateRoot, start + idleMs);
      if (sharedAfterFirstPrune.kind !== 'hit') {
        return simWorldFailure(`expected current signature to remain hit, got ${sharedAfterFirstPrune.kind}`);
      }
      if ((sharedAfterFirstPrune.row.body.treatment as { action?: string }).action !== 'retry') {
        return simWorldFailure('expected current refreshed action retry to remain intact');
      }

      const firstPrunes = cleanups();
      if (firstPrunes.length !== 2) {
        return simWorldFailure(`expected 2 cleanup summary rows after first prune, got ${firstPrunes.length}`);
      }
      for (const row of firstPrunes) {
        if (
          row.at !== new Date(start + idleMs).toISOString() ||
          row.body.reason !== 'idle' ||
          row.body.idleDays !== EXPECTED_IDLE_DAYS ||
          row.body.lastActivity !== new Date(start).toISOString() ||
          (row.body.treatment as { action?: string }).action !== 'requeue'
        ) {
          return simWorldFailure(`unexpected cleanup summary row: ${JSON.stringify(row)}`);
        }
      }

      // 4. Redelivery of old receipt must not revive or emit a duplicate cleanup row.
      const redeliveryOffset = idleMs + 1;
      pulse(redeliveryOffset, success(sigObsolete, 'requeue', 0));
      if (cleanups().length !== 2) {
        return simWorldFailure(`expected 2 cleanup rows after redelivery, got ${cleanups().length}`);
      }
      if (recallForSignature(sigObsolete, stateRoot, start + redeliveryOffset).kind !== 'miss') {
        return simWorldFailure('redelivered old receipt must not revive obsolete treatment');
      }

      // 5. Recurrence and second pruning run produces another cleanup summary row, while current `retry` stays intact.
      pulse(redeliveryOffset, success(sigObsolete, 'requeue', redeliveryOffset));
      if (recallForSignature(sigObsolete, stateRoot, start + redeliveryOffset).kind !== 'hit') {
        return simWorldFailure('recurrence receipt should restore recall to hit');
      }

      const secondPruneOffset = redeliveryOffset + idleMs;
      pulse(secondPruneOffset, success(sigShared, 'retry', secondPruneOffset));

      if (recallForSignature(sigObsolete, stateRoot, start + secondPruneOffset).kind !== 'miss') {
        return simWorldFailure('recurred treatment should be pruned after second idle window');
      }
      const sharedFinal = recallForSignature(sigShared, stateRoot, start + secondPruneOffset);
      if (sharedFinal.kind !== 'hit' || (sharedFinal.row.body.treatment as { action?: string }).action !== 'retry') {
        return simWorldFailure('current treatment retry must remain intact after second pruning run');
      }

      const finalPrunes = cleanups();
      if (finalPrunes.length !== 3) {
        return simWorldFailure(`expected 3 total cleanup summary rows after second prune, got ${finalPrunes.length}`);
      }

      recorder.event('immune.memory_prune', {
        idleDays: EXPECTED_IDLE_DAYS,
        cleanupRows: finalPrunes.length,
        obsoleteRecall: 'miss',
        currentRecall: sharedFinal.kind,
        currentAction: (sharedFinal.row.body.treatment as { action?: string }).action,
      });
      recorder.event('simkit.metric', {
        tasks: 3,
        completed: 3,
        hints: 0,
        calls: 0,
        costUsd: 0,
        timeMs: 1,
      });

      return { ok: true };
    },
  },
];
