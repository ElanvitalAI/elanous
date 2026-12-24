// Synthetic ledger: a pending or unmeasured act must not be ordered again.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideActs, type ActIo, type ActsPolicy, type Board } from '../../../kit/pipeline-council/acts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-ORDERS-ONLY-WHAT-HELPS', title: 'Do not repeat unmeasured council actions',
  async run({ universeRoot }) {
    const home = join(universeRoot, 'cos', 'council'); mkdirSync(home, { recursive: true });
    const at = '2026-12-23T12:00:00.000Z', now = Date.parse(at);
    const stage = { id: 'land', owner: 'TRAIN-MANAGER', lever: 'land-repair-lane', red: true, value: 1, queue: 175 };
    const board = { at, verdict: { front: 'land' }, stages: [stage] } as unknown as Board;
    const policy = { stages_max: 1, check_min: 20, run_by_min: 30, bar_h: 24, better_ratio: 0.1, org_after: 3 } as ActsPolicy;
    const orders: string[] = [];
    const io: ActIo = { said: () => [], order: id => { orders.push(id); }, value: async () => null, cell: () => ({ id: 'repair', taken: false }) };
    const act = { id: 'old', at: '2026-12-23T10:00:00.000Z', stage: 'land', owner: 'TRAIN-MANAGER', kind: 'door', act: 'land-repair-lane' };
    const file = join(home, 'acts.jsonl');
    appendFileSync(file, JSON.stringify(act) + '\n');
    await decideActs(home, board, policy, io, now, false);
    if (orders.length !== 0) return simWorldFailure(`pending lever issued ${orders.length} orders`, 'pending lever must not be repeated');
    appendFileSync(file, JSON.stringify({ of: 'old', at: '2026-12-23T10:30:00.000Z', result: 'unmeasured', why: 'read failed' }) + '\n');
    await decideActs(home, board, policy, io, now, false);
    if (orders.length !== 0) return simWorldFailure(`unmeasured lever issued ${orders.length} orders`, 'unmeasured lever must not be repeated');
    return { ok: true };
  },
}];
