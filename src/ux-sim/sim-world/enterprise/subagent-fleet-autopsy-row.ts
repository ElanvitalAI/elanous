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
        if (!j1.ok) return simWorldFailure(`C1 spawn status for job 1: expected true, observed ${JSON.stringify(j1.ok)}`, '');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c1 = await fleet.collect(j1.workerId);
        if ('refused' in c1 || c1.result?.ok !== false) {
          return simWorldFailure(`C1 result status for job 1: expected false, observed ${JSON.stringify('refused' in c1 ? c1 : c1.result?.ok)}`, '');
        }
        await fleet.collect(j1.workerId);

        // Job 2 (E1 + E2): transient write fault retries once; 2nd matching signature writes 1 lesson row.
        transientFaultArmed = true;
        countTransientAttempts = true;
        const j2 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify retry and lesson' });
        if (!j2.ok) return simWorldFailure(`E1 E2 spawn status for job 2: expected true, observed ${JSON.stringify(j2.ok)}`, '');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c2 = await fleet.collect(j2.workerId);
        if ('refused' in c2 || c2.result?.ok !== false) {
          return simWorldFailure(`E1 E2 result status for job 2: expected false, observed ${JSON.stringify('refused' in c2 ? c2 : c2.result?.ok)}`, '');
        }

        countTransientAttempts = false;
        // Job 3: succeeding job writes no autopsy row.
        const j3 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify success' });
        if (!j3.ok) return simWorldFailure(`C1 spawn status for job 3: expected true, observed ${JSON.stringify(j3.ok)}`, '');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c3 = await fleet.collect(j3.workerId);
        if ('refused' in c3 || c3.result?.ok !== true) {
          return simWorldFailure(`C1 result status for job 3: expected true, observed ${JSON.stringify('refused' in c3 ? c3 : c3.result?.ok)}`, '');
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
        const cases: Array<{ part: string; event: unknown; expect: unknown }> = [
          { part: 'C1.1 stored row counts by failed job after collection', event: perJob.map(({job, rows}) => ({job, count: rows.length})), expect: failedJobs.map(job => ({job, count: 1})) },
          { part: 'C1.2 stored severity values by failed job', event: values('level'), expect: expectedValues('level') },
          { part: 'C1.3 stored worker type values by failed job', event: values('body'), expect: expectedValues('body') },
          { part: 'C1.4 stored denied-tool lists by failed job', event: values('refusedTools'), expect: expectedValues('refusedTools') },
          { part: 'C1.5 stored escalation causes by failed job', event: values('promotionReason'), expect: expectedValues('promotionReason') },
          { part: 'C1.6 stored model identifiers by failed job', event: values('brain'), expect: expectedValues('brain') },
          { part: 'E1.1 write attempts during the transient disk fault', event: transientAttempts, expect: 2 },
          { part: 'E2.1 evidence references after two matching failures', event: lessons.map(row => row.body.evidence), expect: [['subagent-autopsy:subagent-job-1', 'subagent-autopsy:subagent-job-2']] },
          { part: 'U1.1 provider invocation, result and stored fields after a simulated brain error', event: syntheticValue, expect: syntheticExpected },
        ];
        // Run the retry and repeated signature through the registry adapter too: only the
        // model failure and a transient storage fault are synthetic; receipts are read back.
        const liveRoot = join(ctx.universeRoot, 'registry-retry');
        const liveStore = new WorkerRegistryStore(join(liveRoot, 'registry.sqlite'));
        const liveLedger = subagentAutopsyPort(liveRoot);
        const liveRegistry = new AgentRegistry();
        let attempts = 0;
        let calls = 0;
        const failingProvider: LLMProvider = { name: 'openai-codex', defaultModel: 'gpt-6.2-sol', available: () => true,
          async *chat() { throw new Error('synthetic brain failure'); },
          async *streamChat() { calls++; throw new Error('synthetic brain failure'); } };
        try {
          for (const key of envKeys) delete process.env[key];
          const liveDriver = createSubagentFleetDriver(agentRegistrySubagentPort(liveRegistry, {
            definition: { name: 'autopsy-fixture', systemPrompt: 'Answer.', tools: [], model: 'fixture-brain' }, provider: failingProvider, maxTurns: 1,
          }), { read: liveLedger.read, write(row) {
            attempts++;
            if (attempts === 1) throw new Error('synthetic transient disk fault');
            liveLedger.write(row);
          } });
          const liveFleet = createWorkerFleet({ store: liveStore, policy: loadWorkerFleetPolicy(), drivers: [liveDriver] });
          const jobs: string[] = [];
          for (let i = 0; i < 2; i++) {
            const spawned = await liveFleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'synthetic failure' });
            if (!spawned.ok) return simWorldFailure(`U1 registry spawn: expected success, observed ${JSON.stringify(spawned)}`, '');
            jobs.push(spawned.workerId.replace(/^sub:/, ''));
            let result = await liveFleet.collect(spawned.workerId);
            for (let n = 0; n < 200 && !('refused' in result) && !result.result; n++) {
              await new Promise(resolve => setTimeout(resolve, 10));
              result = await liveFleet.collect(spawned.workerId);
            }
            if ('refused' in result || result.result?.ok !== false) return simWorldFailure(`U1 registry failure result: expected false, observed ${JSON.stringify(result)}`, '');
            const current = liveLedger.read();
            const receipts = current.filter(row => row.body.type === 'subagent-autopsy');
            const teachings = current.filter(row => row.body.type === 'subagent-lesson');
            const expectedReceipt = { kind: 'b-memory', key: `subagent-autopsy:${jobs[i]}`, job: jobs[i], level: 'unknown', body: 'subagent', refusedTools: null, promotionReason: null, brain: 'fixture-brain' };
            const observedReceipt = receipts.filter(row => row.body.job === jobs[i]).map(row => ({ kind: row.kind, key: row.key, job: row.body.job, level: row.body.level, body: row.body.body, refusedTools: row.body.refusedTools, promotionReason: row.body.promotionReason, brain: row.body.brain }));
            cases.push({ part: `C1 registry job ${i + 1} stored receipt`, event: observedReceipt, expect: [expectedReceipt] });
            cases.push({ part: `E1 registry writes after job ${i + 1}`, event: attempts, expect: i === 0 ? 2 : 4 });
            cases.push({ part: `E2 registry lessons after job ${i + 1}`, event: teachings.map(row => ({ kind: row.kind, signature: row.body.signature, evidence: row.body.evidence })), expect: i === 0 ? [] : [{ kind: 'b-memory', signature: receipts[0]?.body.signature, evidence: jobs.map(job => `subagent-autopsy:${job}`) }] });
            cases.push({ part: `E2 registry receipt signatures after job ${i + 1}`, event: receipts.map(row => row.body.signature), expect: Array(i + 1).fill(receipts[0]?.body.signature) });
          }
          cases.push({ part: 'U1 registry model invocations', event: calls, expect: 2 });
        } finally {
          liveStore.close();
          envKeys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
        }
        const failures: string[] = [];
        for (const { part, event, expect } of cases) {
          if (!isDeepStrictEqual(event, expect)) failures.push(`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`);
        }
        if (failures.length) return simWorldFailure(failures.join('\u2028'), '');

        if (autopsies.length !== 2) {
          return simWorldFailure(`C1 stored failure record count after three jobs: expected 2, observed ${autopsies.length}`, '');
        }
        for (const row of autopsies) {
          if (row.kind !== 'b-memory') {
            return simWorldFailure(`C1 stored record kind for ${row.key}: expected b-memory, observed ${JSON.stringify(row.kind)}`, '');
          }
          for (const [k, v] of Object.entries(EXPECTED_FACTS)) {
            if (!isDeepStrictEqual(row.body[k], v)) {
              return simWorldFailure(`C1 stored field ${k} for ${row.key}: expected ${JSON.stringify(v)}, observed ${JSON.stringify(row.body[k])}`, '');
            }
          }
        }
        if (lessons.length !== 1) {
          return simWorldFailure(`E2 stored lesson count after matching failures: expected 1, observed ${lessons.length}`, '');
        }
        if (!isDeepStrictEqual(lessons[0]!.body.evidence, ['subagent-autopsy:subagent-job-1', 'subagent-autopsy:subagent-job-2'])) {
          return simWorldFailure(`E2 stored evidence references after matching failures: expected ${JSON.stringify(['subagent-autopsy:subagent-job-1', 'subagent-autopsy:subagent-job-2'])}, observed ${JSON.stringify(lessons[0]!.body.evidence)}`, '');
        }
        // Job 1 = 1 write, Job 2 = 1 failed write + 1 retry autopsy write + 1 lesson write = 4 writes total.
        if (totalWrites() !== 4) {
          return simWorldFailure(`E1 E2 write count after three jobs: expected 4, observed ${totalWrites()}`, '');
        }

        // Job 4: persistent write failure retries once (2 more writes) and emits needs-human without hiding result.
        failWrites = true;
        const j4 = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'verify persistent fault handoff' });
        if (!j4.ok) return simWorldFailure(`C1 E1 U1 spawn status for job 4: expected true, observed ${JSON.stringify(j4.ok)}`, '');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const c4 = await fleet.collect(j4.workerId);
        // Compare both persistence outcomes to the exact capsule result, not merely ok=false.
        const preservedFailures: string[] = [];
        if ('refused' in c1 || !isDeepStrictEqual(c1.result, { ok: false, reply: 'synthetic failure', summary: 'synthetic failure' })) {
          preservedFailures.push(`E1 collected result with writable storage: expected {"ok":false,"reply":"synthetic failure","summary":"synthetic failure"}, observed ${JSON.stringify('refused' in c1 ? c1 : c1.result)}`);
        }
        const persistentResult = 'refused' in c4 ? c4 : c4.result;
        if (!isDeepStrictEqual(persistentResult, { ok: false, reply: 'synthetic failure', summary: 'synthetic failure' })) {
          preservedFailures.push(`C1 collected result with persistent storage errors: expected {"ok":false,"reply":"synthetic failure","summary":"synthetic failure"}, observed ${JSON.stringify(persistentResult)}`);
          preservedFailures.push(`U1 collected result with persistent storage errors: expected {"ok":false,"reply":"synthetic failure","summary":"synthetic failure"}, observed ${JSON.stringify(persistentResult)}`);
        }
        if (preservedFailures.length) return simWorldFailure(preservedFailures.join('\u2028'), '');
        if ('refused' in c4 || c4.result?.ok !== false) {
          return simWorldFailure('Expected job 4 result ok=false', JSON.stringify(c4));
        }
        const obs4 = fleet.observe(j4.workerId);
        if ('refused' in obs4 || !obs4.events.some((e) => e.event.kind === 'output' && e.event.text.includes('needs-human'))) {
          return simWorldFailure(`E1 output texts containing needs-human after persistent disk errors: expected at least one, observed ${JSON.stringify('refused' in obs4 ? obs4 : obs4.events.filter(e => e.event.kind === 'output' && e.event.text.includes('needs-human')).map(e => e.event))}`, '');
        }
        if (totalWrites() !== 6) {
          return simWorldFailure(`E1 write count after persistent disk errors: expected 6, observed ${totalWrites()}`, '');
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
