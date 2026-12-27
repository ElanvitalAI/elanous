// CORE-FINDING-49736 — Resolved failure in 24h lookback does not suppress alert for new PR write failure
import { copyFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { openCase, readCases } from '../../../kit/case-ledger/index.js';
import {
  convergeEvents,
  loadMemoryPolicy,
  readMemory,
  readQueueTreatmentEvents,
  recordMemory,
  rememberTreatment,
} from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { readVaccineEvents, replayVerifier } from '../../../kit/immune/vaccine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-49736',
    title: 'Resolved failure in 24h lookback does not suppress alert for new PR write failure',
    async run(ctx) {
      const { universeRoot: stateRoot, seed, recorder } = ctx;
      const codeRoot = join(stateRoot, 'package');
      const policyDir = join(codeRoot, 'graphs', 'policies');
      mkdirSync(policyDir, { recursive: true });
      copyFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune.yaml'), join(policyDir, 'immune.yaml'));

      const doc = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8')) as {
        queue_patrol: { owner: string };
      };
      const vaccine = readVaccineEvents(policyDir).find(e => e.signature.zone === 'queue');
      if (!vaccine?.simReplaySha) return simWorldFailure('missing queue vaccine');

      const sha = vaccine.simReplaySha;
      const verify = replayVerifier(codeRoot, () => {
        throw new Error('Installed proof must not invoke git');
      });
      if (!verify(sha)) return simWorldFailure('installed proof provenance mismatch');

      const pr1 = 19100 + seed;
      const pr2 = pr1 + 100;
      const signature = { ...vaccine.signature, target: String(pr1) };
      const treatment = { ...vaccine.treatment, target: String(pr1) };
      const start = Date.parse('2026-12-21T10:00:00Z');
      const policy = loadMemoryPolicy(policyDir);
      const successes = Math.ceil(1 / (1 - policy.auto_min_success));
      for (let i = 1; i <= successes; i++) {
        recordMemory(
          rememberTreatment(
            { signature, treatment, reason: 'verified recovery', simReplaySha: sha },
            { at: new Date(start - i).toISOString(), eventId: `prior-${i}`, result: 'success' },
          ),
          stateRoot,
        );
      }

      const queueFile = join(stateRoot, 'lane.queue');
      const trainLedger = join(stateRoot, 'train.jsonl');
      const alerts: Array<{ key: string; owner: string; body: string }> = [];
      const inject = (targetPr: number, at: number) => {
        writeFileSync(queueFile, '');
        writeFileSync(
          trainLedger,
          `${JSON.stringify({
            at: new Date(at).toISOString(),
            event: 'train.serve-done',
            cars: [targetPr],
            requeued: [targetPr],
            landed: [],
            refused: [],
            culprits: [],
            meta: { antigenId: signature.antigen },
          })}\n`,
        );
      };
      const patrol = (at: number) => {
        const result = runQueueImmunePatrol({
          stateRoot,
          codeRoot,
          policyDir,
          queueFile,
          trainLedger,
          now: new Date(at),
          by: 'GUARDIAN',
          supervisor: doc.queue_patrol.owner,
          alert: (key, owner, body) => {
            alerts.push({ key, owner, body });
            return alerts.length;
          },
        });
        for (const row of convergeEvents(readQueueTreatmentEvents(stateRoot), readMemory(stateRoot))) {
          recordMemory(row, stateRoot);
        }
        return result;
      };

      // 1. PR1 had an earlier failure-signature case that gets resolved within the 24h lookback.
      const pr1IncidentId = `queue:${pr1}:${new Date(start).toISOString()}`;
      openCase(
        stateRoot,
        {
          domain: 'immune-queue',
          id: `${pr1IncidentId}:failure`,
          subject: `PR #${pr1} queue recovery failure`,
          owner: doc.queue_patrol.owner,
          slaMin: 60,
          by: 'GUARDIAN',
          why: 'Requeue readback failed',
          meta: { kind: 'failure-signature', memoryKey: 'queue:car-left-queue:unloaded', failureSignature: `${pr1IncidentId}:failure` },
        },
        new Date(start - 10),
      );
      inject(pr1, start);
      const first = patrol(start + 30);
      if (first.recovered[0] !== pr1) return simWorldFailure(`expected pr1=${pr1} recovered`);
      const resolvedPrior = readCases(stateRoot, 'immune-queue').find(c => c.id === `${pr1IncidentId}:failure`);
      if (resolvedPrior?.state !== 'resolved') return simWorldFailure('expected pr1 failure-signature case resolved');

      // 2. Within 24h, a new write failure occurs in PR2 (different PR & incident ID).
      const next = start + 100;
      const pr2FailureId = `queue:${pr2}:${new Date(next).toISOString()}:failure`;
      inject(pr2, next);
      mkdirSync(`${queueFile}.intake`);
      let failed;
      try {
        failed = patrol(next + 10);
      } finally {
        rmdirSync(`${queueFile}.intake`);
      }
      if (failed.refused[0]?.reason !== 'requeue-unverified') {
        return simWorldFailure(`expected requeue-unverified for pr2, got ${String(failed.refused[0]?.reason)}`);
      }
      if (alerts.length !== 1 || alerts[0]?.key !== pr2FailureId) {
        return simWorldFailure(`expected 1 owner alert for ${pr2FailureId}, got ${alerts.length}`);
      }
      const pr2FailureCase = readCases(stateRoot, 'immune-queue').find(c => c.id === pr2FailureId);
      if (pr2FailureCase?.meta.alertSuppressed === true) {
        return simWorldFailure('expected alertSuppressed not to be true for new PR failure');
      }

      // 3. Subsequent patrols stop with memory-not-auto and preserve duplicate suppression for the same incident ID.
      const stopped1 = patrol(next + 20);
      const stopped2 = patrol(next + 30);
      if (stopped1.refused[0]?.reason !== 'memory-not-auto' || stopped2.refused[0]?.reason !== 'memory-not-auto') {
        return simWorldFailure('expected subsequent patrols to stop with memory-not-auto');
      }
      if (alerts.length !== 1) {
        return simWorldFailure(`expected duplicate alert suppression for same incident, got ${alerts.length} alerts`);
      }

      recorder.event('immune.alert-after-recent-resolution', {
        pr1,
        pr2,
        alerts: alerts.length,
        alertKey: alerts[0]?.key,
        stoppedReasons: [stopped1.refused[0]?.reason, stopped2.refused[0]?.reason],
      });
      recorder.event('simkit.metric', {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 0,
        costUsd: 0,
        timeMs: 40,
      });
      return { ok: true };
    },
  },
];
