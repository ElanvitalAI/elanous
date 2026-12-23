import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { appendSignal, row, tick } from '../supervisors/stage-elastic.js';
import { StageSlotsWorld } from '../supervisors/stage-slots.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M4-STAGE-P50-TABLE',
  title: 'Trace review and land slot changes in the eight-stage queue table',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'stage-table-'));
    const signals = stageSignalsPath(root);
    const world = new StageSlotsWorld();
    // Finish the synthetic ticks before the CLI's wall clock.
    world.now = Date.now() - 20 * 60_000;
    let prev = tick(world, [], null);
    const advance = (stage: 'review' | 'land', cap: number, id: string) => {
      appendSignal(signals, row(stage, world.now, cap, 30));
      prev = tick(world, readStageSignals(signals), prev);
      if (!publishStageSlots(prev, 'live', [], id, root)) throw new Error('Stage snapshot write failed');
    };
    advance('review', 2, 'hold-review');
    world.step(10);
    advance('review', 2, 'review-run');
    const review = stageSlotsTable({ stateRoot: root }, world.now);
    if (!/^review\s+30\s+40\s+2→4\s+\S+\s+review-run\s/mu.test(review)) {
      return simWorldFailure(review, 'Missing review queue or resize before handoff');
    }
    world.step(1);
    appendSignal(signals, { ...row('review', world.now, 4, 0), waitMinutes: [] });
    advance('land', 4, 'hold-land');
    world.step(5);
    advance('land', 4, 'land-run');

    // Give the remaining rows distinct depths and nontrivial duration medians.
    for (const [stage, waiting, mid] of [
      ['test', 1, 7], ['impl', 2, 9], ['release', 3, 11],
      ['author', 4, 13], ['gate', 5, 15], ['rail', 6, 17],
    ] as const) {
      appendSignal(signals, { stage, at: new Date(world.now).toISOString(), cap: 1, waiting, waitMinutes: [mid, 1, 90] });
    }
    const cli = spawnElanousSync(['pipeline', 'stage-slots', '--state-root', root], { stateDir: root });
    if (cli.status !== 0) return simWorldFailure(String(cli.error ?? cli.stderr), 'Stage CLI failed');
    const table = cli.stdout.toString();
    const lines = table.trim().split('\n');
    const footer = lines.at(-1) ?? '';
    const rows = lines.slice(2, -1).map(line => {
      const parts = line.split(/\s+/u);
      const [stage, depth, median, slots, , run] = parts;
      return { row: [stage, depth, median, slots, run].join(' '), baseline: parts.at(-1) };
    }).filter(entry => entry.baseline === 'M4(0.4.23)').map(entry => entry.row).sort();
    const runs = readFileSync(join(root, 'loop-agents/guardian/stage-runs.jsonl'), 'utf8').trim().split('\n').map(line => {
      const { stage, slotsBefore, slotsAfter, runId } = JSON.parse(line);
      return [stage, slotsBefore, slotsAfter, runId];
    });
    ctx.recorder.event('stage-slots.table', { table, runs });
    return footer.includes('8/8 stages with p50 (complete)')
      && isDeepStrictEqual(runs, [['review', 2, 4, 'review-run'], ['land', 4, 12, 'land-run']])
      && isDeepStrictEqual(rows, [
        'authoring 4 13 - -', 'gate 5 15 - -', 'impl 2 9 - -', 'land 30 40 4→12 land-run',
        'rail 6 17 - -', 'release 3 11 - -', 'review 0 40 2→4 review-run', 'test 1 7 - -',
      ]) ? { ok: true } : simWorldFailure(JSON.stringify({ rows, runs, footer }), 'Unexpected stage table or resize history');
  },
}];
