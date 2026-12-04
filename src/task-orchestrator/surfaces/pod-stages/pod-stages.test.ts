import { describe, expect, test } from 'bun:test';
import {
  broadPodTestWarning,
  goalTouchesPwa,
  k8sLabelValue,
  memoryGi,
  parsePodGoalType,
  parsePodMemoryTier,
  parsePodPredecessor,
  podJobName,
  podPlacementKind,
  podRunLabels,
} from './admit.js';
import {
  fitPodDeadlineToGrokWithBounds,
  formatGrokRemaining,
  formatPodGrokSkippedLine,
  githubRepositoryFromUrl,
  shippedGrokExpiresAtMs,
} from './cred.js';
import { readJobPodImage } from './image.js';
import { POD_DEADLINE_AFTER_WAIT, podDeadlineWatchdogScript, podSigtermTrapScript } from './job.js';
import {
  parsePodRepairExportEvidence,
  parsePodSalvageLines,
  parsePodSourceAttemptOutcome,
  podJobFinishedTiming,
  podRowCost,
  repairPodExitCode,
} from './result-parse.js';

describe('SI-POD-STAGES-SPLIT (pod-stages/{admit,image,cred,job,result-parse})', () => {
  test('admit stage handles naming, labels, memory tiers, and placement', () => {
    expect(podJobName('Space_One/Test')).toMatch(/^si-space-one-test-[0-9a-f]{8}$/);
    expect(k8sLabelValue('---abc_123---')).toBe('abc_123');
    expect(podRunLabels({ runId: 'child-1', parentRunId: 'parent-1' })).toEqual({
      'elanous.run': 'parent-1',
      'elanous.child-run': 'child-1',
    });
    expect(parsePodPredecessor('#41900')).toBe(41900);
    expect(goalTouchesPwa('fix apps/pwa/src/page.tsx')).toBe(true);
    expect(broadPodTestWarning('run full test suite')).toContain('넓은 시험 골 경고');
    expect(parsePodMemoryTier('HIGH')).toBe('high');
    expect(podPlacementKind('standard', 'document', null)).toBe('lite');
    expect(parsePodGoalType('implement')).toBe('implement');
    expect(memoryGi('512Mi')).toBe(0.5);
  });

  test('image stage extracts container digest from the newest Job-owned Pod', () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    const obs = readJobPodImage(
      () => ({
        status: 0,
        stderr: '',
        stdout: JSON.stringify({
          items: [
            {
              metadata: {
                name: 'si-job-new',
                uid: 'pod-uid-2',
                creationTimestamp: '2026-12-02T00:05:00Z',
                ownerReferences: [{ kind: 'Job', name: 'si-job', uid: 'job-uid-1' }],
              },
              status: {
                containerStatuses: [{ name: 'child', imageID: `docker-pullable://repo@${digest}` }],
              },
            },
          ],
        }),
      }),
      'elanous-harness',
      'si-job',
      'job-uid-1',
    );
    expect(obs.podName).toBe('si-job-new');
    expect(obs.digest).toBe(digest);
    expect(obs.digestUnavailable).toBeNull();
  });

  test('cred stage formats grok expiry, fits deadlines, and binds GitHub repo slug', () => {
    expect(formatGrokRemaining(null)).toBe('알 수 없음');
    expect(formatGrokRemaining(0)).toBe('만료됨');
    expect(formatGrokRemaining(95 * 60_000)).toBe('1h35m'); // 출처: unit test fixture
    const expiry = '2026-12-02T12:00:00.000Z';
    expect(shippedGrokExpiresAtMs(JSON.stringify({ chat: { key: 'k', expires_at: expiry } }))).toBe(Date.parse(expiry));
    const fitted = fitPodDeadlineToGrokWithBounds(
      { requestedSeconds: 7200, expiresAtMs: Date.parse(expiry), nowMs: Date.parse('2026-12-02T11:00:00.000Z'), relay: false }, // 출처: unit test fixture
      900_000, // 출처: unit test fixture
      600, // 출처: unit test fixture
    );
    expect(fitted.refused).toBe(false);
    expect(formatPodGrokSkippedLine({ reason: 'missing', expiresAt: null }, 3_600_000)).toContain('구독 자격 없음'); // 출처: unit test fixture
    expect(githubRepositoryFromUrl('https://github.com/joosung80/elanous-agent.git')).toBe('joosung80/elanous-agent');
  });

  test('job stage builds trap and deadline watchdog scripts', () => {
    expect(podSigtermTrapScript()).toContain('usage-rollup.ts --since 12h --partial');
    expect(podDeadlineWatchdogScript({ deadlineSeconds: 1000, job: 'si-demo', runId: 'r1' })).toContain('ELANOUS_POD_DEADLINE_RESULT si-demo r1'); // 출처: unit test fixture
    expect(POD_DEADLINE_AFTER_WAIT).toContain('/tmp/si.deadline-result');
  });

  test('result-parse stage parses source outcomes, timing, repair evidence, salvage, and cost', () => {
    const src = parsePodSourceAttemptOutcome('ELANOUS_POD_SOURCE_VIA mirror\nELANOUS_POD_SOURCE_IO {"sourceStatus":"complete"}');
    expect(src.classification).toBe('source-complete');
    expect(src.sourceVia).toBe('mirror');

    const timing = podJobFinishedTiming({
      jobCreatedAt: '2026-12-02T00:00:00Z',
      jobCompletedAt: '2026-12-02T00:01:00Z',
      podFinishedAt: null,
      observedAt: '2026-12-02T00:02:00Z',
    });
    expect(timing.finishedAtSource).toBe('job-completion');
    expect(timing.elapsedMs).toBe(60_000);

    expect(repairPodExitCode({ state: 'complete', repairCommitOnly: true, repairArtifactReady: true })).toBe(0);
    expect(repairPodExitCode({ state: 'complete', repairCommitOnly: true, repairArtifactReady: false })).toBe(1);

    const sha = 'b'.repeat(40);
    const repairEv = parsePodRepairExportEvidence(`ELANOUS_POD_REPAIR_COMMIT 41900 ${sha} ${sha}\n__ELANOUS_POD_DONE__ rc=0`);
    expect(repairEv).toEqual({ exportExitCode: 0, podExitCode: 0, exported: true, reasonCode: 'none' });

    expect(parsePodSalvageLines(`ELANOUS_POD_SALVAGE salvage/run-1 ${sha}\nELANOUS_POD_SALVAGE main ${sha}`)).toEqual([
      { branch: 'salvage/run-1', commit: sha },
    ]);
    expect(podRowCost({ calls: 2, unknownCostCalls: 0, usdKnown: 0.42 })).toEqual({
      kind: 'known',
      usd: 0.42,
      unknownCostCalls: 0,
    });
  });
});
