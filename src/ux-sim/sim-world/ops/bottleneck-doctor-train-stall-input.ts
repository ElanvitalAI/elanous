import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cycle } from '../../../kit/bottleneck-doctor/cycle.js';
import { decide, draft } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-10T14:02:00Z';
const now = Date.parse(at);
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

function write(path: string, ...rows: object[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-DOCTOR-TRAIN-STALL-INPUT',
  title: 'Distinguish a stopped train from slow landing, short supply and normal operation',
  async run(ctx) {
    const config = loadDoctor();
    const { policy, risk, targets, owners } = config;
    for (const sample of [
      { name: 'night', age: 140, intake: 25, queue: 48, ready: 14, lands: 4, greens: 2 },
      { name: 'slow', age: 15, intake: 25, queue: 30, ready: 14, lands: 8, greens: 12 },
      { name: 'short', age: 150, intake: 3, queue: 0, ready: 14, lands: 3, greens: 12 },
      { name: 'normal', age: 2, intake: 55, queue: 6, ready: 60, lands: 52, greens: 12 },
    ] as const) {
      const { name, age, intake, queue, ready, lands, greens } = sample;
      const root = join(ctx.universeRoot, name);
      write(stageSlotsSnapshotPath(root), { at, stages: { land: { queueDepth: queue } } });
      write(join(situationDir(root), 'situation.json'), { at, readyToClaimPerH: ready, awaitingPregate: 0 });
      write(join(root, 'loops', 'throughput-controller.jsonl'), { at, lands, greens });
      write(join(root, 'land-graph', 'train.jsonl'), ...[
        { at: ago(age), event: 'train.landed', pr: 44001 },
        ...Array.from({ length: intake }, (_, i) => ({ at: ago(55 - i), event: 'train.green-intake', pr: 45000 + i })),
      ].sort((a, b) => a.at.localeCompare(b.at)));
      const facts = await observe(root, now, config, {
        env: { NODE_ENV: 'test' }, jobKindZeroSuccess: async () => [],
        idle: async () => ({ idleWithWork: name === 'normal' ? [] : [{ seat: 'hand-a', sinceMs: now }], stalledHolders: [] }),
      });
      const { candidates, nonBinding } = decide(facts, policy, risk, targets, owners);
      const first = candidates[0];
      const m = facts.metrics;
      const actual = {
        minutes: m.train_since_landed_min, stall: m.train_stall_min,
        stage: first?.stage, cause: first?.cause_key, owner: first?.owner,
        ...(name === 'night' && {
          queue: m.land_queue_depth, intake: m.green_receipts_per_hour, ready: m.ready_to_claim_per_hour,
          cars: m.cars_per_landing_train, ratio: m.land_per_green_ratio, count: candidates.length,
          priority: first?.mail_priority, // The message ledger encodes P0 as 1.
        }),
        ...(name === 'normal' && {
          count: candidates.length,
          outcome: cycle(root, facts, first, draft(first, now, policy), policy,
            { prescribe() {}, settle() {}, notice() {} }, nonBinding).outcome,
        }),
      };
      const expected = {
        night: { minutes: 140, stall: 140, stage: 'land', cause: 'train-stall', owner: 'TRAIN-MANAGER',
          queue: 48, intake: 25, ready: 14, cars: null, ratio: 0.16, count: 1, priority: 1 },
        slow: { minutes: 15, stall: 15, stage: 'land', cause: 'lands_per_hour', owner: 'TRAIN-MANAGER' },
        short: { minutes: 150, stall: 0, stage: 'supply', cause: 'ready_to_claim_per_hour', owner: 'BRD' },
        normal: { minutes: 2, stall: 2, count: 0, outcome: 'clear' },
      }[name];
      ctx.recorder.event(name, { actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return { ok: false, reason: 'Unexpected doctor diagnosis', diff: JSON.stringify({ name, actual, expected }) };
      }
    }
    return { ok: true };
  },
}];
