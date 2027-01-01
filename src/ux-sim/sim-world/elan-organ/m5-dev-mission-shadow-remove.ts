// M5-DEV-MISSION-SHADOW-REMOVE — dev-mission level removes shadow mode for live execution with zero shadow policies and one live run
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { scanYamlDoc } from '../../../../scripts/ratchets/no-shadow-stage.js';
import { createClassifyFailureHandler } from '../../../graph-runner/classify-failure-handler.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { registerNextMissingOrgan } from '../../../kit/elan-organ/dev-task.js';
import { runOrganWork } from '../../../kit/elan-organ/graph.js';
import { loadOrgans, organsDir, parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { readOrganMemory, runOrganTick } from '../../../kit/elan-organ/store.js';
import { readMissingOrgans } from '../../../kit/elan-resident/contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'M5-DEV-MISSION-SHADOW-REMOVE',
  title: 'dev-mission level removes shadow mode for live execution with zero shadow policies and one live run',
  async run(ctx) {
    const dir = organsDir();
    const organRel = 'graphs/loop-agents/_organs/dev-mission/organ.yaml';
    const templateRel = 'graphs/loop-agents/_templates/dev-mission/agent.yaml';
    const organYaml = readFileSync(join(dir, 'dev-mission/organ.yaml'), 'utf8');
    const templateYaml = readFileSync(join(dir, '../_templates/dev-mission/agent.yaml'), 'utf8');
    const template = parse(templateYaml) as { levels?: { start?: string; values?: string[] } };

    // 1. Zero shadow policies on dev-mission organ + template, and shadow lint/parser refusal.
    const organShadowFindings = scanYamlDoc(parse(organYaml), organRel);
    const templateShadowFindings = scanYamlDoc(template, templateRel);
    const shadowRefusal = parseOrganSpec(organYaml.replace('level: live', 'level: shadow'));
    const loaded = loadOrgans().find(o => o.name === 'dev-mission');
    const spec = loaded?.spec ?? null;
    if (!spec || loaded?.errors.length) {
      return simWorldFailure(`dev-mission organ failed to load: ${JSON.stringify(loaded?.errors ?? [])}`);
    }

    const templateLevelsOk = template.levels?.start === 'live'
      && Array.isArray(template.levels?.values)
      && template.levels.values.length === 2
      && template.levels.values[0] === 'live'
      && template.levels.values[1] === 'off';
    const shadowPolicies = organShadowFindings.length
      + templateShadowFindings.length
      + (spec.level === 'shadow' ? 1 : 0)
      + (template.levels?.values?.includes('shadow') ? 1 : 0)
      + (template.levels?.start === 'shadow' ? 1 : 0);
    const shadowLintRefused = shadowRefusal.spec === null
      && shadowRefusal.errors.includes('level: dev-mission requires live or off');

    // 2. Drive the real tick + runOrganWork graph against ctx.universeRoot.
    const root = join(ctx.universeRoot, `mission-live-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const now = new Date('2026-12-19T12:00:00Z');
    const unitId = `part-s${ctx.seed}`;
    const facts = {
      pending: [{ id: unitId, since: now.toISOString() }],
      members: { convener: 'up', doctor: 'up' },
      hands: null,
    } as const;
    const report = { ...facts, stages: { 'slot-1': 'done' } } as const;

    const trigger = await runOrganTick(spec, root, facts, now);
    const splitLive = trigger.moves.some(m => m.kind === 'split' && m.shadow === false);

    // Edge: a tick reporting a stage completion without a running body/graph work result must not advance the slot.
    const stale = await runOrganTick(spec, root, report, now);
    const tickRefusedStageAdvance = stale.state.slots[0]?.verb === 0 && stale.state.slots[0]?.status === 'running';

    const running = stale.state.slots.find(s => s.status === 'running');
    if (!running) {
      return simWorldFailure(`expected running slot after trigger, got ${JSON.stringify(stale.state.slots)}`);
    }

    const outputs: string[] = [];
    const out = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: '' });
    const work = await runOrganWork({
      spec,
      root,
      catalog: shippedVerbCatalog().catalog,
      runId: `mission-${ctx.engine}-s${ctx.seed}-${running.id}`,
      input: { ask: 'Repair the part', context: { units: running.units } },
      now: () => now,
      supervisorUp: true,
      classify: createClassifyFailureHandler(),
      recover: async () => { throw new Error('unexpected recovery'); },
      handlers: {
        'make-code-harness-say': async () => ({
          ok: true,
          outcome: 'launched',
          result: { childRunId: `child-s${ctx.seed}` },
          evidence: { method: 'sim' },
        }),
        'ta-remember': async () => {
          outputs.push(...running.units);
          return { ok: true, outcome: 'done', result: { remembered: true }, evidence: { method: 'sim' } };
        },
      },
      runBash: async command => {
        if (command.includes('verify-envelope')) {
          return out({
            outcome: 'gate',
            worktree: root,
            'changed-files': ['part.ts'],
            diff: '+part',
            'review-intent': 'sim',
            'must-fix': [],
            'gate-log': '',
          });
        }
        if (command.includes('verify-stage.ts" gate')) return out({ outcome: 'pass', passed: true, 'gate-log': 'ok' });
        if (command.includes('verify-stage.ts" review')) return out({ outcome: 'pass', verdict: 'pass', 'must-fix': [] });
        if (command.includes('verify-output')) return out({ result: { verified: true }, evidence: { method: 'sim' } });
        throw new Error(`unexpected shell step: ${command}`);
      },
    });

    const result = await runOrganTick(spec, root, { ...report, workResults: { [running.id]: work } }, now);
    const runMoves = result.moves.filter(m => m.kind === 'run');
    const memory = readOrganMemory(root, spec.id);
    const liveRuns = runMoves.length;
    const allRunsNonShadow = runMoves.length === 1 && runMoves.every(m => m.shadow === false);
    const memoryRecorded = memory.length === 1
      && memory[0]?.unitsDone.length === 1
      && memory[0]?.unitsDone[0] === unitId
      && memory[0]?.verbsRun?.make === 1
      && memory[0]?.verbsRun?.verify === 1
      && memory[0]?.verbsRun?.remember === 1;

    // 3. Edge: two consecutive generations with zero output must escalate to supervisor run-doctor.
    const supervisorCounts: number[] = [];
    const registeredCells: string[] = [];
    for (const repeated of [false, true]) {
      const start = new Date(now.getTime() + (repeated ? spec.budget.wallMin * 60_000 + 2 : 0));
      const generationFacts = { ...facts, pending: [{ id: unitId, since: start.toISOString() }] };
      await runOrganTick(spec, root, generationFacts, start);
      const idleAt = new Date(start.getTime() + spec.dissolve.idleMin * 60_000 + 1);
      const idle = await runOrganTick(spec, root, generationFacts, idleAt);
      if (idle.state.phase !== 'active' || idle.note !== null
          || !idle.moves.some(m => m.kind === 'progress-check')
          || idle.moves.some(m => ['stop', 'kill', 'dissolve'].includes(m.kind))) {
        return simWorldFailure(`expected idle progress check without stopping live work, got ${JSON.stringify(idle)}`);
      }
      const wallAt = new Date(start.getTime() + spec.budget.wallMin * 60_000 + 1);
      const end = await runOrganTick(spec, root, generationFacts, wallAt);
      if (end.note?.unitsDone.length !== 0 || end.note.reason !== `wall budget ${spec.budget.wallMin}m`) {
        return simWorldFailure(`expected 0 unitsDone on wall dissolve, got ${JSON.stringify(end.note)}`);
      }
      const gaps = readMissingOrgans(root).filter(g => g.organ === spec.supervisor.ref);
      supervisorCounts.push(gaps.length);
      if (repeated) {
        registerNextMissingOrgan(gaps, { has: () => false, add: cell => { registeredCells.push(cell.title); } });
      }
    }

    const actual = {
      level: spec.level,
      templateLevelsOk,
      shadowPolicies,
      shadowLintRefused,
      splitLive,
      tickRefusedStageAdvance,
      liveRuns,
      allRunsNonShadow,
      outputCount: outputs.length,
      outputMatchesUnit: outputs[0] === unitId,
      memoryRecorded,
      supervisorCounts,
      registeredCells,
    };
    const expected = {
      level: 'live',
      templateLevelsOk: true,
      shadowPolicies: 0,
      shadowLintRefused: true,
      splitLive: true,
      tickRefusedStageAdvance: true,
      liveRuns: 1,
      allRunsNonShadow: true,
      outputCount: 1,
      outputMatchesUnit: true,
      memoryRecorded: true,
      supervisorCounts: [0, 1],
      registeredCells: ['Restore run-doctor for organ:dev-mission'],
    };

    ctx.recorder.event('dev-mission.live', actual);
    ctx.recorder.event('simkit.metric', {
      tasks: 1,
      completed: outputs.length,
      hints: 0,
      calls: liveRuns,
      costUsd: 0,
      timeMs: 1,
    });

    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : simWorldFailure(`Expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'OPS-M5-DEV-MISSION-SHADOW-REMOVE' },
];
