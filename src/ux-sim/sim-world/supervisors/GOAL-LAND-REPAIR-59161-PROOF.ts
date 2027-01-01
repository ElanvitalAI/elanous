// Simulated receipts exercise the landing path; they are not a pregate receipt for the actual PR.
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as relay } from './RELAY-SEATS-PER-HOST-GROUP.js';

const PR = 59161;
const OLD_HEAD = 'ec4925cd835714462339d823672e6c672798a2e7';
const REPAIRED_HEAD = 'a'.repeat(40); // simulated head, not an actual receipt
const KEY = 'llm/mix.yaml#hq_relay.backends.*.max_sessions_by_host_group.*';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59161-PROOF',
  title: 'Relay seats and operating-value rules survive together; landing pins conflict and red and requires same-head green',
  async run(ctx) {
    const registry = readOpsRegistry('graphs/policies/ops-values.yaml');
    const row = registry.keys.find(value => value.pattern === KEY);
    if (!row || row.reach !== 'headquarters') return simWorldFailure(JSON.stringify(row), 'host-group value must declare headquarters reach');
    const messages: string[] = [];
    if (runOpsValuesGate({ log: line => messages.push(line), prBody: '' }) !== 0) {
      return simWorldFailure(messages.join('\n'), 'operating-value gate must accept the merged tree');
    }
    const relayResult = await relay[0]!.run(ctx);
    if (!relayResult.ok) return relayResult;

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    const red = new LandWorld(ctx.seed);
    const repaired = new LandWorld(ctx.seed, { noticeThrowsOnce: true });
    try {
      conflict.add({ number: PR, head: REPAIRED_HEAD });
      await conflict.tick();
      if (conflict.merges.size || conflict.lastClass(PR) !== 'merge-conflict')
        return simWorldFailure(JSON.stringify(conflict.ledger()), 'merge conflict must stay pinned');
      red.add({ number: PR, head: REPAIRED_HEAD, focused: { pass: 1, fail: 1 } });
      await red.tick();
      if (red.merges.size || red.lastClass(PR) !== 'baseline-failing-focused')
        return simWorldFailure(JSON.stringify(red.ledger()), 'red receipt must stay pinned');
      const pr = repaired.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD });
      await repaired.tick();
      if (repaired.merges.size || repaired.lastClass(PR) !== 'stale-head')
        return simWorldFailure(JSON.stringify(repaired.ledger()), 'old-head receipt must not land the repaired head');
      pr.receiptHead = REPAIRED_HEAD;
      await repaired.tick();
      await repaired.tick();
      await repaired.tick();
      const notices = repaired.posts.filter(post => post.body.includes('후통보')).length;
      if (repaired.merges.get(PR) !== 1 || notices !== 1 || repaired.violations.length)
        return simWorldFailure(JSON.stringify({ ledger: repaired.ledger(), notices, violations: repaired.violations }), 'same-head green must land and notify exactly once');
      ctx.recorder.event('land-repair-59161', { conflict: 'merge-conflict', red: 'baseline-failing-focused', stale: 'stale-head', merges: 1, notices });
      return { ok: true };
    } finally { conflict.dispose(); red.dispose(); repaired.dispose(); }
  },
}];
