import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { createBody, type Hand } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { addLesson, emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export async function runDispatchFilter(root: string) {
  const card = loadCard('dsp');
  const now = new Date('2026-12-07T23:31:00Z');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  addLesson(memory, 'L-9①b HAND-T41(lease 정합 제한 · TC 해제 전까지)', '', card.supervisor, now);
  addLesson(memory, 'L-8 HAND-09 … claim-for 금지', '', card.supervisor, now);
  addLesson(memory, 'HAND-SIM-FREE 상태 확인. 이후 배정 제한 기준 검토', '', card.supervisor, now);
  const structured = addLesson(memory, '운영자 지정 좌석', '', card.supervisor, now);
  const rejected = addLesson(memory, 'HAND-SIM-FREE 배정 제외', '', card.supervisor, now);
  memory.writeLessons(memory.lessons().map(l => {
    if (l.id === structured.id) return { ...l, excludeSeats: ['hand-sim-structured'] };
    if (l.id === rejected.id) return { ...l, status: 'rejected' };
    return l;
  }));
  const hands: Hand[] = [
    { seat: 'HAND-T41', state: 'idle', since: 1 },
    { seat: 'HAND-09', state: 'idle', since: 1 },
    { seat: 'HAND-SIM-STRUCTURED', state: 'idle', since: 1 },
    { seat: 'HAND-SIM-WIP', state: 'idle', since: 2 },
    { seat: 'HAND-SIM-FREE', state: 'idle', since: 3 },
    { seat: 'HAND-SIM-RACE', state: 'idle', since: 4 },
  ];
  const version = '0.4.8';
  const cells = ['READY-A', 'READY-B', 'READY-C', 'READY-D'].map(id => ({ id, title: id, status: 'yellow' as const, updatedAt: now.toISOString(), paths: [] }));
  const board: BoardCell[] = [...cells, { id: 'HELD', title: 'Held work', status: 'yellow', updatedAt: now.toISOString(), owner: 'HAND-SIM-WIP' }];
  const hints: string[] = [];
  const body = createBody({ stateRoot: root, card }, {
    readHands: () => hands,
    readCells: () => ({ version, cells }),
    readHints: () => ({}),
    dispatchBlock: (seat) => {
      const result = workNextAcrossBoards(seat, { versions: [version], depsFor: () => ({
        version, now: () => now.getTime(), cells: () => board, scopeOf: () => 'TC',
        lastActiveMs: () => now.getTime(),
        swap: () => { throw new Error('Dispatch precheck attempted to write the board'); },
      }) }, { peek: true });
      return result.code === 4 ? result.line : null;
    },
    hint: (cell, seat) => { hints.push(`${cell}@${seat}`); },
    unhint: () => false,
    modelFor: () => ({ line: '', tier: 'easy' }),
    post: () => 42,
    wake: () => 'Synthetic wake',
  });
  const ctx: BodyCtx = { card, now, state: emptyAgentState(), recall: null, level: 'live' };
  const obs = await body.observe(ctx);
  const plan = body.plan(obs, ctx);
  // Work arrives after observation. The stale plan and off-plan targets still pass through the action fence.
  board.push({ id: 'NEW-WIP', title: 'Work claimed after observation', status: 'yellow', updatedAt: now.toISOString(), owner: 'HAND-SIM-RACE' });
  const assign = body.actions!.assign!;
  const targets = [...plan.map(p => p.target), 'READY-C@HAND-SIM-WIP', 'READY-D@HAND-T41', 'READY-D@HAND-09', 'READY-D@HAND-SIM-STRUCTURED'];
  const accepted = [];
  for (const target of targets) accepted.push((await assign.run(target, { ...ctx, obs, by: card.address })).ok);
  return { candidates: plan.map(p => p.target), accepted, hints };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-LESSON-FILTER-DIRECT-ASSIGN',
  title: 'DSP excludes hands with work before dispatch',
  async run(ctx) {
    const result = await runDispatchFilter(ctx.universeRoot);
    ctx.recorder.event('dsp.dispatch-filter', result);
    const expected = {
      candidates: ['READY-A@HAND-SIM-FREE', 'READY-B@HAND-SIM-RACE'],
      accepted: [true, false, false, false, false, false],
      hints: ['READY-A@HAND-SIM-FREE'],
    };
    const ok = JSON.stringify(result) === JSON.stringify(expected);
    return ok ? { ok: true } : { ok: false, reason: 'Unexpected dispatch eligibility', diff: JSON.stringify(result) };
  },
}];
