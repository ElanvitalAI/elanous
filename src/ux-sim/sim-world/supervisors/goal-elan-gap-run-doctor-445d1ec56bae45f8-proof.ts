import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { moveCase, openCase } from '../../../kit/case-ledger/index.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { LOOP_CASE_DOMAIN, loopTarget, type LoopScan } from '../../../loop-agent/bodies/loop-exceptions.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-RUN-DOCTOR-445D1EC56BAE45F8-PROOF',
    title: 'run-doctor closed table offers retry-loop for dead and first-failure loops',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const lint = lintAgentDir(resolve(repoRoot, 'graphs/loop-agents/run-doctor'), {
        triggersDir: resolve(repoRoot, 'graphs/triggers'),
      });
      if (!lint.ok || !lint.compiled?.actions.some((a) => a.id === 'retry-loop' && a.serves.includes('re_success_ratio'))) {
        return { ok: false, diff: 'run-doctor agent.yaml missing retry-loop in declared actions table' };
      }

      const start = Date.parse('2026-12-08T07:20:00.855Z');
      const stateRoot = `${ctx.universeRoot}/state`;
      mkdirSync(stateRoot, { recursive: true });

      const deadLoops = ['cron-buzz-discovery', 'red-sweep-diff', 'plugin-scout'] as const;
      const firstFail = 'hq-survival-backup';
      const faults = [
        ...deadLoops.map((graphId, idx) => ({
          graphId,
          owner: 'TC',
          window: `w-dead-${ctx.seed}-${idx}`,
          at: start - 50 * 60_000,
          attempt: 1,
          runId: `run-${graphId}-${ctx.seed}`,
          error: 'exception',
          node: 'tick',
          tail: 'exception past 60m SLA',
        })),
        {
          graphId: firstFail,
          owner: 'TC',
          window: `w-first-${ctx.seed}`,
          at: start + 15 * 60_000,
          attempt: 1,
          runId: `run-${firstFail}-${ctx.seed}`,
          error: 'first exception',
          node: 'tick',
          tail: 'first failure',
        },
      ];

      // Escalate the 3 loops before t1; at t1 (<60m) rules do not act, then by t2 (+16m, 66m dead) the self-check opens the brain turn with all 4 loops in the table.
      for (const f of faults.slice(0, 3)) {
        const id = loopTarget(f);
        openCase(stateRoot, {
          domain: LOOP_CASE_DOMAIN,
          id,
          subject: `${f.graphId} 예외`,
          owner: 'TC',
          slaMin: 60,
          by: 'RUN-DOCTOR',
          why: 'dead loop',
        }, new Date(f.at));
        moveCase(stateRoot, LOOP_CASE_DOMAIN, id, 'escalated', {
          by: 'RUN-DOCTOR',
          why: 'escalated past SLA',
        }, new Date(start - 2 * 60_000));
      }

      const retried: string[] = [];
      const prompts: string[] = [];
      const missingReported: unknown[] = [];
      let recovered = false;

      const base = loadCard('run-doctor');
      const memory = fileAgentMemory(stateRoot, base.id, base.supervisor);
      const deps: RunDoctorDeps = {
        redGates: (now) => [{
          id: `red-1-${ctx.seed}`,
          pr: 901,
          head: 'a'.repeat(40),
          host: `synth-host-${ctx.seed}`,
          at: now.getTime() - 90 * 60_000,
          stage: 'changed-tsc',
          exit: 124,
          failure: null,
          mode: 'light',
          focused: [],
        }],
        greens: () => (recovered ? new Map([[901, start + 10 * 60_000]]) : new Map()),
        failedRuns: () => [],
        hosts: () => [`synth-host-${ctx.seed}`],
        inflight: () => false,
        diagnoses: () => [{ id: `red:red-1-${ctx.seed}`, at: new Date(start - 80 * 60_000).toISOString(), subject: 'red-1', cls: 'changed-tsc', kind: 'infra', rx: 'retry' }],
        writeDiagnosis: () => {},
        recordRunVisit: () => {},
        retries: () => [{ key: `901-${'a'.repeat(12)}`, at: new Date(start - 80 * 60_000).toISOString(), host: `synth-host-${ctx.seed}` }],
        retry: () => ({ ok: true, line: 'retried red' }),
        recordRetry: () => {},
        handStall: {
          policy: readHandStallPolicy,
          views: async () => [],
          recheck: async () => ({ ok: false, why: 'none' }),
          approve: async () => ({ ok: false, line: 'none' }),
          post: () => false,
          record: () => {},
        },
        loops: {
          faults: (now): LoopScan => {
            const visible = faults.filter((f) => f.at <= now.getTime() && !retried.includes(f.graphId));
            return {
              total: faults.length,
              faults: visible,
              status: Object.fromEntries(faults.map((f) => [f.graphId, f.at <= now.getTime() && !retried.includes(f.graphId) ? 'exception' : 'done'])),
            };
          },
          caseRoot: stateRoot,
          railAt: () => null,
          retry: (graphId, window) => {
            retried.push(graphId);
            recovered = true;
            return { ok: true, line: `${graphId}@${window} re-armed via registry` };
          },
          post: () => 101,
        },
      };

      const brain: VoiceLlm = {
        async complete(_sys, user) {
          prompts.push(user);
          const allOptions = faults.map((f) => ({
            action: 'retry-loop',
            target: loopTarget(f),
            why: `registry retry for ${f.graphId}`,
          }));
          const hasAllInTable = allOptions.every((p) => user.includes(`- ${p.action} ${p.target} `));
          if (!hasAllInTable) {
            return {
              text: JSON.stringify({ picks: [], missing: [{ organ: 'retry-loop', why: 'retry-loop missing from closed choice table' }] }),
              model: 'brain-high',
            };
          }
          // Prefer the remaining retries up to picksMax while also verifying all 4 appeared in the closed table.
          return { text: JSON.stringify({ picks: [allOptions[3]!, allOptions[0]!, allOptions[1]!], missing: [] }), model: 'brain-high' };
        },
      };

      const ports: AgentPorts = {
        memory,
        post: () => 1,
        beat: () => {},
        speak: () => {},
        llm: null,
        elanOrgans: (existence: string): ElanOrganDeps => ({
          agentId: base.id,
          existence,
          brain: () => brain,
          contract: {
            missing: (row) => { missingReported.push(row); },
          },
        }),
      };

      const body = createBody({ stateRoot, card: base }, deps);
      const t1 = (await supervisorTick(base, body, ports, new Date(start))).report;
      const t2 = (await supervisorTick(base, body, ports, new Date(start + 16 * 60_000))).report;
      const t3 = (await supervisorTick(base, body, ports, new Date(start + 56 * 60_000))).report;

      ctx.recorder.event('run-doctor.retry-loop.table', {
        promptsCount: prompts.length,
        hasAllTargets: faults.every((f) => prompts[0]?.includes(`- retry-loop ${loopTarget(f)} `)),
        actedTick2: t2.acted,
        actedTick3: t3.acted,
        retried,
        missingReported,
        kpiBefore: t1.kpi,
        kpiAfter: t3.kpi,
      });

      const table = prompts[0] ?? '';
      const offeredAll = faults.every((f) => table.includes(`- retry-loop ${loopTarget(f)} `));
      if (!offeredAll) return { ok: false, diff: 'closed choice table omitted retry-loop rows' };
      if (!retried.includes(firstFail) || !deadLoops.every((g) => retried.includes(g))) {
        return { ok: false, diff: `expected retry-loop execution for all 4 loops, got ${JSON.stringify(retried)}` };
      }
      if (missingReported.length > 0 || (t3.kpi ?? 0) < 0.5) {
        return { ok: false, diff: `unexpected missing organ or unmoved KPI: missing=${missingReported.length}, kpi=${String(t3.kpi)}` };
      }

      ctx.recorder.event('simkit.metric', { name: 'retried_loops_count', value: retried.length, unit: 'count' });
      return { ok: true };
    },
  },
];
