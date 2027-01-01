import { stringify } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const id = 'BOARD-ADMISSION-WAIT-AND-WORK-LEASE';
const document = (wall: string, retry = 1) => stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'seat-clock' }, spec: {
  goal: 'Complete four independent parts', bodies: { maker: { needs: { verbs: ['make'] } } },
  topology: { pattern: 'blackboard', tasks: ['alpha', 'bravo', 'charlie', 'delta'], workers: [{ name: 'one', body: 'maker' }, { name: 'two', body: 'maker' }, { name: 'three', body: 'maker' }], claimFor: '100ms' },
  budgets: { wall, members: 3, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry, ladderUp: 0 },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A board lease measures work, not the wait for a seat', async run(ctx) {
  const { dispatchWorkTogether } = await import('../../../skills/tools/work-together.js');
  let busy = false, overlap = false;
  const held = new Set<string>();
  const calls: string[] = [];
  const result = await dispatchWorkTogether({ document: document('2s'), why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as never, {
    async launch({ task }, signal, lifecycle) {
      const match = /board-(\d+)-(\d+)/.exec(task.taskId)!;
      const name = match[1]!, attempt = Number(match[2]);
      calls.push(task.taskId);
      if (held.has(name)) overlap = true;
      held.add(name);
      lifecycle?.waiting();
      try {
        while (busy && !signal?.aborted) await Bun.sleep(4); // Simulated single seat admits one body at a time.
        if (signal?.aborted) return { ok: false, output: '' };
        busy = true; lifecycle?.started();
        try {
          if (name === '1' && attempt === 1) {
            await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
            return { ok: false, output: '' };
          }
          await Bun.sleep(45); // The simulated body answers within its lease.
          return { ok: true, output: JSON.stringify({ answer: `answer ${name}` }) };
        } finally { busy = false; }
      } finally { held.delete(name); }
    },
  });
  const board = 'record' in result ? result.record?.board : undefined;
  const noPlace = await dispatchWorkTogether({ document: document('250ms', 0), why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as never, {
    async launch(_request, signal, lifecycle) {
      lifecycle?.waiting();
      await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, output: '' };
    },
  });
  const unavailable = 'record' in noPlace ? noPlace.record?.board : undefined;
  const attempts = 'record' in result ? result.record?.attempts : undefined;
  const first = attempts?.[calls.indexOf('board-1-1')]?.name;
  const second = attempts?.[calls.indexOf('board-1-2')]?.name;
  const observed = JSON.stringify({ result, board, calls, overlap, unavailable, first, second });
  const checks: [boolean, string][] = [
    [board?.reason === 'done' && Object.keys(board.results).length === 4, 'all four answers done'],
    [calls.includes('board-1-2') && !!first && !!second && first !== second && board?.results.alpha === 'answer 1', 'silent started body loses its lease and another attempt finishes alpha'],
    [!!board && Object.values(board.timings).some(t => t.waitedSeconds !== null && t.waitedSeconds > 0.1 && t.workedSeconds !== null && t.workedSeconds > 0), 'a task waits longer than the lease and then works'],
    [!overlap, 'no two attempts hold the same task'],
    [unavailable?.reason === 'failed' && Object.values(unavailable.stuck ?? {}).some(reason => reason.includes('no place')), 'unavailable seat reported as no place'],
  ];
  for (const [pass, expected] of checks) if (!pass) return simWorldFailure(`Expected ${expected}; observed ${observed}`);
  ctx.recorder.event(id, { board, calls, unavailable });
  return { ok: true };
} }];
