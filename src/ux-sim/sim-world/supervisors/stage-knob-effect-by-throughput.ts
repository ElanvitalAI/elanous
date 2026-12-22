// Synthetic conductor ledger events enter the live reader and the real knob gate.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadElanLedgerPolicy, type KnobRow } from '../../../kit/elan-ledger/index.js';
import { gateStageSlots } from '../../../kit/stage-slots/knob.js';
import { liveStageSlotsPolicy, liveStageWork } from '../../../kit/stage-slots/live.js';
import { previousStage, type StageSlotsSnapshot } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function replayStageKnob(scene: 'inflow' | 'room' | 'outside' | 'idle') {
  const root = mkdtempSync(join(tmpdir(), 'stage-throughput-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const policy = liveStageSlotsPolicy(); const elanPolicy = loadElanLedgerPolicy();
  const start = Date.parse('2026-12-22T00:00:00Z');
  const window = policy.stages['fleet-impl']!.cooldownMin * 60_000;
  const ledger: KnobRow[] = [];
  let running = 6;
  const tick = (step: number, prev: number, cap: number, room = 26, failed = false) => {
    const now = start + step * window;
    const goals = Array.from({ length: running }, (_, i) => `unit-${i}`);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {
      placed: { at: new Date(start).toISOString(), state: 'placed', goals },
      ...(failed ? { harvested: { at: new Date(start).toISOString(), state: 'harvested', goals: ['failed'],
        finishedAt: new Date(now).toISOString(), outcomes: [{ goal: 'failed', class: 'lost' }] } } : {}),
    } }));
    const work = liveStageWork(root, now, policy);
    const snapshot = { at: new Date(now).toISOString(), line: '', stages: { 'fleet-impl': {
      prev, cap, room, wired: true, queueDepth: 1100 + step, why: 'synthetic pressure',
    } } } as unknown as StageSlotsSnapshot;
    const g = gateStageSlots({ snapshot, policy, ledger, elan: 'GUARDIAN', parent: 'OP', now: new Date(now), elanPolicy,
      verifyStage: (stage, capRoom, hostRoom, demand, since) => ({ demand, capRoom, hostRoom, work: work(stage, since ?? now)! }) });
    ledger.push(...g.rows); return g;
  };
  try {
    const first = tick(0, 6, 26, scene === 'room' ? 6 : 26);
    const delayed = Date.parse(first.rows[0]!.verify_at) - start;
    if (!(delayed > 0 && delayed === window)) throw new Error('verification must wait one cooldown');
    const early = tick(0.5, 26, 26);
    if (early.rows.length) throw new Error('verified before the observation window');
    if (scene === 'inflow') running = 26;
    if (scene === 'room') {
      const applied = first.rows[0]!;
      ledger.push({ ...applied, at: new Date(start + window).toISOString(), status: 'reverted' });
      ledger.push({ ...applied, id: 'frozen', at: new Date(start + window).toISOString(), status: 'frozen',
        reading: { demand: 1100, hostRoom: 6, capRoom: 6, work: { running: 6, finished: 0 } } });
      // Close the original change: a frozen ledger has no outstanding up-step.
      const g = tick(2, 6, 26);
      return [previousStage(g.snapshot, 'fleet-impl').cap, g.rows.map(r => r.status), g.rows[0]?.why?.includes('room recovered')];
    }
    if (scene === 'outside') running = 0;
    const due = tick(1, 26, 26, 26, scene === 'outside');
    if (scene !== 'idle') return [previousStage(due.snapshot, 'fleet-impl').cap, due.rows.map(r => r.status),
      scene === 'outside' ? due.rows[0]?.why : due.rows[0]?.reading?.work?.running];
    tick(2, 6, 26);
    const twice = tick(3, 26, 26);
    return [previousStage(due.snapshot, 'fleet-impl').cap, previousStage(twice.snapshot, 'fleet-impl').cap,
      twice.rows.map(r => r.status), twice.escalations.length];
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const expectations = {
  inflow: [26, ['kept'], 26], room: [26, ['kept', 'applied'], true],
  outside: [26, ['kept'], 'outside cause: lost'], idle: [6, 6, ['reverted', 'frozen'], 1],
};
export const simWorldScenarios: readonly SimWorldScenario[] = (['inflow', 'room', 'outside', 'idle'] as const).map(scene => ({
  id: scene === 'inflow' ? 'GOAL-STAGE-KNOB-EFFECT-BY-THROUGHPUT-PROOF' : `STAGE-KNOB-${scene.toUpperCase()}`,
  title: `Stage capacity throughput: ${scene}`,
  async run(ctx) {
    const result = replayStageKnob(scene); ctx.recorder.event('stage.knob', { scene, result });
    return isDeepStrictEqual(result, expectations[scene]) ? { ok: true } : simWorldFailure(JSON.stringify(result), scene);
  },
}));
