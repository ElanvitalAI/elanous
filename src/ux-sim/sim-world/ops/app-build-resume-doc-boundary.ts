// APP-BUILD-RESUME-DOC-BOUNDARY — general resume executes nodes after a pre-approval failure;
// only a restart that begins at the approval node is refused (#38153 P2 follow-up).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { genericResumeApprovalRefusal } from '../../../graph-runner/app-build/cli-publish-approval-resume.js';
import type { GraphRunState } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const APPROVAL_CONTRACT = 'app-build.publish-approval@1';
const PRE_APPROVAL_NODE = 'materialize';
const APPROVAL_NODE = 'publish-approval';
const POST_APPROVAL_NODE = 'publish';
const RUN_ID = 'run-doc-boundary';
const GRAPH_ID = 'app-build';

/** Independent literals — not copied from the product source under test. */
const BOUNDARY_LITERALS = [
  'Pre-approval failures',
  'ARE executed by generic resume',
  'only execution of the approval node is refused',
] as const;

function graphYaml(): string {
  return [
    `graph: { id: ${GRAPH_ID} }`,
    'nodes:',
    `  - { id: ${PRE_APPROVAL_NODE}, type: capability, requires: source-build.materialize@1 }`,
    `  - { id: ${APPROVAL_NODE}, type: capability, requires: ${APPROVAL_CONTRACT} }`,
    `  - { id: ${POST_APPROVAL_NODE}, type: capability, requires: source-build.publish@1 }`,
    '',
  ].join('\n');
}

function failedRun(universeRoot: string, failedNodeId: string, snapshot: string): GraphRunState {
  const statePath = join(universeRoot, 'graph-runs', GRAPH_ID, `${RUN_ID}.json`);
  mkdirSync(join(statePath + '.graph'), { recursive: true });
  writeFileSync(join(statePath + '.graph', 'graph.yaml'), snapshot);
  return {
    graphId: GRAPH_ID,
    runId: RUN_ID,
    graphPath: join(universeRoot, 'plugins', 'app-build.yaml'),
    status: 'failed',
    statePath,
    path: ['source-reserve', failedNodeId, 'failed'],
    input: { appSlug: 'owner-slot', context: { memberId: 'owner-a' } },
    graphSnapshot: {
      graphSha: createHash('sha256').update(snapshot).digest('hex'),
      recipesSha: 'b'.repeat(64),
    },
    nodes: [{
      nodeId: failedNodeId,
      executionId: `visit-${failedNodeId}`,
      ok: false,
      exit: 1,
      executed: true,
      error: failedNodeId === APPROVAL_NODE ? 'APP_BUILD_APPROVAL_UNTRUSTED_RESUME: prior' : 'build failed',
    }],
    executed: 1,
    dryRun: false,
  } as GraphRunState;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APP-BUILD-RESUME-DOC-BOUNDARY',
    title: 'General resume executes pre-approval nodes; only the approval node is refused',
    async run(ctx) {
      const sourcePath = new URL('../../../graph-runner/app-build/cli-publish-approval-resume.ts', import.meta.url);
      const source = readFileSync(sourcePath, 'utf8');
      const missing = BOUNDARY_LITERALS.filter(line => !source.includes(line));
      if (missing.length > 0) {
        return simWorldFailure(
          `boundary wording missing: ${missing.join(' | ')}`,
          'doc boundary wording does not state that general resume executes pre-approval nodes and refuses only the approval node',
        );
      }
      const snapshot = graphYaml();
      const readSaved = (path: string) => readFileSync(path, 'utf8');
      const preApproval = genericResumeApprovalRefusal(
        failedRun(ctx.universeRoot, PRE_APPROVAL_NODE, snapshot),
        PRE_APPROVAL_NODE,
        readSaved,
      );
      const approval = genericResumeApprovalRefusal(
        failedRun(join(ctx.universeRoot, 'approval'), APPROVAL_NODE, snapshot),
        APPROVAL_NODE,
        readSaved,
      );
      const postApproval = genericResumeApprovalRefusal(
        failedRun(join(ctx.universeRoot, 'publish'), POST_APPROVAL_NODE, snapshot),
        POST_APPROVAL_NODE,
        readSaved,
      );
      const foreign = genericResumeApprovalRefusal(
        failedRun(join(ctx.universeRoot, 'foreign'), PRE_APPROVAL_NODE, 'graph: { id: other }\nnodes: []\n'),
        PRE_APPROVAL_NODE,
        readSaved,
      );
      ctx.recorder.event('resume-doc-boundary', {
        preApprovalRefused: preApproval !== undefined,
        approvalRefused: approval !== undefined,
        postApprovalRefused: postApproval !== undefined,
        foreignRefused: foreign !== undefined,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 0 });
      if (preApproval !== undefined) {
        return simWorldFailure(
          `pre-approval start refused: ${preApproval}`,
          'general resume must execute a node after a pre-approval failure',
        );
      }
      if (approval === undefined || !approval.startsWith('APP_BUILD_APPROVAL_UNTRUSTED_RESUME:')) {
        return simWorldFailure(
          `approval start not refused: ${String(approval)}`,
          'only the approval node start must be refused',
        );
      }
      if (!approval.includes(`--resume ${RUN_ID} --from ${APPROVAL_NODE}`)) {
        return simWorldFailure(
          `approval refusal missing trusted resume command: ${approval}`,
          'approval-node refusal must name the trusted resume command',
        );
      }
      if (postApproval !== undefined) {
        return simWorldFailure(
          `post-approval start refused: ${postApproval}`,
          'a restart after approval must stay on the generic path',
        );
      }
      if (foreign !== undefined) {
        return simWorldFailure(
          `graph without an approval node refused: ${foreign}`,
          'a graph with no approval node must keep the generic resume result',
        );
      }
      return { ok: true };
    },
  },
];
