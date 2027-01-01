import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runResearchContext } from '../../../../scripts/graph-units/verbs/research.js';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { recoverRecordPath, VERB_RESEARCH_GRAPH_ID as graphId, type StuckRunReport } from '../../../graph-runner/verb-stuck-runs.js';
import { groundedSearch, resumeGrounded, seedStuckRun } from '../ops/verb-research-stuck-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RESEARCH-SWEEP-BEFORE-SEARCH-PROOF',
  title: 'Research repairs a dead owner before starting the next grounded search',
  async run({ universeRoot: root, recorder }) {
    const runId = 'orphan';
    const error = seedStuckRun(join(root, 'seed'), root, runId);
    if (error) return simWorldFailure(error, 'seed');
    const read = () => readGraphRun(graphId, runId, root);
    let beforeSearch: string | undefined;
    const output = await runResearchContext(
      { graphId, input: { ask: 'Bun release notes' } },
      { root, processStartMs: () => null, resume: resumeGrounded },
      async (topic) => {
        beforeSearch = read().status;
        return groundedSearch(topic);
      },
    );
    const orphan = read();
    recorder.event('research.sweep', { beforeSearch, status: orphan.status, grounded: output.evidence.grounded });
    if (beforeSearch !== 'done' || orphan.status !== 'done' || orphan.path.join('/') !== 'research/done') {
      return simWorldFailure(`orphan before search=${beforeSearch}, final=${orphan.status}`, 'stop and resume before search');
    }
    const node = orphan.nodes.find(n => n.nodeId === orphan.path[0] && n.ok);
    const result = typeof node?.output === 'string' ? JSON.parse(node.output) : node?.output;
    if (result?.evidence?.grounded !== true || output.outcome !== 'done' || !output.evidence.grounded) {
      return simWorldFailure('missing grounded evidence on resumed or current research', 'grounded done');
    }
    const record = JSON.parse(readFileSync(recoverRecordPath(root, graphId), 'utf8')) as StuckRunReport;
    if (!record.repair || ![record.found, record.stopped, record.resumed].every(ids => ids.join() === runId)
      || record.finalStates[runId] !== 'done' || record.failures.length || record.stuckRemains || record.stuckRemaining.length) {
      return simWorldFailure(JSON.stringify(record), 'record one repair and zero stuck runs');
    }
    return { ok: true };
  },
}];
