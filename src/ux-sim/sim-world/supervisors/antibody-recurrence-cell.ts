import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readCases } from '../../../kit/case-ledger/index.js';
import { designAntibody, writeAntibodyGoals, type AntibodyPolicy, type TreatmentCase } from '../../../kit/immune/b-cell.js';
import {
  convergeEvents,
  ensureAntibodyRepairCell,
  loadMemoryPolicy,
  readMemory,
  readQueueTreatmentEvents,
  recall,
  recordMemory,
  reinforce,
  rememberTreatment,
} from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { signatureKey, type AntigenSignature } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { universeRoot: stateRoot, recorder, seed } = ctx;
  const pr = 19000 + seed;
  const queueFile = join(stateRoot, 'lane.queue');
  const trainLedger = join(stateRoot, 'train.jsonl');
  const start = Date.parse('2026-12-19T10:00:00.000Z');
  const signature: AntigenSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) };
  const treatment = { action: 'requeue', target: String(pr), undo: 'drop-row' };
  const simReplaySha = 'a'.repeat(40);
  const memoryPolicy = loadMemoryPolicy();
  const antibodyPolicy = parse(readFileSync(join(REPO_ROOT, 'graphs/policies/immune-antibody.yaml'), 'utf8')) as AntibodyPolicy;

  const gradeAt = (nowMs: number) => {
    const result = recall(signature, readMemory(stateRoot), memoryPolicy, nowMs);
    return result.kind === 'hit' ? result.row.body.grade : result.kind;
  };

  // Seed proven T-memory so recall hits without LLM calls.
  for (let i = 1; i <= 16; i++) {
    recordMemory(
      rememberTreatment(
        { signature, treatment, reason: 'verified recovery', simReplaySha },
        { at: new Date(start - i * 1000).toISOString(), eventId: `seed-${i}`, result: 'success' },
      ),
      stateRoot,
    );
  }

  const alerts: Array<{ key: string; owner: string; body: string }> = [];
  const injectDetection = (atMs: number) =>
    writeFileSync(
      trainLedger,
      `${JSON.stringify({
        at: new Date(atMs).toISOString(),
        event: 'train.serve-done',
        cars: [pr],
        requeued: [pr],
        landed: [],
        refused: [],
        culprits: [],
        meta: { antigenId: 'queue.car-left-queue' },
      })}\n`,
    );

  const patrol = (atMs: number) => {
    const res = runQueueImmunePatrol({
      stateRoot,
      queueFile,
      trainLedger,
      now: new Date(atMs),
      by: 'GUARDIAN',
      supervisor: 'OP',
      verifyReplay: sha => sha === simReplaySha,
      alert: (key, owner, body) => {
        alerts.push({ key, owner, body });
        return alerts.length;
      },
    });
    for (const row of convergeEvents(readQueueTreatmentEvents(stateRoot), readMemory(stateRoot))) {
      recordMemory(row, stateRoot);
    }
    return res;
  };

  // 1. Live detection-to-treatment path across 3 repeated detections of the same antigen.
  const detectionTimes: number[] = [];
  const mttrSamples: number[] = [];
  for (let i = 0; i < 3; i++) {
    const detectAt = start + i * 3600_000;
    const treatAt = detectAt + 500;
    detectionTimes.push(detectAt);
    writeFileSync(queueFile, '');
    injectDetection(detectAt);
    const firstPass = patrol(treatAt);
    const duplicatePass = patrol(treatAt + 10);
    if (firstPass.recovered[0] !== pr || duplicatePass.recovered.length !== 0) {
      return simWorldFailure(`Expected single recovery on detection ${i + 1}, got ${JSON.stringify({ firstPass, duplicatePass })}`);
    }
    mttrSamples.push(treatAt - detectAt);
  }

  const cases = readCases(stateRoot, 'immune-queue');
  const successCases = cases.filter(c => c.meta.outcome === 'success');
  if (
    successCases.length !== 3 ||
    successCases.some(c => c.meta.memory !== 'hit' || c.meta.llmCalls !== 0 || typeof c.meta.detectedAt !== 'string' || c.meta.mttrMs !== 500)
  ) {
    return simWorldFailure(`Expected 3 zero-LLM memory-hit treatment cases with MTTR 500ms, got ${JSON.stringify(successCases)}`);
  }

  // 2. Repeated detections create exactly one structural-repair cell with GUARDIAN as liaison and no owner.
  const treatmentEvents = readQueueTreatmentEvents(stateRoot).filter(e => e.outcome === 'success');
  const cases7d: TreatmentCase[] = treatmentEvents.map((e, idx) => ({
    eventId: e.eventId ?? `evt-${idx}`,
    signature: e.signature,
    at: e.at,
    evidence: `requeue receipt ${idx + 1}`,
  }));
  const antibodyNow = new Date(start + 3 * 3600_000).toISOString();
  const decision = designAntibody({
    signature,
    why: 'Repeated queue recovery for car-left-queue',
    cases7d,
    bMemory: [],
    now: antibodyNow,
    policy: antibodyPolicy,
  });

  const cells = new Map<string, Record<string, unknown>>();
  const board = {
    has: (id: string) => cells.has(id),
    add: (cell: Record<string, unknown>) => {
      if (cells.has(String(cell.id))) throw new Error('duplicate repair cell');
      cells.set(String(cell.id), cell);
    },
  };
  const goalsPath = join(stateRoot, 'antibody-goals.json');
  writeAntibodyGoals(decision.goals, goalsPath, (file, data) => writeFileSync(file, data), decision.repairCell, board);
  await Promise.all([
    Promise.resolve(ensureAntibodyRepairCell(decision.repairCell!, board)),
    Promise.resolve(ensureAntibodyRepairCell(decision.repairCell!, board)),
  ]);

  // Interrupted write mid-commit must still converge to 1 repair cell on retry.
  const interruptedCells = new Map<string, Record<string, unknown>>();
  let interruptOnce = true;
  const interruptedBoard = {
    has: (id: string) => interruptedCells.has(id),
    add: (cell: Record<string, unknown>) => {
      interruptedCells.set(String(cell.id), cell);
      if (interruptOnce) {
        interruptOnce = false;
        throw new Error('simulated cut after commit');
      }
    },
  };
  try {
    ensureAntibodyRepairCell(decision.repairCell!, interruptedBoard);
  } catch {
    // Retried below after simulated mid-flight cut.
  }
  ensureAntibodyRepairCell(decision.repairCell!, interruptedBoard);

  const cell = [...cells.values()][0];
  const goalsJson = JSON.parse(readFileSync(goalsPath, 'utf8')) as unknown[];
  const repairCellOk =
    decision.goals.length === 1 &&
    decision.events.length === 1 &&
    cells.size === 1 &&
    goalsJson.length === 1 &&
    interruptedCells.size === 1 &&
    cell?.title === '항체 = 구조 수리 칸 자동' &&
    typeof cell.body === 'string' &&
    cell.body.includes('liaison-map organ: GUARDIAN') &&
    !('owner' in cell);
  if (!repairCellOk) {
    return simWorldFailure(`Repair cell contract failed: cells=${cells.size}, cell=${JSON.stringify(cell)}`);
  }

  // 3. E1: Treatment failure escalates to OP & over-treatment storm is blocked by Treg.
  const stormStart = start + 28 * 3600_000;
  writeFileSync(queueFile, '');
  injectDetection(stormStart);
  mkdirSync(`${queueFile}.intake`);
  for (let i = 1; i <= 3; i++) {
    const at = stormStart + i * 10;
    const failedAttempt = patrol(at);
    if (failedAttempt.refused[0]?.reason !== 'requeue-unverified') {
      return simWorldFailure(`Expected requeue-unverified on failure ${i}, got ${JSON.stringify(failedAttempt)}`);
    }
    const heldAttempt = patrol(at + 1);
    if (heldAttempt.refused[0]?.reason !== 'memory-not-auto') {
      return simWorldFailure(`Expected memory-not-auto after failure ${i}, got ${JSON.stringify(heldAttempt)}`);
    }
    recordMemory(
      reinforce(signatureKey(signature), { at: new Date(at + 2).toISOString(), eventId: `elsewhere-${i}`, result: 'success' }, treatment),
      stateRoot,
    );
  }
  rmdirSync(`${queueFile}.intake`);
  const stormBlocked = patrol(stormStart + 40);
  const allCases = readCases(stateRoot, 'immune-queue');
  const failureEscalations = allCases.filter(c => c.meta.kind === 'failure-signature' && c.owner === 'OP');
  const tregStops = allCases.filter(c => c.meta.reason === 'repeat-limit');
  const tregSignal = tregStops[0]?.meta.signal as { kind?: string; owner?: string } | undefined;
  if (
    stormBlocked.refused[0]?.reason !== 'repeat-limit' ||
    tregStops.length !== 1 ||
    tregSignal?.kind !== 'immune-storm' ||
    failureEscalations.length !== 1 ||
    alerts[0]?.owner !== 'OP' ||
    alerts[1]?.owner !== tregSignal.owner
  ) {
    return simWorldFailure(`Expected OP escalation and Treg storm block, got ${JSON.stringify({ stormBlocked, alerts, tregSignal })}`);
  }

  // 4. E1: 2x false positives demote memory from auto to signal-only.
  const fpStart = stormStart + 25 * 3600_000;
  for (const i of [1, 2]) {
    recordMemory(
      reinforce(signatureKey(signature), { at: new Date(fpStart + i).toISOString(), eventId: `fp-${i}`, result: 'false-positive' }, treatment),
      stateRoot,
    );
  }
  writeFileSync(queueFile, '');
  injectDetection(fpStart + 10);
  const demoted = patrol(fpStart + 20);
  if (gradeAt(fpStart + 20) !== 'signal-only' || demoted.refused[0]?.reason !== 'memory-not-auto' || readFileSync(queueFile, 'utf8') !== '') {
    return simWorldFailure(`Expected signal-only demotion after 2 false positives, got ${JSON.stringify({ grade: gradeAt(fpStart + 20), demoted })}`);
  }

  recorder.event('immune.antibody.recurrence-cell', {
    antigenId: signatureKey(signature),
    detectionCount: detectionTimes.length,
    detectedAt: new Date(detectionTimes[0]!).toISOString(),
    memoryHits: successCases.length,
    llmCalls: 0,
    treatmentAction: treatment.action,
    mttrMs: mttrSamples[0]!,
    repairCells: cells.size,
    liaisonMapOrgan: 'GUARDIAN',
    ownerUnset: !('owner' in cell),
    tregStops: tregStops.length,
    escalatedTo: alerts[0]?.owner,
    demotedGrade: gradeAt(fpStart + 20),
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ANTIBODY-RECURRENCE-CELL',
    title: 'Recurring antigen creates exactly one unowned repair cell',
    engines: ['graph'],
    run,
  },
];
