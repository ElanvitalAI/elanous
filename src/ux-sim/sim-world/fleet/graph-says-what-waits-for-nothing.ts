// GRAPH-SAYS-WHAT-WAITS-FOR-NOTHING — The check names each edge whose next node reads nothing from the one before.
// A wait kept on purpose carries its reason in the graph and is not named. A new graph with a wait without reason is told so before it lands.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { diffWaitBaseline, lintWaitReasonsYaml, waitKey } from '../../../graph-wizard/wait-reason-lint.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRAPH-SAYS-WHAT-WAITS-FOR-NOTHING',
    title: 'The check names each wait edge without reason, allows reasoned waits, and catches new unreasoned waits before landing',
    async run(ctx) {
      ctx.readProduct('src/graph-wizard/wait-reason-lint.ts');
      ctx.readProduct('src/graph-runner/graph-cli.ts');
      ctx.readProduct('graphs/_schema/graph.v2.schema.yaml');
      const baselineRaw = JSON.parse(ctx.readProduct('graphs/policies/wait-reason-baseline.json')) as { waits?: unknown };
      if (!Array.isArray(baselineRaw.waits) || !baselineRaw.waits.every((v): v is string => typeof v === 'string')) {
        return simWorldFailure('wait-reason baseline malformed', 'expected { waits: string[] }');
      }

      const graphId = `wait-scene-${ctx.seed}`;
      const graphPath = join(ctx.universeRoot, `${graphId}.yaml`);
      const unreasoned = [
        'apiVersion: elanous.dev/graph/v2',
        `graph: { id: ${graphId}, version: 1.0.0, layer: flow, purpose: verify wait-reason check }`,
        'entry: a',
        'terminal: [done]',
        'nodes:',
        '  - { id: a, type: gate, contract: { inputs: [ask], tools: read-only, outputs: [doc] } }',
        '  - { id: b, type: gate, contract: { inputs: [other], tools: read-only, outputs: [b_out] }, with: { prior: "$a.doc" } }',
        '  - { id: c, type: gate, contract: { inputs: [unrelated], tools: read-only, outputs: [c_out] } }',
        '  - { id: d, type: gate, contract: { inputs: [separate], tools: read-only, outputs: [d_out] } }',
        '  - { id: done, type: gate }',
        'edges:',
        '  - { from: a, to: b }',
        '  - { from: b, to: c }',
        "  - { from: c, to: d, reason: 'd intentionally waits for c side effect' }",
        '  - { from: d, to: done }',
        '',
      ].join('\n');
      writeFileSync(graphPath, unreasoned);

      const rejected = await simCli(['graph', 'lint', graphPath, '--json'], {
        allowPaths: [['graph', 'lint']], stateRoot: ctx.universeRoot, cwd: ctx.universeRoot,
      });
      if (rejected.exitCode !== 1) {
        return simWorldFailure(`graph lint exited ${rejected.exitCode} for unreasoned wait`, 'expected exit 1');
      }
      const parsedRejected = JSON.parse(rejected.stdout) as { errors?: Array<{ code?: string; nodeId?: string }> };
      const errors = parsedRejected.errors ?? [];
      const namedEdge = errors[0]?.nodeId;
      if (errors.length !== 1 || errors[0]?.code !== 'wait-without-reason' || namedEdge !== 'b → c') {
        return simWorldFailure(`unexpected lint errors: ${JSON.stringify(errors)}`, 'expected single wait-without-reason on b → c');
      }

      const baselineAdded = diffWaitBaseline(lintWaitReasonsYaml(unreasoned, graphPath), baselineRaw.waits).added.map(waitKey);
      if (baselineAdded.length !== 1 || baselineAdded[0] !== `${graphId}: b -> c`) {
        return simWorldFailure(`baseline diff mismatch: ${JSON.stringify(baselineAdded)}`, `expected [${graphId}: b -> c]`);
      }

      const reasoned = unreasoned.replace(
        '  - { from: b, to: c }',
        "  - { from: b, to: c, reason: 'c waits for b side effect before continuing' }",
      );
      writeFileSync(graphPath, reasoned);

      const lowered = lowerGraphV2(reasoned, { label: graphPath });
      if (lowered.errors.length > 0) {
        return simWorldFailure(`lowerGraphV2 rejected edge reason: ${JSON.stringify(lowered.errors)}`, 'expected lowerGraphV2 errors []');
      }
      const accepted = await simCli(['graph', 'lint', graphPath, '--json'], {
        allowPaths: [['graph', 'lint']], stateRoot: ctx.universeRoot, cwd: ctx.universeRoot,
      });
      if (accepted.exitCode !== 0) {
        return simWorldFailure(`graph lint exited ${accepted.exitCode} after reason added: ${accepted.stderr}`, 'expected exit 0');
      }
      const parsedAccepted = JSON.parse(accepted.stdout) as { errors?: unknown[] };
      if ((parsedAccepted.errors ?? []).length !== 0) {
        return simWorldFailure(`unexpected lint errors after reason: ${JSON.stringify(parsedAccepted.errors)}`, 'expected []');
      }
      if (diffWaitBaseline(lintWaitReasonsYaml(reasoned, graphPath), baselineRaw.waits).added.length !== 0) {
        return simWorldFailure('baseline diff still flagged reasoned wait', 'expected []');
      }

      ctx.recorder.event('wait.reason.lint', {
        unreasonedExit: rejected.exitCode,
        unreasonedEdge: errors[0].nodeId,
        reasonedExit: accepted.exitCode,
        baselineAdded: baselineAdded[0],
      });
      return { ok: true };
    },
  },
];
