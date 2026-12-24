// SUBAGENT-FLEET-AUTOPSY-ROW — verify subagent failure autopsy rows, retry-once, and repeated-signature lesson.
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { createSubagentFleetDriver, agentRegistrySubagentPort } from '../../../worker/fleet-subagent.js';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider } from '../../../llm/types.js';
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
      let transientAttempts = 0;
      let countTransientAttempts = false;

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
            if (countTransientAttempts && row.body.type === 'subagent-autopsy') transientAttempts++;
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
        countTransientAttempts = true;
        const j2 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify retry and lesson' });
        if (!j2.ok) return simWorldFailure('Failed to spawn job 2', JSON.stringify(j2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c2 = await fleet.collect(j2.workerId);
        if ('refused' in c2 || c2.result?.ok !== false) {
          return simWorldFailure('Expected job 2 to fail', JSON.stringify(c2));
        }

        countTransientAttempts = false;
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

        // Inspect every failed member of the product fleet, not a separately fabricated job list.
        const failedJobs: string[] = [];
        for (const member of fleet.list()) {
          const result = await fleet.collect(member.workerId);
          if (!('refused' in result) && result.result?.ok === false) failedJobs.push(member.workerId.replace(/^sub:/, ''));
        }
        const perJob = failedJobs.map(job => ({ job, rows: autopsies.filter(row => row.body.job === job) }));
        const values = (field: keyof SubagentAutopsyFacts) => perJob.map(({ job, rows }) => ({ job, values: rows.map(row => row.body[field]) }));
        const expectedValues = (field: keyof SubagentAutopsyFacts) => failedJobs.map(job => ({ job, values: [EXPECTED_FACTS[field]] }));
        // Exercise the real registry/runner and fleet adapter, faking only the failing brain.
        const envKeys = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE'] as const;
        const previous = envKeys.map(key => process.env[key]);
        const realRoot = join(ctx.universeRoot, 'real-agent');
        const realStore = new WorkerRegistryStore(join(realRoot, 'registry.sqlite'));
        const realLedger = subagentAutopsyPort(realRoot);
        const registry = new AgentRegistry();
        let brainCalls = 0;
        const provider: LLMProvider = { name: 'openai-codex', defaultModel: 'gpt-6.2-sol', available: () => true,
          async *chat() { throw new Error('synthetic brain failure'); },
          async *streamChat() { brainCalls++; throw new Error('synthetic brain failure'); } };
        let syntheticValue: unknown = null;
        try {
          for (const key of envKeys) delete process.env[key];
          const realDriver = createSubagentFleetDriver(agentRegistrySubagentPort(registry, {
            definition: { name: 'autopsy-fixture', systemPrompt: 'Answer.', tools: [] }, provider, maxTurns: 1,
          }), realLedger);
          const realFleet = createWorkerFleet({ store: realStore, policy: loadWorkerFleetPolicy(), drivers: [realDriver] });
          const spawned = await realFleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'synthetic failure' });
          if (spawned.ok) {
            for (let i = 0; i < 200; i++) {
              const result = await realFleet.collect(spawned.workerId);
              if (!('refused' in result) && result.result) break;
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            const job = spawned.workerId.replace(/^sub:/, '');
            const result = await realFleet.collect(spawned.workerId);
            const found = realLedger.read().filter(row => row.body.type === 'subagent-autopsy' && row.body.job === job);
            syntheticValue = { brainCalled: brainCalls > 0, failed: !('refused' in result) && result.result?.ok === false,
              rows: found.map(row => ({ level: row.body.level, body: row.body.body, refusedTools: row.body.refusedTools, promotionReason: row.body.promotionReason, brain: row.body.brain })) };
          }
        } finally {
          realStore.close();
          envKeys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
        }
        const syntheticExpected = { brainCalled: true, failed: true, rows: [{ level: 'unknown', body: 'subagent', refusedTools: null, promotionReason: null, brain: null }] };
        const cases = [
          { part: 'C1.1 Each failed job has exactly one autopsy row', event: perJob.map(({job, rows}) => ({job, count: rows.length})), expect: failedJobs.map(job => ({job, count: 1})) },
          { part: 'C1.2 Autopsy row level', event: values('level'), expect: expectedValues('level') },
          { part: 'C1.3 Autopsy row body', event: values('body'), expect: expectedValues('body') },
          { part: 'C1.4 Autopsy row refused tools', event: values('refusedTools'), expect: expectedValues('refusedTools') },
          { part: 'C1.5 Autopsy row promotion reason', event: values('promotionReason'), expect: expectedValues('promotionReason') },
          { part: 'C1.6 Autopsy row brain', event: values('brain'), expect: expectedValues('brain') },
          { part: 'E1.1 Retry a failed autopsy write once', event: transientAttempts, expect: 2 },
          { part: 'E2.1 Lesson row for the same signature twice', event: lessons.map(row => row.body.evidence), expect: [['subagent-autopsy:subagent-job-1', 'subagent-autopsy:subagent-job-2']] },
          { part: 'U1.1 Synthetic failure autopsy', event: syntheticValue, expect: syntheticExpected },
        ];
        const failures: string[] = [];
        for (const { part, event, expect } of cases) {
          if (!isDeepStrictEqual(event, expect)) failures.push(`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`);
        }
        if (failures.length) return simWorldFailure(failures.join('\u2028'), '');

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
        // Compare both persistence outcomes to the exact capsule result, not merely ok=false.
        const preservedFailures: string[] = [];
        if ('refused' in c1 || !isDeepStrictEqual(c1.result, { ok: false, reply: 'synthetic failure', summary: 'synthetic failure' })) {
          preservedFailures.push(`E1: expected writable row to preserve {"ok":false,"reply":"synthetic failure","summary":"synthetic failure"}, observed ${JSON.stringify(c1)}`);
        }
        const persistentResult = 'refused' in c4 ? c4 : c4.result;
        if (!isDeepStrictEqual(persistentResult, { ok: false, reply: 'synthetic failure', summary: 'synthetic failure' })) {
          preservedFailures.push(`C1: expected failed row writes to preserve {"ok":false,"reply":"synthetic failure","summary":"synthetic failure"}, observed ${JSON.stringify(persistentResult)}`);
          preservedFailures.push(`U1: expected fleet collect after persistent write failure to return synthetic failure, observed ${JSON.stringify(persistentResult)}`);
        }
        if (preservedFailures.length) return simWorldFailure(preservedFailures.join('\u2028'), '');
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
