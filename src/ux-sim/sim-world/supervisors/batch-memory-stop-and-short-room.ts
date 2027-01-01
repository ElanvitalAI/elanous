// BATCH-MEMORY-STOP-AND-SHORT-ROOM — walks the shipped batch-room and conductor retry-placement entries:
// 1) memory overflow stops only the largest worker and requeues its work (runFleetBatch / BatchRoom)
// 2) short jobs receive slots even when many long-running workers are active (BatchRoom.mayGoOn + work-limits.yaml)
// 3) memory-killed fragments are not restarted unchanged on the same server (nodeRefill -> nodeHarvest -> nodePlace tooSmall)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as batchProofScenarios } from '../fleet/GOAL-BATCH-MEMORY-AND-ROOM-PROOF.js';
import { simWorldScenarios as largerServerScenarios } from '../fleet/memory-stop-larger-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BATCH_PROOF_IDS = [
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-TWICE',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-OTHERS-MEMORY',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-LONG-BODIES',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-FREE-PLACES',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-FREE-THEN-FULL',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-LATE-START',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-SAME-FILES',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-ONE-SIZE-UNKNOWN',
  'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-MEMORY-FILE-GONE',
] as const;

const LARGER_SERVER_IDS = [
  'MEMORY-STOP-LARGER-SERVER',
  'MEMORY-STOP-LARGER-SERVER-FULL',
  'MEMORY-STOP-LARGER-SERVER-NONE-LARGER',
] as const;

const failureDetail = (outcome: Awaited<ReturnType<SimWorldScenario['run']>>): string | undefined =>
  'diff' in outcome ? outcome.diff : undefined;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BATCH-MEMORY-STOP-AND-SHORT-ROOM',
    title: 'Batch memory overflow stops only the largest worker, reserves slots for short jobs, and avoids restarting memory-killed fragments unchanged on the same server',
    async run(ctx) {
      let passed = 0;
      for (const id of BATCH_PROOF_IDS) {
        const scenario = batchProofScenarios.find(s => s.id === id);
        if (!scenario) {
          return simWorldFailure(`missing prerequisite scenario: ${id}`, `scenario ${id} not found`);
        }
        const subRoot = join(ctx.universeRoot, id);
        mkdirSync(subRoot, { recursive: true });
        const outcome = await scenario.run({ ...ctx, universeRoot: subRoot });
        ctx.recorder.event('batch-memory-and-room', { id, ok: outcome.ok, detail: failureDetail(outcome) });
        if (!outcome.ok) return outcome;
        passed += 1;
      }
      for (const id of LARGER_SERVER_IDS) {
        const scenario = largerServerScenarios.find(s => s.id === id);
        if (!scenario) {
          return simWorldFailure(`missing prerequisite scenario: ${id}`, `scenario ${id} not found`);
        }
        const subRoot = join(ctx.universeRoot, id);
        mkdirSync(subRoot, { recursive: true });
        const outcome = await scenario.run({ ...ctx, universeRoot: subRoot });
        ctx.recorder.event('memory-stop-larger-server', { id, ok: outcome.ok, detail: failureDetail(outcome) });
        if (!outcome.ok) return outcome;
        passed += 1;
      }
      ctx.recorder.event('simkit.metric', { name: 'batch_memory_stop_and_short_room_checks_passed', value: passed });
      return { ok: true };
    },
  },
];
