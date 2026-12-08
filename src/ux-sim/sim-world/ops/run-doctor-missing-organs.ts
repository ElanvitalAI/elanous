// RUN-DOCTOR-MISSING-ORGANS — exercise the resident supervisor with synthetic execution ports.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { createBody, type DiagnosisRow, type RedGate, type RetryRow, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, BodyCtx } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { workerKpi } from '../../../worker/census.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-DOCTOR-MISSING-ORGANS',
  title: 'Run Doctor selects registered execution organs',
  async run(ctx) {
    const start = Date.parse('2026-12-07T01:00:00Z');
    const base = loadCard('run-doctor');
    const policy = loadIncidentPolicy().policy!;
    const sourceHost = `source-${ctx.seed}`;
    const alternateHost = `alternate-${ctx.seed}`;
    const reds: RedGate[] = Array.from({ length: 5 }, (_, i) => ({
      id: String(i), pr: i + 1, head: String(i).padEnd(40, '0'),
      host: sourceHost, at: start - 7_200_000, stage: 'changed-tsc', exit: 124, failure: null, mode: 'light', focused: [],
    }));
    const world = (name: string, diagnosisRegistered = true) => {
      const root = join(ctx.universeRoot, name);
      mkdirSync(root, { recursive: true });
      const registry = join(root, 'pregate-hosts.json');
      const setRegistry = (hosts: readonly string[] | null) => writeFileSync(registry, hosts ? JSON.stringify(hosts) : '{');
      setRegistry([sourceHost]);
      const diagnoses: DiagnosisRow[] = [];
      const retries: RetryRow[] = [];
      const posts = new Map<string, { to: string; body: string; kind: string }>();
      const facts: string[] = [];
      const deps: RunDoctorDeps = {
        redGates: now => reds.map(g => ({ ...g, at: now.getTime() - 7_200_000 })),
        greens: () => new Map(),
        failedRuns: () => Array.from({ length: 3 }, (_, i) => ({
          runId: String(i), graphId: ctx.scenarioId, at: new Date(start).toISOString(), cls: 'pod-died', stage: 'implement',
        })),
        planningHosts: () => JSON.parse(readFileSync(registry, 'utf8')) as string[],
        hosts: () => [sourceHost, alternateHost],
        inflight: () => false,
        diagnoses: () => diagnoses,
        writeDiagnosis: row => { diagnoses.push(row); },
        recordRunVisit: () => {},
        retries: () => retries,
        retry: () => ({ ok: true, line: 'Synthetic pregate accepted' }),
        recordRetry: row => { retries.push(row); },
        handStall: {
          policy: readHandStallPolicy, views: async () => [],
          recheck: async () => ({ ok: false, why: 'No pending requests' }),
          approve: async () => ({ ok: false, line: 'No pending requests' }),
          post: () => false, record: () => {},
        },
      };
      const incidentIo = { stateRoot: root, policy };
      const ports: AgentPorts = {
        memory: fileAgentMemory(root, base.id, base.supervisor),
        post(key, to, body, kind = 'request') {
          if (posts.has(key)) return null;
          posts.set(key, { to, body, kind });
          return posts.size;
        },
        beat: () => {},
        incidents: incidentIo,
        elanOrgans: existence => ({ existence, agentId: base.id, brain: () => null }),
      };
      const inner = createBody({ stateRoot: root, card: base }, deps);
      // The product reads its actual execution table. Disable a handler at that boundary.
      if (!diagnosisRegistered) Reflect.deleteProperty(inner.actions, 'diagnose');
      const body = { ...inner, async observe(tickCtx: BodyCtx) {
        const obs = await inner.observe(tickCtx);
        facts.push(...obs.facts);
        return obs;
      } };
      const unexpectedWorkerAction = async () => { throw new Error('No worker action is expected'); };
      const workerWatch = {
        census: async () => ({
          profiles: [], unobserved: [], assignable: [], sourceErrors: [], policy: null,
          kpi: workerKpi([], 0, null),
        }),
        doors: { restart: unexpectedWorkerAction, stop: unexpectedWorkerAction, card: unexpectedWorkerAction },
      };
      return {
        setRegistry, posts, facts, incidentIo,
        async tick(minutes: number) {
          const { def, report } = await supervisorTick(base, body, ports, new Date(start + minutes * 60_000), `${cardsRoot()}/`, undefined, undefined, workerWatch);
          ok(!def.refused && def.smart && report.level === 'live', 'Expected the live v3 path');
          ok(!report.error, report.error);
          return report;
        },
      };
    };

    const main = world('missing-retry');
    const ticks = [await main.tick(0), await main.tick(5), await main.tick(10)];
    deepStrictEqual(ticks[0]!.subjects, 8);
    deepStrictEqual(ticks[0]!.acted.filter(a => a.startsWith('retry-other-host:')), []);
    ok(ticks[0]!.acted.some(a => a.startsWith('diagnose:')));
    ok(main.facts.includes('skipped no organ: retry-other-host'));
    deepStrictEqual(ticks.filter(r => r.planned > 0 && r.acted.length === 0).length, 0);
    deepStrictEqual(readIncidents(main.incidentIo).filter(i => i.key.includes('acted-0')).length, 0);
    main.setRegistry([sourceHost, alternateHost]);
    ok((await main.tick(15)).acted.includes('retry-other-host:red:0'));

    const unreadable = world('unreadable-registry');
    unreadable.setRegistry(null);
    ok((await unreadable.tick(0)).acted.includes('retry-other-host:red:0'));
    ok(unreadable.facts.some(line => line.startsWith('Warning: execution organ registry unreadable')));

    const allMissing = world('missing-all', false);
    for (const minute of [0, 5, 180, 24 * 60]) {
      const tick = await allMissing.tick(minute);
      deepStrictEqual([tick.planned, tick.acted.length], [0, 0]);
    }
    const cards = [...allMissing.posts.entries()].filter(([key]) => key.startsWith('run-doctor:missing-organs:'));
    deepStrictEqual(cards.map(([key]) => key), [
      'run-doctor:missing-organs:diagnose+retry-other-host:2026-12-07',
      'run-doctor:missing-organs:diagnose+retry-other-host:2026-12-08',
    ]);
    deepStrictEqual([...allMissing.posts].filter(([, post]) => post.kind === 'request').map(([key]) => key), [
      'run-doctor:missing-organs:diagnose+retry-other-host:2026-12-07',
      `kpi-breach:run-doctor:${new Date(start).toISOString()}`,
      'run-doctor:missing-organs:diagnose+retry-other-host:2026-12-08',
    ]);
    deepStrictEqual(readIncidents(allMissing.incidentIo).filter(i => i.key.includes('acted-0')).length, 0);
    ctx.recorder.event('run-doctor-organ-selection', { reds: 5, failedRuns: 3, ticks: 3, contradictions: 0, ownerCards: cards.length });
    return { ok: true };
  },
}];
