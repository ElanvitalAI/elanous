import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { fileMemory } from '../../../judge-butler/memory.js';
import { TickBudgetExpired } from '../../../kit/tick-clock/index.js';
import { loadSelfAuthority } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';
import { judgeWorld } from './dsp-tick-budget-resume.js';

export async function provePending(write: 'ok' | 'lost-ack' | 'expired' | 'failed', read: 'null' | 'throw') {
  const w = judgeWorld({ cells: 2 });
  try {
    const mem = fileMemory(w.root);
    const { ceiling } = loadSelfAuthority('tc', 'judge-sign')!.guards!;
    const recent = Array<number>(ceiling - 1).fill(w.now());
    mem.writeState({ ...mem.readState(), signTimes: recent });
    const { sign, readCell } = w.ports;
    const cards: string[] = [];
    w.ports.post = (key, _to, body, kind) => {
      if (!key.startsWith(`verify-failed:${attempted}:`) || kind !== 'request') return null;
      return cards.push(body);
    };
    let attempted = '';
    let unavailable = false;
    w.ports.sign = (...args) => {
      attempted = args[0];
      unavailable = true;
      if (write !== 'failed') sign(...args);
      if (write === 'expired') throw new TickBudgetExpired();
      if (write !== 'ok') throw new Error('Write interrupted');
    };
    w.ports.readCell = id => {
      if (unavailable && id === attempted) {
        unavailable = false;
        if (read === 'throw') throw new Error('Ledger unavailable');
        return null;
      }
      return readCell(id);
    };
    await w.tick();
    const committed = write !== 'failed';
    equal([...w.cells.values()].filter(c => c.status === 'green').length, Number(committed));
    ok(attempted);
    const mark = mem.readState().pendingSign;
    equal(mark?.cell, attempted);
    deepStrictEqual(mem.readState().signTimes, recent);

    if (write === 'expired') {
      ok(mem.readState().signCarry?.includes(attempted));
      equal(cards.length, 1);
      ok(cards[0]!.includes('awaiting ledger read-back'));
    }

    // Reopen file-backed state with fresh ports. Keep the yellow cell out of the
    // retry queue so we can observe the release before a new write consumes it.
    const restart = judgeWorld({ cells: 2, root: w.root });
    restart.cells.delete(attempted);
    restart.advance(w.now() - restart.now());
    let unavailableAgain = true;
    restart.ports.readCell = id => {
      if (id === attempted && unavailableAgain) {
        if (read === 'throw') throw new Error('Ledger still unavailable');
        return null;
      }
      return id === attempted ? readCell(id) : restart.cells.get(id) ?? null;
    };
    equal((await restart.tick()).signed.length, 0);
    deepStrictEqual(mem.readState().pendingSign, mark);
    unavailableAgain = false;
    equal((await restart.tick()).signed.length, Number(!committed));
    equal(mem.readState().pendingSign, undefined);
    const resolved = mem.readState().signTimes;
    equal(resolved?.length, ceiling);
    equal((await restart.tick()).signed.length, 0);
    deepStrictEqual(mem.readState().signTimes, resolved);
  } finally { w.dispose(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-SIGN-PENDING-NULL-READ-FU-PROOF',
  title: 'Unconfirmed judge writes reserve the last hourly slot across restarts',
  async run(ctx) {
    for (const write of ['ok', 'lost-ack', 'failed'] as const) {
      for (const read of ['null', 'throw'] as const) {
        await provePending(write, read);
        ctx.recorder.event('judge.pending.resolved', { write, read });
      }
    }
    await provePending('expired', 'null');
    ctx.recorder.event('judge.pending.resolved', { write: 'expired', read: 'null' });
    return { ok: true };
  },
}];
