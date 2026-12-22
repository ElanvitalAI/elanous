// SUBAGENT-FLEET-AUTOPSY-ROW — verify subagent failure autopsy rows, retry-once, and repeated-signature lesson.
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { subagentAutopsyPort, type SubagentAutopsyFacts } from '../../../worker/subagent-autopsy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_FACTS: SubagentAutopsyFacts = {
  level: 'L1',
  body: 'subagent',
  refusedTools: ['Write'],
  promotionReason: 'write-required',
  brain: 'subagent-brain',
  failureClass: 'tool-refused',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-FLEET-AUTOPSY-ROW',
    title: 'Subagent failures write one autopsy row with level, body, refused tools, promotion reason, and brain',
    async run(ctx) {
      const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'));
      const durable = subagentAutopsyPort(ctx.universeRoot);
      let writeCount = 0;
      const totalWrites = () => writeCount;
      let jobSeq = 0;
      let failWrites = false;
      let transientFaultArmed = false;

      const driver = createSubagentFleetDriver(
        {
          spawn: () => {
            const seq = ++jobSeq;
            return {
              id: `subagent-job-${seq}`,
              autopsy: EXPECTED_FACTS,
              done:
                seq === 3
                  ? Promise.resolve({ ok: true, text: 'verified' })
                  : seq === 2
                    ? Promise.reject(new Error('synthetic rejection'))
                    : Promise.resolve({ ok: false, text: 'synthetic failure' }),
            };
          },
          steer: () => 'delivered',
          abort: () => false,
        },
        {
          read: durable.read,
          write(row) {
            writeCount++;
            if (failWrites) throw new Error('synthetic persistent disk fault');
            if (transientFaultArmed) {
              transientFaultArmed = false;
              throw new Error('synthetic transient disk fault');
            }
            durable.write(row);
          },
        },
      );

      try {
        const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] });

        // Job 1 (C1): single failure -> 1 autopsy row, repeated collect does not duplicate.
        const j1 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify autopsy row' });
        if (!j1.ok) return simWorldFailure('Failed to spawn job 1', JSON.stringify(j1));
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c1 = await fleet.collect(j1.workerId);
        if ('refused' in c1 || c1.result?.ok !== false) {
          return simWorldFailure('Expected job 1 to fail', JSON.stringify(c1));
        }
        await fleet.collect(j1.workerId);

        // Job 2 (E1 + E2): transient write fault retries once; 2nd matching signature writes 1 lesson row.
        transientFaultArmed = true;
        const j2 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify retry and lesson' });
        if (!j2.ok) return simWorldFailure('Failed to spawn job 2', JSON.stringify(j2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c2 = await fleet.collect(j2.workerId);
        if ('refused' in c2 || c2.result?.ok !== false) {
          return simWorldFailure('Expected job 2 to fail', JSON.stringify(c2));
        }

        // Job 3: succeeding job writes no autopsy row.
        const j3 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify success' });
        if (!j3.ok) return simWorldFailure('Failed to spawn job 3', JSON.stringify(j3));
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c3 = await fleet.collect(j3.workerId);
        if ('refused' in c3 || c3.result?.ok !== true) {
          return simWorldFailure('Expected job 3 to succeed', JSON.stringify(c3));
        }

        const rows = durable.read();
        const autopsies = rows.filter((row) => row.body.type === 'subagent-autopsy');
        const lessons = rows.filter((row) => row.body.type === 'subagent-lesson');

        if (autopsies.length !== 2) {
          return simWorldFailure('Expected exactly 2 autopsy rows', JSON.stringify({ count: autopsies.length }));
        }
        for (const row of autopsies) {
          if (row.kind !== 'b-memory') {
            return simWorldFailure('Expected b-memory row kind', JSON.stringify(row));
          }
          for (const [k, v] of Object.entries(EXPECTED_FACTS)) {
            if (!isDeepStrictEqual(row.body[k], v)) {
              return simWorldFailure(`Autopsy field mismatch for ${k}`, JSON.stringify({ expected: v, actual: row.body[k] }));
            }
          }
        }
        if (lessons.length !== 1) {
          return simWorldFailure('Expected exactly 1 lesson row', JSON.stringify({ count: lessons.length }));
        }
        if (!isDeepStrictEqual(lessons[0]!.body.evidence, ['subagent-autopsy:subagent-job-1', 'subagent-autopsy:subagent-job-2'])) {
          return simWorldFailure('Lesson evidence mismatch', JSON.stringify(lessons[0]!.body.evidence));
        }
        // Job 1 = 1 write, Job 2 = 1 failed write + 1 retry autopsy write + 1 lesson write = 4 writes total.
        if (totalWrites() !== 4) {
          return simWorldFailure('Expected 4 write attempts including 1 retry', JSON.stringify({ writes: totalWrites() }));
        }

        // Job 4: persistent write failure retries once (2 more writes) and emits needs-human without hiding result.
        failWrites = true;
        const j4 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify persistent fault handoff' });
        if (!j4.ok) return simWorldFailure('Failed to spawn job 4', JSON.stringify(j4));
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c4 = await fleet.collect(j4.workerId);
        if ('refused' in c4 || c4.result?.ok !== false) {
          return simWorldFailure('Expected job 4 result ok=false', JSON.stringify(c4));
        }
        const obs4 = fleet.observe(j4.workerId);
        if ('refused' in obs4 || !obs4.events.some((e) => e.event.kind === 'output' && e.event.text.includes('needs-human'))) {
          return simWorldFailure('Expected needs-human output event on persistent write failure', JSON.stringify(obs4));
        }
        if (totalWrites() !== 6) {
          return simWorldFailure('Expected 6 total write attempts after exhausted retry', JSON.stringify({ writes: totalWrites() }));
        }

        ctx.recorder.event('subagent.autopsy.verified', {
          autopsies: autopsies.length,
          lessons: lessons.length,
          writes: totalWrites(),
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: totalWrites() });
        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
