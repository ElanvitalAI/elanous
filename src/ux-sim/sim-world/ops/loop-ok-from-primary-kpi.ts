// LOOP-OK-FROM-PRIMARY-KPI — v3 loop last-tick kpiOk is computed from agent.yaml tier: primary KPIs
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { coordinatorKpi, withFlowVerdict } from '../../../loop-agent/v3/tick-kpi.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { appendLedger, readLedger } from '../../../land-graph/land-graph.js';
import { parse as parseYaml } from 'yaml';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SAMPLE_AGENT_YAML = `apiVersion: elanous/loop-agent@3
manifest:
  name: sample-agent
  version: 1.0.0
  requires:
    executor: loop-agent@3
    kits: [kpi]
    node_kinds: [gate]
    facts: []
  provides:
    agent: sample-agent
    kpis: [hot_file_churn_refusals, lands_per_hour]
identity:
  id: sample-agent
  address: SAMPLE-AGENT
  rank: supervisor
  soul: soul.md
supervisor:
  seat: TC
goal: "Verify primary KPI tier drives kpiOk"
policies:
  hot_file_churn_refusals_max: 0
  sample_primary_min: 50
kpis:
  - { name: hot_file_churn_refusals, tier: info, at_most: $policies.hot_file_churn_refusals_max, unit: "건" }
  - { name: lands_per_hour, tier: primary, at_least: $policies.sample_primary_min, unit: "/h", from: { file: primary.json, path: lands } }
wake:
  trigger:
    cron: "*/5 * * * *"
body:
  entry_node: done
  terminal_nodes: [done]
  nodes:
    - { node_id: done, kind: gate }
  edges: []
done_when:
  - "lands_per_hour >= 50"
never_auto:
  - "none"
soul:
  purpose: "Verify primary KPI tier drives kpiOk"
  values: ["Primary KPI governs kpiOk"]
  do_not: ["none"]
  voice: "short"
  serves: ["TC"]
voice:
  channel: loop:sample-agent
  speak_on: [breach]
  mail: none
  terminal_owner: false
  per_hour_max: 1
levels:
  start: live
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-OK-FROM-PRIMARY-KPI',
    title: 'v3 loop last-tick kpiOk is computed from agent.yaml tier: primary KPIs',
    async run(ctx) {
      const sceneFile = join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/train-manager/TM-LANDS-6-CONTROL-KPI-OK-1213.yaml');
      const tm = await runElanSimFile(sceneFile, 'train-manager', { universeRoot: ctx.universeRoot });
      const receipt = tm.receipt;
      const tick = receipt?.ticks[0];
      ctx.recorder.event('tm-lands-6', {
        verdict: receipt?.verdict ?? null,
        kpi: tick?.kpi ?? null,
        primaryKpi: tick?.primaryKpi ?? null,
        kpiOk: tick?.kpiOk ?? null,
      });
      if (
        receipt?.verdict !== 'pass' ||
        receipt.ticks.length !== 1 ||
        tick?.kpi.name !== 'hot_file_churn_refusals' ||
        tick?.kpi.value !== 0 ||
        tick?.kpi.ok !== true ||
        tick?.primaryKpi?.name !== 'lands_per_hour' ||
        tick?.primaryKpi?.value !== 6 ||
        tick?.primaryKpi?.ok !== false ||
        tick?.primaryKpi?.line !== 'lands_per_hour 6 /h (target ≥ 50)' ||
        tick?.kpiOk !== false
      ) {
        return simWorldFailure(JSON.stringify({ receipt }), 'TM-LANDS-6-CONTROL-KPI-OK-1213 must produce kpiOk=false from primary lands_per_hour=6 while control passes');
      }

      // Enter the shipped coordinator door, not the sim's reconstructed verdict. Seed the
      // same six ledger events from the original scene; the situation board is a separate
      // external measurement source and the real body reads the ledger for its control KPI.
      {
        const stateRoot = join(ctx.universeRoot, 'real-coordinator-tick');
        const input = parseYaml(readFileSync(sceneFile, 'utf8')) as {
          assumptions: { clock: string }; world: { ledger: Array<{ pr: number; at: string; event: 'landed' }> };
        };
        const now = new Date(input.assumptions.clock);
        for (const row of input.world.ledger) appendLedger(stateRoot, { ...row, head: `h${row.pr}`, mode: 'live' });
        const landsLastHour = readLedger(stateRoot).filter(row => row.event === 'landed' && !row.synthetic &&
          Date.parse(row.at) >= now.getTime() - 60 * 60_000 && Date.parse(row.at) <= now.getTime()).length;
        const tickPorts: Partial<CoordinatorTickPorts> = {
          stateRoot, now,
          agentPorts: async card => ({ memory: fileAgentMemory(stateRoot, card.id, card.supervisor), llm: null,
            post: () => null, beat: () => {}, close: () => {} }),
          loadBody: async (_id, env) => createTrainManagerBody(env, { readLedger: () => readLedger(stateRoot), listPrs: async () => [], policy: () => null, post: () => null }),
          nodeRunners: () => ({}), replacedTab: () => null, inboxPass: async () => null,
          talkStore: () => null, flushSpeakers: async () => {}, staleSec: () => undefined,
          mail: () => {}, print: () => {}, setExitCode: () => {},
        };
        writeSituation(stateRoot, { now: now.toISOString(), targets: { landsPerH: 50, greensPerH: 10 }, landsLastHour, greensLastHour: 0,
          land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null,
        }, situationDir(stateRoot), { resourceLedger: join(stateRoot, 'empty-resource-ledger.jsonl') });
        await runCoordinatorTickCli({ id: 'train-manager' }, tickPorts);
        const sixPerHour = JSON.parse(readFileSync(join(agentHome(stateRoot, 'train-manager'), 'last-tick.json'), 'utf8')) as Record<string, unknown>;
        const observed = { kpi: sixPerHour.kpi, kpiOk: sixPerHour.kpiOk, flowKpiOk: sixPerHour.flowKpiOk,
          controlKpiOk: sixPerHour.controlKpiOk, kpiLine: sixPerHour.kpiLine, controlKpiLine: sixPerHour.controlKpiLine };
        ctx.recorder.event('real-coordinator-tick', observed);
        if (sixPerHour.kpi !== 0 || sixPerHour.kpiOk !== false || sixPerHour.flowKpiOk !== false || sixPerHour.controlKpiOk !== true ||
            sixPerHour.kpiLine !== 'lands_per_hour 6 /h (target ≥ 50)' || !String(sixPerHour.controlKpiLine).startsWith('hot_file_churn_refusals 0 ')) {
          return simWorldFailure(`expected kpiOk=false, flowKpiOk=false, controlKpiOk=true, churn=0, lands_per_hour 6 /h (target ≥ 50); observed ${JSON.stringify(observed)}`,
            'real coordinator last-tick must report primary lands_per_hour 6/50 as false while control hot_file_churn_refusals is true');
        }
        // Fresh state: an earlier body false is deliberately not carried into the unknown case.
        const unknownRoot = join(ctx.universeRoot, 'real-coordinator-unmeasured');
        const unknownPorts = { ...tickPorts, stateRoot: unknownRoot,
          agentPorts: async (card: Parameters<CoordinatorTickPorts['agentPorts']>[0]) => ({ memory: fileAgentMemory(unknownRoot, card.id, card.supervisor), llm: null,
            post: () => null, beat: () => {}, close: () => {} }),
          loadBody: async (_id: string, env: Parameters<CoordinatorTickPorts['loadBody']>[1]) => createTrainManagerBody(env, { readLedger: () => [], listPrs: async () => [], policy: () => null, post: () => null }),
        };
        await runCoordinatorTickCli({ id: 'train-manager' }, unknownPorts);
        const noMeasure = JSON.parse(readFileSync(join(agentHome(unknownRoot, 'train-manager'), 'last-tick.json'), 'utf8')) as Record<string, unknown>;
        const unknown = { kpiOk: noMeasure.kpiOk, flowKpiOk: noMeasure.flowKpiOk, controlKpiOk: noMeasure.controlKpiOk, kpiLine: noMeasure.kpiLine };
        ctx.recorder.event('real-coordinator-tick-unmeasured', unknown);
        if (noMeasure.kpiOk !== null || noMeasure.flowKpiOk !== null || noMeasure.controlKpiOk !== true ||
            !String(noMeasure.kpiLine).includes('flow unmeasured')) {
          return simWorldFailure(`expected kpiOk=null, flowKpiOk=null, controlKpiOk=true, flow unmeasured; observed ${JSON.stringify(unknown)}`,
            'real coordinator last-tick must report a primary with no measure as null, not as a passing control KPI');
        }
      }

      const cardsRoot = join(ctx.universeRoot, 'cards');
      const agentDir = join(cardsRoot, 'sample-agent');
      const triggersDir = join(ctx.universeRoot, 'triggers');
      const stateRoot = join(ctx.universeRoot, 'state');
      const home = agentHome(stateRoot, 'sample-agent');
      mkdirSync(agentDir, { recursive: true });
      mkdirSync(triggersDir, { recursive: true });
      mkdirSync(home, { recursive: true });
      writeFileSync(join(agentDir, 'agent.yaml'), SAMPLE_AGENT_YAML);
      writeFileSync(join(agentDir, 'soul.md'), 'purpose: test\n');

      const now = new Date('2026-12-12T10:00:00.000Z');
      writeFileSync(join(home, 'primary.json'), JSON.stringify({ at: now.toISOString(), lands: 6 }));
      const flow = coordinatorKpi('sample-agent', 'SAMPLE-AGENT', stateRoot, now, cardsRoot);
      const verdict = withFlowVerdict({ kpiLine: 'hot_file_churn_refusals 0 건 (목표 ≤ 0) 충족', kpiOk: true as boolean | null }, flow) as {
        kpiOk: boolean | null;
        controlKpiOk?: boolean | null;
      };
      ctx.recorder.event('tier-primary-breach', { flow, verdict });
      if (flow?.ok !== false || flow.line !== 'lands_per_hour 6 /h (target ≥ 50)' || verdict.kpiOk !== false || verdict.controlKpiOk !== true) {
        return simWorldFailure(JSON.stringify({ flow, verdict }), 'tier: primary KPI at non-zero index must drive kpiOk=false even when control passes');
      }

      rmSync(join(home, 'primary.json'), { force: true });
      const unmeasuredFlow = coordinatorKpi('sample-agent', 'SAMPLE-AGENT', stateRoot, now, cardsRoot);
      const unmeasuredVerdict = withFlowVerdict({ kpiLine: 'hot_file_churn_refusals 0 건 (목표 ≤ 0) 충족', kpiOk: true as boolean | null }, unmeasuredFlow) as {
        kpiOk: boolean | null;
        controlKpiOk?: boolean | null;
      };
      ctx.recorder.event('tier-primary-unmeasured', { unmeasuredFlow, unmeasuredVerdict });
      if (unmeasuredFlow?.ok !== null || unmeasuredVerdict.kpiOk !== null || unmeasuredVerdict.controlKpiOk !== true) {
        return simWorldFailure(JSON.stringify({ unmeasuredFlow, unmeasuredVerdict }), 'Missing primary measurement must yield kpiOk=null, never control kpiOk=true');
      }

      return { ok: true };
    },
  },
];
