// IMMUNE-MEMORY-LLM-ZERO-REINJECT — Installed immune-memory reinjection hits with zero LLM calls and reduced MTTR
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readCases } from '../../../kit/case-ledger/index.js';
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
    id: 'IMMUNE-MEMORY-LLM-ZERO-REINJECT',
    title: 'Installed immune-memory reinjection hits with zero LLM calls and reduced MTTR',
    async run(ctx) {
      const { universeRoot: stateRoot, seed, recorder } = ctx;
      const codeRoot = join(stateRoot, 'package');
      const policyDir = join(codeRoot, 'graphs', 'policies');
      mkdirSync(policyDir, { recursive: true });
      copyFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune.yaml'), join(policyDir, 'immune.yaml'));

      if (existsSync(join(codeRoot, '.git'))) {
        return simWorldFailure('installed layout must not contain .git');
      }

      const doc = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8')) as {
        queue_patrol: { owner: string };
      };
      const vaccine = readVaccineEvents(policyDir).find(e => e.signature.zone === 'queue');
      if (!vaccine?.simReplaySha) return simWorldFailure('missing queue vaccine');

      const sha = vaccine.simReplaySha;
      const verify = replayVerifier(codeRoot, () => {
        throw new Error('Installed proof must not invoke git');
      });
      if (!verify(sha) || verify('0'.repeat(40))) {
        return simWorldFailure('installed proof provenance mismatch');
      }

      const pr = 19000 + seed;
      const signature = { ...vaccine.signature, target: String(pr) };
      const treatment = { ...vaccine.treatment, target: String(pr) };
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
      const alerts: string[] = [];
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
          alert: key => {
            alerts.push(key);
            return 1;
          },
        });
        for (const row of convergeEvents(readQueueTreatmentEvents(stateRoot), readMemory(stateRoot))) {
          recordMemory(row, stateRoot);
        }
        return result;
      };

      inject(pr, start);
      const first = patrol(start + 30);
      if (first.recovered[0] !== pr) return simWorldFailure('first recovery failed');

      const next = start + 100;
      const secondPr = pr + 100;
      inject(secondPr, next);
      const reinjected = patrol(next + 2);
      if (reinjected.recovered[0] !== secondPr) return simWorldFailure('reinjection recovery failed');

      const receipts = readCases(stateRoot, 'immune-queue').filter(c => c.meta.outcome === 'success');
      const firstReceipt = receipts.find(c => c.id === `queue:${pr}:${new Date(start).toISOString()}`);
      const secondReceipt = receipts.find(c => c.id === `queue:${secondPr}:${new Date(next).toISOString()}`);
      const firstMttr = firstReceipt?.meta.mttrMs;
      const secondMttr = secondReceipt?.meta.mttrMs;

      if (alerts.length !== 0) return simWorldFailure('unexpected alert during reinjection');
      if (firstMttr !== 30) return simWorldFailure(`expected first MTTR 30, got ${String(firstMttr)}`);
      if (secondMttr !== 2) return simWorldFailure(`expected reinjection MTTR 2, got ${String(secondMttr)}`);
      if (!(secondMttr < firstMttr)) return simWorldFailure('reinjection did not reduce MTTR');
      if (secondReceipt?.meta.llmCalls !== 0) return simWorldFailure('reinjection must use 0 LLM calls');
      if (secondReceipt?.meta.memory !== 'hit') return simWorldFailure('reinjection must record memory=hit');
      if (!readFileSync(queueFile, 'utf8').includes(`${secondPr}|immune requeue:`)) {
        return simWorldFailure('queue file missing reinjected car');
      }

      recorder.event('immune.reinjection', {
        antigenId: signature.antigen,
        detectedAt: new Date(next).toISOString(),
        memory: secondReceipt.meta.memory,
        llmCalls: secondReceipt.meta.llmCalls,
        firstMttrMs: firstMttr,
        reinjectMttrMs: secondMttr,
      });
      recorder.event('simkit.metric', {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 0,
        costUsd: 0,
        timeMs: firstMttr + secondMttr,
      });
      return { ok: true };
    },
  },
];
