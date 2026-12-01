// PLUGIN-WF-MISSIONS-TO-IR (0.4.3 P2) —
//   - plugin-workflows & plugin-missions lowered to canonical Graph IR executed via `runGraph`
//   - both legacy standalone execution paths retired (0 legacy loop calls)
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MissionRegistry, PLUGIN_MISSIONS_IR_LOWERED } from '../../plugin-missions/registry.js';
import type { MissionDefinition, MissionState } from '../../plugin-missions/types.js';
import { PLUGIN_WORKFLOWS_IR_LOWERED, WorkflowRunner } from '../../plugin-workflows/runner.js';
import type { SkillWorkflow } from '../../plugin-workflows/types.js';
import {
  lowerPluginMissionToGraphYaml,
  lowerPluginWorkflowToGraphYaml,
  runPluginMissionTickViaGraph,
  runPluginWorkflowViaGraph,
} from './graph-ir-unit.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('PLUGIN-WF-MISSIONS-TO-IR', () => {
  test('plugin workflow specimen lowers to IR and produces identical output, handoff, retry, and skip via runGraph', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-wf-ir-test-'));
    temps.push(dir);
    const wf: SkillWorkflow = {
      id: 'digest-flow',
      name: 'Digest Flow',
      steps: [
        { kind: 'tool', id: 'fetch-doc', args: { url: 'https://example.test' }, handoff: { outputPath: 'fetched.md', passToNext: ['sourceText'] } },
        { kind: 'agent', id: 'flaky-summarizer', onError: 'retry', maxRetries: 1 }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        { kind: 'skill', id: 'optional-tagger', onError: 'skip' },
      ],
    };

    const irYaml = lowerPluginWorkflowToGraphYaml(wf);
    expect(irYaml).toContain('graph_id: plugin-wf.digest-flow');
    expect(irYaml).toContain('handler:wf-step-0');
    expect(irYaml).toContain('handler:wf-step-2');

    let flakyAttempts = 0;
    const seenArgs: Record<string, unknown>[] = [];
    const dispatchers = {
      tool: async (_s: unknown, args: Record<string, unknown>) => { seenArgs.push(args); return 'FETCHED_BODY'; },
      agent: async (_s: unknown, args: Record<string, unknown>) => {
        seenArgs.push(args);
        flakyAttempts += 1;
        if (flakyAttempts === 1) throw new Error('transient');
        return `SUMMARY:${String(args.sourceText ?? '')}`;
      },
      skill: async () => { throw new Error('optional-tagger-down'); },
      askUser: async () => 'skip',
    };

    const direct = await runPluginWorkflowViaGraph(wf, {
      workflowsRoot: dir,
      pluginId: 'demo-plugin',
      dispatchers,
      runId: 'run-direct',
    });
    expect(direct.graphRun.status).toBe('done');
    expect(direct.graphRun.path).toEqual(['step-0', 'step-1', 'step-2', 'done']);
    expect(direct.state.status).toBe('done');
    expect(direct.state.steps.map((s) => s.status)).toEqual(['done', 'done', 'skipped']);
    expect(direct.state.steps[1]!.output).toBe('SUMMARY:FETCHED_BODY');
    expect(direct.state.steps[1]!.retries).toBe(1);
    expect(existsSync(direct.state.steps[0]!.outputPath!)).toBe(true);
    expect(readFileSync(direct.state.steps[0]!.outputPath!, 'utf8')).toBe('FETCHED_BODY');

    // WorkflowRunner facade delegates directly to runGraph with identical outputs.
    flakyAttempts = 0;
    const runner = new WorkflowRunner({ workflowsRoot: dir, pluginId: 'demo-plugin', dispatchers });
    const events: string[] = [];
    runner.subscribe((e) => { events.push(e.type); });
    const viaFacade = await runner.run(wf, { runId: 'run-facade' });
    expect(viaFacade.status).toBe('done');
    expect(viaFacade.steps.map((s) => s.status)).toEqual(direct.state.steps.map((s) => s.status));
    expect(viaFacade.steps[1]!.output).toBe(direct.state.steps[1]!.output);
    expect(events[0]).toBe('run-start');
    expect(events.at(-1)).toBe('run-end');
  });

  test('plugin mission specimen lowers to IR and runs pass_only + score_improvement + maxIterations via runGraph', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-mission-ir-test-'));
    temps.push(dir);
    writeFileSync(join(dir, 'mission.md'), '# Goal: score >= 10\n', 'utf8');
    writeFileSync(join(dir, 'sandbox.md'), '# Sandbox\n', 'utf8');

    const def: MissionDefinition = {
      id: 'opt-loop',
      name: 'Optimize Loop',
      goalPath: 'mission.md',
      sandboxPath: 'sandbox.md',
      evaluator: { command: `printf '{"done":true,"score":10}'`, format: 'json' },
      keepPolicy: 'score_improvement',
      maxIterations: 3, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      autostart: true,
    };

    const irYaml = lowerPluginMissionToGraphYaml(def);
    expect(irYaml).toContain('graph_id: plugin-mission.opt-loop');
    expect(irYaml).toContain('handler:mission-eval');

    const initial: MissionState = {
      missionId: 'opt-loop',
      pluginId: 'demo-plugin',
      iteration: 0,
      status: 'running',
      startedAt: 1000, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      history: [],
    };

    // Tick 1: score 5 (running -> tick completes at terminal 'done').
    const t1 = await runPluginMissionTickViaGraph({
      def,
      pluginDir: dir,
      state: initial,
      now: 2000, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      evaluator: async () => ({ done: false, score: 5 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    });
    expect(t1.graphRun.status).toBe('done');
    expect(t1.graphRun.path).toEqual(['evaluate', 'done']);
    expect(t1.state.status).toBe('running');
    expect(t1.state.iteration).toBe(1);

    // Tick 2: score 10, done: true -> terminal 'done'.
    const t2 = await runPluginMissionTickViaGraph({
      def,
      pluginDir: dir,
      state: t1.state,
      now: 3000, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      evaluator: async () => ({ done: true, score: 10 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    });
    expect(t2.graphRun.status).toBe('done');
    expect(t2.graphRun.path).toEqual(['evaluate', 'done']);
    expect(t2.state.status).toBe('done');
    expect(t2.state.iteration).toBe(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(t2.state.history).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    // MissionRegistry facade executes real shell evaluator through runGraph.
    const reg = new MissionRegistry();
    reg.register({ pluginId: 'demo-plugin', pluginDir: dir, def });
    const stillRunning = await reg.tick(0, { now: 4000 }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(stillRunning).toEqual([]);
    expect(reg.state('opt-loop')?.status).toBe('done');
    expect(reg.state('opt-loop')?.lastResult?.score).toBe(10); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  });

  test('ratchet: legacy execution paths in plugin-workflows/runner.ts and plugin-missions/registry.ts are retired onto graph-ir-unit', () => {
    expect(PLUGIN_WORKFLOWS_IR_LOWERED).toBe(true);
    expect(PLUGIN_MISSIONS_IR_LOWERED).toBe(true);
    const repoRoot = join(import.meta.dir, '..', '..', '..');
    const wfRunner = readFileSync(join(repoRoot, 'src', 'plugin-workflows', 'runner.ts'), 'utf8');
    const missionReg = readFileSync(join(repoRoot, 'src', 'plugin-missions', 'registry.ts'), 'utf8');
    expect(wfRunner).toContain('runPluginWorkflowViaGraph');
    expect(wfRunner).not.toContain('runStepWithPolicy');
    expect(missionReg).toContain('runPluginMissionTickViaGraph');
    expect(missionReg).not.toContain('runMissionEvaluator');
  });
});
