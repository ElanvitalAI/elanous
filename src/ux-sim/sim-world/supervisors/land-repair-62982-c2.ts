import { parse } from 'yaml';
import { join } from 'node:path';
import { runWorkflowViaGraphToCompletion } from '../../../graph-unify/wf-graph-native.js';
import { validateWorkflow } from '../../../workflow-runtime/schema.js';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-62982-C2',
  title: 'Empty analysis fails with the expected workflow error',
  async run(ctx) {
    const entry = listTemplateCatalog().find(item => item.id === 'find-the-cause');
    if (!entry) return simWorldFailure('find-the-cause template missing', 'template-missing');
    const validated = validateWorkflow(parse(entry.yaml));
    if (!validated.ok || !validated.workflow) return simWorldFailure('invalid workflow', 'invalid-workflow');
    for (const [label, response] of [['empty', ''], ['whitespace', ' \n\t']] as const) {
      let calls = 0;
      const result = await runWorkflowViaGraphToCompletion(
        { workflow: validated.workflow, arguments: 'Question: Why?\nPaper 1: A\nPaper 2: B\nPaper 3: C', artifactsDir: join(ctx.universeRoot, label) },
        {
          callLLM: async () => ++calls === 1 ? '{"question":"Why?","paper1":"A","paper2":"B","paper3":"C"}' : response,
          runBash: async () => { throw new Error('unexpected external command'); },
        },
      );
      ctx.recorder.event('empty-analysis', { label, calls, ok: result.ok, error: result.outputs.analyze?.error });
      if (calls !== 2 || result.ok !== false || result.outputs.analyze?.error !== 'prompt: response was empty') {
        return simWorldFailure(`${label}: incorrect empty-analysis result`, 'incorrect-empty-analysis');
      }
    }
    return { ok: true };
  },
}];
