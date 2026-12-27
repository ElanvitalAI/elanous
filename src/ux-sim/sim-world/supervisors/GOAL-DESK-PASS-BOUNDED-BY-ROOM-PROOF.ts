// DESK-PASS-BOUNDED-BY-ROOM — the desk accepts no more lane work than the room measured at pass start.
import assert from 'node:assert/strict';
import { deskPassWorkBudget, passWorkBudget } from '../../../kit/gate-desk/pass-work.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-DESK-PASS-BOUNDED-BY-ROOM-PROOF';
const job = (kind: string): Job => ({ key: kind, kind, status: 'queued', by: 'sim', attempt: 1, queuedAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), params: {} } as Job);

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A desk pass never spends more work than the room it measured', async run(ctx) {
  try {
    const ledger = passWorkBudget({ room: { pregate: 3 }, laneOf: () => 'pregate', slotsOf: j => j.kind === 'wide' ? 2 : 1 });
    assert.equal(ledger.reserve(job('wide')), true);
    assert.equal(ledger.reserve(job('one')), true);
    assert.equal(ledger.reserve(job('overflow')), false);
    assert.equal(ledger.remaining.get('pregate'), 0);
    ctx.recorder.event('desk.pass-room-bound', { room: 3, acceptedSlots: 3, remaining: 0 });

    const kinds = new Map([
      ['pregate', { id: 'pregate', lane: 'pregate', room: 'lane', slots: 1 }],
      ['local', { id: 'local', lane: 'hq', room: 'requester', slots: 8 }],
    ]) as never;
    const desk = deskPassWorkBudget({ pregate: 1 }, kinds);
    assert.equal(desk.reserve(job('pregate')), true);
    assert.equal(desk.reserve(job('pregate')), false);
    assert.equal(desk.reserve(job('local')), true);
    return { ok: true };
  } catch (error) { return simWorldFailure(String(error)); }
}}];
