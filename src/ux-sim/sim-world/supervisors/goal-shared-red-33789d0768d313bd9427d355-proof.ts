// GOAL-SHARED-RED-33789D0768D313BD9427D355-PROOF — Approval resumes release through publish, docs, verify and dev bump.
// The graph runner is real; runBash is the fake outside-device boundary.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { decideGraphApproval, runGraph, type GraphRunState } from '../../../../src/graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type GraphContext = { nodeId: string; runId: string; input: Record<string, unknown> };
const GRAPH = resolve(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
const RELEASE = '9.9.9';
const NEXT_DEV = '9.9.10-dev.0';
const APPROVAL_NODE = 'approve-publish';
const UNRELATED_PR = 99123;

type FakeResult = { exitCode: number; stdout: string; stderr: string };
const fakeResults: Readonly<Record<string, FakeResult>> = {
  'gate-cutover-switch': { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy' }), stderr: '' },
  'auto-approve': { exitCode: 1, stdout: JSON.stringify({ outcome: 'fail', verdict: 'fail', summary: 'approval required' }), stderr: '' },
  'docs-land': { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: `docs landed and deployed ${RELEASE}` }), stderr: '' },
  'version-dev-bump': { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', kind: 'dev-bump', version: NEXT_DEV, commit: 'c'.repeat(40), pr: 99124 }), stderr: '' },
  'verify': { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', notesPage: 'ok' }), stderr: '' },
  'desktop-win-sign': { exitCode: 0, stdout: JSON.stringify({ outcome: 'partial', verdict: 'pass' }), stderr: '' },
};

function contextFrom(env: NodeJS.ProcessEnv | undefined): GraphContext {
  const path = env?.ELANOUS_GRAPH_CONTEXT;
  if (!path) throw new Error('release graph did not provide its context file');
  return JSON.parse(readFileSync(path, 'utf8')) as GraphContext;
}
function outputFor(nodeId: string): FakeResult {
  return fakeResults[nodeId] ?? { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', nodeId }), stderr: '' };
}
function nodeRecord(state: GraphRunState, nodeId: string): Record<string, unknown> | undefined {
  const record = state.nodes.find((node) => node.nodeId === nodeId);
  if (!record) return undefined;
  try { return JSON.parse(String(record.output ?? '{}')) as Record<string, unknown>; }
  catch { return undefined; }
}

const approvalResumeScenario: SimWorldScenario = {
  id: 'GOAL-SHARED-RED-33789D0768D313BD9427D355-PROOF',
  title: 'Approval resumes release through publish, docs land, verify and dev bump',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'release-approval-resume');
    const seen: string[] = [];
    const runBash = async (_body: string, options: { env?: NodeJS.ProcessEnv }) => {
      const context = contextFrom(options.env);
      seen.push(context.nodeId);
      return outputFor(context.nodeId);
    };
    const input = { version: RELEASE, previousVersion: '9.9.8', branchCut: true, unrelatedPr: UNRELATED_PR };
    const first = await runGraph(GRAPH, { runId: `approval-resume-${ctx.engine}`, input, deps: { root, runBash } });
    if (first.status !== 'awaiting-approval' || first.pending?.nodeId !== APPROVAL_NODE) {
      ctx.recorder.event('approval.unexpected', { status: first.status, pending: first.pending?.nodeId ?? 'none', reason: first.reason ?? 'none', path: first.path.join('>'), nodes: first.nodes.map((node) => node.nodeId) });
      return simWorldFailure(`approval did not pause at publish: ${first.status}/${first.pending?.nodeId ?? 'none'} (${first.reason ?? 'no reason'})`);
    }
    ctx.recorder.event('approval.paused', { node: first.pending.nodeId, unrelatedPr: UNRELATED_PR });
    decideGraphApproval(first.graphId, first.runId, 'approved', 'fake-operator', root);
    const resumed = await runGraph(GRAPH, { resumeRunId: first.runId, deps: { root, runBash } });
    const postPublish = resumed.fanOuts?.['traffic-npm-published:ok'];
    const branchRecord = (nodeId: string) => {
      const raw = postPublish?.branches[nodeId]?.output;
      try { return typeof raw === 'string' ? JSON.parse(raw) as Record<string, unknown> : undefined; }
      catch { return undefined; }
    };
    const docs = branchRecord('docs-land');
    const verify = nodeRecord(resumed, 'verify');
    const bump = branchRecord('version-dev-bump');
    const graph = parse(readFileSync(GRAPH, 'utf8')) as { edges: Array<{ from: string; map?: { ok?: string } }> };
    const publish = graph.edges.find((edge) => edge.from === APPROVAL_NODE)?.map?.ok;
    const publishCount = publish ? resumed.path.filter((nodeId) => nodeId === publish).length : 0;
    const checks = {
      approvalResumed: resumed.runId === first.runId && resumed.status === 'done' && resumed.path.includes(APPROVAL_NODE),
      published: publish === 'publish' && publishCount === 1 && resumed.path.includes('npm-publish'),
      docsLanded: docs?.outcome === 'ok' && docs.summary === `docs landed and deployed ${RELEASE}`,
      verified: verify?.outcome === 'ok' && verify.notesPage === 'ok',
      devBumped: bump?.outcome === 'ok' && bump.version === NEXT_DEV,
      unrelatedPrPinned: (resumed.input as { unrelatedPr?: unknown }).unrelatedPr === UNRELATED_PR,
    };
    ctx.recorder.event('approval.resume.result', { ...checks, publishCount, seen });
    for (const [name, passed] of Object.entries(checks)) if (!passed) return simWorldFailure(`${name} check failed`);
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  approvalResumeScenario,
  { ...approvalResumeScenario, id: 'GOAL-LAND-REPAIR-65618-PROOF' },
];
