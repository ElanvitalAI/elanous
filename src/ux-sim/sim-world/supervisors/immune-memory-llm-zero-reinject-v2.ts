import { copyFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { openCase, readCases } from '../../../kit/case-ledger/index.js';
import { convergeEvents, loadMemoryPolicy, readMemory, readQueueTreatmentEvents, recall, recordMemory, reinforce, rememberTreatment } from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { readVaccineEvents, replayVerifier } from '../../../kit/immune/vaccine.js';
import { signatureKey } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const modes = ['success-streak', 'failed-write', 'false-positive'] as const;
const scenes: readonly SimWorldScenario[] = modes.map((mode, index): SimWorldScenario => ({
  id: index === 0 ? 'IMMUNE-MEMORY-LLM-ZERO-REINJECT-V2' : `IMMUNE-MEMORY-LLM-ZERO-REINJECT-V2-${mode.toUpperCase()}`,
  title: `Installed memory reinjection: ${mode}`,
  engines: ['graph'],
  async run(ctx) {
    const { universeRoot: stateRoot, seed, recorder } = ctx;
    const codeRoot = join(stateRoot, 'package');
    const policyDir = join(codeRoot, 'graphs', 'policies');
    mkdirSync(policyDir, { recursive: true });
    copyFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune.yaml'), join(policyDir, 'immune.yaml'));
    const doc = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8'));
    const vaccine = readVaccineEvents(policyDir).find(e => e.signature.zone === 'queue')!;
    const sha = vaccine.simReplaySha!;
    // No checkout, install record or git executable is needed for a shipped proof.
    const verify = replayVerifier(codeRoot, () => { throw new Error('Installed proof must not invoke git'); });
    if (!verify(sha) || verify('0'.repeat(40))) return simWorldFailure('Installed proof provenance mismatch');
    const pr = 19000 + seed;
    const signature = { ...vaccine.signature, target: String(pr) };
    const treatment = { ...vaccine.treatment, target: String(pr) };
    const start = Date.parse('2026-12-21T10:00:00Z');
    // A strong history must never mask the latest negative outcome.
    const policy = loadMemoryPolicy(policyDir);
    const successes = Math.ceil(1 / (1 - policy.auto_min_success));
    for (let i = 1; i <= successes; i++) recordMemory(rememberTreatment({ signature, treatment,
      reason: 'verified recovery', simReplaySha: sha }, {
      at: new Date(start - i).toISOString(), eventId: `prior-${i}`, result: 'success',
    }), stateRoot);
    const queueFile = join(stateRoot, 'lane.queue');
    const trainLedger = join(stateRoot, 'train.jsonl');
    const alerts: string[] = [];
    const inject = (at: number) => {
      writeFileSync(queueFile, '');
      writeFileSync(trainLedger, JSON.stringify({ at: new Date(at).toISOString(), event: 'train.serve-done',
        cars: [pr], requeued: [pr], landed: [], refused: [], culprits: [], meta: { antigenId: signature.antigen } }) + '\n');
    };
    const patrol = (at: number) => {
      const result = runQueueImmunePatrol({ stateRoot, codeRoot, policyDir, queueFile, trainLedger,
        now: new Date(at), by: 'GUARDIAN', supervisor: doc.queue_patrol.owner,
        alert: key => { alerts.push(key); return 1; } });
      for (const row of convergeEvents(readQueueTreatmentEvents(stateRoot), readMemory(stateRoot))) recordMemory(row, stateRoot);
      return result;
    };
    inject(start);
    const id = `queue:${pr}:${new Date(start).toISOString()}`;
    if (mode !== 'success-streak') {
      if (mode === 'failed-write') {
        mkdirSync(`${queueFile}.intake`);
        const failed = patrol(start + 10);
        rmdirSync(`${queueFile}.intake`);
        if (failed.refused[0]?.reason !== 'requeue-unverified') return simWorldFailure('Expected real write failure');
      } else {
        for (let i = 1; i <= policy.false_positive_demote; i++) recordMemory(reinforce(signatureKey(signature), {
          at: new Date(start + i).toISOString(), eventId: `feedback-${i}`, result: 'false-positive',
        }, treatment), stateRoot);
      }
      const hit = recall(signature, readMemory(stateRoot), policy, start + 20);
      const blocked = patrol(start + 20);
      const repeated = patrol(start + 30);
      const expectedGrade = mode === 'failed-write' ? 'owner-confirm' : 'signal-only';
      const events = readQueueTreatmentEvents(stateRoot);
      const failure = readCases(stateRoot, 'immune-queue').find(c => c.id === `${id}:failure`);
      const validFailure = mode !== 'failed-write' || (events.length === 1 && events[0]?.outcome === 'failure'
        && events[0]?.eventId === `${id}:failure:${new Date(start + 10).toISOString()}`
        && failure && failure.state !== 'resolved' && alerts[0] === `${id}:failure` && alerts.length === 1);
      recorder.event('immune.reinjection-blocked', { mode, blocked, repeated, grade: hit.kind === 'hit' ? hit.row.body.grade : hit.kind });
      return hit.kind === 'hit' && hit.row.body.grade === expectedGrade && validFailure
        && [blocked, repeated].every(r => !r.recovered.length && r.refused[0]?.reason === 'memory-not-auto')
        && readFileSync(queueFile, 'utf8') === '' ? { ok: true } : simWorldFailure('Negative evidence did not stop automatic replay');
    }
    // An earlier incident can remain open after later verified successes restore auto eligibility.
    openCase(stateRoot, { domain: 'immune-queue', id: `${id}:failure`, subject: 'Earlier recovery incident',
      owner: doc.queue_patrol.owner, slaMin: 60, by: 'fixture', why: 'Pending recovery verification',
      meta: { kind: 'failure-signature', memoryKey: signatureKey(signature) } }, new Date(start - successes - 1));
    const first = patrol(start + 30);
    const stable = readCases(stateRoot, 'immune-queue').find(c => c.id === `${id}:failure`);
    if (first.recovered[0] !== pr || stable?.state !== 'resolved') return simWorldFailure('Verified success did not resolve the earlier incident');
    // Reinfection on a new target hits the same proven memory without a planner.
    const next = start + 100;
    const secondPr = pr + 100;
    writeFileSync(queueFile, '');
    writeFileSync(trainLedger, JSON.stringify({ at: new Date(next).toISOString(), event: 'train.serve-done',
      cars: [secondPr], requeued: [secondPr], landed: [], refused: [], culprits: [] }) + '\n');
    const reinjected = patrol(next + 2);
    const receipts = readCases(stateRoot, 'immune-queue').filter(c => c.meta.outcome === 'success');
    const firstMttr = receipts.find(c => c.id === id)?.meta.mttrMs;
    const second = receipts.find(c => c.meta.mttrMs === 2);
    if (reinjected.recovered[0] !== secondPr || alerts.length !== 0 || firstMttr !== 30
      || second?.meta.llmCalls !== 0 || second.meta.memory !== 'hit') return simWorldFailure('Reinjection did not reduce MTTR with zero LLM calls');
    const events = readQueueTreatmentEvents(stateRoot);
    if (events.length !== 2 || new Set(events.map(e => e.eventId)).size !== 2
      || readMemory(stateRoot).filter(r => events.some(e => e.eventId === r.body.eventId)).length !== 2) {
      return simWorldFailure('Distinct successful occurrences were lost');
    }
    recorder.event('immune.reinjection', { antigenId: signature.antigen, detectedAt: new Date(next).toISOString(),
      memory: second.meta.memory, llmCalls: second.meta.llmCalls, firstMttrMs: firstMttr, reinjectMttrMs: second.meta.mttrMs });
    return { ok: true };
  },
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [...scenes, {
  id: 'GOAL-IMMUNE-MEMORY-LLM-ZERO-REINJECT-V3-PROOF',
  title: 'Success-streak reinjection and negative-evidence edges',
  engines: ['graph'],
  async run(ctx) {
    for (const scene of scenes) {
      const universeRoot = join(ctx.universeRoot, scene.id);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
