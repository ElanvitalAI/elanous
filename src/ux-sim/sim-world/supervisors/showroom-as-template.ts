// SIM-WORLD supervisors · SHOWROOM-AS-TEMPLATE (0.4.9 P2):
// Verifies showroom template lowering (branches -> join -> cap:llm-judge, 0 new kinds),
// consensus parity across aggregators, and 0 runtime path through nodes/showroom.ts across seeds 1-5.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  SHOWROOM_TEMPLATE_ALLOWED_NODE_KINDS,
  executeShowroomTemplate,
  loadShowroomTemplateManifest,
  lowerShowroomToTemplateGraph,
  type ShowroomNodeOutput,
} from '../../../workflow-runtime/showroom-template.js';
import type { NodeExecContext, ShowroomNode, WorkflowDeps } from '../../../workflow-runtime/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runShowroomAsTemplate(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const manifest = loadShowroomTemplateManifest();
  if (manifest.id !== 'showroom-consensus') return fail('manifest-id-mismatch', manifest.id);

  const node: ShowroomNode = {
    id: `showroom-s${ctx.seed}`,
    showroom: {
      lanes: [
        { role: 'plan', model: 'm1', prompt: 'plan:$arguments' },
        { role: 'build', model: 'm2', prompt: 'build:$arguments' },
        { role: 'review', model: 'm3', prompt: 'review:$arguments' },
      ],
      aggregator: 'majority',
      mode: 'parallel',
    },
  } as ShowroomNode;

  const lowered = lowerShowroomToTemplateGraph(node);
  const badKind = lowered.graph.nodes.find((n) => !(SHOWROOM_TEMPLATE_ALLOWED_NODE_KINDS as readonly string[]).includes(n.kind));
  if (badKind) return fail('unexpected-new-kind', badKind);
  if (lowered.judgeRecipe !== 'cap:llm-judge') return fail('missing-llm-judge-cap', lowered.judgeRecipe);

  const deps = {
    callLLM: async (input: { prompt: string; model?: string }) => (input.model === 'm3' ? 'hold' : `ship-${ctx.seed}`),
  } as unknown as WorkflowDeps;
  const execCtx = { arguments: `seed-${ctx.seed}`, artifactsDir: ctx.universeRoot, outputs: {} } as NodeExecContext;

  const result = await executeShowroomTemplate(node, execCtx, deps);
  if (!result.ok) return fail('template-exec-failed', result.error);
  const out = result.output as ShowroomNodeOutput;
  if (out.consensus !== 'majority' || out.result !== `ship-${ctx.seed}`) {
    return fail('consensus-mismatch', out);
  }

  const nodeStepSrc = readFileSync(join(REPO, 'src/workflow-runtime/node-step.ts'), 'utf8');
  if (nodeStepSrc.includes('./nodes/showroom')) {
    return fail('legacy-showroom-path-still-wired', 'node-step.ts imports ./nodes/showroom');
  }

  ctx.recorder.event('sim:showroom-as-template', {
    seed: ctx.seed,
    engine: ctx.engine,
    templateId: lowered.templateId,
    consensus: out.consensus,
    result: out.result,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SHOWROOM-AS-TEMPLATE',
    title: 'SHOWROOM-AS-TEMPLATE lowers showroom consensus to branches->join->cap:llm-judge with 0 new kinds and 0 nodes/showroom runtime path',
    run: runShowroomAsTemplate,
  },
];
