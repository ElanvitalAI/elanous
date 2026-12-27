import { consumeAppBuildSupervisorFailure } from '../../../graph-runner/app-build/supervisor-consumer.js';
import { createRichSourceBuildWithApprovalRegistry } from '../../../graph-runner/capability-providers/app-build-rich-traversal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-APP-BUILD-SELF-ACCEPTANCE-CHECKLIST',
  title: 'Step exhaustion retains the observed scenario failure',
  async run() {
    const registry = createRichSourceBuildWithApprovalRegistry();
    if (!registry.contracts['app-build-node.file-plan@1']
      || !registry.providers.some(provider => provider.id === 'app-build-catalog-node-wrapper'))
      return { ok: false, reason: 'catalog registry', diff: 'shipped registry lacks file-plan wrapper' };
    const graphId = 'app-build-s2'; const runId = 'scene-run'; const nodeId = 'site-scenario-local';
    const result = consumeAppBuildSupervisorFailure({ graphId, runId, verifiedOwnerId: 'owner-1',
      graphObservation: { graphId, runId, lastSequence: 2, truncated: false, sequenceGapObserved: true,
        outOfOrderIgnored: false, events: [{ version: 1, eventId: 'app-build-s2:scene-run:2', sequence: 2,
          graphId, runId, nodeId, attempt: 1, at: '2026-11-16T00:00:00.000Z', dryRun: false, kind: 'failed' }] },
      graphCorrection: { correctionCount: 0, maxCorrections: 2, totalVisits: 2, maxTotalVisits: 64,
        remainingSteps: 0, nodeVisits: {}, priorFailedEventIds: [], inputSha256: 'a'.repeat(64),
        catalogSnapshotDigest: 'b'.repeat(64), requiresVisitorWrite: true, nowMs: 1000, deadlineAtMs: 60000 },
      outputs: { [nodeId]: { outcome: 'failed', error: 'contract-exhausted',
        evidence: { attempts: [{ provider: 'fake-stage', reason: 'VISITOR_WRITE_UNAUTHORIZED' }] } } } });
    if (result.decision !== 'failed' || result.reasonCode !== 'VISIT_BUDGET_EXHAUSTED'
      || result.failureReasonCode !== 'VISITOR_WRITE_UNAUTHORIZED')
      return { ok: false, reason: 'step exhaustion receipt', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
