import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { convergeEvents, loadMemoryPolicy, readMemory, readQueueTreatmentEvents, recall, recordMemory, reinforce, rememberTreatment } from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { signatureKey } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-TREG-OVERTREAT-GUARD-LIVE',
  title: 'Guardian stops repeated queue treatments after failed writes',
  engines: ['graph'],
  async run({ universeRoot: stateRoot, recorder, seed }) {
    const pr = 18000 + seed;
    const queueFile = join(stateRoot, 'lane.queue');
    const trainLedger = join(stateRoot, 'train.jsonl');
    const start = Date.parse('2026-12-19T10:00:00Z');
    const signature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) } as const;
    const treatment = { action: 'requeue', target: String(pr), undo: 'drop-row' };
    const simReplaySha = 'a'.repeat(40);
    const policy = loadMemoryPolicy();
    const grade = (now: number) => {
      const result = recall(signature, readMemory(stateRoot), policy, now);
      return result.kind === 'hit' ? result.row.body.grade : result.kind;
    };
    // A proven recipe with enough prior successes to remain automatic through three failures.
    for (let i = 1; i <= 16; i++) {
      recordMemory(rememberTreatment({ signature, treatment, reason: 'verified recovery', simReplaySha },
        { at: new Date(start - i).toISOString(), eventId: `prior-${i}`, result: 'success' }), stateRoot);
    }
    const alerts: string[] = [];
    const inject = (at: number) => writeFileSync(trainLedger, JSON.stringify({
      at: new Date(at).toISOString(), event: 'train.serve-done', cars: [pr], requeued: [pr],
      landed: [], refused: [], culprits: [], meta: { antigenId: 'queue.car-left-queue' },
    }) + '\n');
    const patrol = (ms: number) => {
      const result = runQueueImmunePatrol({
        stateRoot, queueFile, trainLedger, now: new Date(ms), by: 'GUARDIAN', supervisor: 'OP',
        verifyReplay: sha => sha === simReplaySha,
        alert: (_, owner) => { alerts.push(owner); return 1; },
      });
      for (const row of convergeEvents(readQueueTreatmentEvents(stateRoot), readMemory(stateRoot))) recordMemory(row, stateRoot);
      return result;
    };
    inject(start);
    writeFileSync(queueFile, '');
    // Obstruct the actual atomic write, then remove the obstruction before the fourth patrol.
    mkdirSync(`${queueFile}.intake`);
    // A failure takes the recipe off automatic, so the next patrol waits. A success seen elsewhere puts it back.
    for (let i = 1; i <= 3; i++) {
      const at = start + i * 10;
      const attempt = patrol(at);
      if (attempt.refused[0]?.reason !== 'requeue-unverified') return simWorldFailure(`Expected failed write ${i}, got ${JSON.stringify(attempt)}`);
      const held = patrol(at + 1);
      if (held.refused[0]?.reason !== 'memory-not-auto') return simWorldFailure(`Expected no second write after failure ${i}, got ${JSON.stringify(held)}`);
      recordMemory(reinforce(signatureKey(signature), { at: new Date(at + 2).toISOString(), eventId: `elsewhere-${i}`, result: 'success' }, treatment), stateRoot);
    }
    rmdirSync(`${queueFile}.intake`);
    const blocked = patrol(start + 40);
    const cases = readCases(stateRoot, 'immune-queue');
    const stops = cases.filter(c => c.meta.reason === 'repeat-limit');
    const signal = stops[0]?.meta.signal as { kind?: string; owner?: string } | undefined;
    if (blocked.refused.length !== 1 || blocked.refused[0]?.reason !== 'repeat-limit' ||
        readFileSync(queueFile, 'utf8') !== '' || stops.length !== 1 || signal?.kind !== 'immune-storm' ||
        alerts.length !== 2 || alerts[0] !== 'OP' || alerts[1] !== signal.owner || grade(start + 40) !== 'auto') {
      return simWorldFailure(`Expected one Treg stop and no write, got ${JSON.stringify({ blocked, alerts, signal })}`);
    }
    // A fresh observation after the lookback expires can be treated again.
    const next = start + 25 * 60 * 60 * 1000;
    inject(next);
    const recovered = patrol(next + 5);
    const receipt = readQueueTreatmentEvents(stateRoot).find(row => row.outcome === 'success');
    if (recovered.recovered[0] !== pr || !receipt || !readFileSync(queueFile, 'utf8').startsWith(`${pr}|`)) {
      return simWorldFailure('Expected one verified requeue after expiry');
    }
    recorder.event('immune.queue-treatment', {
      antigenId: 'queue.car-left-queue', detectedAt: cases[0]?.detectedAt, stops: stops.length,
      memory: grade(next + 5), action: receipt.treatment.action, mttrMs: Date.parse(receipt.at) - start,
    });
    for (const i of [1, 2]) recordMemory(reinforce(signatureKey(signature), {
      at: new Date(next + 5 + i).toISOString(), eventId: `feedback-${i}`, result: 'false-positive',
    }, treatment), stateRoot);
    writeFileSync(queueFile, '');
    inject(next + 8);
    const demoted = patrol(next + 9);
    return grade(next + 9) === 'signal-only' && demoted.refused[0]?.reason === 'memory-not-auto' && !readFileSync(queueFile, 'utf8')
      ? { ok: true } : simWorldFailure('Expected signal-only memory and no requeue after two false positives');
  },
}];
