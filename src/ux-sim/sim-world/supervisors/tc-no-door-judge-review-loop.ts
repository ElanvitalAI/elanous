import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveSubRxTickFor } from '../../../kit/elan-organ/rx-levers-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { signOrders } from '../../../kit/judge-standards/sign-orders.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-NO-DOOR-JUDGE-REVIEW-LOOP', title: 'TC orders judge evidence re-request and verifies throughput',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge-order');
    const home = join(root, 'stage-capacity');
    mkdirSync(home, { recursive: true });
    mkdirSync(butlerHome(root), { recursive: true });
    writeFileSync(join(butlerHome(root), 'last-tick.json'), JSON.stringify({ at: '2026-12-23T00:00:00.000Z', queue: [
      { lane: 'evidence', cell: 'MISSING-RECEIPT', reason: 'missing', since: '2026-12-23T00:00:00Z' },
      { lane: 'butler', cell: 'SIGNABLE-1', reason: 'signable', since: '2026-12-23T00:00:00Z' },
      { lane: 'jud', cell: 'HOLD-1', reason: 'hold', since: '2026-12-23T00:00:00Z' },
    ] }));
    const at = (min: number) => new Date(Date.UTC(2026, 11, 23, 0, min));
    const file = prescriptionsPath(root, 'tc');
    const cards: string[] = [];
    async function tick(min: number, value: number) {
      writeFileSync(join(home, 'latest.json'), JSON.stringify({ schema: 'stage-capacity-desired@1', at: at(min).toISOString(),
        verdict: { state: 'front', front: 'judge' }, stages: [{ id: 'judge', owner: 'REVIEW-LOOP', action: 'request missing evidence', why: 'judge throughput low', value, target: 8, red: true }], aux: {} }));
      return (await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: at(min),
        stageFacts: () => ({ facts: {}, ageMin: 0 }), subTicks: () => ({}), actPort: { run: () => false },
        mail: { unread: () => [], ack() {}, reply() {}, fileGoal: cell => cell },
        proxyCard: { card: (_to, _from, body) => { cards.push(body); return true; } },
      })).conductor;
    }
    const first = await tick(1, 2);
    if (first?.result !== 'ordered' || first.owner !== 'REVIEW-LOOP' || first.door !== 'judge-evidence-rerequest' || first.binding !== 'stage_throughput:judge')
      return simWorldFailure('judge order missing', JSON.stringify({ first, cards }));
    const row = readRx(file).at(-1);
    if (!row || row.verify !== 'stage_throughput:judge > 2') return simWorldFailure('judge verify predicate missing', JSON.stringify(row));
    const pull = liveSubRxTickFor(root, 'review-loop', at(2));
    if (pull.why || pull.result?.pulled.length !== 1 || pull.result.pulled[0]?.lever !== 'judge-evidence-rerequest')
      return simWorldFailure('judge evidence pull failed', JSON.stringify(pull));
    const repeated = liveSubRxTickFor(root, 'review-loop', at(3));
    if (repeated.result?.pulled.length) return simWorldFailure('duplicate pull', JSON.stringify(repeated));
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const pending = signOrders(store, 'JUDGE-BUTLER').pending();
      if (pending.length !== 1 || pending[0]?.cell !== 'SIGNABLE-1') return simWorldFailure('eligible signature request missing or unsafe', JSON.stringify(pending));
      if (store.listByRecipient('DSP', 0, 50).length !== 1) return simWorldFailure('missing evidence request absent', 'Expected exactly one evidence request');
    } finally { store.close(); }
    const pending = await tick(4, 2);
    if (pending?.result !== 'pending') return simWorldFailure('unchanged throughput verified', JSON.stringify(pending));
    const closed = await tick(5, 5);
    if (closed?.result !== 'closed' || !closed.closed.includes(row.id) || readRx(file).at(-1)?.status !== 'verified')
      return simWorldFailure('improved throughput not verified', JSON.stringify(closed));
    ctx.recorder.event('judge-order', { door: first.door, verify: row.verify, status: 'verified' });
    return { ok: true };
  },
}];
