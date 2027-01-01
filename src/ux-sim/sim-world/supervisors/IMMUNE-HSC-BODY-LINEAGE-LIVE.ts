import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import type { CaseTreatmentEvent } from '../../../kit/immune/memory-ledger.js';
import type { BodyObservation } from '../../../kit/elan-stem/bodies.js';
import {
  hscBodyLineageLedgerPath,
  hscBodyLineageStatePath,
  loadBodyPolicy,
  runBodyLineageCycle,
} from '../../../kit/elan-stem/body-lineage-live.js';
import {
  convergeEvents,
  loadMemoryPolicy,
  readMemory,
  readQueueTreatmentEvents,
  recall,
  recordMemory,
  reinforce,
  rememberTreatment,
} from '../../../kit/immune/memory-ledger.js';
import { signatureKey } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-HSC-BODY-LINEAGE-LIVE',
  title: 'Cytokine demand differentiates bodies into immune lineage, treats via zero-LLM memory, demotes on false positives, stops storms via Treg, and escalates failures to OP',
  engines: ['graph'],
  async run({ universeRoot: stateRoot, recorder, seed }) {
    const policy = loadBodyPolicy();
    const memoryPolicy = loadMemoryPolicy();
    const pr = 19000 + seed;
    const queueFile = join(stateRoot, 'lane.queue');
    const trainLedger = join(stateRoot, 'train.jsonl');
    const start = Date.parse('2026-12-23T01:00:00Z');
    const signature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) } as const;
    const treatment = { action: 'requeue', target: String(pr), undo: 'drop-row' };
    const simReplaySha = 'b'.repeat(40);

    // Seed verified T-memory so the first chaos antigen hits memory with 0 LLM calls.
    for (let i = 1; i <= 16; i++) {
      recordMemory(rememberTreatment(
        { signature, treatment, reason: 'verified recovery', simReplaySha },
        { at: new Date(start - i).toISOString(), eventId: `seed-${i}`, result: 'success' },
      ), stateRoot);
    }

    const grade = (nowMs: number) => {
      const hit = recall(signature, readMemory(stateRoot), memoryPolicy, nowMs);
      return hit.kind === 'hit' ? hit.row.body.grade : hit.kind;
    };
    const injectChaos = (atMs: number) => {
      writeFileSync(trainLedger, JSON.stringify({
        at: new Date(atMs).toISOString(),
        event: 'train.serve-done',
        cars: [pr],
        requeued: [pr],
        landed: [],
        refused: [],
        culprits: [],
        meta: { antigenId: 'queue.car-left-queue' },
      }) + '\n');
    };

    const alerts: Array<{ to: string; body: string; key: string }> = [];
    const resetCalls: Array<{ id: string; step: string }> = [];
    const baseBody = (id: string, kind: BodyObservation['kind'], patch: Partial<BodyObservation> = {}): BodyObservation => ({
      id,
      kind,
      host: policy.bodies.find(b => b.kind === kind)!.hosts[0]!,
      status: 'idle',
      reset: 'success',
      reuse_count: 1,
      contaminated: false,
      orphan_minutes: 0,
      worktree: false,
      credentials: false,
      ...patch,
    });

    // 1. C1 + U1: Chaos injection -> cytokine demand -> differentiate immune body -> zero-LLM memory hit -> requeue -> reset finished body.
    writeFileSync(queueFile, '');
    injectChaos(start);
    const liveCycle = await runBodyLineageCycle({
      stateRoot,
      policy,
      now: new Date(start + 1000),
      demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 1, zero_since: start },
      observed: [
        baseBody('hq-cap', 'capsule', { host: policy.bodies[0]!.refuse_hosts[0]! }),
        baseBody('fleet-cap', 'capsule'),
        baseBody('finished-sub', 'subagent', { status: 'finished', reset: 'none' }),
      ],
      resetStep: (body, step) => { resetCalls.push({ id: body.id, step }); },
      queuePatrol: { queueFile, trainLedger, verifyReplay: sha => sha === simReplaySha },
      alert: (to, body, key) => { alerts.push({ to, body, key }); return 1; },
    });

    const receipt = readQueueTreatmentEvents(stateRoot).find(r => r.outcome === 'success');
    const persisted = JSON.parse(readFileSync(hscBodyLineageStatePath(stateRoot), 'utf8')) as {
      bodies: BodyObservation[];
    };
    const finishedSub = persisted.bodies.find(b => b.id === 'finished-sub');
    const hqCap = persisted.bodies.find(b => b.id === 'hq-cap');
    if (
      !liveCycle.differentiated.some(d => d.id === 'fleet-cap' && d.lineage === 'immune' && d.recipe === policy.immune_recipe) ||
      liveCycle.differentiated.some(d => d.id === 'hq-cap') ||
      liveCycle.immune.recovered[0] !== pr ||
      liveCycle.immune.llmCalls !== 0 ||
      !receipt ||
      !readFileSync(queueFile, 'utf8').startsWith(`${pr}|`) ||
      finishedSub?.status !== 'idle' ||
      finishedSub?.reuse_count !== 2 ||
      resetCalls.filter(c => c.id === 'finished-sub').length !== policy.bodies.find(b => b.kind === 'subagent')!.reset.length ||
      hqCap?.status !== 'idle'
    ) {
      return simWorldFailure(`C1/U1 live differentiation + treatment failed: ${JSON.stringify({ liveCycle, receipt, finishedSub, resetCalls })}`);
    }

    recorder.event('immune.hsc-body-lineage.live', {
      antigenId: 'queue.car-left-queue',
      detectedAt: receipt.at,
      memory: grade(start + 1000),
      llmCalls: liveCycle.immune.llmCalls,
      action: receipt.treatment.action,
      mttrMs: Date.parse(receipt.at) - start,
      differentiated: liveCycle.differentiated.map(d => `${d.id}:${d.lineage}:${d.recipe}`),
    });

    // 2. E1 edge 1: Overtreatment storm -> Treg blocks and signals OP.
    const stormStart = start + 25 * 60 * 60 * 1000;
    const stormPr = 29000 + seed;
    const stormSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(stormPr) } as const;
    const stormTreatment = { action: 'requeue', target: String(stormPr), undo: 'drop-row' };
    for (let i = 1; i <= 16; i++) {
      recordMemory(rememberTreatment(
        { signature: stormSignature, treatment: stormTreatment, reason: 'verified recovery', simReplaySha },
        { at: new Date(stormStart - i).toISOString(), eventId: `storm-seed-${i}`, result: 'success' },
      ), stateRoot);
    }
    writeFileSync(trainLedger, JSON.stringify({
      at: new Date(stormStart).toISOString(),
      event: 'train.serve-done',
      cars: [stormPr],
      requeued: [stormPr],
      landed: [],
      refused: [],
      culprits: [],
      meta: { antigenId: 'queue.car-left-queue' },
    }) + '\n');
    writeFileSync(queueFile, '');
    mkdirSync(`${queueFile}.intake`);
    for (let i = 1; i <= 3; i++) {
      const at = stormStart + i * 10;
      const attempt = await runBodyLineageCycle({
        stateRoot,
        policy,
        now: new Date(at),
        demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 1, zero_since: stormStart },
        observed: [baseBody('fleet-cap', 'capsule')],
        resetStep: () => {},
        queuePatrol: { queueFile, trainLedger, verifyReplay: sha => sha === simReplaySha },
        alert: (to, body, key) => { alerts.push({ to, body, key }); return 1; },
      });
      if (attempt.immune.refused[0]?.reason !== 'requeue-unverified') {
        return simWorldFailure(`Expected failed write ${i} during storm setup, got ${JSON.stringify(attempt.immune)}`);
      }
      recordMemory(reinforce(signatureKey(stormSignature), {
        at: new Date(at + 2).toISOString(),
        eventId: `storm-rearm-${i}`,
        result: 'success',
      }, stormTreatment), stateRoot);
    }
    rmdirSync(`${queueFile}.intake`);
    const tregStopped = await runBodyLineageCycle({
      stateRoot,
      policy,
      now: new Date(stormStart + 40),
      demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 1, zero_since: stormStart },
      observed: [baseBody('fleet-cap', 'capsule')],
      resetStep: () => {},
      queuePatrol: { queueFile, trainLedger, verifyReplay: sha => sha === simReplaySha },
      alert: (to, body, key) => { alerts.push({ to, body, key }); return 1; },
    });
    const tregCases = readCases(stateRoot, 'immune-queue').filter(c => c.meta.reason === 'repeat-limit');
    if (tregStopped.immune.refused[0]?.reason !== 'repeat-limit' || tregStopped.tregStops !== 1 || tregCases.length !== 1 || readFileSync(queueFile, 'utf8') !== '') {
      return simWorldFailure(`E1 Treg storm stop failed: ${JSON.stringify({ tregStopped, tregCases })}`);
    }

    // 3. E1 edge 2: Two false positives demote memory auto -> signal-only, preventing auto-treatment.
    for (const i of [1, 2]) {
      recordMemory(reinforce(signatureKey(signature), {
        at: new Date(stormStart + 100 + i).toISOString(),
        eventId: `fp-${i}`,
        result: 'false-positive',
      }, treatment), stateRoot);
    }
    writeFileSync(queueFile, '');
    injectChaos(stormStart + 200);
    const demoted = await runBodyLineageCycle({
      stateRoot,
      policy,
      now: new Date(stormStart + 300),
      demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 1, zero_since: stormStart },
      observed: [baseBody('fleet-cap', 'capsule')],
      resetStep: () => {},
      queuePatrol: { queueFile, trainLedger, verifyReplay: sha => sha === simReplaySha },
      alert: (to, body, key) => { alerts.push({ to, body, key }); return 1; },
    });
    if (grade(stormStart + 300) !== 'signal-only' || demoted.immune.refused[0]?.reason !== 'memory-not-auto' || readFileSync(queueFile, 'utf8') !== '') {
      return simWorldFailure(`E1 false-positive demotion failed: ${JSON.stringify({ grade: grade(stormStart + 300), demoted })}`);
    }

    // 4. E1 edge 3: Reset failure (apoptosis) + idle expiry -> retired, never reused, escalated one step up to OP.
    const alertStart = alerts.length;
    const failedCycle = await runBodyLineageCycle({
      stateRoot,
      policy,
      now: new Date(stormStart + (policy.idle_zero_minutes + 1) * 60_000),
      demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: stormStart },
      observed: [
        baseBody('broken-body', 'capsule', { status: 'finished', reset: 'none' }),
        baseBody('idle-extra', 'capsule'),
      ],
      resetStep: (body, step) => {
        if (body.id === 'broken-body' && step === 'clean_worktree') throw new Error('worktree cleanup failed');
      },
      alert: (to, body, key) => { alerts.push({ to, body, key }); return 1; },
    });
    const ledgerLines = readFileSync(hscBodyLineageLedgerPath(stateRoot), 'utf8').trim().split('\n').filter(Boolean);
    const brokenAfter = failedCycle.bodies.find(b => b.id === 'broken-body');
    const newAlerts = alerts.slice(alertStart);
    if (
      !failedCycle.retired.some(r => r.id === 'broken-body' && r.reason === 'reset-failed') ||
      brokenAfter?.reset !== 'failed' ||
      !failedCycle.escalatedTo.includes('OP') ||
      !newAlerts.some(a => a.to === 'OP') ||
      ledgerLines.length < 4
    ) {
      return simWorldFailure(`E1 reset-failure escalation failed: ${JSON.stringify({ failedCycle, brokenAfter, newAlerts })}`);
    }

    // Exercise the shipped pulse's treatment-event convergence independently of the direct-cycle
    // fixtures above. A separate antigen keeps the old scene's inputs and checks unchanged.
    const pulseRoot = join(stateRoot, 'pulse-convergence');
    const pulseMemory = fileMemory(pulseRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const pulseSignature = { ...signature, target: `pulse-${seed}` };
    const pulseTreatment = { ...treatment, target: pulseSignature.target };
    const pulseEvents: CaseTreatmentEvent[] = Array.from({ length: 16 }, (_, i) => ({
      signature: pulseSignature, treatment: pulseTreatment, outcome: 'success',
      at: new Date(start + i).toISOString(), eventId: `pulse-success-${i}`, reason: 'verified recovery', simReplaySha,
    }));
    const pulse = (at: number, events: CaseTreatmentEvent[]) => runResidentPulse({
      stateRoot: pulseRoot, now: new Date(at), memory: pulseMemory, onlySub: 'fuel',
      probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [],
      refreshFuel: () => {}, supervisors: () => [], post: () => null,
      heavy: () => { throw new Error('unexpected heavy port'); }, beat: () => {}, treatmentEvents: () => events,
    });
    const pulseGrade = (at: number) => {
      const hit = recall(pulseSignature, readMemory(pulseRoot), memoryPolicy, at);
      return hit.kind === 'hit' ? hit.row.body.grade : hit.kind;
    };
    const pulseAt = start + 1000;
    const firstPulse = pulse(pulseAt, pulseEvents);
    if (firstPulse.level !== 'live' || pulseGrade(pulseAt) !== 'auto') {
      return simWorldFailure(`E1 pulse convergence expected live auto memory; observed ${JSON.stringify({ level: firstPulse.level, grade: pulseGrade(pulseAt) })}`);
    }
    const feedback: CaseTreatmentEvent[] = [1, 2].map(i => ({
      signature: pulseSignature, treatment: pulseTreatment, outcome: 'false-positive',
      at: new Date(pulseAt + i).toISOString(), eventId: `pulse-fp-${i}`,
    }));
    const secondPulse = pulse(pulseAt + 1000, [...pulseEvents, ...feedback]);
    if (secondPulse.level !== 'live' || pulseGrade(pulseAt + 1000) !== 'signal-only') {
      return simWorldFailure(`E1 pulse convergence expected live signal-only after two false positives; observed ${JSON.stringify({ level: secondPulse.level, grade: pulseGrade(pulseAt + 1000) })}`);
    }

    void convergeEvents;
    return { ok: true };
  },
}];
