import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRow, readRows, type OpMail } from '../../../kit/op-phase/live.js';
import { livePipelineBoard, stageCapacityStep } from '../../../kit/pipeline/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-18T22:33:00.000Z');
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const slots = { at: at(0), stages: { test: { cap: 8 }, review: { cap: 8 }, land: { cap: 16 } } };
const lanes = [
  { lane: 'pregate', queued: 21, running: 7, needSlots: 2.5 },
  { lane: 'pr-facts', queued: 44, running: 1, needSlots: 0 },
  { lane: 'sim-scene', queued: 26, running: 0, needSlots: 0 },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48260',
  title: 'COS uses capacity, not future lane demand',
  async run(ctx) {
    const failures: string[] = [];
    for (const variant of ['future', 'fresh', 'read-failure', 'empty'] as const) {
      const root = join(ctx.universeRoot, `corefix-48260-${variant}`);
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-slots.json'), JSON.stringify(slots));
      const path = join(root, 'gate-desk', 'last-scale.json');
      const input = variant === 'empty' ? [{ lane: 'pregate', queued: 0, running: 0, needSlots: 0 }] : lanes;
      if (variant === 'read-failure') mkdirSync(path, { recursive: true });
      else writeFileSync(path, JSON.stringify({ at: at(variant === 'future' ? 1 : -1), lanes: input }));
      let readFailure: string | null = null;
      try { readFileSync(path, 'utf8'); } catch (e) { readFailure = String(e); }
      for (const m of [-35, -25, -15, -5]) appendRow(root, { v: 1, id: `capacity-${variant}-${m}`, type: 'capacity', at: at(m), by: 'GATE-DESK', why: 'sim', actor: 'GATE-DESK', phase: 'NORMAL', fields: { queue: variant === 'empty' ? 0 : 91, running: 8, executed: 10, failed: 0 }, knobs: {} });
      const stage = livePipelineBoard(root, now)?.stages.find(s => s.id === 'pregate');
      const mails: OpMail[] = [];
      const lines = stageCapacityStep(root, new Date(now), { mail: m => { mails.push(m); return mails.length; } });
      const card = mails.find(m => m.key.startsWith('pipeline-capacity:pregate:')) ?? null;
      const recorded = readRows(root).find(r => r.type === 'op-card' && r.of === 'stage-capacity:pregate') ?? null;
      const match = card?.body.match(/레인 필요 슬롯 \+([\d.]+)/u);
      const need = match ? Number(match[1]) : null;
      const observed = `queue=${stage?.demand?.queue ?? 'none'}, laneNeed=${stage?.lane?.needSlots ?? 'none'}, cardNeed=${need ?? 'none'}, card=${!!card}, recorded=${!!recorded}, readFailure=${!!readFailure}`;
      if (variant === 'future') {
        const pass = stage?.demand?.queue === 91 && !stage.lane && card !== null && recorded !== null && need === null;
        if (!pass) {
          failures.push(`C1 future lane: expected queue=91, laneNeed=none, cardNeed=none and recorded card; observed ${observed}`);
          failures.push(`U1 real COS tick future lane: expected queue=91, laneNeed=none, cardNeed=none and recorded card; observed ${observed}`);
          failures.push(`E1 future lane: expected queue=91, laneNeed=none, cardNeed=none and recorded card; observed ${observed}`);
        }
      } else if (variant === 'fresh') {
        const pass = stage?.demand?.queue === 21 && stage.lane?.needSlots === 2.5 && need !== null && Math.abs(need - 2.5) <= 3 && need !== 91 && recorded !== null;
        for (const part of ['C1', 'E1', 'U1']) if (!pass) failures.push(`${part} fresh lane: expected queue=21, laneNeed=2.5, cardNeed within 2.5±3 and not 91, recorded card; observed ${observed}`);
      } else if (variant === 'read-failure') {
        if (!(readFailure && card && recorded && stage?.demand?.queue === 91)) failures.push(`E1 unreadable lane: expected readFailure=true, queue=91 and recorded card; observed ${observed}`);
      } else if (!(stage?.demand?.queue === 0 && card === null && recorded === null)) failures.push(`E1 empty queue: expected queue=0 and no card; observed ${observed}`);
      ctx.recorder.event('cos.future-lane', { variant, input, laneAt: at(variant === 'future' ? 1 : -1), capacityQueue: variant === 'empty' ? 0 : 91, stage, card, recorded, readFailure, lines, failures: [...failures] });
    }
    return failures.length ? simWorldFailure(failures.join('\u2028'), 'COS stage capacity real tick') : { ok: true };
  },
}];
