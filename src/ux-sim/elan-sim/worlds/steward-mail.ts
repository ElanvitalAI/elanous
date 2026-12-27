// ELAN-SIM world: steward-mail (COS) — drives the REAL pipeline board & stageCapacityStep on a temp stateRoot.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';
import { isObj, nonNegInt, onlyKeys, posInt, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

const MIN = 60_000;
const MODULE_ROOT = resolve(import.meta.dir, '../../../..');

type PipelineLive = typeof import('../../../kit/pipeline/live.js');
type OpPhaseLive = typeof import('../../../kit/op-phase/live.js');

async function pipelineLiveOf(repoRoot: string): Promise<PipelineLive> {
  if (resolve(repoRoot) === MODULE_ROOT) return import('../../../kit/pipeline/live.js');
  const p = join(repoRoot, 'src', 'kit', 'pipeline', 'live.ts');
  if (!existsSync(p)) throw new Error(`${repoRoot} missing src/kit/pipeline/live.ts`);
  return import(p) as Promise<PipelineLive>;
}

async function opPhaseLiveOf(repoRoot: string): Promise<OpPhaseLive> {
  if (resolve(repoRoot) === MODULE_ROOT) return import('../../../kit/op-phase/live.js');
  const p = join(repoRoot, 'src', 'kit', 'op-phase', 'live.ts');
  if (!existsSync(p)) throw new Error(`${repoRoot} missing src/kit/op-phase/live.ts`);
  return import(p) as Promise<OpPhaseLive>;
}

const STAGE_ACTOR: Record<string, string> = {
  pregate: 'GATE-DESK',
  review: 'REVIEW-LOOP',
  land: 'TRAIN-MANAGER',
  judge: 'JUDGE-BUTLER',
};

export async function runStewardMailWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const w = scene.world;
  if (!isObj(w)) throw new WorldSpecError('world must be a mapping');
  onlyKeys(w, ['targets', 'stages', 'ticks'], 'world');

  const rawTargets = w.targets;
  if (!isObj(rawTargets)) throw new WorldSpecError('world.targets must be a mapping');
  onlyKeys(rawTargets, ['lands_per_hour', 'greens_per_hour'], 'world.targets');
  const landsPerHour = posInt(rawTargets.lands_per_hour, 'world.targets.lands_per_hour');
  const greensPerHour = posInt(rawTargets.greens_per_hour ?? 10, 'world.targets.greens_per_hour');

  const rawStages = w.stages;
  if (!isObj(rawStages)) throw new WorldSpecError('world.stages must be a mapping');
  const stageRows: Record<string, { queue: number; ratePerH: number | null }> = {};
  for (const [id, v] of Object.entries(rawStages)) {
    if (!STAGE_ACTOR[id]) throw new WorldSpecError(`world.stages: unknown stage ${id}`);
    if (!isObj(v)) throw new WorldSpecError(`world.stages.${id} must be a mapping`);
    onlyKeys(v, ['queue', 'rate_per_h'], `world.stages.${id}`);
    const queue = nonNegInt(v.queue ?? 0, `world.stages.${id}.queue`);
    const ratePerH = v.rate_per_h === undefined || v.rate_per_h === null ? null : nonNegInt(v.rate_per_h, `world.stages.${id}.rate_per_h`);
    stageRows[id] = { queue, ratePerH };
  }
  const tickCount = posInt(w.ticks ?? 2, 'world.ticks');

  const root = mkdtempSync(join(tmpdir(), 'elan-sim-steward-mail-'));
  const start = Date.parse(scene.start || '2026-12-13T08:00:00Z');
  const pipelineLive = await pipelineLiveOf(ctx.repoRoot);
  const opPhaseLive = await opPhaseLiveOf(ctx.repoRoot);
  const events: ElanSimEvent[] = [];
  const ticks: ElanSimTickRow[] = [];

  try {
    mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
    writeFileSync(
      join(root, 'loop-agents', 'guardian', 'stage-slots.json'),
      JSON.stringify({ at: new Date(start).toISOString(), stages: { test: { cap: 4 }, review: { cap: 8 }, land: { cap: 16 } } }),
    );
    opPhaseLive.appendRow(root, {
      v: 1,
      id: 'desired-sim',
      type: 'desired',
      at: new Date(start - 60 * MIN).toISOString(),
      by: 'OP',
      why: 'sim targets',
      phase: 'NORMAL',
      targets: { landsPerHour, greensPerHour },
      budgets: {},
      until: null,
      expiresAt: null,
      knobs: {},
      decision: 'approved',
    });

    for (let i = 0; i < tickCount; i += 1) {
      const tick = i + 1;
      const now = start + i * ctx.tickMin * MIN;
      const atIso = new Date(now - MIN).toISOString();
      for (const [id, st] of Object.entries(stageRows)) {
        const actor = STAGE_ACTOR[id]!;
        opPhaseLive.appendRow(root, {
          v: 1,
          id: `cap-${id}-${tick}`,
          type: 'capacity',
          at: atIso,
          by: actor,
          why: 'sim',
          actor,
          phase: 'NORMAL',
          fields: { queue: st.queue, running: 0, executed: 5, failed: 0, ceiling: 8, ...(st.ratePerH !== null ? { rate_per_h: st.ratePerH } : {}) },
          knobs: {},
        });
      }

      const board = pipelineLive.livePipelineBoard(root, now);
      const tickEvents: ElanSimEvent[] = [];
      if (board && board.balanceBreaches.length > 0) {
        tickEvents.push({ tick, kind: 'acted', row: 'balance-breach', detail: board.balanceBreaches.join(',') });
      }
      const lines = pipelineLive.stageCapacityStep(root, new Date(now), {
        mail: m => {
          tickEvents.push({ tick, kind: 'card', to: m.to, row: 'starvation-cause', detail: m.body });
          return events.length + tickEvents.length;
        },
      });
      events.push(...tickEvents);
      const breaches = board?.balanceBreaches.length ?? null;
      ticks.push({
        tick,
        at: new Date(now).toISOString(),
        woke: true,
        kpi: { name: 'stage_balance_breaches', value: breaches, ok: breaches === null ? null : breaches === 0 },
        judgement: lines[0] ?? '',
        actions: tickEvents.filter(e => e.row).map(e => ({ row: e.row!, line: e.detail })),
        refused: [],
        events: tickEvents,
        resources: { brainCalls: 0, costUsd: 0 },
      });
    }
    return { kind: 'world:steward-mail', events, ticks, warnings: [] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
