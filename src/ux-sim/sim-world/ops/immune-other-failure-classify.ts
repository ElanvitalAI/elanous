// IMMUNE-OTHER-FAILURE-CLASSIFY — Recognized failures leave other and reach HEAL handoff while unknown stays other
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const COHORT = [
  { line: 'write failed: ENOSPC', expectedKind: 'disk' },
  { line: 'write failed: No space left on device', expectedKind: 'disk' },
  { line: 'write failed: EDQUOT', expectedKind: 'disk' },
  { line: 'write failed: disk quota exceeded', expectedKind: 'disk' },
  { line: 'login failed: invalid_grant', expectedKind: 'brain-login' },
  { line: 'login failed: refresh_token_expired', expectedKind: 'brain-login' },
  { line: 'login failed: refresh_token_reused', expectedKind: 'brain-login' },
  { line: 'connect failed: EHOSTUNREACH', expectedKind: 'host' },
  { line: 'connect failed: ENETUNREACH', expectedKind: 'host' },
  { line: 'connect failed: No route to host', expectedKind: 'host' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-OTHER-FAILURE-CLASSIFY',
    title: 'Recognized failures leave other and reach HEAL handoff while unknown stays other',
    async run(ctx) {
      const cohortRoot = join(ctx.universeRoot, 'inbox-cohort');
      const edgeRoot = join(ctx.universeRoot, 'inbox-edges');
      mkdirSync(cohortRoot, { recursive: true });
      mkdirSync(edgeRoot, { recursive: true });

      ctx.recorder.step('cohort-intake');
      const routedRows = [];
      for (const sample of COHORT) {
        const row = await submitFailure(sample.line, { ref: 'sim-target', cls: 'synthetic', kind: 'other' }, cohortRoot, 1);
        routedRows.push({
          line: sample.line,
          expectedKind: sample.expectedKind,
          actualKind: row.kind,
          owner: row.owner,
          status: row.status,
        });
      }
      const unknownId = recordFailure('unexplained failure', { ref: 'sim-target' }, cohortRoot, 1);
      const allCohort = failures(cohortRoot);
      const unknownRow = allCohort.find((r) => r.id === unknownId);
      const otherCount = allCohort.filter((r) => r.kind === 'other').length;

      ctx.recorder.step('edge-preservations');
      const explicitId = recordFailure('ENOSPC in test fixture', { kind: 'test', ref: 'sim-test' }, edgeRoot, 1);
      const ambiguousId = recordFailure('ENOSPC and EHOSTUNREACH', { ref: 'sim-ambiguous' }, edgeRoot, 1);
      const noRefId = recordFailure('ENOSPC', {}, edgeRoot, 1);
      const genericId = recordFailure('generic timeout', { ref: 'sim-generic' }, edgeRoot, 1);
      const dedupA = recordFailure('ENOSPC', { ref: 'sim-dedup' }, edgeRoot, 1);
      const dedupB = recordFailure('ENOSPC', { ref: 'sim-dedup', kind: 'disk' }, edgeRoot, 2);
      const edgeRows = failures(edgeRoot);
      const kindOf = (id: string) => edgeRows.find((r) => r.id === id)?.kind;
      const dedupRow = edgeRows.find((r) => r.id === dedupA);

      const checks = {
        cohortTotal: allCohort.length === 11,
        cohortOtherReduced: otherCount === 1,
        allRecognizedClassifiedAndRouted: routedRows.every(
          (r) => r.actualKind === r.expectedKind && r.owner === 'HEAL' && r.status === 'routed',
        ),
        unknownPreservedAsOther: unknownRow?.kind === 'other',
        explicitKindPreserved: kindOf(explicitId) === 'test',
        ambiguousPreservedAsOther: kindOf(ambiguousId) === 'other',
        missingTargetPreservedAsOther: kindOf(noRefId) === 'other',
        genericPreservedAsOther: kindOf(genericId) === 'other',
        dedupSameRowAndCount: dedupA === dedupB && dedupRow?.kind === 'disk' && dedupRow?.count === 2,
      };

      const passed = Object.values(checks).filter(Boolean).length;
      const total = Object.keys(checks).length;
      ctx.recorder.event('immune.other-ratio', {
        total: allCohort.length,
        other: otherCount,
        beforeRatio: 1,
        afterRatio: allCohort.length ? otherCount / allCohort.length : 1,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: total,
        completed: passed,
        hints: 0,
        calls: COHORT.length + 7,
        costUsd: 0,
        timeMs: 1,
      });

      if (passed !== total) {
        return simWorldFailure(
          'IMMUNE-OTHER-FAILURE-CLASSIFY-MISMATCH',
          JSON.stringify({ checks, routedRows, otherCount, totalCohort: allCohort.length }),
        );
      }
      return { ok: true };
    },
  },
];
