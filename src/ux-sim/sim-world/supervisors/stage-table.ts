import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { STAGES } from '../../../kit/stage-slots/index.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { parseSignalFile, stageRunsPath, readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { policy, StageSlotsWorld } from './stage-slots.js';
import { caps, tick, row, appendSignal } from './stage-elastic.js';

export async function stageTable(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const world = new StageSlotsWorld();
  const stateRoot = mkdtempSync(join(ctx.universeRoot, 'stage-table-'));
  const path = stageSignalsPath(stateRoot);
  let prev = tick(world, [], null);
  const run = (id: string) => {
    const snapshot = tick(world, readStageSignals(path), prev);
    if (!publishStageSlots(snapshot, 'live', [], id, stateRoot)) throw new Error('Snapshot write failed');
    prev = snapshot;
    return caps(snapshot);
  };
  const history = () => parseSignalFile(stageRunsPath(stateRoot));
  const phases = [];
  // U1: 30 waiting, 40 minutes. Hold through the configured sustain period for each stage.
  for (const stage of ['review', 'land'] as const) {
    const before = caps(prev);
    const count = history().length;
    if (stage === 'land') appendSignal(path, { ...row('review', world.now, before.review, 0), waitMinutes: [] });
    const inject = () => appendSignal(path, row(stage, world.now, before[stage], 30));
    inject();
    const held = run(`hold-${stage}`);
    world.step(policy.stages[stage]!.sustainMin);
    inject();
    const runId = `grow-${stage}`;
    const after = run(runId);
    const changes = history().slice(count);
    const table = stageSlotsTable({ stateRoot }, world.now);
    const line = table.split('\n').find(l => l.startsWith(stage + ' '))?.split(/\s+/u);
    const st = prev.stages[stage];
    const change = changes[0] as Record<string, unknown> | undefined;
    const ok = STAGES.every(s => held[s] === before[s] && (s === stage ? after[s] > before[s] : after[s] === before[s]))
      && changes.length === 1 && change?.stage === stage && change.runId === runId
      && change.at === prev.at && change.queueDepth === 30 && change.signalAgeMin === 0
      && change.slotsBefore === before[stage] && change.slotsAfter === after[stage] && 'why' in st && change.reason === st.why
      && line?.[1] === '30' && line[2] === '40' && line[3] === `${before[stage]}→${after[stage]}` && line[5] === runId;
    phases.push({ before, held, after, changes, table, ok });
    world.step(1);
  }
  const recent = stageSlotsTable({ stateRoot, window: '1m' }, world.now);
  ctx.recorder.event('stage-elastic.table', { phases, recent });
  return phases.every(p => p.ok) && !recent.includes('grow-') && /^land\s+-\s+-/mu.test(recent)
    ? { ok: true } : { ok: false, reason: 'stage-table', diff: JSON.stringify({ phases, recent }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-HETERO-M4-STAGE-P50-TABLE-PROOF', title: 'Review then land grow alone with traceable slot changes', run: stageTable },
];
