// Partial evidence: the real supervisor consumes observed scenario failures and reports an exhausted correction budget.
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { consumeAppBuildSupervisorFailure } from '../../../graph-runner/app-build/supervisor-consumer.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-SELF-ACCEPTANCE-CHECKLIST',
  title: 'Supervisor preserves the scenario failure when correction limit is exceeded',
  async run(ctx) {
    // A fake observer device records distinct failures; the production supervisor makes each decision.
    const path = join(ctx.universeRoot, 'scenario-observations.json');
    writeFileSync(path, JSON.stringify(['SEED_NOT_STARTED', 'API_CONTRACT_MISMATCH', 'VISITOR_WRITE_UNAUTHORIZED']));
    const reasons = JSON.parse(readFileSync(path, 'utf8')) as string[];
    const results = reasons.map(reason => {
      const graphId = 'app-build-s2', runId = 'sim-run', nodeId = 'site-scenario-local';
      const input = { graphId, runId, verifiedOwnerId: 'owner',
        graphObservation: { graphId, runId, lastSequence: 1, truncated: false, sequenceGapObserved: false,
          outOfOrderIgnored: false, events: [{ version: 1, eventId: 'app-build-s2:sim-run:1', sequence: 1, graphId, runId, nodeId,
            attempt: 1, at: '2026-11-16T00:00:00.000Z', dryRun: false, kind: 'failed' }] },
        graphCorrection: { correctionCount: 2, maxCorrections: 2, totalVisits: 2, maxTotalVisits: 64,
          remainingSteps: 20, nodeVisits: {}, priorFailedEventIds: [], inputSha256: 'a'.repeat(64),
          catalogSnapshotDigest: 'b'.repeat(64), requiresVisitorWrite: true, nowMs: 1000, deadlineAtMs: 60000 },
        outputs: { [nodeId]: { outcome: 'failed', evidence: { attempts: [{ provider: 'fake-browser', reason }] } } } };
      return consumeAppBuildSupervisorFailure(input as unknown as InProcessHandlerContext);
    });
    ctx.recorder.event('supervisor.limit-receipts', { results });
    const expected = ['SEED_NOT_STARTED', 'API_CONTRACT_MISMATCH', 'VISITOR_WRITE_UNAUTHORIZED'].map(failureReasonCode =>
      ({ decision: 'failed', outcome: 'failed', reasonCode: 'CORRECTION_BUDGET_EXHAUSTED', failureReasonCode }));
    return JSON.stringify(results) === JSON.stringify(expected) ? { ok: true } :
      { ok: false, reason: 'Limit receipts did not retain scenario failures', diff: JSON.stringify(results) };
  },
}];
