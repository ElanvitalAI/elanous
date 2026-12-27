// C1: twelve stopped hands pass through the shipped repair and two CEO rounds.
// E1/U1: the terminal refuses one resume; the next reading must retain its cause.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { recoverHandsForCause } from '../../../kit/stage-capacity/causes.js';
import { simWorldScenarios as original } from './OPEN-FINDINGS-CLOSED-STAGE-RED-CAUSE-HANDS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOPPED-HANDS-COME-BACK-BY-THE-PRODUCT',
  title: 'The shipped repair restores stopped hands; a refusal remains visible',
  async run(ctx) {
    const c1 = await original[0]!.run(ctx);
    if (!c1.ok) return c1;
    const root = join(ctx.universeRoot, 'refusal');
    const now = Date.parse('2026-12-25T01:00:00Z');
    const result = await recoverHandsForCause(join(root, 'hand-tab'), now, 'HAND-12');
    const at = new Date(now + 3 * 60_000).toISOString();
    const put = (path: string, value: unknown) => { const p = join(root, path); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, JSON.stringify(value)); };
    const facet = { working: 34 - result.stopped.length, idle: 0, stalled: result.stopped.length, ready: 2251 };
    put('loop-agents/dsp/working-hands.json', { at, rosterReady: 2251, facet });
    put('fed-state/snapshots/latest.json', { at, totals: { hands: { ...facet, noPane: 0 } }, seats: result.stopped.map(seat => ({ seat, hand: { state: 'stalled' } })) });
    put('fed-state/snapshots/situation.json', { at, readyCells: 2251 });
    const t = now + 3 * 60_000;
    const jsonl = (path: string, rows: object[]) => { const p = join(root, path); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
    const prs = Array.from({ length: 10 }, (_, i) => i + 1);
    jsonl('land-graph/train.jsonl', [{ at, event: 'train.take', prs }, ...prs.map(pr => ({ at, event: 'train.landed', pr }))]);
    jsonl('stage-ledger/review.jsonl', prs.map(pr => ({ at, subject: `${pr}@head`, meta: { state: 'result', reviewed: true, verdict: 'pass', disposition: 'clear' } })));
    jsonl('gate-desk/events.jsonl', Array.from({ length: 132 }, (_, i) => [{ at, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'submitted' }, { at, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'done', rc: 0 }]).flat());
    const table = stageCapacityTick(root, t, 34, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 10, trainQueue: 0, output: { pulls: () => [], closed: () => Array.from({ length: 10 }, () => ({ closed_at: at, merged_at: at })), git: () => null } });
    const hands = table.stages.find(s => s.id === 'hands')!;
    const ceo = await runCeoTick({ root, nowMs: t, version: '0.4.28', door: () => ({ rc: 0, out: '#1' }), ports: { fedKpi: () => ({ landedPerHour: 10 }), loadPerCpu: () => 0.5 } });
    const actual = { stopped: result.stopped, refusal: result.log.includes('HAND-12: terminal refused'), value: hands.value, cause: hands.causes?.top[0]?.id, count: hands.causes?.top[0]?.n, listed: ceo.deviations.some(d => d.key === 'stage-red:hands') };
    const expected = { stopped: ['HAND-12'], refusal: true, value: 33, cause: 'hands-stalled', count: 1, listed: true };
    ctx.recorder.event('stopped-hand-refusal', { actual, expected, log: result.log, row: hands });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'failed repair must remain listed with its cause', diff: JSON.stringify({ actual, expected, log: result.log, row: hands }) };
  },
}];
