import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { observe } from '../../../kit/bottleneck-doctor/live.js';
import { meterOnce } from '../../../kit/stage-meter/node.js';
import { loadCouncil } from '../../../kit/pipeline-council/node.js';
import { evalSignal, foldTable, frontRed } from '../../../kit/pipeline-council/index.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-21T02:46:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const at = ago(1);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-METER-COUNT-REAL-OUTPUT-PROOF',
  title: 'The council and audit see all PRs, first-parent lands and the dominant check backlog',
  async run({ universeRoot: root, recorder }) {
    function write(path: string, ...rows: unknown[]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    }
    write('fed-state/snapshots/latest.json', { at, totals: { hands: { working: 8, idle: 2, stalled: 0 } } });
    write('fed-state/snapshots/situation.json', { at, readyCells: 50 });
    write('loop-agents/fleet-conductor/events.jsonl', { ts: at, kind: 'batch-harvested', usablePrs: 36 });
    write('gate-desk/events.jsonl', { at, kind: 'pregate-light', ev: 'submitted', key: 'retry' });
    const prs = Array.from({ length: 38 }, (_, i) => ({ number: i + 1, created_at: at }));
    const sha = (i: number) => i.toString(16).padStart(40, '0');
    const train = [
      { at, event: 'train.landed', pr: 1, mergeSha: sha(1) },
      { at, event: 'train.landed', pr: 2 },
      { at, event: 'train.landed', pr: 17, mergeSha: sha(17) },
      { at, event: 'train.landed', pr: 17, mergeSha: sha(17) },
      { at, event: 'train.landed', pr: 18, synthetic: true },
    ];
    const output = {
      pulls: () => [...prs, prs[0]!, { number: 40, created_at: ago(-1) }, { number: 39, created_at: ago(61) }],
      git: (args: string[]) => args.includes('--first-parent') && args.includes('origin/main')
        ? Array.from({ length: 16 }, (_, i) => sha(i + 1) + '\t' + (i === 1 ? 'Serial (#2)' : 'Direct')).join('\n') : null,
    };
    const tick = (blocked: number) => {
      write('land-graph/train.jsonl', ...train, ...Array.from({ length: 9 }, (_, i) => ({
        at, event: 'train.check', verdict: i < blocked ? 'unmeasured' : 'green',
        detail: i < blocked ? 'tsc: queued for guardian capacity' : 'ok',
      })), { at: ago(61), event: 'train.check', verdict: 'unmeasured' });
      return stageCapacityTick(root, now, 50, {
        idleWithWork: 2, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 0, trainQueue: 392,
        output,
      });
    };
    const table = tick(8);
    const meter = await meterOnce(root, now, { output, observe: (root, now, config, io) => observe(root, now, config, {
      ...io, env: { NODE_ENV: 'test' }, idle: async () => null, jobKindZeroSuccess: async () => [],
    }) });
    const { policy, owners } = loadCouncil();
    const doctor = { ok: true, value: { ...meter, metrics: { ...meter.metrics, review_tick_health: 1 } } };
    const signals = policy.signals.map(s => evalSignal(s, { doctor }, now));
    const council = frontRed(foldTable(policy, signals, owners));
    runAudit({ stateRoot: root, nowMs: now, run: () => ({ rc: 0, out: '' }), branchOf: () => null });
    const board = readAudits(root).at(-1)?.pipeline;
    const row = (id: string) => board?.stages.find(s => s.id === id);
    const actual = { council: council?.id, meter: meter.metrics.lands_per_hour, impl: row('impl')?.value, land: row('land')?.value, front: table.verdict.front,
      gate: row('pregate')?.red, recovered: tick(0).verdict.front };
    // A small fraction of blocked checks stays red but loses to a larger measured wait.
    write('stage-ledger/review.jsonl', ...Array.from({ length: 40 }, (_, pr) => ({
      at: ago(45), meta: { state: 'requested', pr: pr + 1, head: sha(pr + 1) },
    })));
    const review = tick(1);
    recorder.event('stage-output', { ...actual, waited: review.verdict.front });
    if (review.verdict.front !== 'review' || !review.stages.find(s => s.id === 'pregate')?.red)
      return { ok: false, reason: 'Review wait must outrank one unmeasured check', diff: JSON.stringify(review.verdict) };
    if (actual.council !== 'pregate' || actual.meter !== 17 || actual.impl !== 38 || actual.land !== 17 || actual.front !== 'pregate' || !actual.gate || actual.recovered !== 'hands')
      return { ok: false, reason: 'Output or front mismatch', diff: JSON.stringify(actual) };
    return { ok: true };
  },
}];
