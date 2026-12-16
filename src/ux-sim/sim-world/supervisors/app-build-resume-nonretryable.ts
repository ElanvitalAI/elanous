import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { dispatchGraphContract, emptyGraphCapabilityRegistry, registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { registerAppBuildPublishApprovalProvider } from '../../../graph-runner/capability-providers/app-build-publish-approval.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-RESUME-NONRETRYABLE',
  title: 'Untrusted approval requires a trusted resume without changing other contracts',
  async run(ctx) {
    const file = new URL('../../../../plugins/elanous-app-build/graph/app-build.yaml', import.meta.url);
    const { graph, nodes } = parse(readFileSync(file, 'utf8')) as {
      graph: { id: string }; nodes: { id: string; requires?: string }[];
    };
    const approval = nodes.find(node => node.requires === 'app-build.publish-approval@1');
    const publish = nodes.find(node => node.requires === 'source-build.publish@1');
    assert.ok(approval && publish);
    const registry = registerAppBuildPublishApprovalProvider(emptyGraphCapabilityRegistry());
    const result = await dispatchGraphContract('app-build.publish-approval@1', {
      graphId: graph.id, runId: 'run-a', nodeId: approval.id,
      input: { action: 'start', appSlug: 'owner-slot', requireOwner: 'owner-a' }, outputs: {},
    }, registry);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^APP_BUILD_APPROVAL_PRESENTATION_RETRYABLE: Trusted resume required:/);
    assert.doesNotMatch(result.error ?? '', /contract-exhausted/);
    let other = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
      id: 'source-build.publish@1', input: { type: 'object' }, output: { type: 'object' },
    });
    other = registerGraphCapabilityProviderDeclaration(other, { id: 'other', provides: ['source-build.publish@1'],
      tier: 'free', invoke: async () => ({ ok: false, outcome: 'failed', error: 'OTHER_FAILURE' }) });
    const edge = await dispatchGraphContract('source-build.publish@1', {
      graphId: graph.id, runId: 'run-a', nodeId: publish.id, input: {}, outputs: {},
    }, other);
    assert.equal(edge.error, 'contract-exhausted');
    ctx.recorder.event('app-build-resume-nonretryable', { approval: result.error, other: edge.error });
    return { ok: true };
  },
}];
