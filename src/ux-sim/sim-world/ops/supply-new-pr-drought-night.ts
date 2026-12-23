import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { councilMinutes, tableLine } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, readLatestTable, stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Shared incident inputs for the ops report and the supervisor's council decision. */
export function seedNightSupply(root: string) {
  const now = Date.parse('2026-12-19T01:45:00+09:00');
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  function write(file: string, ...rows: unknown[]) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  }
  write('fed-state/snapshots/latest.json', { at: ago(1), totals: { hands: { working: 8, idle: 2, holding: 0, noPane: 0 } } });
  write('fed-state/snapshots/situation.json', { at: ago(1), readyCells: 100 });
  write('land-graph/train.jsonl',
    ...Array.from({ length: 100 }, (_, i) => ({ at: ago(55), event: 'train.green-intake-skip', pr: 70 + i % 2, why: 'held' })),
    { at: ago(40), event: 'train.landed', pr: 90 }, { at: ago(20), event: 'train.landed', pr: 91 });
  const work = (m: number, i: number, pr?: number) => ({
    ts: ago(m), type: 'work', seat: 'HAND-' + (i % 8), cell: 'CELL-' + i,
    state: pr ? 'pr-opened' : 'claimed', ref: pr ? String(pr) : undefined,
  });
  // Eleven distinct handoffs in 4.5h, two in the last hour. Replayed old PRs and future rows cannot refill supply.
  const facts = [
    ...Array.from({ length: 9 }, (_, i) => work(269 - i * 24, i, 100 + i)),
    ...Array.from({ length: 24 }, (_, i) => work(50, i)),
    work(30, 9, 109), work(15, 10, 110), work(10, 12, 110), work(5, 13, 100), work(-1, 14, 111),
  ];
  const refill = (length: number) => Array.from({ length }, (_, i) => work(2, i, 200 + i));
  const writeFacts = (...rows: typeof facts) => write('fed-state/facts.jsonl', ...rows);
  return { now, work, writeFacts, facts, refill };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-NEW-PR-DROUGHT-NIGHT',
  title: 'Expose overnight PR output and active hands despite repeated train skips',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { now, work, writeFacts, facts, refill } = seedNightSupply(root);
    const policy = loadStageCapacity();
    const tick = () => stageCapacityTick(root, now, 30, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: null }, policy);
    const flow = () => stageFlowRead(root, 'DSP', 'hand_prs_per_hour', new Date(now));
    tick();
    if (flow()?.value !== null) return simWorldFailure('Missing work ledger must be unmeasured');
    writeFacts(work(10, 1));
    tick();
    if (flow()?.value !== 0) return simWorldFailure('A claim without a handoff must measure zero');
    writeFacts(...facts);
    const table = tick();
    const saved = readLatestTable(root, now, 30);
    const line = tableLine(table);
    ctx.recorder.event('night-supply', { line, flow: flow(), windowPrs: table.aux.hand_prs_window });
    if (saved?.stages.find(s => s.id === 'land')?.value !== 2 || saved.stages.find(s => s.id === 'hands')?.value !== 8 ||
        saved.aux.hands_live !== 10 || saved.aux.hand_claims_per_hour !== 24 || saved.aux.hand_prs_window !== 11 ||
        flow()?.value !== 2 || flow()?.target !== 30 || !line.includes('DSP handoffs/h 2/30') ||
        !councilMinutes(table, policy, now).some(r => r.owner === 'DSP' && r.kpi === 'hand_prs_per_hour')) {
      return simWorldFailure(line, 'Night supply breach missing or inflated');
    }
    writeFacts(...facts, ...refill(28));
    const recovered = tick();
    if (flow()?.value !== 30 || councilMinutes(recovered, policy, now).some(r => r.kpi === 'hand_prs_per_hour')) {
      return simWorldFailure(tableLine(recovered), 'Distinct handoffs must clear the DSP breach');
    }
    return { ok: true };
  },
}];
