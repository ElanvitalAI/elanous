// Synthetic receipts test landing admission; they do not establish a live pregate result.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as tickScenes } from '../ops/tick-spawn-reflex-proof-fu.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 60592;
const OLD_HEAD = 'f96110250589ca324795e37c88ddd23b659243b3';
const NEW_HEAD = 'a'.repeat(40); // Synthetic head, not a live receipt.

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60592-PROOF',
  title: 'The tick scene runs and landing pins conflicts, red and stale receipts',
  async run(ctx) {
    const scene = tickScenes.find(row => row.id === 'TICK-SPAWN-REFLEX-PROOF-FU');
    if (!scene) return simWorldFailure('missing TICK-SPAWN-REFLEX-PROOF-FU');
    const universeRoot = join(ctx.universeRoot, 'tick-scene');
    mkdirSync(universeRoot, { recursive: true });
    const outcome = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot });
    if (!outcome.ok) return simWorldFailure(JSON.stringify(outcome), 'the real tick scene must pass');

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    const red = new LandWorld(ctx.seed);
    const repaired = new LandWorld(ctx.seed, { noticeThrowsOnce: true });
    try {
      conflict.add({ number: PR, head: NEW_HEAD });
      await conflict.tick();
      if (conflict.merges.size !== 0 || conflict.lastClass(PR) !== 'merge-conflict')
        return simWorldFailure(JSON.stringify(conflict.ledger()), 'a conflicting merge must remain pinned');

      red.add({ number: PR, head: OLD_HEAD });
      const redDeps = red.deps();
      const readReceipt = redDeps.receipt;
      redDeps.receipt = (number, head) => {
        const receipt = readReceipt(number, head);
        return receipt ? { ...receipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } } : null;
      };
      await tickLand(redDeps);
      if (red.merges.size !== 0 || red.lastClass(PR) !== 'pregate-red')
        return simWorldFailure(JSON.stringify(red.ledger()), 'a rules-and-ratchets red receipt must remain pinned');

      const pr = repaired.add({ number: PR, head: NEW_HEAD, receiptHead: OLD_HEAD });
      await repaired.tick();
      if (repaired.merges.size !== 0 || repaired.lastClass(PR) !== 'stale-head')
        return simWorldFailure(JSON.stringify(repaired.ledger()), 'an old-head receipt must not admit the new head');
      pr.receiptHead = NEW_HEAD;
      await repaired.tick(); // The first notice fails after merge; later ticks must recover once.
      await repaired.tick();
      await repaired.tick();
      const notices = repaired.posts.filter(post => post.body.includes('후통보')).length;
      if (repaired.merges.get(PR) !== 1 || notices !== 1 || repaired.violations.length !== 0)
        return simWorldFailure(JSON.stringify({ ledger: repaired.ledger(), notices, violations: repaired.violations }), 'same-head green must land and notify once');
      ctx.recorder.event('land-repair-60592', { conflict: 'merge-conflict', red: 'pregate-red', stale: 'stale-head', merges: 1, notices });
      return { ok: true, summary: 'The tick scene passed; simulated conflict, red and stale receipts hold, and same-head green lands once' };
    } finally {
      conflict.dispose(); red.dispose(); repaired.dispose();
    }
  },
}];
