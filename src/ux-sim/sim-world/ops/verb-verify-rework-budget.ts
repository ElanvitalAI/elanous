import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { plainDraft } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { realRunBash, runGraph } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-VERIFY-REWORK-BUDGET',
  title: 'Repeated verification feedback returns to the maker after two repairs',
  async run(ctx) {
    const workdir = join(ctx.universeRoot, 'work');
    mkdirSync(workdir, { recursive: true });
    const context = { workdir, artifacts: join(ctx.universeRoot, 'artifacts') };
    const ask = 'deliver: elan-artifact@1 envelope(s) research.notes (facts: source_count) — each artifact file';
    const verbs = resolve(import.meta.dir, '../../../../graphs/units/verbs');
    const maker = parseGraphTemplateYaml(readFileSync(join(verbs, 'make-doc.yaml'), 'utf8'), 'make-doc.yaml', join(verbs, 'make-doc.yaml')).template;
    const agent = maker?.nodes.find(node => node.kind === 'agent');
    if (!maker || !agent) return simWorldFailure('Missing maker recipe');
    const draft = await plainDraft({ graphId: maker.graphId, nodeId: agent.nodeId, runId: 'maker',
      input: { ask, context }, outputs: {} }, ask, { brain: async () => {
      writeFileSync(join(workdir, 'research.notes.md'), '# Notes without the required fact');
      return { ok: true, reply: 'Draft ready' };
    } });
    if (draft.outcome !== 'done') return simWorldFailure('Maker failed to publish the incomplete document');
    const { handoff, handoff_ref } = draft.evidence as Record<string, unknown>;
    const bash = realRunBash(() => true);
    const run = await runGraph(join(verbs, 'verify.yaml'), {
      input: { ask, context: { ...context, handoff_in: handoff, handoff_ref }, prior: {} },
      deps: { root: join(ctx.universeRoot, 'state'), runBash: async (command, options) => {
        // The maker reports success without addressing the missing fact. Recheck the same publication.
        if (command.includes('headless-goal-loop.ts')) return { stdout: '{"outcome":"done"}\n', stderr: '', exitCode: 0 };
        if (command.includes('verify-stage.ts review')) throw new Error('Incomplete work reached review');
        return bash(command, options);
      } },
    });
    const path = run.path.join('>');
    ctx.recorder.event('verify', { status: run.status, path });
    if (run.status !== 'done' || path !== 'prepare>gate>rework-loop>gate>rework-loop>gate>rework')
      return simWorldFailure(`Expected normal rework after two repairs, got ${run.status} ${path}`);
    const terminal = JSON.parse(String(run.nodes.at(-1)?.output).trim().split('\n').at(-1)!);
    if (terminal.result !== 'rework' || !terminal.evidence['gate-log'].includes('facts missing source_count'))
      return simWorldFailure('The maker did not receive the missing source_count finding');
    return { ok: true };
  },
}];
