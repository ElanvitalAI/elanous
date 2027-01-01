// 12-28 23:59: 9,327 cells were yellow, none was ready to be lent, and the plan said «3746 of 4651 cells came to an end; 90 % are needed».
// That sentence only decides whether the grid grows. A helper read it as the rule that stopped the whole round.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runGreenCommand } from '../../../kit/grid/green-command.js';
import { plain } from '../../../kit/grid/green-status.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-PLAN-NAMES-WHY', title: 'A plan without a chunk names what the cells wait for', async run(ctx) {
  const now = 1_798_000_000_000, names = Array.from({ length: 10 }, (_, i) => `CELL-${i}`);
  const half = { batch: 'before', endedAt: now - 60_000, cells: names, finished: names.slice(0, 5), proposed: [], stamped: [], false: [], unmeasured: names.slice(5), money: 0 };
  const plan = async (name: string, cells: readonly string[], branch: 'find-lines' | 'person', omitted: string | null, hqLoad = 0) => (await runGreenCommand({ root: join(ctx.universeRoot, name), now: () => now, ended: () => [],
    state: () => ({ at: now, main: 'main', yellow: cells.length, cells: cells.map(cell => ({ cell, branch, why: 'not measured', organ: 'test', parts: 1, proven: 0 })), tookMs: 0, unavailable: [] }),
    doors: { dir: join(ctx.universeRoot, name, 'doors'), now: () => now, hosts: () => [], start: () => {}, answer: () => 'gone', store: () => {} }, doorPolicy: { doors: 1, attempts: 1, doorMs: 60_000, cells: 5 },
    history: { step: 1, changedAt: now - 3_600_000, outcomes: [half], lowered: [], lost: [] }, policy: { sample: 5, share: 0.9, stepMax: 5 }, steps: [{ step: 1, chunks: 1, cells: 5, hqLoad: 70 }], width: 1,
    taken: { running: [], measuring: [], make: asked => omitted ? { cells: [], omitted: asked.map(cell => ({ cell, reason: omitted })) } : { cells: asked, omitted: [] } },
    startFacts: b => ({ stepMax: 5, valuesError: null, ledgerError: null, hourSpent: 0, daySpent: 0, runningCost: 0, nextCost: 0, hourLimit: 25, dayLimit: 300, hqLoad, maxLoad: 70, brainRoom: true, branch: b, falseAtFloor: false, cause: null }) })).plan;
  try {
    const waits = await plan('waits', names, 'find-lines', 'its text changed since');
    assert.deepEqual(waits.chunks, []); assert.match(waits.why, /^no cell is ready to be lent; 10 wait, most often: /u); assert.match(waits.why, /its text changed since/u);
    assert.match(waits.stepWhy!, /^5 of 10 cells came to an end; 90 % are needed/u, 'the rule of the step is said where it belongs'); assert.equal(waits.step, 1, 'and the grid keeps its step');
    assert.match(plain(waits.why), /^지금 빌려줄 칸이 없습니다. 10칸이 기다립니다/u);
    assert.equal((await plan('empty', [], 'find-lines', null)).why, 'no cell is ready to be lent');
    const starts = await plan('starts', names, 'find-lines', null);
    assert.equal(starts.chunks.length, 1, 'below 90 % the grid still lends at its present step'); assert.match(starts.why, /90 % are needed/u);
    assert.equal((await plan('busy', names, 'find-lines', null, 90)).why, 'HQ load limit', 'a reason that stops a chunk stays the first');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the plan did not name what the cells wait for', diff: saw(error) }; }
} }];
