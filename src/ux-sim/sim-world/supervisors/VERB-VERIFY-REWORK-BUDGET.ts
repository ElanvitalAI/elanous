// VERB-VERIFY-REWORK-BUDGET — the same verification finding survives two repairs and then exits normally as rework.
// Synthetic events through the real entry point: the production verb-verify@1 graph (graphs/units/verbs/verify.yaml)
// runs its real verify-stage.ts gate against a real incomplete handoff; only the maker loop is simulated.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { plainDraft } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { realRunBash, runGraph } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUPERVISORS-VERB-VERIFY-REWORK-BUDGET',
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
      // Event 1: the maker publishes a document that lacks the required fact.
      const draft = await plainDraft({ graphId: maker.graphId, nodeId: agent.nodeId, runId: 'maker',
        input: { ask, context }, outputs: {} }, ask, { brain: async () => {
        writeFileSync(join(workdir, 'research.notes.md'), '# Notes without the required fact');
        return { ok: true, reply: 'Draft ready' };
      } });
      if (draft.outcome !== 'done') return simWorldFailure('Maker failed to publish the incomplete document');
      const { handoff, handoff_ref } = draft.evidence as Record<string, unknown>;
      const bash = realRunBash(() => true);
      let repairs = 0;
      // Event 2: the repair loop twice reports success without adding source_count; the real gate re-checks each time.
      const run = await runGraph(join(verbs, 'verify.yaml'), {
        input: { ask, context: { ...context, handoff_in: handoff, handoff_ref }, prior: {} },
        deps: { root: join(ctx.universeRoot, 'state'), runBash: async (command, options) => {
          if (command.includes('headless-goal-loop.ts')) {
            repairs += 1;
            return { stdout: '{"outcome":"done"}\n', stderr: '', exitCode: 0 };
          }
          if (command.includes('verify-stage.ts review')) throw new Error('Incomplete work reached review');
          return bash(command, options);
        } },
      });
      const path = run.path.join('>');
      ctx.recorder.event('verify', { status: run.status, path, repairs });
      if (run.status !== 'done' || path !== 'prepare>gate>rework-loop>gate>rework-loop>gate>rework')
        return simWorldFailure(`Expected a normal rework exit after two repairs, got ${run.status} ${path}`);
      if (repairs !== 2) return simWorldFailure(`Expected exactly 2 repair rounds, got ${repairs}`);
      const terminal = JSON.parse(String(run.nodes.at(-1)?.output).trim().split('\n').at(-1)!);
      if (terminal.result !== 'rework' || !String(terminal.evidence?.['gate-log']).includes('facts missing source_count'))
        return simWorldFailure('The maker did not receive the missing source_count finding');
      return { ok: true };
    },
  },
];
