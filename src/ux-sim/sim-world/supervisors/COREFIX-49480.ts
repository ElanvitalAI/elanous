import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRx, rxPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { emptyTrainResult, trainHandlers } from '../../../land-graph/train/body.js';
import { livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49480', title: 'Stagnant train knob yields a durable prescription',
  async run(ctx) {
    const now = Date.parse('2026-12-19T06:00:00Z');
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const situations = parseTrainSituations(readFileSync(join(import.meta.dir, '../../../../graphs/land/train-situations.yaml'), 'utf8'));
    const failures: string[] = [];
    for (const count of [2, 3]) {
      const root = join(ctx.universeRoot, `history-${count}`);
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      const ports = livePorts(policy, { stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'lessons.md') });
      const checks = Array.from({ length: 5 }, () => ({ at: new Date(now - 60_000).toISOString(), event: 'train.check', verdict: 'unmeasured' }));
      const history = Array.from({ length: count }, (_, i) => ({ at: new Date(now - (30 - i * 5) * 60_000).toISOString(), event: 'train.adapt', situation: 'unmeasured-high', knob: 'train.target_green', from: 0.8, to: 0.85, signal: 0.8 }));
      const events: Record<string, unknown>[] = [];
      ports.now = () => now; ports.history = () => [...history, ...checks]; ports.situations = () => situations;
      ports.codeRevision = undefined; ports.knobs = undefined;
      ports.supervise!.post = () => 'signal';
      ports.ledger = row => { events.push(row); };
      const result = emptyTrainResult();
      await trainHandlers([], ports, policy, result)['land-train-adapt']!({} as never);
      const rows = readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
      const found = rows.filter(row => row.id === 'tm:taxonomy:situation:unmeasured-high@2026-12-19T06').length;
      const expected = count === 3 ? 1 : 0;
      if (found !== expected) failures.push(`C1/E1/U1 history ${count}: expected ${expected} stagnant-knob Rx, observed ${found}`);
      const adjustments = result.adjustments.filter(row => row.situation === 'unmeasured-high').length;
      const wanted = count === 3 ? 0 : 1;
      if (adjustments !== wanted) failures.push(`E1/U1 history ${count}: expected ${wanted} actual adjustments, observed ${adjustments}`);
      const handoffs = events.filter(row => row.event === 'train.supervise' && row.code === 'situation:unmeasured-high' && row.act === 'hitl').length;
      if (handoffs !== expected) failures.push(`C1/U1 history ${count}: expected ${expected} knob HITL, observed ${handoffs}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028'), failures.join('\u2028')) : { ok: true };
  },
}];
